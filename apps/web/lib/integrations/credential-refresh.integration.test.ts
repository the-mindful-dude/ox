import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { CREDENTIAL_KEY_VERSION, decryptCredential, encryptCredential } from "./credential-vault";
import { refreshSocialAccountCredential } from "./credential-refresh";
import { getValidSocialAccessToken } from "./credential-store";
import { updateSocialAccountStateForCredentialFailure } from "./credential-failure-state";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
const encryptionKey = Buffer.alloc(32, 7);
const originalEnvironment = {
  encryptionKey: process.env.OAUTH_ENCRYPTION_KEY,
  clientId: process.env.X_CLIENT_ID,
  clientSecret: process.env.X_CLIENT_SECRET,
};
let pool: Pool;
const fixtures: Array<{ userId: string; workspaceId: number }> = [];

async function createFixture(label: string) {
  const userId = `credential_refresh_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [
    userId, label, `${userId}@example.test`,
  ]);
  const workspaceResult = await pool.query(
    "INSERT INTO workspaces (name,slug,owner_user_id) VALUES ($1,$2,$3) RETURNING id",
    [label, `credential-refresh-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspaceResult.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'owner')",
    [workspaceId, userId],
  );
  fixtures.push({ userId, workspaceId });
  return { userId, workspaceId };
}

async function createAccount(workspaceId: number, providerAccountId = randomUUID()) {
  const result = await pool.query(
    `INSERT INTO social_accounts
      (workspace_id,platform,provider_account_id,handle,display_name,status,capabilities)
     VALUES ($1,'x',$2,$2,$2,'connected','{"read":true,"publish":true}'::jsonb) RETURNING id`,
    [workspaceId, providerAccountId],
  );
  const accountId = Number(result.rows[0].id);
  const context = `social-credential:${workspaceId}:x:${accountId}`;
  const encrypted = encryptCredential({
    accessToken: "old-access",
    refreshToken: "old-refresh",
    tokenType: "Bearer",
    scopes: ["users.read", "tweet.write", "offline.access"],
  }, context, encryptionKey);
  await pool.query(
    `INSERT INTO integration_credentials
      (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes,expires_at)
     VALUES ($1,$2,'x',$3,$4,$5::jsonb,now()-interval '1 hour')`,
    [workspaceId, accountId, encrypted, CREDENTIAL_KEY_VERSION, JSON.stringify(["users.read", "tweet.write", "offline.access"])],
  );
  return { accountId, context };
}

integration("credential refresh service PostgreSQL integration", () => {
  const database = () => drizzle(pool, { schema });
  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 6 });
    process.env.OAUTH_ENCRYPTION_KEY = encryptionKey.toString("base64");
    process.env.X_CLIENT_ID = "credential-refresh-test-client";
    process.env.X_CLIENT_SECRET = "credential-refresh-test-secret";
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspaces WHERE id=$1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id=$1', [fixture.userId]);
    }
  });
  afterAll(async () => {
    if (originalEnvironment.encryptionKey === undefined) delete process.env.OAUTH_ENCRYPTION_KEY;
    else process.env.OAUTH_ENCRYPTION_KEY = originalEnvironment.encryptionKey;
    if (originalEnvironment.clientId === undefined) delete process.env.X_CLIENT_ID;
    else process.env.X_CLIENT_ID = originalEnvironment.clientId;
    if (originalEnvironment.clientSecret === undefined) delete process.env.X_CLIENT_SECRET;
    else process.env.X_CLIENT_SECRET = originalEnvironment.clientSecret;
    await pool.end();
  });

  it("serializes concurrent refreshes, persists rotated tokens and records one audit event", async () => {
    const fixture = await createFixture("Credential refresh concurrency");
    const { accountId, context } = await createAccount(fixture.workspaceId);
    let resolveProviderResponse!: (response: Response) => void;
    let markRequestStarted!: () => void;
    const providerStarted = new Promise<void>((resolve) => { markRequestStarted = resolve; });
    const providerResponse = new Promise<Response>((resolve) => { resolveProviderResponse = resolve; });
    const fetchMock = vi.fn(async () => {
      markRequestStarted();
      return providerResponse;
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = refreshSocialAccountCredential({
      workspaceId: fixture.workspaceId, accountId, actorUserId: fixture.userId, db: database(),
    });
    await providerStarted;
    const concurrent = await refreshSocialAccountCredential({
      workspaceId: fixture.workspaceId, accountId, actorUserId: fixture.userId, db: database(),
    });
    expect(concurrent).toEqual({ status: "busy" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    resolveProviderResponse(new Response(JSON.stringify({
      access_token: "new-access",
      refresh_token: "rotated-refresh",
      expires_in: 3600,
      scope: "users.read tweet.write offline.access",
      token_type: "Bearer",
    }), { status: 200, headers: { "content-type": "application/json" } }));

    await expect(first).resolves.toMatchObject({ status: "refreshed", accountId });
    const credentials = await pool.query(
      `SELECT encrypted_payload,scopes,expires_at,refresh_lease_token,refresh_lease_expires_at,refresh_error_code
       FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2`,
      [fixture.workspaceId, accountId],
    );
    const stored = decryptCredential<{
      accessToken: string; refreshToken: string; scopes: string[];
    }>(credentials.rows[0].encrypted_payload, context, encryptionKey);
    expect(stored).toMatchObject({
      accessToken: "new-access",
      refreshToken: "rotated-refresh",
      scopes: ["offline.access", "tweet.write", "users.read"],
    });
    expect(credentials.rows[0]).toMatchObject({
      scopes: ["offline.access", "tweet.write", "users.read"],
      refresh_lease_token: null,
      refresh_lease_expires_at: null,
      refresh_error_code: null,
    });
    expect(new Date(credentials.rows[0].expires_at).getTime()).toBeGreaterThan(Date.now());
    const account = await pool.query(
      "SELECT status,capabilities FROM social_accounts WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(account.rows[0]).toMatchObject({
      status: "connected",
      capabilities: { read: true, publish: true },
    });
    const audit = await pool.query(
      "SELECT event_type,actor_user_id FROM activity_events WHERE workspace_id=$1 AND entity_id=$2",
      [fixture.workspaceId, String(accountId)],
    );
    expect(audit.rows).toEqual([{
      event_type: "social_account.credential_refreshed",
      actor_user_id: fixture.userId,
    }]);
  });

  it("fences a provider response after another lease has replaced the original claim", async () => {
    const fixture = await createFixture("Credential refresh stale completion");
    const { accountId, context } = await createAccount(fixture.workspaceId);
    let resolveProviderResponse!: (response: Response) => void;
    let markRequestStarted!: () => void;
    const providerStarted = new Promise<void>((resolve) => { markRequestStarted = resolve; });
    const providerResponse = new Promise<Response>((resolve) => { resolveProviderResponse = resolve; });
    vi.stubGlobal("fetch", vi.fn(async () => {
      markRequestStarted();
      return providerResponse;
    }));

    const refresh = refreshSocialAccountCredential({
      workspaceId: fixture.workspaceId, accountId, actorUserId: fixture.userId, db: database(),
    });
    await providerStarted;
    const replacementLease = randomUUID();
    await pool.query(
      `UPDATE integration_credentials
       SET refresh_lease_token=$3::uuid,refresh_lease_expires_at=now()+interval '45 seconds'
       WHERE workspace_id=$1 AND social_account_id=$2`,
      [fixture.workspaceId, accountId, replacementLease],
    );
    resolveProviderResponse(new Response(JSON.stringify({
      access_token: "stale-access",
      refresh_token: "stale-rotated-refresh",
      expires_in: 3600,
    }), { status: 200, headers: { "content-type": "application/json" } }));

    await expect(refresh).resolves.toEqual({ status: "lease_lost" });
    const row = await pool.query(
      `SELECT encrypted_payload,refresh_lease_token FROM integration_credentials
       WHERE workspace_id=$1 AND social_account_id=$2`,
      [fixture.workspaceId, accountId],
    );
    const stored = decryptCredential<{ accessToken: string; refreshToken: string }>(
      row.rows[0].encrypted_payload, context, encryptionKey,
    );
    expect(stored).toMatchObject({ accessToken: "old-access", refreshToken: "old-refresh" });
    expect(row.rows[0].refresh_lease_token).toBe(replacementLease);
  });

  it("does not overwrite a credential replaced by a completed OAuth reconnect", async () => {
    const fixture = await createFixture("Credential refresh OAuth reconnect fence");
    const { accountId, context } = await createAccount(fixture.workspaceId);
    let resolveProviderResponse!: (response: Response) => void;
    let markRequestStarted!: () => void;
    const providerStarted = new Promise<void>((resolve) => { markRequestStarted = resolve; });
    const providerResponse = new Promise<Response>((resolve) => { resolveProviderResponse = resolve; });
    vi.stubGlobal("fetch", vi.fn(async () => {
      markRequestStarted();
      return providerResponse;
    }));

    const refresh = refreshSocialAccountCredential({
      workspaceId: fixture.workspaceId, accountId, actorUserId: fixture.userId, db: database(),
    });
    await providerStarted;
    const reconnected = encryptCredential({
      accessToken: "reconnected-access",
      refreshToken: "reconnected-refresh",
      tokenType: "Bearer",
      scopes: ["users.read", "tweet.write", "offline.access"],
    }, context, encryptionKey);
    await pool.query(
      `UPDATE integration_credentials
       SET encrypted_payload=$3,refresh_lease_token=NULL,refresh_lease_expires_at=NULL,
         expires_at=now()+interval '1 hour',refresh_error_code=NULL
       WHERE workspace_id=$1 AND social_account_id=$2`,
      [fixture.workspaceId, accountId, reconnected],
    );
    resolveProviderResponse(new Response(JSON.stringify({
      access_token: "stale-refresh-access",
      refresh_token: "stale-refresh-token",
      expires_in: 3600,
    }), { status: 200, headers: { "content-type": "application/json" } }));

    await expect(refresh).resolves.toEqual({ status: "lease_lost" });
    const row = await pool.query(
      "SELECT encrypted_payload,refresh_lease_token FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(decryptCredential<{ accessToken: string; refreshToken: string }>(
      row.rows[0].encrypted_payload, context, encryptionKey,
    )).toMatchObject({
      accessToken: "reconnected-access",
      refreshToken: "reconnected-refresh",
    });
    expect(row.rows[0].refresh_lease_token).toBeNull();
  });

  it("marks rejected refresh credentials for reauthorization and audits the failure", async () => {
    const fixture = await createFixture("Credential refresh rejected token");
    const { accountId } = await createAccount(fixture.workspaceId);
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ error: "invalid_grant" }),
      { status: 400, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    await expect(refreshSocialAccountCredential({
      workspaceId: fixture.workspaceId, accountId, actorUserId: fixture.userId, db: database(),
    })).resolves.toEqual({ status: "reauthorization_required", errorCode: "oauth_provider_rejected" });
    await expect(refreshSocialAccountCredential({
      workspaceId: fixture.workspaceId, accountId, actorUserId: fixture.userId, db: database(),
    })).resolves.toEqual({ status: "reauthorization_required", errorCode: "oauth_reauthorization_required" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const account = await pool.query(
      "SELECT status,capabilities FROM social_accounts WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(account.rows[0]).toMatchObject({
      status: "reauthorization_required",
      capabilities: { read: false, publish: false },
    });
    const credential = await pool.query(
      "SELECT refresh_lease_token,refresh_error_code FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(credential.rows[0]).toMatchObject({
      refresh_lease_token: null,
      refresh_error_code: "oauth_provider_rejected",
    });
    const audit = await pool.query(
      "SELECT event_type,actor_user_id,metadata FROM activity_events WHERE workspace_id=$1 AND entity_id=$2",
      [fixture.workspaceId, String(accountId)],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      event_type: "social_account.credential_refresh_failed",
      actor_user_id: fixture.userId,
      metadata: { errorCode: "oauth_provider_rejected", requiresReauthorization: true },
    });
  });

  it("selects an active credential ahead of a newer revoked credential", async () => {
    const fixture = await createFixture("Credential active ordering");
    const { accountId, context } = await createAccount(fixture.workspaceId);
    const original = await pool.query(
      "SELECT id FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, accountId],
    );
    const activeCredentialId = Number(original.rows[0].id);
    const revokedPayload = encryptCredential({
      accessToken: "revoked-access",
      refreshToken: "revoked-refresh",
      tokenType: "Bearer",
      scopes: ["users.read"],
    }, context, encryptionKey);
    await pool.query(
      `INSERT INTO integration_credentials
        (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes,revoked_at,updated_at)
       VALUES ($1,$2,'x',$3,$4,'["users.read"]'::jsonb,now(),now()+interval '1 minute')`,
      [fixture.workspaceId, accountId, revokedPayload, CREDENTIAL_KEY_VERSION],
    );

    const selected = await pool.query(
      `SELECT id FROM integration_credentials
       WHERE workspace_id=$1 AND social_account_id=$2
       ORDER BY revoked_at DESC,updated_at DESC,id DESC
       LIMIT 1`,
      [fixture.workspaceId, accountId],
    );
    expect(Number(selected.rows[0].id)).toBe(activeCredentialId);
  });

  it("does not apply a delayed publishing credential failure after OAuth reconnect", async () => {
    const fixture = await createFixture("Credential failure reconnect fence");
    const { accountId } = await createAccount(fixture.workspaceId);
    const original = await pool.query(
      "SELECT id,updated_at::text AS updated_at FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, accountId],
    );
    const credentialId = Number(original.rows[0].id);
    const observedUpdatedAt = String(original.rows[0].updated_at);

    // Model a completed OAuth reconnect replacing the credential after the
    // publishing worker captured its preflight snapshot.
    await pool.query(
      "UPDATE integration_credentials SET updated_at=now()+interval '1 second' WHERE id=$1",
      [credentialId],
    );
    const staleUpdate = await updateSocialAccountStateForCredentialFailure({
      workspaceId: fixture.workspaceId,
      accountId,
      credentialId,
      credentialUpdatedAt: observedUpdatedAt,
      status: "reauthorization_required",
      db: database(),
    });
    expect(staleUpdate).toBe(false);

    const accountAfterReconnect = await pool.query(
      "SELECT status,capabilities FROM social_accounts WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(accountAfterReconnect.rows[0]).toMatchObject({
      status: "connected",
      capabilities: { read: true, publish: true },
    });

    const current = await pool.query(
      "SELECT updated_at::text AS updated_at FROM integration_credentials WHERE id=$1",
      [credentialId],
    );
    const currentUpdate = await updateSocialAccountStateForCredentialFailure({
      workspaceId: fixture.workspaceId,
      accountId,
      credentialId,
      credentialUpdatedAt: String(current.rows[0].updated_at),
      status: "reauthorization_required",
      db: database(),
    });
    expect(currentUpdate).toBe(true);
    const accountAfterCurrentFailure = await pool.query(
      "SELECT status,capabilities FROM social_accounts WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(accountAfterCurrentFailure.rows[0]).toMatchObject({
      status: "reauthorization_required",
      capabilities: { read: false, publish: false },
    });
  });

  it("keeps the account connected when the provider is temporarily unavailable", async () => {
    const fixture = await createFixture("Credential refresh provider outage");
    const { accountId } = await createAccount(fixture.workspaceId);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: "temporarily_unavailable" }),
      { status: 503, headers: { "content-type": "application/json" } },
    )));

    await expect(refreshSocialAccountCredential({
      workspaceId: fixture.workspaceId,
      accountId,
      actorUserId: fixture.userId,
      db: database(),
    })).resolves.toEqual({
      status: "failed",
      errorCode: "oauth_provider_unavailable",
      retryable: false,
    });

    const account = await pool.query(
      "SELECT status,capabilities FROM social_accounts WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(account.rows[0]).toMatchObject({
      status: "connected",
      capabilities: { read: true, publish: true },
    });
    const credential = await pool.query(
      "SELECT refresh_lease_token,refresh_error_code FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(credential.rows[0]).toMatchObject({
      refresh_lease_token: null,
      refresh_error_code: "oauth_provider_unavailable",
    });
    const audit = await pool.query(
      "SELECT metadata FROM activity_events WHERE workspace_id=$1 AND entity_id=$2",
      [fixture.workspaceId, String(accountId)],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].metadata).toMatchObject({
      errorCode: "oauth_provider_unavailable",
      requiresReauthorization: false,
    });
  });

  it("automatically refreshes expiring credentials before publishing and records worker attribution", async () => {
    const fixture = await createFixture("Credential refresh publishing preflight");
    const { accountId, context } = await createAccount(fixture.workspaceId);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      access_token: "publishing-access",
      refresh_token: "publishing-rotated-refresh",
      expires_in: 3600,
      scope: "users.read tweet.write offline.access",
    }), { status: 200, headers: { "content-type": "application/json" } })));

    await expect(getValidSocialAccessToken({
      workspaceId: fixture.workspaceId,
      accountId,
      provider: "x",
      db: database(),
    })).resolves.toBe("publishing-access");

    const row = await pool.query(
      "SELECT encrypted_payload FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, accountId],
    );
    expect(decryptCredential<{ accessToken: string; refreshToken: string }>(
      row.rows[0].encrypted_payload, context, encryptionKey,
    )).toMatchObject({
      accessToken: "publishing-access",
      refreshToken: "publishing-rotated-refresh",
    });
    const audit = await pool.query(
      "SELECT event_type,actor_user_id,metadata FROM activity_events WHERE workspace_id=$1 AND entity_id=$2",
      [fixture.workspaceId, String(accountId)],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({
      event_type: "social_account.credential_refreshed",
      actor_user_id: null,
      metadata: { initiatedBy: "publishing_worker" },
    });
  });

  it("does not resolve credentials outside the requested workspace", async () => {
    const owner = await createFixture("Credential refresh owner workspace");
    const other = await createFixture("Credential refresh isolated workspace");
    const { accountId } = await createAccount(owner.workspaceId);

    await expect(refreshSocialAccountCredential({
      workspaceId: other.workspaceId, accountId, actorUserId: other.userId, db: database(),
    })).resolves.toEqual({ status: "not_found" });
  });
});

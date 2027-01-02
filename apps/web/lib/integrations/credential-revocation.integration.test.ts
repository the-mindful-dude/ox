import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { decryptCredential, encryptCredential } from "@/lib/integrations/credential-vault";
import { revokeDisconnectedCredential } from "@/lib/integrations/credential-revocation";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const fixtures: Array<{ userId: string; workspaceId: number }> = [];
let originalEnv: Record<string, string | undefined> = {};

async function createFixture() {
  const userId = `credential_revoke_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [
    userId, "Credential revocation test", `${userId}@example.test`,
  ]);
  const workspaceResult = await pool.query(
    "INSERT INTO workspaces (name,slug,owner_user_id) VALUES ($1,$2,$3) RETURNING id",
    ["Credential revocation", `credential-revoke-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspaceResult.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'owner')",
    [workspaceId, userId],
  );
  fixtures.push({ userId, workspaceId });
  return { workspaceId, userId };
}

async function createDisconnectedAccount(workspaceId: number, provider: "x" | "linkedin") {
  const providerAccountId = randomUUID();
  const account = await pool.query(
    "INSERT INTO social_accounts (workspace_id,platform,provider_account_id,handle,display_name,status,capabilities) VALUES ($1,$2,$3,$3,$3,'revoked','{}'::jsonb) RETURNING id",
    [workspaceId, provider, providerAccountId],
  );
  const accountId = Number(account.rows[0].id);
  const context = "social-credential:" + workspaceId + ":" + provider + ":" + accountId;
  const tokens = { accessToken: "access-token", refreshToken: "refresh-token", tokenType: "Bearer", scopes: ["tweet.write"] };
  await pool.query(
    `INSERT INTO integration_credentials
      (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes,revoked_at,provider_revocation_status)
     VALUES ($1,$2,$3,$4,'aes-256-gcm-v1',$5::jsonb,now(),'pending')`,
    [workspaceId, accountId, provider, encryptCredential(tokens, context), JSON.stringify(tokens.scopes)],
  );
  return { accountId, context, tokens };
}

integration("provider token revocation PostgreSQL integration", () => {
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 4 }); });
  beforeEach(() => {
    originalEnv = {
      OAUTH_ENCRYPTION_KEY: process.env.OAUTH_ENCRYPTION_KEY,
      OAUTH_ENCRYPTION_KEYS: process.env.OAUTH_ENCRYPTION_KEYS,
      OAUTH_ENCRYPTION_KEY_VERSION: process.env.OAUTH_ENCRYPTION_KEY_VERSION,
      X_CLIENT_ID: process.env.X_CLIENT_ID,
      X_CLIENT_SECRET: process.env.X_CLIENT_SECRET,
    };
    process.env.OAUTH_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
    delete process.env.OAUTH_ENCRYPTION_KEYS;
    process.env.OAUTH_ENCRYPTION_KEY_VERSION = "aes-256-gcm-v1";
    process.env.X_CLIENT_ID = "test-client-id";
    process.env.X_CLIENT_SECRET = "test-client-secret";
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspaces WHERE id=$1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id=$1', [fixture.userId]);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("retries transient X revocation failures and erases the token after provider confirmation", async () => {
    const fixture = await createFixture();
    const account = await createDisconnectedAccount(fixture.workspaceId, "x");
    const db = drizzle(pool, { schema });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const first = await revokeDisconnectedCredential({
      workspaceId: fixture.workspaceId, accountId: account.accountId, actorUserId: fixture.userId, db,
    });
    expect(first).toEqual({ status: "failed", errorCode: "oauth_provider_unavailable", retryable: true });

    const failedRow = await pool.query(
      "SELECT provider_revocation_status,provider_revocation_error_code,encrypted_payload FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, account.accountId],
    );
    expect(failedRow.rows[0].provider_revocation_status).toBe("failed");
    expect(failedRow.rows[0].provider_revocation_error_code).toBe("oauth_provider_unavailable");
    expect(decryptCredential(Buffer.from(failedRow.rows[0].encrypted_payload), account.context)).toEqual(account.tokens);

    const second = await revokeDisconnectedCredential({
      workspaceId: fixture.workspaceId, accountId: account.accountId, actorUserId: fixture.userId, db,
    });
    expect(second).toEqual({ status: "revoked" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[0][1]?.body)).toContain("token=refresh-token");
    expect(String(fetchMock.mock.calls[1][1]?.body)).toContain("token=refresh-token");
    expect(String(fetchMock.mock.calls[2][1]?.body)).toContain("token=access-token");

    const succeededRow = await pool.query(
      "SELECT provider_revocation_status,provider_revocation_lease_token,encrypted_payload,scopes FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, account.accountId],
    );
    expect(succeededRow.rows[0]).toMatchObject({
      provider_revocation_status: "succeeded",
      provider_revocation_lease_token: null,
      scopes: [],
    });
    expect(decryptCredential(Buffer.from(succeededRow.rows[0].encrypted_payload), account.context))
      .toEqual({ revoked: true });

    const already = await revokeDisconnectedCredential({
      workspaceId: fixture.workspaceId, accountId: account.accountId, actorUserId: fixture.userId, db,
    });
    expect(already).toEqual({ status: "already_revoked" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("marks LinkedIn revocation unsupported and never sends an undocumented provider request", async () => {
    const fixture = await createFixture();
    const account = await createDisconnectedAccount(fixture.workspaceId, "linkedin");
    const db = drizzle(pool, { schema });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await revokeDisconnectedCredential({
      workspaceId: fixture.workspaceId, accountId: account.accountId, actorUserId: fixture.userId, db,
    });
    expect(result).toEqual({ status: "unsupported" });
    expect(fetchMock).not.toHaveBeenCalled();

    const row = await pool.query(
      "SELECT provider_revocation_status,encrypted_payload,scopes FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [fixture.workspaceId, account.accountId],
    );
    expect(row.rows[0]).toMatchObject({ provider_revocation_status: "unsupported", scopes: [] });
    expect(decryptCredential(Buffer.from(row.rows[0].encrypted_payload), account.context))
      .toEqual({ revoked: true });
  });
});

import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { decryptCredential, encryptCredential } from "@/lib/integrations/credential-vault";
import { rotateWorkspaceCredentials } from "@/lib/integrations/credential-rotation";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const fixtures: Array<{ userId: string; workspaceId: number }> = [];

async function createFixture() {
  const userId = `credential_rotation_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [
    userId, "Credential rotation test", `${userId}@example.test`,
  ]);
  const workspaceResult = await pool.query(
    "INSERT INTO workspaces (name,slug,owner_user_id) VALUES ($1,$2,$3) RETURNING id",
    ["Credential rotation", `credential-rotation-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspaceResult.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'owner')",
    [workspaceId, userId],
  );
  fixtures.push({ userId, workspaceId });
  const account = await pool.query(
    `INSERT INTO social_accounts
      (workspace_id,platform,provider_account_id,handle,display_name,status,capabilities)
     VALUES ($1,'x',$2,$2,$2,'connected','{"read":true,"publish":true}'::jsonb) RETURNING id`,
    [workspaceId, randomUUID()],
  );
  return { workspaceId, userId, accountId: Number(account.rows[0].id) };
}

function withKeyring<T>(run: (keys: { oldKey: Buffer; newKey: Buffer }) => Promise<T>): Promise<T> {
  const originalRing = process.env.OAUTH_ENCRYPTION_KEYS;
  const originalVersion = process.env.OAUTH_ENCRYPTION_KEY_VERSION;
  const originalLegacy = process.env.OAUTH_ENCRYPTION_KEY;
  const oldKey = Buffer.alloc(32, 4);
  const newKey = Buffer.alloc(32, 8);
  process.env.OAUTH_ENCRYPTION_KEYS = JSON.stringify({
    v1: oldKey.toString("base64"),
    v2: newKey.toString("base64"),
  });
  process.env.OAUTH_ENCRYPTION_KEY_VERSION = "v2";
  delete process.env.OAUTH_ENCRYPTION_KEY;

  return run({ oldKey, newKey }).finally(() => {
    if (originalRing === undefined) delete process.env.OAUTH_ENCRYPTION_KEYS;
    else process.env.OAUTH_ENCRYPTION_KEYS = originalRing;
    if (originalVersion === undefined) delete process.env.OAUTH_ENCRYPTION_KEY_VERSION;
    else process.env.OAUTH_ENCRYPTION_KEY_VERSION = originalVersion;
    if (originalLegacy === undefined) delete process.env.OAUTH_ENCRYPTION_KEY;
    else process.env.OAUTH_ENCRYPTION_KEY = originalLegacy;
  });
}

integration("workspace credential key rotation PostgreSQL integration", () => {
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 4 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspaces WHERE id=$1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id=$1', [fixture.userId]);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("rotates active provider credentials and unconsumed OAuth states without crossing workspace boundaries", async () => {
    await withKeyring(async ({ oldKey }) => {
      const fixture = await createFixture();
      const foreign = await createFixture();
      const db = drizzle(pool, { schema });
      const tokens = { accessToken: "old-access", refreshToken: "old-refresh", tokenType: "Bearer", scopes: ["tweet.write"] };
      const credentialContext = `social-credential:${fixture.workspaceId}:x:${fixture.accountId}`;
      const encryptedPayload = encryptCredential(tokens, credentialContext, oldKey);
      await pool.query(
        `INSERT INTO integration_credentials
          (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes)
         VALUES ($1,$2,'x',$3,'v1',$4::jsonb)`,
        [fixture.workspaceId, fixture.accountId, encryptedPayload, JSON.stringify(tokens.scopes)],
      );

      const stateHash = createHash("sha256").update(randomUUID()).digest("hex");
      const stateContext = `oauth-state:${stateHash}`;
      const encryptedVerifier = encryptCredential({ verifier: "pkce-verifier" }, stateContext, oldKey);
      await pool.query(
        `INSERT INTO integration_oauth_states
          (state_hash,workspace_id,user_id,provider,redirect_uri,encrypted_code_verifier,key_version,expires_at)
         VALUES ($1,$2,$3,'x','https://app.example.test/api/integrations/x/callback',$4,'v1',now()+interval '5 minutes')`,
        [stateHash, fixture.workspaceId, fixture.userId, encryptedVerifier],
      );

      const foreignContext = `social-credential:${foreign.workspaceId}:x:${foreign.accountId}`;
      await pool.query(
        `INSERT INTO integration_credentials
          (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes)
         VALUES ($1,$2,'x',$3,'v1','[]'::jsonb)`,
        [foreign.workspaceId, foreign.accountId, encryptCredential({ accessToken: "foreign" }, foreignContext, oldKey)],
      );

      const result = await rotateWorkspaceCredentials({
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        db,
      });
      expect(result).toMatchObject({
        keyVersion: "v2",
        rotatedCredentials: 1,
        rotatedOAuthStates: 1,
        hasMore: false,
      });

      const audit = await pool.query(
        "SELECT event_type,metadata FROM activity_events WHERE workspace_id=$1 AND event_type='integration.credentials_rotated' ORDER BY id DESC LIMIT 1",
        [fixture.workspaceId],
      );
      expect(audit.rows[0]).toMatchObject({
        event_type: "integration.credentials_rotated",
        metadata: { keyVersion: "v2", rotatedCredentials: 1, rotatedOAuthStates: 1, hasMore: false },
      });

      const rotatedCredential = await pool.query(
        "SELECT encrypted_payload,key_version FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2 AND revoked_at IS NULL",
        [fixture.workspaceId, fixture.accountId],
      );
      expect(rotatedCredential.rows[0].key_version).toBe("v2");
      expect(decryptCredential(
        Buffer.from(rotatedCredential.rows[0].encrypted_payload),
        credentialContext,
        undefined,
        "v2",
      )).toEqual(tokens);

      const rotatedState = await pool.query(
        "SELECT encrypted_code_verifier,key_version FROM integration_oauth_states WHERE workspace_id=$1 AND state_hash=$2",
        [fixture.workspaceId, stateHash],
      );
      expect(rotatedState.rows[0].key_version).toBe("v2");
      expect(decryptCredential(
        Buffer.from(rotatedState.rows[0].encrypted_code_verifier),
        stateContext,
        undefined,
        "v2",
      )).toEqual({ verifier: "pkce-verifier" });

      const foreignCredential = await pool.query(
        "SELECT key_version FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2 AND revoked_at IS NULL",
        [foreign.workspaceId, foreign.accountId],
      );
      expect(foreignCredential.rows[0].key_version).toBe("v1");
    });
  });

  it("rolls back the entire batch when any stored key version is unavailable", async () => {
    await withKeyring(async ({ oldKey }) => {
      const fixture = await createFixture();
      const secondAccount = await pool.query(
        "INSERT INTO social_accounts (workspace_id,platform,provider_account_id,handle,display_name,status,capabilities) VALUES ($1,'x',$2,$2,$2,'connected',jsonb_build_object('read',true,'publish',true)) RETURNING id",
        [fixture.workspaceId, randomUUID()],
      );
      const secondAccountId = Number(secondAccount.rows[0].id);
      const firstContext = "social-credential:" + fixture.workspaceId + ":x:" + fixture.accountId;
      const secondContext = "social-credential:" + fixture.workspaceId + ":x:" + secondAccountId;
      await pool.query(
        "INSERT INTO integration_credentials (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes) VALUES ($1,$2,'x',$3,'v1','[]'::jsonb),($1,$4,'x',$5,'v0','[]'::jsonb)",
        [
          fixture.workspaceId,
          fixture.accountId,
          encryptCredential({ accessToken: "first" }, firstContext, oldKey),
          secondAccountId,
          encryptCredential({ accessToken: "second" }, secondContext, oldKey),
        ],
      );

      await expect(rotateWorkspaceCredentials({
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        db: drizzle(pool, { schema }),
      })).rejects.toThrow("credential_key_version_unsupported");

      const rows = await pool.query(
        "SELECT key_version FROM integration_credentials WHERE workspace_id=$1 ORDER BY id",
        [fixture.workspaceId],
      );
      expect(rows.rows.map((row) => row.key_version)).toEqual(["v1", "v0"]);
      const auditRows = await pool.query(
        "SELECT id FROM activity_events WHERE workspace_id=$1 AND event_type='integration.credentials_rotated'",
        [fixture.workspaceId],
      );
      expect(auditRows.rows).toHaveLength(0);
    });
  });

  it("defers credentials with an active refresh lease and reports remaining rotation work", async () => {
    await withKeyring(async ({ oldKey }) => {
      const fixture = await createFixture();
      const db = drizzle(pool, { schema });
      const context = `social-credential:${fixture.workspaceId}:x:${fixture.accountId}`;
      const leaseToken = randomUUID();
      await pool.query(
        `INSERT INTO integration_credentials
          (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes,refresh_lease_token,refresh_lease_expires_at)
         VALUES ($1,$2,'x',$3,'v1','[]'::jsonb,$4,now()+interval '30 seconds')`,
        [fixture.workspaceId, fixture.accountId, encryptCredential({ accessToken: "leased" }, context, oldKey), leaseToken],
      );

      const deferred = await rotateWorkspaceCredentials({
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        db,
      });
      expect(deferred).toMatchObject({
        keyVersion: "v2",
        rotatedCredentials: 0,
        rotatedOAuthStates: 0,
        hasMore: true,
      });

      await pool.query(
        "UPDATE integration_credentials SET refresh_lease_token=NULL,refresh_lease_expires_at=NULL WHERE workspace_id=$1 AND social_account_id=$2",
        [fixture.workspaceId, fixture.accountId],
      );
      const completed = await rotateWorkspaceCredentials({
        workspaceId: fixture.workspaceId,
        actorUserId: fixture.userId,
        db,
      });
      expect(completed).toMatchObject({
        keyVersion: "v2",
        rotatedCredentials: 1,
        rotatedOAuthStates: 0,
        hasMore: false,
      });
    });
  });
});

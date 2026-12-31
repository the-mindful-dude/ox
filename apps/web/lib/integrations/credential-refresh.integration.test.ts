import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { encryptCredential, CREDENTIAL_KEY_VERSION } from "./credential-vault";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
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

async function createAccount(workspaceId: number, providerAccountId: string) {
  const result = await pool.query(
    `INSERT INTO social_accounts
      (workspace_id,platform,provider_account_id,handle,display_name,status)
     VALUES ($1,'x',$2,$2,$2,'connected') RETURNING id`,
    [workspaceId, providerAccountId],
  );
  const accountId = Number(result.rows[0].id);
  const encrypted = encryptCredential({
    accessToken: "access-token",
    refreshToken: "refresh-token",
    scopes: ["users.read", "tweet.write"],
  }, `social-credential:${workspaceId}:x:${accountId}`, Buffer.alloc(32, 7));
  await pool.query(
    `INSERT INTO integration_credentials
      (workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes)
     VALUES ($1,$2,'x',$3,$4,$5::jsonb)`,
    [workspaceId, accountId, encrypted, CREDENTIAL_KEY_VERSION, JSON.stringify(["users.read", "tweet.write"])],
  );
  return accountId;
}

async function claimLease(workspaceId: number, accountId: number, token: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const selected = await client.query(
      `SELECT id,refresh_lease_token,refresh_lease_expires_at
       FROM integration_credentials
       WHERE workspace_id=$1 AND social_account_id=$2 AND revoked_at IS NULL
       ORDER BY updated_at DESC,id DESC LIMIT 1 FOR UPDATE`,
      [workspaceId, accountId],
    );
    const row = selected.rows[0] as {
      id: string;
      refresh_lease_token: string | null;
      refresh_lease_expires_at: Date | null;
    } | undefined;
    if (!row) {
      await client.query("ROLLBACK");
      return "not_found" as const;
    }
    if (row.refresh_lease_expires_at && new Date(row.refresh_lease_expires_at).getTime() > Date.now()) {
      await client.query("COMMIT");
      return "busy" as const;
    }
    await client.query(
      `UPDATE integration_credentials
       SET refresh_lease_token=$2::uuid,refresh_lease_expires_at=now()+interval '45 seconds'
       WHERE id=$1`,
      [row.id, token],
    );
    await client.query("COMMIT");
    return "claimed" as const;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

integration("credential refresh lease PostgreSQL integration", () => {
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

  it("serializes concurrent refresh claims and fences a stale refresh completion", async () => {
    const fixture = await createFixture("Credential refresh lease fencing");
    const accountId = await createAccount(fixture.workspaceId, randomUUID());
    const firstToken = randomUUID();
    const secondToken = randomUUID();

    expect(await claimLease(fixture.workspaceId, accountId, firstToken)).toBe("claimed");
    expect(await claimLease(fixture.workspaceId, accountId, secondToken)).toBe("busy");

    await pool.query(
      `UPDATE integration_credentials
       SET refresh_lease_expires_at=now()-interval '1 second'
       WHERE workspace_id=$1 AND social_account_id=$2`,
      [fixture.workspaceId, accountId],
    );
    const replacementToken = randomUUID();
    expect(await claimLease(fixture.workspaceId, accountId, replacementToken)).toBe("claimed");

    const staleCommit = await pool.query(
      `UPDATE integration_credentials SET refresh_lease_token=NULL,refresh_lease_expires_at=NULL
       WHERE workspace_id=$1 AND social_account_id=$2 AND refresh_lease_token=$3::uuid
       RETURNING id`,
      [fixture.workspaceId, accountId, firstToken],
    );
    expect(staleCommit.rows).toHaveLength(0);

    const currentCommit = await pool.query(
      `UPDATE integration_credentials SET refresh_lease_token=NULL,refresh_lease_expires_at=NULL
       WHERE workspace_id=$1 AND social_account_id=$2 AND refresh_lease_token=$3::uuid
       RETURNING id`,
      [fixture.workspaceId, accountId, replacementToken],
    );
    expect(currentCommit.rows).toHaveLength(1);
  });

  it("does not allow a different workspace to claim another workspace's credential", async () => {
    const owner = await createFixture("Credential refresh owning workspace");
    const other = await createFixture("Credential refresh isolated workspace");
    const accountId = await createAccount(owner.workspaceId, randomUUID());

    expect(await claimLease(other.workspaceId, accountId, randomUUID())).toBe("not_found");
    const rows = await pool.query(
      "SELECT refresh_lease_token FROM integration_credentials WHERE workspace_id=$1 AND social_account_id=$2",
      [owner.workspaceId, accountId],
    );
    expect(rows.rows[0].refresh_lease_token).toBeNull();
  });
});

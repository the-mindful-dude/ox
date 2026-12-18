import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number };
async function createFixture(): Promise<Fixture> {
  const userId = `workspace_invite_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, "Workspace Invitation Integration", `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id, is_personal) VALUES ($1, $2, $3, false) RETURNING id",
    ["Invitation Integration", `workspace-invite-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [workspaceId, userId]);
  return { userId, workspaceId };
}
async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("workspace invitation PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 8 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await destroyFixture(fixture);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("enforces one pending invitation per normalized email and permits a replacement after revocation", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    const tokenHash = randomUUID().replaceAll("-", "").padEnd(64, "a").slice(0, 64);
    const first = await pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, 'member@example.test', 'member', $2, $3, now() + interval '7 days') RETURNING id`,
      [fixture.workspaceId, tokenHash, fixture.userId],
    );
    await expect(pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, 'member@example.test', 'editor', $2, $3, now() + interval '7 days')`,
      [fixture.workspaceId, randomUUID().replaceAll("-", "").padEnd(64, "b").slice(0, 64), fixture.userId],
    )).rejects.toMatchObject({ code: "23505" });

    await pool.query("UPDATE workspace_invitations SET status = 'revoked', revoked_at = now() WHERE id = $1", [first.rows[0].id]);
    const replacement = await pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, 'member@example.test', 'editor', $2, $3, now() + interval '7 days') RETURNING id`,
      [fixture.workspaceId, randomUUID().replaceAll("-", "").padEnd(64, "c").slice(0, 64), fixture.userId],
    );
    expect(replacement.rowCount).toBe(1);
  });

  it("rejects owner-role invitations, malformed email addresses and invalid token digests", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    const tokenHash = randomUUID().replaceAll("-", "").padEnd(64, "d").slice(0, 64);
    await expect(pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, expires_at)
       VALUES ($1, 'member@example.test', 'owner', $2, now() + interval '7 days')`,
      [fixture.workspaceId, tokenHash],
    )).rejects.toMatchObject({ code: "23514" });
    await expect(pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, expires_at)
       VALUES ($1, 'not-an-email', 'member', $2, now() + interval '7 days')`,
      [fixture.workspaceId, randomUUID().replaceAll("-", "").padEnd(64, "e").slice(0, 64)],
    )).rejects.toMatchObject({ code: "23514" });
    await expect(pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, expires_at)
       VALUES ($1, 'member@example.test', 'member', 'not-a-digest', now() + interval '7 days')`,
      [fixture.workspaceId],
    )).rejects.toMatchObject({ code: "23514" });
  });

  it("requires accepted and revoked timestamps to match their lifecycle states", async () => {
    const fixture = await createFixture(); fixtures.push(fixture);
    const hashA = randomUUID().replaceAll("-", "").padEnd(64, "f").slice(0, 64);
    await expect(pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, status, expires_at)
       VALUES ($1, 'accepted@example.test', 'member', $2, 'accepted', now() + interval '7 days')`,
      [fixture.workspaceId, hashA],
    )).rejects.toMatchObject({ code: "23514" });
  });

  it("rejects inviter and accepter identities from another workspace", async () => {
    const first = await createFixture();
    const second = await createFixture();
    fixtures.push(first, second);
    const inviterHash = randomUUID().replaceAll("-", "").padEnd(64, "1").slice(0, 64);
    const accepterHash = randomUUID().replaceAll("-", "").padEnd(64, "2").slice(0, 64);

    await expect(pool.query(
      `INSERT INTO workspace_invitations (workspace_id, email, role, token_hash, invited_by, expires_at)
       VALUES ($1, 'invited@example.test', 'member', $2, $3, now() + interval '7 days')`,
      [first.workspaceId, inviterHash, second.userId],
    )).rejects.toMatchObject({ code: "23503" });

    await expect(pool.query(
      `INSERT INTO workspace_invitations
        (workspace_id, email, role, token_hash, status, accepted_by, expires_at, accepted_at)
       VALUES ($1, 'accepted@example.test', 'member', $2, 'accepted', $3, now() + interval '7 days', now())`,
      [first.workspaceId, accepterHash, second.userId],
    )).rejects.toMatchObject({ code: "23503" });
  });

});

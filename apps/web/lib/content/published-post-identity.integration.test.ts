import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql, type SQL } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
import { assertPublishedPostIdentity } from "./published-post-identity";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const fixtures: Array<{ userId: string; workspaceId: number }> = [];

async function createFixture() {
  const userId = `published_post_identity_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [
    userId, "Published post identity test", `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name,slug,owner_user_id) VALUES ($1,$2,$3) RETURNING id",
    ["Published post identity", `published-post-identity-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  fixtures.push({ userId, workspaceId });

  const account = await pool.query(
    `INSERT INTO social_accounts
      (workspace_id,platform,provider_account_id,handle,display_name,status,capabilities)
     VALUES ($1,'x',$2,$2,$2,'connected','{"read":true,"publish":true}'::jsonb)
     RETURNING id`,
    [workspaceId, randomUUID()],
  );
  const socialAccountId = Number(account.rows[0].id);
  const drafts = await pool.query(
    `INSERT INTO content_drafts (workspace_id,target_account_id,platform,body,status)
     VALUES ($1,$2,'x','Approved post body','publishing'),
            ($1,$2,'x','Different approved post body','publishing')
     RETURNING id`,
    [workspaceId, socialAccountId],
  );
  return {
    workspaceId,
    socialAccountId,
    firstDraftId: Number(drafts.rows[0].id),
    secondDraftId: Number(drafts.rows[1].id),
  };
}

integration("published post identity PostgreSQL integration", () => {
  const database = () => drizzle(pool, { schema });
  const execute = (query: SQL) => database().execute(query) as unknown as Promise<{ rows: unknown[] }>;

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

  it("accepts an existing provider post only when it belongs to the same draft", async () => {
    const fixture = await createFixture();
    const providerPostId = `post-${randomUUID()}`;
    await pool.query(
      `INSERT INTO published_posts
        (workspace_id,draft_id,social_account_id,provider_post_id,published_at)
       VALUES ($1,$2,$3,$4,now())`,
      [fixture.workspaceId, fixture.firstDraftId, fixture.socialAccountId, providerPostId],
    );

    await expect(assertPublishedPostIdentity(execute, {
      workspaceId: fixture.workspaceId,
      draftId: fixture.firstDraftId,
      socialAccountId: fixture.socialAccountId,
      providerPostId,
    })).resolves.toBeUndefined();

    await expect(assertPublishedPostIdentity(execute, {
      workspaceId: fixture.workspaceId,
      draftId: fixture.secondDraftId,
      socialAccountId: fixture.socialAccountId,
      providerPostId,
    })).rejects.toThrow("published_post_identity_conflict");
  });

  it("rejects a conflict that cannot be resolved to an existing provider post row", async () => {
    const fixture = await createFixture();
    await expect(assertPublishedPostIdentity(execute, {
      workspaceId: fixture.workspaceId,
      draftId: fixture.firstDraftId,
      socialAccountId: fixture.socialAccountId,
      providerPostId: `missing-${randomUUID()}`,
    })).rejects.toThrow("published_post_identity_conflict");
  });
});

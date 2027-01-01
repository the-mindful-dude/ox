import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { listLatestPublishingAttempts } from "@/lib/content/publishing-queue-read-model";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const fixtures: Array<{ userId: string; workspaceId: number }> = [];

async function createFixture() {
  const userId = `publishing_attempt_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [
    userId, "Publishing attempt ledger test", `${userId}@example.test`,
  ]);
  const workspaceResult = await pool.query(
    "INSERT INTO workspaces (name,slug,owner_user_id) VALUES ($1,$2,$3) RETURNING id",
    ["Publishing attempt ledger", `publishing-attempt-${randomUUID()}`, userId],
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
  const accountId = Number(account.rows[0].id);
  const draft = await pool.query(
    `INSERT INTO content_drafts
      (workspace_id,target_account_id,platform,body,status,revision,approved_revision,created_by)
     VALUES ($1,$2,'x','Approved publishing attempt test','scheduled',1,1,$3) RETURNING id`,
    [workspaceId, accountId, userId],
  );
  const draftId = Number(draft.rows[0].id);
  const approval = await pool.query(
    `INSERT INTO content_approvals (workspace_id,draft_id,revision,reviewer_id,decision)
     VALUES ($1,$2,1,$3,'approved') RETURNING id`,
    [workspaceId, draftId, userId],
  );
  const job = await pool.query(
    `INSERT INTO publishing_jobs (workspace_id,draft_id,approval_id,target_account_id,idempotency_key)
     VALUES ($1,$2,$3,$4,$5) RETURNING id`,
    [workspaceId, draftId, approval.rows[0].id, accountId, randomUUID()],
  );
  return { workspaceId, jobId: Number(job.rows[0].id) };
}

integration("publishing attempt ledger PostgreSQL integration", () => {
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

  it("preserves lifetime attempt history when an operator authorizes a fresh retry cycle", async () => {
    const fixture = await createFixture();
    const firstToken = randomUUID();
    await pool.query(
      `UPDATE publishing_jobs SET status='publishing',attempt_count=1,total_attempt_count=1,lease_token=$2
       WHERE id=$1 AND workspace_id=$3`,
      [fixture.jobId, firstToken, fixture.workspaceId],
    );
    await pool.query(
      `INSERT INTO publishing_job_attempts
        (workspace_id,publishing_job_id,attempt_number,lease_token,state,error_code,finished_at)
       VALUES ($1,$2,1,$3,'uncertain','publishing_lease_expired',now())`,
      [fixture.workspaceId, fixture.jobId, firstToken],
    );

    await pool.query(
      `UPDATE publishing_job_attempts SET state='reconciled_not_published'
       WHERE workspace_id=$1 AND publishing_job_id=$2 AND attempt_number=1 AND state='uncertain'`,
      [fixture.workspaceId, fixture.jobId],
    );
    await pool.query(
      `UPDATE publishing_jobs SET status='queued',attempt_count=0,lease_token=NULL
       WHERE id=$1 AND workspace_id=$2 AND status='publishing'`,
      [fixture.jobId, fixture.workspaceId],
    );

    const secondToken = randomUUID();
    const claimed = await pool.query(
      `UPDATE publishing_jobs SET status='publishing',attempt_count=attempt_count+1,
         total_attempt_count=total_attempt_count+1,lease_token=$2
       WHERE id=$1 AND workspace_id=$3 RETURNING total_attempt_count`,
      [fixture.jobId, secondToken, fixture.workspaceId],
    );
    await pool.query(
      `INSERT INTO publishing_job_attempts
        (workspace_id,publishing_job_id,attempt_number,lease_token,state)
       VALUES ($1,$2,$3,$4,'started')`,
      [fixture.workspaceId, fixture.jobId, claimed.rows[0].total_attempt_count, secondToken],
    );

    const history = await pool.query(
      `SELECT attempt_number,state FROM publishing_job_attempts
       WHERE workspace_id=$1 AND publishing_job_id=$2 ORDER BY attempt_number`,
      [fixture.workspaceId, fixture.jobId],
    );
    const job = await pool.query(
      `SELECT attempt_count,total_attempt_count FROM publishing_jobs
       WHERE id=$1 AND workspace_id=$2`,
      [fixture.jobId, fixture.workspaceId],
    );
    expect(history.rows).toEqual([
      { attempt_number: 1, state: "reconciled_not_published" },
      { attempt_number: 2, state: "started" },
    ]);
    expect(job.rows[0]).toMatchObject({ attempt_count: 1, total_attempt_count: 2 });
  });

  it("projects only the newest attempt for each requested job within the requested workspace", async () => {
    const first = await createFixture();
    const otherWorkspace = await createFixture();
    const firstToken = randomUUID();
    const latestToken = randomUUID();
    const foreignToken = randomUUID();

    await pool.query(
      `INSERT INTO publishing_job_attempts
        (workspace_id,publishing_job_id,attempt_number,lease_token,state,error_code)
       VALUES ($1,$2,1,$3,'failed','provider_timeout'),
              ($1,$2,2,$4,'uncertain','publishing_lease_expired'),
              ($5,$6,1,$7,'succeeded',NULL)`,
      [first.workspaceId, first.jobId, firstToken, latestToken,
       otherWorkspace.workspaceId, otherWorkspace.jobId, foreignToken],
    );

    const db = drizzle(pool, { schema });
    const attempts = await listLatestPublishingAttempts(
      db,
      first.workspaceId,
      [first.jobId, otherWorkspace.jobId],
    );

    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      publishingJobId: first.jobId,
      attemptNumber: 2,
      state: "uncertain",
      errorCode: "publishing_lease_expired",
    });
    expect(attempts[0]).not.toHaveProperty("leaseToken");
  });

  it("rejects attempt rows that claim another workspace's publishing job", async () => {
    const fixture = await createFixture();
    await expect(pool.query(
      `INSERT INTO publishing_job_attempts
        (workspace_id,publishing_job_id,attempt_number,lease_token,state)
       VALUES ($1,$2,1,$3,'started')`,
      [fixture.workspaceId + 999999, fixture.jobId, randomUUID()],
    )).rejects.toThrow();
  });
});

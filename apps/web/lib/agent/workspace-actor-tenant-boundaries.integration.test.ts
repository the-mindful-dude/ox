import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);

integration("workspace actor attribution tenant boundaries", () => {
  let pool: Pool;
  let workspaceA: number;
  let workspaceB: number;
  let userA: string;
  let userB: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    const suffix = randomUUID().replaceAll("-", "");
    userA = `actor_tenant_a_${suffix}`;
    userB = `actor_tenant_b_${suffix}`;
    await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3),($4,$5,$6)', [
      userA, "Actor A", `${userA}@example.test`, userB, "Actor B", `${userB}@example.test`,
    ]);
    const a = await pool.query(
      "INSERT INTO workspaces (name,slug,owner_user_id) VALUES ('Actor A','actor-a-'||$1,$2) RETURNING id",
      [suffix, userA],
    );
    const b = await pool.query(
      "INSERT INTO workspaces (name,slug,owner_user_id) VALUES ('Actor B','actor-b-'||$1,$2) RETURNING id",
      [suffix, userB],
    );
    workspaceA = Number(a.rows[0].id);
    workspaceB = Number(b.rows[0].id);
    await pool.query(
      "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'owner'),($3,$4,'owner')",
      [workspaceA,userA,workspaceB,userB],
    );
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query("DELETE FROM workspaces WHERE id = ANY($1::bigint[])", [[workspaceA,workspaceB].filter(Boolean)]);
    await pool.query('DELETE FROM "user" WHERE id = ANY($1::text[])', [[userA,userB].filter(Boolean)]);
    await pool.end();
  });

  it.each([
    ["research_sources", "provider,source_type,label", "'manual','custom','Tenant test'"],
    ["content_drafts", "platform,body", "'x','Tenant test draft'"],
    ["workspace_agent_conversations", "title", "'Tenant test conversation'"],
    ["workspace_automations", "name,trigger_type", "'Tenant test automation','manual'"],
  ])("rejects cross-workspace actor attribution for %s", async (table, columns, values) => {
    await expect(pool.query(
      `INSERT INTO ${table} (workspace_id,created_by,${columns}) VALUES ($1,$2,${values})`,
      [workspaceA,userB],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace activity-event actors", async () => {
    await expect(pool.query(
      "INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary) VALUES ($1,$2,'test','workspace','tenant-test','Tenant test event')",
      [workspaceA,userB],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("scopes notification recipients and referenced activity events to the same workspace", async () => {
    const eventA = await pool.query(
      "INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary) VALUES ($1,$2,'test','workspace','notification-a','Workspace A event') RETURNING id",
      [workspaceA,userA],
    );
    const eventB = await pool.query(
      "INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary) VALUES ($1,$2,'test','workspace','notification-b','Workspace B event') RETURNING id",
      [workspaceB,userB],
    );

    await expect(pool.query(
      "INSERT INTO workspace_notifications (workspace_id,user_id,activity_event_id) VALUES ($1,$2,$3)",
      [workspaceA,userB,eventA.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });

    await expect(pool.query(
      "INSERT INTO workspace_notifications (workspace_id,user_id,activity_event_id) VALUES ($1,$2,$3)",
      [workspaceA,userA,eventB.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("preserves notification preferences when a member leaves and rejoins", async () => {
    await pool.query(
      "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'member')",
      [workspaceA,userB],
    );
    await pool.query(
      "INSERT INTO workspace_notification_preferences (workspace_id,user_id,content,publishing) VALUES ($1,$2,false,false)",
      [workspaceA,userB],
    );

    await pool.query("DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", [workspaceA,userB]);
    const afterRemoval = await pool.query(
      "SELECT content,publishing FROM workspace_notification_preferences WHERE workspace_id=$1 AND user_id=$2",
      [workspaceA,userB],
    );
    expect(afterRemoval.rows).toEqual([{ content: false, publishing: false }]);

    await pool.query(
      "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'member')",
      [workspaceA,userB],
    );
    const afterRejoin = await pool.query(
      "SELECT content,publishing FROM workspace_notification_preferences WHERE workspace_id=$1 AND user_id=$2",
      [workspaceA,userB],
    );
    expect(afterRejoin.rows).toEqual([{ content: false, publishing: false }]);

    // Restore the fixture to a nonmember state for the following tenant-boundary tests.
    await pool.query("DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", [workspaceA,userB]);
  });

  it("serializes preference writes against concurrent workspace-member removal", async () => {
    await pool.query(
      "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING",
      [workspaceA,userB],
    );

    const preferenceWriter = await pool.connect();
    const memberRemover = await pool.connect();
    let transactionOpen = false;
    let deletion: ReturnType<typeof memberRemover.query> | undefined;

    try {
      await preferenceWriter.query("BEGIN");
      transactionOpen = true;
      const locked = await preferenceWriter.query(
        "SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2 FOR KEY SHARE",
        [workspaceA,userB],
      );
      expect(locked.rowCount).toBe(1);

      const removerPid = Number((await memberRemover.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
      deletion = memberRemover.query(
        "DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
        [workspaceA,userB],
      );

      let waitingOnMembershipLock = false;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const activity = await pool.query(
          "SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1",
          [removerPid],
        );
        if (activity.rows[0]?.wait_event_type === "Lock") {
          waitingOnMembershipLock = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(waitingOnMembershipLock).toBe(true);

      await preferenceWriter.query(
        "INSERT INTO workspace_notification_preferences (workspace_id,user_id,content) VALUES ($1,$2,false) ON CONFLICT (workspace_id,user_id) DO UPDATE SET content=false",
        [workspaceA,userB],
      );
      await preferenceWriter.query("COMMIT");
      transactionOpen = false;
      await deletion;

      const state = await pool.query(
        "SELECT EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2) AS is_member, content FROM workspace_notification_preferences WHERE workspace_id=$1 AND user_id=$2",
        [workspaceA,userB],
      );
      expect(state.rows).toEqual([{ is_member: false, content: false }]);
    } finally {
      if (transactionOpen) await preferenceWriter.query("ROLLBACK");
      if (deletion) await deletion.catch(() => undefined);
      preferenceWriter.release();
      memberRemover.release();
    }
  });

  it("preserves the activity actor display name after workspace membership removal", async () => {
    await pool.query(
      "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING",
      [workspaceA,userB],
    );
    const event = await pool.query(
      "INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary) VALUES ($1,$2,'test.actor_snapshot','workspace','actor-snapshot','Actor snapshot test') RETURNING actor_name_snapshot",
      [workspaceA,userB],
    );
    expect(event.rows[0].actor_name_snapshot).toBe("Actor B");

    await pool.query("DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", [workspaceA,userB]);
    const retained = await pool.query(
      "SELECT actor_user_id,actor_name_snapshot FROM activity_events WHERE workspace_id=$1 AND entity_id='actor-snapshot'",
      [workspaceA],
    );
    expect(retained.rows).toEqual([{ actor_user_id: null, actor_name_snapshot: "Actor B" }]);
  });

  it("rejects cross-workspace editor attribution on singleton agent settings", async () => {
    await expect(pool.query(
      "INSERT INTO workspace_agent_budgets (workspace_id,updated_by) VALUES ($1,$2)",
      [workspaceA,userB],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO workspace_agent_preferences (workspace_id,updated_by) VALUES ($1,$2)",
      [workspaceA,userB],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace attribution on content revision history", async () => {
    const draft = await pool.query(
      "INSERT INTO content_drafts (workspace_id,platform,body,created_by) VALUES ($1,'x','Parent draft',$2) RETURNING id",
      [workspaceA,userA],
    );
    await expect(pool.query(
      "INSERT INTO content_revisions (workspace_id,draft_id,revision,platform,body,created_by) VALUES ($1,$2,1,'x','Cross-tenant revision',$3)",
      [workspaceA,draft.rows[0].id,userB],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("preserves immutable revision content when its author leaves the workspace", async () => {
    await pool.query(
      "INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'editor')",
      [workspaceA,userB],
    );
    const draft = await pool.query(
      "INSERT INTO content_drafts (workspace_id,platform,body,created_by) VALUES ($1,'x','Current draft',$2) RETURNING id",
      [workspaceA,userA],
    );
    const revision = await pool.query(
      "INSERT INTO content_revisions (workspace_id,draft_id,revision,platform,body,created_by) VALUES ($1,$2,1,'x','Immutable historical body',$3) RETURNING id",
      [workspaceA,draft.rows[0].id,userB],
    );

    await pool.query(
      "DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
      [workspaceA,userB],
    );

    const retained = await pool.query(
      "SELECT created_by,body FROM content_revisions WHERE id=$1",
      [revision.rows[0].id],
    );
    expect(retained.rowCount).toBe(1);
    expect(retained.rows[0]).toEqual({ created_by: null, body: "Immutable historical body" });
    await expect(pool.query(
      "UPDATE content_revisions SET body='Tampered historical body' WHERE id=$1",
      [revision.rows[0].id],
    )).rejects.toMatchObject({ code: "55000" });
  });

  it("rejects cross-workspace research item sources and mismatched run sources", async () => {
    const sourceA = await pool.query(
      "INSERT INTO research_sources (workspace_id,provider,source_type,label) VALUES ($1,'manual','custom','Source A') RETURNING id",
      [workspaceA],
    );
    const sourceB = await pool.query(
      "INSERT INTO research_sources (workspace_id,provider,source_type,label) VALUES ($1,'manual','custom','Source B') RETURNING id",
      [workspaceB],
    );
    const sourceB2 = await pool.query(
      "INSERT INTO research_sources (workspace_id,provider,source_type,label) VALUES ($1,'manual','custom','Second source B') RETURNING id",
      [workspaceB],
    );
    const runB = await pool.query(
      "INSERT INTO research_runs (workspace_id,source_id,status) VALUES ($1,$2,'queued') RETURNING id",
      [workspaceB,sourceB.rows[0].id],
    );
    await expect(pool.query(
      "INSERT INTO research_items (workspace_id,source_id,external_id,title,url) VALUES ($1,$2,'cross-source','Cross tenant','https://example.test/a')",
      [workspaceA,sourceB.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO research_items (workspace_id,source_id,run_id,external_id,title,url) VALUES ($1,$2,$3,'wrong-run-source','Wrong source','https://example.test/b')",
      [workspaceB,sourceB2.rows[0].id,runB.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace agent conversation messages and run checkpoints", async () => {
    const conversation = await pool.query(
      "INSERT INTO workspace_agent_conversations (workspace_id,title) VALUES ($1,'Workspace B conversation') RETURNING id",
      [workspaceB],
    );
    const run = await pool.query(
      "INSERT INTO workspace_agent_runs (workspace_id,conversation_id,idempotency_key) VALUES ($1,$2,$3) RETURNING id",
      [workspaceB,conversation.rows[0].id,randomUUID()],
    );
    await expect(pool.query(
      "INSERT INTO workspace_agent_messages (workspace_id,conversation_id,role,content) VALUES ($1,$2,'user','Wrong workspace')",
      [workspaceA,conversation.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO workspace_agent_checkpoints (workspace_id,run_id,checkpoint_key,checkpoint_type,request_hash) VALUES ($1,$2,'checkpoint-a','tool_result',repeat('a',64))",
      [workspaceA,run.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace automation signal definitions", async () => {
    const automation = await pool.query(
      "INSERT INTO workspace_automations (workspace_id,name,trigger_type) VALUES ($1,'Workspace B automation','manual') RETURNING id",
      [workspaceB],
    );
    await expect(pool.query(
      "INSERT INTO workspace_automation_signals (workspace_id,automation_id,trigger_id,trigger_type,event_type,source_id,occurred_at,deduplication_key) VALUES ($1,$2,'trigger-a','manual','test.event','test-source',now(),'dedupe-a')",
      [workspaceA,automation.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("retains the queued default state for durable research runs", async () => {
    const source = await pool.query(
      "INSERT INTO research_sources (workspace_id,provider,source_type,label) VALUES ($1,'manual','custom','Queued lifecycle source') RETURNING id",
      [workspaceA],
    );
    const run = await pool.query(
      "INSERT INTO research_runs (workspace_id,source_id) VALUES ($1,$2) RETURNING status",
      [workspaceA,source.rows[0].id],
    );
    expect(run.rows[0].status).toBe("queued");
  });

  it("rejects cross-workspace research run source links", async () => {
    const source = await pool.query(
      "INSERT INTO research_sources (workspace_id,provider,source_type,label) VALUES ($1,'manual','custom','Source B') RETURNING id",
      [workspaceB],
    );
    await expect(pool.query(
      "INSERT INTO research_runs (workspace_id,source_id,status) VALUES ($1,$2,'queued')",
      [workspaceA,source.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace optional content-draft associations", async () => {
    const profile = await pool.query(
      "INSERT INTO brand_profiles (workspace_id,name) VALUES ($1,'Workspace B profile') RETURNING id",
      [workspaceB],
    );
    const account = await pool.query(
      "INSERT INTO social_accounts (workspace_id,platform,provider_account_id,handle) VALUES ($1,'x',$2,'tenant-b') RETURNING id",
      [workspaceB,randomUUID()],
    );
    const source = await pool.query(
      "INSERT INTO research_sources (workspace_id,provider,source_type,label) VALUES ($1,'manual','custom','Workspace B source') RETURNING id",
      [workspaceB],
    );
    const run = await pool.query(
      "INSERT INTO research_runs (workspace_id,source_id,status) VALUES ($1,$2,'queued') RETURNING id",
      [workspaceB,source.rows[0].id],
    );

    await expect(pool.query(
      "INSERT INTO content_drafts (workspace_id,brand_profile_id,platform,body) VALUES ($1,$2,'x','Wrong profile tenant')",
      [workspaceA,profile.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO content_drafts (workspace_id,target_account_id,platform,body) VALUES ($1,$2,'x','Wrong account tenant')",
      [workspaceA,account.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO content_drafts (workspace_id,research_run_id,platform,body) VALUES ($1,$2,'x','Wrong research tenant')",
      [workspaceA,run.rows[0].id],
    )).rejects.toMatchObject({ code: expect.stringMatching(/^23/) });
  });

  it("rejects cross-workspace content revision and approval parent links", async () => {
    const draft = await pool.query(
      "INSERT INTO content_drafts (workspace_id,platform,body) VALUES ($1,'x','Workspace B draft') RETURNING id",
      [workspaceB],
    );
    await expect(pool.query(
      "INSERT INTO content_revisions (workspace_id,draft_id,revision,platform,body) VALUES ($1,$2,1,'x','Wrong workspace')",
      [workspaceA,draft.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
    await expect(pool.query(
      "INSERT INTO content_approvals (workspace_id,draft_id,revision,reviewer_id,decision) VALUES ($1,$2,1,$3,'approved')",
      [workspaceA,draft.rows[0].id,userA],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace agent-run conversation links", async () => {
    const conversation = await pool.query(
      "INSERT INTO workspace_agent_conversations (workspace_id,title,created_by) VALUES ($1,'Workspace B conversation',$2) RETURNING id",
      [workspaceB,userB],
    );
    await expect(pool.query(
      "INSERT INTO workspace_agent_runs (workspace_id,conversation_id,idempotency_key) VALUES ($1,$2,$3)",
      [workspaceA,conversation.rows[0].id,randomUUID()],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace automation version definitions", async () => {
    const automation = await pool.query(
      "INSERT INTO workspace_automations (workspace_id,name,trigger_type,created_by) VALUES ($1,'Workspace B automation','manual',$2) RETURNING id",
      [workspaceB,userB],
    );
    await expect(pool.query(
      "INSERT INTO workspace_automation_versions (workspace_id,automation_id,version,snapshot) VALUES ($1,$2,1,'{}'::jsonb)",
      [workspaceA,automation.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace automation-run requester attribution", async () => {
    const conversation = await pool.query(
      "INSERT INTO workspace_agent_conversations (workspace_id,title,created_by) VALUES ($1,'Tenant requester conversation',$2) RETURNING id",
      [workspaceA,userA],
    );
    const agentRun = await pool.query(
      "INSERT INTO workspace_agent_runs (workspace_id,conversation_id,requested_by,idempotency_key) VALUES ($1,$2,$3,$4) RETURNING id",
      [workspaceA,conversation.rows[0].id,userA,randomUUID()],
    );
    const automation = await pool.query(
      "INSERT INTO workspace_automations (workspace_id,name,trigger_type,created_by) VALUES ($1,'Tenant requester automation','manual',$2) RETURNING id",
      [workspaceA,userA],
    );
    await expect(pool.query(
      "INSERT INTO workspace_automation_runs (workspace_id,automation_id,agent_run_id,version,idempotency_key,snapshot,requested_by) VALUES ($1,$2,$3,1,$4,'{}'::jsonb,$5)",
      [workspaceA,automation.rows[0].id,agentRun.rows[0].id,randomUUID(),userB],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("preserves requester identity snapshots for agent and automation runs after membership removal", async () => {
    const source = await pool.query(
      "INSERT INTO research_sources (workspace_id,provider,source_type,label,created_by) VALUES ($1,'manual','custom','Retained source',$2) RETURNING id",
      [workspaceA,userA],
    );
    const conversation = await pool.query(
      "INSERT INTO workspace_agent_conversations (workspace_id,title,created_by) VALUES ($1,'Requester snapshot conversation',$2) RETURNING id",
      [workspaceA,userA],
    );
    const agentRun = await pool.query(
      "INSERT INTO workspace_agent_runs (workspace_id,conversation_id,requested_by,idempotency_key) VALUES ($1,$2,$3,$4) RETURNING id,requested_by_user_id_snapshot,requested_by_name_snapshot",
      [workspaceA,conversation.rows[0].id,userA,randomUUID()],
    );
    expect(agentRun.rows[0]).toMatchObject({
      requested_by_user_id_snapshot: userA,
      requested_by_name_snapshot: "Actor A",
    });

    const automation = await pool.query(
      "INSERT INTO workspace_automations (workspace_id,name,trigger_type,created_by) VALUES ($1,'Requester snapshot automation','manual',$2) RETURNING id",
      [workspaceA,userA],
    );
    const automationRun = await pool.query(
      "INSERT INTO workspace_automation_runs (workspace_id,automation_id,agent_run_id,version,idempotency_key,snapshot,requested_by) VALUES ($1,$2,$3,1,$4,'{}'::jsonb,$5) RETURNING id,requested_by_user_id_snapshot,requested_by_name_snapshot",
      [workspaceA,automation.rows[0].id,agentRun.rows[0].id,randomUUID(),userA],
    );
    expect(automationRun.rows[0]).toMatchObject({
      requested_by_user_id_snapshot: userA,
      requested_by_name_snapshot: "Actor A",
    });

    await pool.query("DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", [workspaceA,userA]);

    const retainedAgentRun = await pool.query(
      "SELECT requested_by,requested_by_user_id_snapshot,requested_by_name_snapshot FROM workspace_agent_runs WHERE id=$1",
      [agentRun.rows[0].id],
    );
    expect(retainedAgentRun.rows).toEqual([{
      requested_by: null,
      requested_by_user_id_snapshot: userA,
      requested_by_name_snapshot: "Actor A",
    }]);

    const retainedAutomationRun = await pool.query(
      "SELECT requested_by,requested_by_user_id_snapshot,requested_by_name_snapshot FROM workspace_automation_runs WHERE id=$1",
      [automationRun.rows[0].id],
    );
    expect(retainedAutomationRun.rows).toEqual([{
      requested_by: null,
      requested_by_user_id_snapshot: userA,
      requested_by_name_snapshot: "Actor A",
    }]);

    const retainedSource = await pool.query("SELECT created_by FROM research_sources WHERE id=$1", [source.rows[0].id]);
    expect(retainedSource.rowCount).toBe(1);
    expect(retainedSource.rows[0].created_by).toBeNull();
  });
});

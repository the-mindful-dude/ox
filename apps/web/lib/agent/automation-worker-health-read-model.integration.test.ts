import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

vi.mock("server-only", () => ({}));

import { getAutomationWorkerHealthSnapshot } from "./automation-worker-health-read-model";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
let fixture: { userId: string; workspaceId: number; automationId: string } | null = null;

async function createFixture() {
  const userId = `worker_health_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, "Worker Health Integration", `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Worker Health Integration", `worker-health-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, status, trigger_type, trigger_config, autonomy, current_version)
     VALUES ($1, $2, 'Suppression diagnostic monitor', 'active', 'monitor_condition',
       '{"monitorType":"http_endpoint","intervalMinutes":5}'::jsonb, 'observe', 1)
     RETURNING id`,
    [workspaceId, userId],
  );
  return { userId, workspaceId, automationId: String(automation.rows[0].id) };
}

integration("automation worker health read model PostgreSQL integration", () => {
  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
  });

  afterEach(async () => {
    if (fixture) {
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
      fixture = null;
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("alerts on never-checked monitors only after their activation grace period", async () => {
    fixture = await createFixture();
    let snapshot = await getAutomationWorkerHealthSnapshot(fixture.workspaceId);
    expect(snapshot.monitoring).toMatchObject({
      activeMonitors: 1, neverChecked: 1, staleMonitors: 0,
      oldestStaleAgeSeconds: 0, staleMonitorDetails: [],
    });

    // Definition edits update updated_at, but must not restart activation grace.
    await pool.query(
      `UPDATE workspace_automations
       SET updated_at = now(), activated_at = now() - interval '4 days'
       WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    snapshot = await getAutomationWorkerHealthSnapshot(fixture.workspaceId);
    expect(snapshot.monitoring).toMatchObject({
      activeMonitors: 1, neverChecked: 1, staleMonitors: 1,
    });
    expect(snapshot.monitoring.oldestStaleAgeSeconds).toBeGreaterThan(259200);
    expect(snapshot.monitoring.staleMonitorDetails).toEqual([
      expect.objectContaining({
        id: fixture.automationId, monitorType: "http_endpoint",
        lastCheckedAt: null, ageSeconds: expect.any(Number),
        staleAfterSeconds: expect.any(Number),
      }),
    ]);
  });

  it("reports dispatch claim-attempt integrity mismatches and abandoned lease history", async () => {
    fixture = await createFixture();
    const signal = await pool.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
         occurred_at, deduplication_key, status)
       VALUES ($1, $2, 'worker-health-integrity', 'manual', 'worker.health.test',
         'worker-health-test', now(), $3, 'matched')
       RETURNING id`,
      [fixture.workspaceId, fixture.automationId, randomUUID()],
    );
    const signalId = signal.rows[0].id as string;
    const claimedToken = randomUUID();
    const orphanedToken = randomUUID();
    const dispatches = await pool.query(
      `INSERT INTO workspace_automation_dispatches
        (workspace_id, signal_id, automation_id, automation_version, idempotency_key,
         definition_snapshot, status, claimed_at, claim_token, attempt_count)
       VALUES
        ($1, $2, $3, 1, $4, '{"steps":[]}'::jsonb, 'claimed', now() - interval '7 minutes', $5, 1),
        ($1, $2, $3, 1, $6, '{"steps":[]}'::jsonb, 'queued', NULL, NULL, 1)
       RETURNING id`,
      [fixture.workspaceId, signalId, fixture.automationId, `claimed:${randomUUID()}`, claimedToken, `queued:${randomUUID()}`],
    );
    const claimedDispatchId = Number(dispatches.rows[0].id);
    const queuedDispatchId = Number(dispatches.rows[1].id);
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, completed_at, duration_ms, error_code)
       VALUES
        ($1, $2, 1, 1, $3, 'abandoned', now() - interval '2 hours', now() - interval '110 minutes', 10000, 'dispatch_claim_lease_expired'),
        ($1, $4, 1, 1, $5, 'started', now() - interval '1 minute', NULL, NULL, NULL)`,
      [fixture.workspaceId, claimedDispatchId, randomUUID(), queuedDispatchId, orphanedToken],
    );

    const snapshot = await getAutomationWorkerHealthSnapshot(fixture.workspaceId);
    expect(snapshot.queues.dispatch).toMatchObject({
      claimed: 1,
      stale_claims: 1,
      claimed_without_started_attempt: 1,
      started_attempts_without_active_claim: 1,
      abandoned_last_hour: 0,
      abandoned_last_24_hours: 1,
    });
    expect(snapshot.queues.dispatch.oldest_abandoned_age_seconds).toBeGreaterThan(0);
  });

  it("includes ordinary agent Workflows and classifies unresolved provider observations", async () => {
    fixture = await createFixture();
    const conversation = await pool.query(
      `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
       VALUES ($1, $2, 'Ordinary Workflow health fixture') RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    const observations = [
      { result: "not_found", workflow: "wrun-health-not-found" },
      { result: "expired", workflow: "wrun-health-expired" },
      { result: "completed_without_agent_result", workflow: "wrun-health-no-result" },
    ];
    const runIds: number[] = [];
    for (const [index, observation] of observations.entries()) {
      const run = await pool.query(
        `INSERT INTO workspace_agent_runs
          (workspace_id, conversation_id, requested_by, idempotency_key, status,
           workflow_run_id, workflow_status_checked_at, workflow_status_check_result,
           input_snapshot, started_at, updated_at)
         VALUES ($1, $2, $3, $4, 'running', $5,
           now() - interval '10 minutes', $6, '{}'::jsonb,
           now() - interval '20 minutes', now() - interval '15 minutes')
         RETURNING id`,
        [fixture.workspaceId, conversation.rows[0].id, fixture.userId,
          `ordinary-workflow-health:${index}:${randomUUID()}`, observation.workflow, observation.result],
      );
      runIds.push(Number(run.rows[0].id));
    }

    const snapshot = await getAutomationWorkerHealthSnapshot(fixture.workspaceId);
    expect(snapshot.queues.workflowReconciliation).toMatchObject({
      active_runs: 3,
      provider_not_found_last_hour: 1,
      provider_expired_last_hour: 1,
      completed_without_agent_result_last_hour: 1,
      provider_unresolved_last_hour: 3,
    });
    expect(snapshot.queues.workflowReconciliation.oldest_inspection_age_seconds).toBeGreaterThanOrEqual(600);
    const persisted = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_agent_runs WHERE workspace_id = $1 AND id = ANY($2::bigint[]) AND status = 'running'",
      [fixture.workspaceId, runIds],
    );
    expect(persisted.rows[0].count).toBe(3);
  });

  it("reports active notification suppressions with reason, severity, scope and expiry", async () => {
    fixture = await createFixture();
    const scopedWindowId = randomUUID();
    const globalWindowId = randomUUID();
    const suppressionId = randomUUID();
    const scheduleId = randomUUID();

    await pool.query(
      `INSERT INTO workspace_monitor_maintenance_windows
        (id, workspace_id, automation_id, name, reason, starts_at, ends_at, suppress_notifications, enabled, created_by)
       VALUES
        ($1, $2, $3, 'Deployment window', 'Planned database migration', now() - interval '5 minutes', now() + interval '45 minutes', true, true, $4),
        ($5, $2, NULL, 'Workspace quiet period', 'Incident review meeting', now() - interval '2 minutes', now() + interval '20 minutes', true, true, $4)`,
      [scopedWindowId, fixture.workspaceId, fixture.automationId, fixture.userId, globalWindowId],
    );
    const escalationOnlyWindowId = randomUUID();
    await pool.query(
      `INSERT INTO workspace_monitor_maintenance_windows
        (id, workspace_id, automation_id, name, reason, starts_at, ends_at,
         suppress_notifications, suppress_escalations, enabled, created_by)
       VALUES ($1, $2, $3, 'Escalation pause', 'On-call handover in progress',
         now() - interval '1 minute', now() + interval '15 minutes', false, true, true, $4)`,
      [escalationOnlyWindowId, fixture.workspaceId, fixture.automationId, fixture.userId],
    );

    await pool.query(
      `INSERT INTO workspace_monitor_alert_suppressions
        (id, workspace_id, automation_id, severity, reason, starts_at, ends_at, enabled, created_by)
       VALUES ($1, $2, $3, 'warning', 'Known transient warning during rollout',
         now() - interval '1 minute', now() + interval '10 minutes', true, $4)`,
      [suppressionId, fixture.workspaceId, fixture.automationId, fixture.userId],
    );
    await pool.query(
      `INSERT INTO workspace_monitor_maintenance_windows
        (workspace_id, automation_id, name, reason, starts_at, ends_at, suppress_notifications, enabled, created_by)
       VALUES ($1, $2, 'Expired window', 'Should not be counted', now() - interval '2 hours',
         now() - interval '1 hour', true, true, $3)`,
      [fixture.workspaceId, fixture.automationId, fixture.userId],
    );

    await pool.query(
      `INSERT INTO workspace_monitor_maintenance_schedules
        (id, workspace_id, automation_id, name, reason, timezone, recurrence, days_of_week, local_start_time,
         duration_minutes, starts_on, suppress_notifications, enabled, created_by)
       VALUES ($1, $2, $3, 'Recurring maintenance', 'Weekly certificate rotation',
         'UTC', 'weekly', ARRAY[1]::integer[], '23:00', 30, CURRENT_DATE, true, true, $4)`,
      [scheduleId, fixture.workspaceId, fixture.automationId, fixture.userId],
    );
    await pool.query(
      `INSERT INTO workspace_monitor_maintenance_occurrences
        (workspace_id, schedule_id, occurrence_key, starts_at, ends_at)
       VALUES ($1, $2, $3, now() - interval '3 minutes', now() + interval '27 minutes')`,
      [fixture.workspaceId, scheduleId, `occurrence:${randomUUID()}`],
    );

    const snapshot = await getAutomationWorkerHealthSnapshot(fixture.workspaceId);
    expect(snapshot.monitoring.notificationSuppressions).toMatchObject({
      activeCount: 5,
      workspaceWideCount: 1,
      automationScopedCount: 4,
      notificationSuppressionCount: 4,
      escalationSuppressionCount: 5,
    });
    expect(snapshot.monitoring.notificationSuppressions.details).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: scopedWindowId, source: "maintenance_window",
        name: "Deployment window", reason: "Planned database migration",
        automationId: fixture.automationId,
      }),
      expect.objectContaining({
        id: globalWindowId, source: "maintenance_window",
        name: "Workspace quiet period", reason: "Incident review meeting",
        automationId: null,
      }),
      expect.objectContaining({
        id: suppressionId, source: "alert_suppression",
        reason: "Known transient warning during rollout", severity: "warning",
      }),
      expect.objectContaining({
        id: scheduleId, source: "maintenance_schedule",
        name: "Recurring maintenance", reason: "Weekly certificate rotation",
        suppressNotifications: true, suppressEscalations: true,
      }),
      expect.objectContaining({
        id: escalationOnlyWindowId, source: "maintenance_window",
        name: "Escalation pause", reason: "On-call handover in progress",
        suppressNotifications: false, suppressEscalations: true,
      }),
    ]));
  });
});

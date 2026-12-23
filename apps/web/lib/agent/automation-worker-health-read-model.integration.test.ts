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

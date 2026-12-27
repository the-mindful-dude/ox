import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  reconcileAutomationWorkerAlerts,
  releaseAutomationWorkerAlertSweepPage,
  renewAutomationWorkerAlertSweepLease,
} from "./automation-worker-alerts";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
let fixture: { userId: string; workspaceId: number; destinationId: string } | null = null;
const workerRunIds: string[] = [];

async function createFixture() {
  const userId = `worker_alert_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, "Worker Alert Integration", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Worker Alert Integration", `worker-alert-it-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const destinationId = randomUUID();
  await pool.query(
    `INSERT INTO workspace_notification_destinations
      (id, workspace_id, name, provider, endpoint_url, encrypted_secret, key_version, event_types, created_by)
     VALUES ($1, $2, 'Worker alert test', 'webhook', 'https://example.test/hook', $3, 'integration-test',
       ARRAY['automation.worker.alert.opened','automation.worker.alert.recovered']::text[], $4)`,
    [destinationId, workspaceId, Buffer.from("not-used-by-this-test"), userId],
  );
  return { userId, workspaceId, destinationId };
}

async function insertWorkerRun(status: "failed" | "succeeded") {
  const result = await pool.query(
    `INSERT INTO automation_worker_runs
      (invoked_by, status, started_at, completed_at, duration_ms, failed_stages)
     VALUES ('external_scheduler', $1, now(), now(), 1, $2::jsonb)
     RETURNING id`,
    [status, JSON.stringify(status === "failed" ? ["integration_failure"] : [])],
  );
  const id = String(result.rows[0].id);
  workerRunIds.push(id);
  return id;
}

async function runSweepForFixture() {
  if (!fixture) throw new Error("worker_alert_fixture_missing");
  await pool.query(
    "UPDATE automation_worker_alert_sweep_state SET last_workspace_id = $1 WHERE id = 1",
    [fixture.workspaceId - 1],
  );
  return reconcileAutomationWorkerAlerts();
}

integration("automation worker alerts PostgreSQL integration", () => {
  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    fixture = await createFixture();
  });

  afterEach(async () => {
    if (fixture) {
      await pool.query("DELETE FROM workspace_automations WHERE workspace_id = $1 AND name IN ('Stale DNS monitor', 'Dispatch integrity fixture', 'Workflow reconciliation fixture', 'Dispatch workflow link alert fixture', 'Workflow provider unresolved alert fixture')", [fixture.workspaceId]);
      await pool.query("DELETE FROM workspace_automation_signals WHERE workspace_id = $1 AND trigger_id IN ('dispatch-integrity-test', 'workflow-link-alert-test')", [fixture.workspaceId]);
      await pool.query("DELETE FROM workspace_agent_conversations WHERE workspace_id = $1 AND title IN ('Dispatch workflow link alert fixture', 'Workflow provider unresolved alert fixture')", [fixture.workspaceId]);
      await pool.query("DELETE FROM workspace_notification_deliveries WHERE workspace_id = $1", [fixture.workspaceId]);
      await pool.query("DELETE FROM automation_worker_alerts WHERE workspace_id = $1", [fixture.workspaceId]);
    }
    await pool.query(
      "UPDATE automation_worker_alert_sweep_state SET lease_token = NULL, lease_expires_at = NULL WHERE id = 1",
    );
    if (workerRunIds.length) {
      await pool.query("DELETE FROM automation_worker_runs WHERE id = ANY($1::uuid[])", [workerRunIds.splice(0)]);
    }
  });

  afterAll(async () => {
    await pool.query(
      "UPDATE automation_worker_alert_sweep_state SET lease_token = NULL, lease_expires_at = NULL WHERE id = 1",
    );
    if (fixture) {
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
    }
    await pool.end();
  });

  it("opens and recovers a critical alert for conflicting dispatch and agent Workflow IDs", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const automation = await pool.query(
      `INSERT INTO workspace_automations
        (workspace_id, created_by, name, status, trigger_type)
       VALUES ($1, $2, 'Dispatch workflow link alert fixture', 'active', 'manual')
       RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    const automationId = automation.rows[0].id as string;
    const signal = await pool.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
         occurred_at, deduplication_key, status)
       VALUES ($1, $2, 'workflow-link-alert-test', 'manual', 'automation.manual.triggered',
         'test', now(), $3, 'matched') RETURNING id`,
      [fixture.workspaceId, automationId, `workflow-link:${randomUUID()}`],
    );
    const conversation = await pool.query(
      `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
       VALUES ($1, $2, 'Dispatch workflow link alert fixture') RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    const agentWorkflowId = `wrun_link_alert_${randomUUID().replaceAll("-", "")}`;
    const run = await pool.query(
      `INSERT INTO workspace_agent_runs
        (workspace_id, conversation_id, requested_by, idempotency_key, status, workflow_run_id)
       VALUES ($1, $2, $3, $4, 'running', $5) RETURNING id`,
      [fixture.workspaceId, conversation.rows[0].id, fixture.userId, `agent-link:${randomUUID()}`, agentWorkflowId],
    );
    const agentRunId = Number(run.rows[0].id);
    const dispatchKey = `dispatch-link:${randomUUID()}`;
    await pool.query(
      `INSERT INTO workspace_automation_runs
        (workspace_id, automation_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
       VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, $5)`,
      [fixture.workspaceId, automationId, agentRunId, dispatchKey, fixture.userId],
    );
    const dispatch = await pool.query(
      `INSERT INTO workspace_automation_dispatches
        (workspace_id, signal_id, automation_id, automation_version, idempotency_key,
         definition_snapshot, status, dispatched_at)
       VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, 'dispatched', now()) RETURNING id`,
      [fixture.workspaceId, signal.rows[0].id, automationId, dispatchKey],
    );
    const conflictingWorkflowId = `wrun_link_conflict_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, completed_at, duration_ms, workflow_run_id, agent_run_id)
       VALUES ($1, $2, 1, 1, $3, 'succeeded', now() - interval '2 minutes',
         now() - interval '1 minute', 60000, $4, $5)`,
      [fixture.workspaceId, dispatch.rows[0].id, randomUUID(), conflictingWorkflowId, agentRunId],
    );

    await runSweepForFixture();
    let alerts = await pool.query(
      `SELECT status, severity, observed_value, threshold_value
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'workflow_dispatch_link_mismatch'`,
      [fixture.workspaceId],
    );
    expect(alerts.rows).toHaveLength(1);
    expect(alerts.rows[0]).toMatchObject({ status: "active", severity: "critical" });
    expect(Number(alerts.rows[0].observed_value)).toBe(1);
    expect(Number(alerts.rows[0].threshold_value)).toBe(0);
    const openedDelivery = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'
         AND payload->>'alertKey' = 'workflow_dispatch_link_mismatch'`,
      [fixture.workspaceId],
    );
    expect(openedDelivery.rows[0].count).toBe(1);

    await pool.query(
      "UPDATE workspace_automation_dispatch_attempts SET workflow_run_id = $1 WHERE dispatch_id = $2",
      [agentWorkflowId, dispatch.rows[0].id],
    );
    await runSweepForFixture();
    alerts = await pool.query(
      `SELECT status, resolved_at FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'workflow_dispatch_link_mismatch'`,
      [fixture.workspaceId],
    );
    expect(alerts.rows).toHaveLength(1);
    expect(alerts.rows[0].status).toBe("resolved");
    expect(alerts.rows[0].resolved_at).not.toBeNull();
    const recoveredDelivery = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'
         AND payload->>'alertKey' = 'workflow_dispatch_link_mismatch'`,
      [fixture.workspaceId],
    );
    expect(recoveredDelivery.rows[0].count).toBe(1);
  });

  it("alerts and recovers when workflow provider inspections become stale or repeatedly unavailable", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const automationId = randomUUID();
    await pool.query(
      `INSERT INTO workspace_automations
        (id, workspace_id, created_by, name, status, trigger_type)
       VALUES ($1, $2, $3, 'Workflow reconciliation fixture', 'active', 'manual')`,
      [automationId, fixture.workspaceId, fixture.userId],
    );
    const conversation = await pool.query(
      `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
       VALUES ($1, $2, 'Workflow reconciliation alert fixture') RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    const runIds: number[] = [];
    for (let index = 0; index < 3; index++) {
      const run = await pool.query(
        `INSERT INTO workspace_agent_runs
          (workspace_id, conversation_id, requested_by, idempotency_key, status,
           workflow_run_id, workflow_status_checked_at, workflow_status_check_result,
           input_snapshot, started_at, updated_at)
         VALUES ($1, $2, $3, $4, 'running', $5,
           now() - interval '30 minutes', 'unavailable', '{}'::jsonb,
           now() - interval '40 minutes', now() - interval '35 minutes')
         RETURNING id`,
        [fixture.workspaceId, conversation.rows[0].id, fixture.userId,
          `workflow-alert:${index}:${randomUUID()}`, `wrun_alert_${randomUUID().replaceAll("-", "")}`],
      );
      const runId = Number(run.rows[0].id);
      runIds.push(runId);
      await pool.query(
        `INSERT INTO workspace_automation_runs
          (workspace_id, automation_id, agent_run_id, version, idempotency_key, snapshot, requested_by)
         VALUES ($1, $2, $3, 1, $4, '{}'::jsonb, $5)`,
        [fixture.workspaceId, automationId, runId, `automation-alert:${randomUUID()}`, fixture.userId],
      );
    }

    await runSweepForFixture();
    const opened = await pool.query(
      `SELECT alert_key, status, severity, observed_value, threshold_value, metadata
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = ANY($2::text[])`,
      [fixture.workspaceId, ["workflow_reconciliation_backlog", "workflow_provider_unavailable"]],
    );
    expect(opened.rows).toHaveLength(2);
    const byKey = new Map(opened.rows.map((row) => [row.alert_key, row]));
    const backlogAlert = byKey.get("workflow_reconciliation_backlog");
    expect(backlogAlert).toMatchObject({ status: "active", severity: "warning" });
    expect(Number(backlogAlert?.observed_value)).toBe(1800);
    expect(Number(backlogAlert?.threshold_value)).toBe(900);
    const providerAlert = byKey.get("workflow_provider_unavailable");
    expect(providerAlert).toMatchObject({ status: "active", severity: "warning" });
    expect(Number(providerAlert?.observed_value)).toBe(3);
    expect(Number(providerAlert?.threshold_value)).toBe(3);
    expect(byKey.get("workflow_reconciliation_backlog")?.metadata).toMatchObject({
      activeRuns: 3, oldestInspectionAgeSeconds: 1800,
    });
    const notifications = await pool.query(
      `SELECT payload->>'alertKey' AS alert_key, count(*)::int AS count
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'
         AND payload->>'alertKey' = ANY($2::text[])
       GROUP BY payload->>'alertKey'`,
      [fixture.workspaceId, ["workflow_reconciliation_backlog", "workflow_provider_unavailable"]],
    );
    expect(notifications.rows).toHaveLength(2);
    expect(notifications.rows.every((row) => row.count === 1)).toBe(true);

    await pool.query(
      `UPDATE workspace_agent_runs
       SET workflow_status_checked_at = now(), workflow_status_check_result = 'running'
       WHERE id = ANY($1::bigint[])`,
      [runIds],
    );
    await runSweepForFixture();
    const recovered = await pool.query(
      `SELECT alert_key, status, resolved_at
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = ANY($2::text[])`,
      [fixture.workspaceId, ["workflow_reconciliation_backlog", "workflow_provider_unavailable"]],
    );
    expect(recovered.rows).toHaveLength(2);
    expect(recovered.rows.every((row) => row.status === "resolved" && row.resolved_at !== null)).toBe(true);
    const recoveryNotifications = await pool.query(
      `SELECT payload->>'alertKey' AS alert_key, count(*)::int AS count
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'
         AND payload->>'alertKey' = ANY($2::text[])
       GROUP BY payload->>'alertKey'`,
      [fixture.workspaceId, ["workflow_reconciliation_backlog", "workflow_provider_unavailable"]],
    );
    expect(recoveryNotifications.rows).toHaveLength(2);
    expect(recoveryNotifications.rows.every((row) => row.count === 1)).toBe(true);
  });
  it("alerts on unresolved ordinary agent Workflows and recovers after a valid provider observation", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const conversation = await pool.query(
      `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
       VALUES ($1, $2, 'Workflow provider unresolved alert fixture') RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    const runIds: number[] = [];
    const observations = ["not_found", "expired", "completed_without_agent_result"];
    for (const [index, observation] of observations.entries()) {
      const run = await pool.query(
        `INSERT INTO workspace_agent_runs
          (workspace_id, conversation_id, requested_by, idempotency_key, status,
           workflow_run_id, workflow_status_checked_at, workflow_status_check_result,
           input_snapshot, started_at, updated_at)
         VALUES ($1, $2, $3, $4, 'running', $5,
           now() - interval '20 minutes', $6, '{}'::jsonb,
           now() - interval '30 minutes', now() - interval '25 minutes')
         RETURNING id`,
        [fixture.workspaceId, conversation.rows[0].id, fixture.userId,
          `ordinary-unresolved-alert:${index}:${randomUUID()}`,
          `wrun_unresolved_${randomUUID().replaceAll("-", "")}`, observation],
      );
      runIds.push(Number(run.rows[0].id));
    }

    await runSweepForFixture();
    const alert = await pool.query(
      `SELECT status, severity, observed_value, threshold_value, metadata
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'workflow_provider_run_unresolved'`,
      [fixture.workspaceId],
    );
    expect(alert.rows).toHaveLength(1);
    expect(alert.rows[0]).toMatchObject({ status: "active", severity: "critical" });
    expect(Number(alert.rows[0].observed_value)).toBe(3);
    expect(Number(alert.rows[0].threshold_value)).toBe(1);
    expect(alert.rows[0].metadata).toMatchObject({
      unresolvedLastHour: 3, notFoundLastHour: 1, expiredLastHour: 1,
      completedWithoutAgentResultLastHour: 1, automaticReplay: false,
    });
    const openedDelivery = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'
         AND payload->>'alertKey' = 'workflow_provider_run_unresolved'`,
      [fixture.workspaceId],
    );
    expect(openedDelivery.rows[0].count).toBe(1);

    await pool.query(
      `UPDATE workspace_agent_runs
       SET workflow_status_checked_at = now(), workflow_status_check_result = 'running'
       WHERE id = ANY($1::bigint[])`,
      [runIds],
    );
    await runSweepForFixture();
    const recovered = await pool.query(
      `SELECT status, resolved_at FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'workflow_provider_run_unresolved'`,
      [fixture.workspaceId],
    );
    expect(recovered.rows).toHaveLength(1);
    expect(recovered.rows[0].status).toBe("resolved");
    expect(recovered.rows[0].resolved_at).not.toBeNull();
    const recoveryDelivery = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'
         AND payload->>'alertKey' = 'workflow_provider_run_unresolved'`,
      [fixture.workspaceId],
    );
    expect(recoveryDelivery.rows[0].count).toBe(1);
  });

  it("deduplicates an active alert and emits one recovery delivery after the condition clears", async () => {
    await insertWorkerRun("failed");

    const first = await runSweepForFixture();
    expect(first.workspacesChecked).toBeGreaterThan(0);
    const sweepState = await pool.query(
      `SELECT last_sweep_status, last_success_at, last_workspace_count,
              last_opened_count, last_recovered_count, last_updated_count,
              last_failed_workspace_count, consecutive_failures
       FROM automation_worker_alert_sweep_state WHERE id = 1`,
    );
    expect(sweepState.rows[0]).toMatchObject({
      last_sweep_status: "succeeded",
      last_workspace_count: expect.any(Number),
      last_failed_workspace_count: 0,
      consecutive_failures: 0,
    });
    expect(sweepState.rows[0].last_success_at).not.toBeNull();
    const active = await pool.query(
      "SELECT id, status, occurrence_count FROM automation_worker_alerts WHERE workspace_id = $1 AND alert_key = 'worker_health'",
      [fixture!.workspaceId],
    );
    expect(active.rows).toHaveLength(1);
    expect(active.rows[0]).toMatchObject({ status: "active", occurrence_count: 1 });

    const opened = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_notification_deliveries WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'",
      [fixture!.workspaceId],
    );
    expect(opened.rows[0].count).toBe(1);

    await runSweepForFixture();
    const stillActive = await pool.query(
      "SELECT occurrence_count FROM automation_worker_alerts WHERE workspace_id = $1 AND alert_key = 'worker_health'",
      [fixture!.workspaceId],
    );
    expect(stillActive.rows[0].occurrence_count).toBe(1);

    await insertWorkerRun("succeeded");
    await runSweepForFixture();
    const recovered = await pool.query(
      "SELECT status, resolved_at FROM automation_worker_alerts WHERE workspace_id = $1 AND alert_key = 'worker_health'",
      [fixture!.workspaceId],
    );
    expect(recovered.rows[0].status).toBe("resolved");
    expect(recovered.rows[0].resolved_at).not.toBeNull();

    const recoveryDelivery = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_notification_deliveries WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'",
      [fixture!.workspaceId],
    );
    expect(recoveryDelivery.rows[0].count).toBe(1);
  });

  it("opens and recovers workspace alerts for delayed, expired and exhausted notification deliveries", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,attempt_count,max_attempts,
         available_at,claimed_at,claim_token,last_error_code,created_at,updated_at)
       VALUES
        ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'queued',0,8,now()-interval '30 minutes',NULL,NULL,NULL,now()-interval '30 minutes',now()-interval '30 minutes'),
        ($1,$2,'monitor.incident.opened',$4,'{}'::jsonb,'claimed',4,8,now()-interval '7 minutes',now()-interval '7 minutes',gen_random_uuid(),NULL,now()-interval '20 minutes',now()-interval '7 minutes'),
        ($1,$2,'monitor.incident.opened',$5,'{}'::jsonb,'dead_lettered',8,8,now()-interval '1 hour',NULL,NULL,'worker_lease_expired_attempts_exhausted',now()-interval '1 hour',now()-interval '1 hour')
       RETURNING id,status,claim_token`,
      [fixture.workspaceId,fixture.destinationId,randomUUID(),randomUUID(),randomUUID()],
    );
    const deliveryIds = inserted.rows.map((row) => Number(row.id));
    const expiredClaim = inserted.rows.find((row) => row.status === "claimed");
    if (!expiredClaim?.claim_token) throw new Error("notification_expired_claim_fixture_missing");
    await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
       VALUES ($1, $2, 4, 4, $3::uuid, 'started', now() - interval '7 minutes')`,
      [fixture.workspaceId, Number(expiredClaim.id), String(expiredClaim.claim_token)],
    );

    await runSweepForFixture();
    const opened = await pool.query(
      `SELECT alert_key,status,severity FROM automation_worker_alerts
       WHERE workspace_id=$1 AND alert_key = ANY($2::text[])`,
      [fixture.workspaceId,[
        "notification_delivery_queue_age","notification_expired_claims",
        "notification_dead_lettered","notification_worker_lease_exhaustion",
      ]],
    );
    expect(opened.rows).toHaveLength(4);
    const openedByKey = new Map(opened.rows.map((row) => [row.alert_key,row]));
    expect(openedByKey.get("notification_delivery_queue_age")).toMatchObject({ status:"active",severity:"warning" });
    for (const key of ["notification_expired_claims","notification_dead_lettered","notification_worker_lease_exhaustion"]) {
      expect(openedByKey.get(key)).toMatchObject({ status:"active",severity:"critical" });
    }

    await pool.query(
      `UPDATE workspace_notification_deliveries
       SET status = CASE WHEN id = $2 THEN 'cancelled' ELSE 'succeeded' END,
           delivered_at = CASE WHEN id = $2 THEN NULL ELSE now() END,
           claimed_at = NULL, claim_token = NULL, updated_at = now()
       WHERE id = ANY($1::bigint[])`,
      [deliveryIds,deliveryIds[2]],
    );
    await pool.query(
      `UPDATE workspace_notification_delivery_attempts
       SET status = 'succeeded', completed_at = now(), duration_ms = 0, status_code = 204
       WHERE delivery_id = $1 AND status = 'started'`,
      [Number(expiredClaim.id)],
    );
    await runSweepForFixture();
    const recovered = await pool.query(
      `SELECT alert_key,status,resolved_at FROM automation_worker_alerts
       WHERE workspace_id=$1 AND alert_key = ANY($2::text[])`,
      [fixture.workspaceId,[
        "notification_delivery_queue_age","notification_expired_claims",
        "notification_dead_lettered","notification_worker_lease_exhaustion",
      ]],
    );
    expect(recovered.rows).toHaveLength(4);
    expect(recovered.rows.every((row) => row.status === "resolved" && row.resolved_at !== null)).toBe(true);
    const recoveryEvents = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id=$1 AND event_type='automation.worker.alert.recovered'
         AND payload->>'alertKey' = ANY($2::text[])`,
      [fixture.workspaceId,[
        "notification_delivery_queue_age","notification_expired_claims",
        "notification_dead_lettered","notification_worker_lease_exhaustion",
      ]],
    );
    expect(recoveryEvents.rows[0].count).toBe(4);
  });

  it("opens and recovers an alert for recent abandoned notification attempts", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const delivery = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status,
         attempt_count, max_attempts, delivered_at)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'succeeded', 1, 8, now())
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `abandoned-alert:${randomUUID()}`],
    );
    const deliveryId = Number(delivery.rows[0].id);
    const attempt = await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, completed_at, duration_ms, error_code)
       VALUES ($1, $2, 1, 1, $3::uuid, 'abandoned',
         now() - interval '2 minutes', now() - interval '1 minute', 60000, 'worker_lease_expired')
       RETURNING id`,
      [fixture.workspaceId, deliveryId, randomUUID()],
    );

    await runSweepForFixture();
    const active = await pool.query(
      `SELECT status, severity, observed_value, threshold_value, metadata
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'notification_abandoned_attempts'`,
      [fixture.workspaceId],
    );
    expect(active.rows).toHaveLength(1);
    expect(active.rows[0]).toMatchObject({ status: "active", severity: "warning" });
    expect(Number(active.rows[0].observed_value)).toBe(1);
    expect(Number(active.rows[0].threshold_value)).toBe(1);
    expect(active.rows[0].metadata).toMatchObject({
      windowSeconds: 3600, abandonedLastHour: 1, abandonedLast24Hours: 1,
    });
    const openedEvent = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'
         AND payload->>'alertKey' = 'notification_abandoned_attempts'`,
      [fixture.workspaceId],
    );
    expect(openedEvent.rows[0].count).toBe(1);

    await pool.query("DELETE FROM workspace_notification_delivery_attempts WHERE id = $1", [attempt.rows[0].id]);
    await runSweepForFixture();
    const recovered = await pool.query(
      `SELECT status, resolved_at FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'notification_abandoned_attempts'`,
      [fixture.workspaceId],
    );
    expect(recovered.rows[0]).toMatchObject({ status: "resolved" });
    expect(recovered.rows[0].resolved_at).not.toBeNull();
    const recoveredEvent = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'
         AND payload->>'alertKey' = 'notification_abandoned_attempts'`,
      [fixture.workspaceId],
    );
    expect(recoveredEvent.rows[0].count).toBe(1);
  });

  it("opens a deduplicated stale-monitor alert and recovers it after a successful check", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const automationId = randomUUID();
    await pool.query(
      `INSERT INTO workspace_automations
        (id, workspace_id, name, status, trigger_type, trigger_config, current_version)
       VALUES ($1, $2, 'Stale DNS monitor', 'active', 'monitor_condition',
         '{"monitorType":"dns_records","intervalMinutes":5}'::jsonb, 1)`,
      [automationId, fixture.workspaceId],
    );
    await pool.query(
      `INSERT INTO workspace_http_monitor_states
        (workspace_id, automation_id, last_checked_at)
       VALUES ($1, $2, now() - interval '3 days')`,
      [fixture.workspaceId, automationId],
    );

    await runSweepForFixture();
    const opened = await pool.query(
      `SELECT status, severity, observed_value, threshold_value, metadata
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'stale_monitors'`,
      [fixture.workspaceId],
    );
    expect(opened.rows).toHaveLength(1);
    expect(opened.rows[0]).toMatchObject({ status: "active", severity: "warning" });
    expect(Number(opened.rows[0].observed_value)).toBe(1);
    expect(opened.rows[0].metadata.staleMonitorDetails).toEqual([
      expect.objectContaining({ id: automationId, monitorType: "dns_records" }),
    ]);

    await runSweepForFixture();
    const deduplicated = await pool.query(
      `SELECT occurrence_count FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'stale_monitors'`,
      [fixture.workspaceId],
    );
    expect(deduplicated.rows[0].occurrence_count).toBe(1);

    await pool.query(
      `UPDATE workspace_http_monitor_states SET last_checked_at = now()
       WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, automationId],
    );
    await runSweepForFixture();
    const recovered = await pool.query(
      `SELECT status, resolved_at FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'stale_monitors'`,
      [fixture.workspaceId],
    );
    expect(recovered.rows[0].status).toBe("resolved");
    expect(recovered.rows[0].resolved_at).not.toBeNull();
    const recoveryDelivery = await pool.query(
      `SELECT count(*)::int AS count FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'
         AND payload->>'alertKey' = 'stale_monitors'`,
      [fixture.workspaceId],
    );
    expect(recoveryDelivery.rows[0].count).toBe(1);
  });

  it("serializes a concurrent reservation behind the sweep-state row lock", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const activeToken = randomUUID();
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM automation_worker_alert_sweep_state WHERE id = 1 FOR UPDATE");

      const pendingReservation = reconcileAutomationWorkerAlerts();
      const completedBeforeRelease = await Promise.race([
        pendingReservation.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 50)),
      ]);
      expect(completedBeforeRelease).toBe(false);

      await blocker.query(
        `UPDATE automation_worker_alert_sweep_state
         SET lease_token = $1::uuid, lease_expires_at = now() + interval '2 minutes',
             last_sweep_status = 'running', last_started_at = now()
         WHERE id = 1`,
        [activeToken],
      );
      await blocker.query("COMMIT");

      const result = await pendingReservation;
      expect(result.skipped).toBe(true);
      const state = await pool.query(
        "SELECT lease_token, last_sweep_status FROM automation_worker_alert_sweep_state WHERE id = 1",
      );
      expect(state.rows[0]).toMatchObject({
        lease_token: activeToken,
        last_sweep_status: "running",
      });
    } finally {
      await blocker.query("ROLLBACK").catch(() => undefined);
      blocker.release();
      await pool.query(
        "UPDATE automation_worker_alert_sweep_state SET lease_token = NULL, lease_expires_at = NULL, last_sweep_status = 'unobserved', last_started_at = NULL WHERE id = 1",
      );
    }
  });

  it("reclaims an expired sweep lease and records the expiration", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const expiredToken = randomUUID();
    const before = await pool.query(
      "SELECT lease_expirations_total FROM automation_worker_alert_sweep_state WHERE id = 1",
    );
    await pool.query(
      `UPDATE automation_worker_alert_sweep_state
       SET last_workspace_id = $1, lease_token = $2::uuid,
           lease_expires_at = now() - interval '1 second',
           last_sweep_status = 'running', last_started_at = now() - interval '6 minutes'
       WHERE id = 1`,
      [fixture.workspaceId - 1, expiredToken],
    );

    const result = await reconcileAutomationWorkerAlerts();
    expect(result.skipped).toBe(false);
    const state = await pool.query(
      `SELECT last_sweep_status, last_success_at, lease_expirations_total,
              last_lease_expired_at, last_error_code, lease_token
       FROM automation_worker_alert_sweep_state WHERE id = 1`,
    );
    expect(state.rows[0]).toMatchObject({
      last_sweep_status: "succeeded",
      lease_expirations_total: Number(before.rows[0].lease_expirations_total) + 1,
      last_error_code: null,
      lease_token: null,
    });
    expect(state.rows[0].last_success_at).not.toBeNull();
    expect(state.rows[0].last_lease_expired_at).not.toBeNull();
  });



  it("rewinds a failed workspace page and retries it successfully on the next sweep", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const suffix = randomUUID().replaceAll("-", "");
    const functionName = `worker_alert_sweep_fail_${suffix}`;
    const triggerName = `worker_alert_sweep_fail_${suffix}`;
    let triggerInstalled = false;
    let functionInstalled = false;

    await insertWorkerRun("failed");
    await pool.query(
      `UPDATE automation_worker_alert_sweep_state
       SET last_workspace_id = $1, lease_token = NULL, lease_expires_at = NULL,
           last_sweep_status = 'unobserved', last_started_at = NULL,
           last_finished_at = NULL, last_workspace_count = 0,
           last_opened_count = 0, last_recovered_count = 0, last_updated_count = 0,
           last_failed_workspace_count = 0, consecutive_failures = 0, last_error_code = NULL
       WHERE id = 1`,
      [fixture.workspaceId - 1],
    );

    try {
      await pool.query(
        `CREATE FUNCTION ${functionName}() RETURNS trigger
         LANGUAGE plpgsql AS $body$
         BEGIN
           IF NEW.workspace_id = ${fixture.workspaceId} THEN
             RAISE EXCEPTION 'integration_forced_alert_workspace_failure';
           END IF;
           RETURN NEW;
         END
         $body$`,
      );
      functionInstalled = true;
      await pool.query(
        `CREATE TRIGGER ${triggerName}
         BEFORE INSERT OR UPDATE ON automation_worker_alerts
         FOR EACH ROW EXECUTE FUNCTION ${functionName}()`,
      );
      triggerInstalled = true;

      await expect(reconcileAutomationWorkerAlerts())
        .rejects.toThrow("automation_worker_alert_reconciliation_partial_failure");

      const failedState = await pool.query(
        `SELECT last_workspace_id, last_sweep_status, last_error_code,
                last_failed_workspace_count, consecutive_failures, lease_token
         FROM automation_worker_alert_sweep_state WHERE id = 1`,
      );
      expect(failedState.rows[0]).toMatchObject({
        last_sweep_status: "failed",
        last_error_code: "workspace_reconciliation_failed",
        last_failed_workspace_count: 1,
        lease_token: null,
      });
      expect(Number(failedState.rows[0].last_workspace_id)).toBe(fixture.workspaceId - 1);
      expect(failedState.rows[0].consecutive_failures).toBeGreaterThan(0);

      await pool.query(`DROP TRIGGER ${triggerName} ON automation_worker_alerts`);
      await pool.query(`DROP FUNCTION ${functionName}()`);
      triggerInstalled = false;
      functionInstalled = false;

      const retry = await reconcileAutomationWorkerAlerts();
      expect(retry.skipped).toBe(false);
      const recoveredState = await pool.query(
        `SELECT last_workspace_id, last_sweep_status, last_error_code,
                last_failed_workspace_count, consecutive_failures, last_success_at
         FROM automation_worker_alert_sweep_state WHERE id = 1`,
      );
      expect(recoveredState.rows[0]).toMatchObject({
        last_sweep_status: "succeeded",
        last_error_code: null,
        last_failed_workspace_count: 0,
        consecutive_failures: 0,
      });
      expect(Number(recoveredState.rows[0].last_workspace_id)).toBeGreaterThanOrEqual(fixture.workspaceId);
      expect(recoveredState.rows[0].last_success_at).not.toBeNull();
    } finally {
      if (triggerInstalled) {
        await pool.query(`DROP TRIGGER IF EXISTS ${triggerName} ON automation_worker_alerts`);
      }
      if (functionInstalled) {
        await pool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
      }
      await pool.query(
        "UPDATE automation_worker_alert_sweep_state SET lease_token = NULL, lease_expires_at = NULL WHERE id = 1",
      );
    }
  });

  it("prevents a previous lease holder from renewing or completing after takeover", async () => {
    const previousToken = randomUUID();
    const currentToken = randomUUID();
    const originalCursor = fixture ? fixture.workspaceId - 1 : 0;
    await pool.query(
      `UPDATE automation_worker_alert_sweep_state
       SET last_workspace_id = $1, lease_token = $2::uuid,
           lease_expires_at = now() + interval '2 minutes',
           last_sweep_status = 'running', last_started_at = now()
       WHERE id = 1`,
      [originalCursor, currentToken],
    );

    expect(await renewAutomationWorkerAlertSweepLease(previousToken)).toBe(false);
    expect(await releaseAutomationWorkerAlertSweepPage(previousToken, {
      nextWorkspaceId: originalCursor + 20,
      status: "succeeded",
      workspaceCount: 20,
      opened: 1,
      recovered: 0,
      updated: 2,
      failedWorkspaceCount: 0,
    })).toBe(false);

    const state = await pool.query(
      `SELECT last_workspace_id, lease_token, last_sweep_status, lease_expires_at
       FROM automation_worker_alert_sweep_state WHERE id = 1`,
    );
    expect(state.rows[0]).toMatchObject({
      lease_token: currentToken,
      last_sweep_status: "running",
    });
    expect(Number(state.rows[0].last_workspace_id)).toBe(originalCursor);
    expect(state.rows[0].lease_expires_at).not.toBeNull();
    await pool.query(
      "UPDATE automation_worker_alert_sweep_state SET lease_token = NULL, lease_expires_at = NULL, last_sweep_status = 'unobserved', last_started_at = NULL WHERE id = 1",
    );
  });

  it("alerts and recovers when dispatch claim integrity diverges and attempts are abandoned", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const automationId = randomUUID();
    await pool.query(
      `INSERT INTO workspace_automations
        (id, workspace_id, created_by, name, status, trigger_type, autonomy)
       VALUES ($1, $2, $3, 'Dispatch integrity fixture', 'active', 'manual', 'observe')`,
      [automationId, fixture.workspaceId, fixture.userId],
    );
    const signal = await pool.query(
      `INSERT INTO workspace_automation_signals
        (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id,
         occurred_at, deduplication_key, status)
       VALUES ($1, $2, 'dispatch-integrity-test', 'manual', 'dispatch.integrity.test',
         'worker-alert-test', now(), $3, 'matched')
       RETURNING id`,
      [fixture.workspaceId, automationId, randomUUID()],
    );
    const signalId = signal.rows[0].id as string;
    const activeClaimToken = randomUUID();
    const dispatches = await pool.query(
      `INSERT INTO workspace_automation_dispatches
        (workspace_id, signal_id, automation_id, automation_version, idempotency_key,
         definition_snapshot, status, claimed_at, claim_token, attempt_count, created_at)
       VALUES
        ($1, $2, $3, 1, $4, '{"steps":[]}'::jsonb, 'claimed', now() - interval '7 minutes', $5, 1, now() - interval '10 minutes'),
        ($1, $2, $3, 1, $6, '{"steps":[]}'::jsonb, 'queued', NULL, NULL, 1, now() - interval '10 minutes')
       RETURNING id, status`,
      [fixture.workspaceId, signalId, automationId, `claimed:${randomUUID()}`, activeClaimToken, `queued:${randomUUID()}`],
    );
    const claimed = dispatches.rows.find((row) => row.status === "claimed");
    const queued = dispatches.rows.find((row) => row.status === "queued");
    if (!claimed || !queued) throw new Error("dispatch_integrity_fixture_insert_failed");
    const claimedId = Number(claimed.id);
    const queuedId = Number(queued.id);
    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token,
         status, started_at, completed_at, duration_ms, error_code)
       VALUES
        ($1, $2, 1, 1, $3, 'abandoned', now() - interval '2 hours', now() - interval '20 minutes', 10000, 'dispatch_claim_lease_expired'),
        ($1, $4, 1, 1, $5, 'started', now() - interval '1 minute', NULL, NULL, NULL)`,
      [fixture.workspaceId, claimedId, randomUUID(), queuedId, randomUUID()],
    );

    await runSweepForFixture();
    const active = await pool.query(
      `SELECT alert_key, status, severity, observed_value, metadata
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = ANY($2::text[])`,
      [fixture.workspaceId, ["dispatch_attempt_history_inconsistent", "dispatch_abandoned_attempts"]],
    );
    expect(active.rows).toHaveLength(2);
    const byKey = new Map(active.rows.map((row) => [row.alert_key, row]));
    expect(byKey.get("dispatch_attempt_history_inconsistent")).toMatchObject({ status: "active", severity: "critical" });
    expect(Number(byKey.get("dispatch_attempt_history_inconsistent")?.observed_value)).toBe(2);
    expect(byKey.get("dispatch_attempt_history_inconsistent")?.metadata).toMatchObject({
      claimedWithoutStartedAttempt: 1,
      startedAttemptsWithoutActiveClaim: 1,
    });
    expect(byKey.get("dispatch_abandoned_attempts")).toMatchObject({ status: "active", severity: "warning" });
    expect(Number(byKey.get("dispatch_abandoned_attempts")?.observed_value)).toBe(1);
    const opened = await pool.query(
      `SELECT payload->>'alertKey' AS alert_key, count(*)::int AS count
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'
         AND payload->>'alertKey' = ANY($2::text[])
       GROUP BY payload->>'alertKey'`,
      [fixture.workspaceId, ["dispatch_attempt_history_inconsistent", "dispatch_abandoned_attempts"]],
    );
    expect(opened.rows).toHaveLength(2);
    expect(opened.rows.every((row) => row.count === 1)).toBe(true);

    await pool.query(
      `INSERT INTO workspace_automation_dispatch_attempts
        (workspace_id, dispatch_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
       VALUES ($1, $2, 2, 2, $3, 'started', now())`,
      [fixture.workspaceId, claimedId, activeClaimToken],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatch_attempts
       SET status = 'abandoned', completed_at = now(), duration_ms = 0, error_code = 'integration_repaired'
       WHERE workspace_id = $1 AND dispatch_id = $2 AND status = 'started'`,
      [fixture.workspaceId, queuedId],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatches
       SET status = 'queued', claimed_at = NULL, claim_token = NULL
       WHERE workspace_id = $1 AND id = $2`,
      [fixture.workspaceId, claimedId],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatch_attempts
       SET status = 'abandoned', completed_at = now(), duration_ms = 0, error_code = 'integration_repaired'
       WHERE workspace_id = $1 AND dispatch_id = $2 AND status = 'started'`,
      [fixture.workspaceId, claimedId],
    );
    await pool.query(
      `UPDATE workspace_automation_dispatch_attempts
       SET completed_at = now() - interval '2 hours'
       WHERE workspace_id = $1 AND status = 'abandoned'`,
      [fixture.workspaceId],
    );

    await runSweepForFixture();
    const recovered = await pool.query(
      `SELECT alert_key, status, resolved_at FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = ANY($2::text[])`,
      [fixture.workspaceId, ["dispatch_attempt_history_inconsistent", "dispatch_abandoned_attempts"]],
    );
    expect(recovered.rows).toHaveLength(2);
    expect(recovered.rows.every((row) => row.status === "resolved" && row.resolved_at !== null)).toBe(true);
    const recoveryEvents = await pool.query(
      `SELECT payload->>'alertKey' AS alert_key, count(*)::int AS count
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'
         AND payload->>'alertKey' = ANY($2::text[])
       GROUP BY payload->>'alertKey'`,
      [fixture.workspaceId, ["dispatch_attempt_history_inconsistent", "dispatch_abandoned_attempts"]],
    );
    expect(recoveryEvents.rows).toHaveLength(2);
    expect(recoveryEvents.rows.every((row) => row.count === 1)).toBe(true);
  });

  it("alerts and recovers when active notification claims and durable attempt history diverge", async () => {
    if (!fixture) throw new Error("worker_alert_fixture_missing");
    const claimedToken = randomUUID();
    const orphanToken = randomUUID();
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status,
         attempt_count, max_attempts, claimed_at, claim_token)
       VALUES
        ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'claimed', 1, 8, now(), $4::uuid),
        ($1, $2, 'monitor.incident.opened', $5, '{}'::jsonb, 'queued', 1, 8, NULL, NULL)
       RETURNING id, status`,
      [fixture.workspaceId, fixture.destinationId, `missing-attempt:${randomUUID()}`, claimedToken, `orphan-attempt:${randomUUID()}`],
    );
    const claimedDelivery = inserted.rows.find((row) => row.status === "claimed");
    const queuedDelivery = inserted.rows.find((row) => row.status === "queued");
    if (!claimedDelivery || !queuedDelivery) throw new Error("notification_integrity_fixture_insert_failed");
    const claimedDeliveryId = Number(claimedDelivery.id);
    const queuedDeliveryId = Number(queuedDelivery.id);
    const orphan = await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
       VALUES ($1, $2, 1, 1, $3::uuid, 'started', now())
       RETURNING id`,
      [fixture.workspaceId, queuedDeliveryId, orphanToken],
    );

    await runSweepForFixture();
    const active = await pool.query(
      `SELECT status, severity, observed_value, threshold_value, metadata
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'notification_attempt_history_inconsistent'`,
      [fixture.workspaceId],
    );
    expect(active.rows).toHaveLength(1);
    expect(active.rows[0]).toMatchObject({ status: "active", severity: "critical" });
    expect(Number(active.rows[0].observed_value)).toBe(2);
    expect(Number(active.rows[0].threshold_value)).toBe(0);
    expect(active.rows[0].metadata).toMatchObject({
      claimedWithoutStartedAttempt: 1,
      startedAttemptsWithoutActiveClaim: 1,
    });
    const openedEvent = await pool.query(
      `SELECT count(*)::int AS count
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.opened'
         AND payload->>'alertKey' = 'notification_attempt_history_inconsistent'`,
      [fixture.workspaceId],
    );
    expect(openedEvent.rows[0].count).toBe(1);

    await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
       VALUES ($1, $2, 1, 1, $3::uuid, 'started', now())`,
      [fixture.workspaceId, claimedDeliveryId, claimedToken],
    );
    await pool.query(
      `UPDATE workspace_notification_delivery_attempts
       SET status = 'abandoned', completed_at = now(), duration_ms = 0, error_code = 'integration_repaired'
       WHERE id = $1 AND status = 'started'`,
      [orphan.rows[0].id],
    );

    await runSweepForFixture();
    const recovered = await pool.query(
      `SELECT status, resolved_at
       FROM automation_worker_alerts
       WHERE workspace_id = $1 AND alert_key = 'notification_attempt_history_inconsistent'`,
      [fixture.workspaceId],
    );
    expect(recovered.rows[0]).toMatchObject({ status: "resolved" });
    expect(recovered.rows[0].resolved_at).not.toBeNull();
    const recoveryEvent = await pool.query(
      `SELECT count(*)::int AS count
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND event_type = 'automation.worker.alert.recovered'
         AND payload->>'alertKey' = 'notification_attempt_history_inconsistent'`,
      [fixture.workspaceId],
    );
    expect(recoveryEvent.rows[0].count).toBe(1);
  });



});

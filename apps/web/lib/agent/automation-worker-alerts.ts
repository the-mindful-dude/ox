import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getAutomationWorkerHealthSnapshot } from "./automation-worker-health-read-model";
import {
  deriveAutomationWorkerAlertSignals,
  getAutomationWorkerAlertPolicy,
  planAutomationWorkerAlertTransition,
  type AutomationWorkerAlertSignal,
} from "./automation-worker-alert-policy";

const ALERT_KEYS = [
  "worker_health", "dispatch_queue_age", "step_queue_age",
  "stale_dispatch_claims", "expired_step_leases", "dead_lettered_dispatches",
] as const;

type AlertRow = {
  id: string;
  status: "active" | "resolved";
  occurrence_count: number;
};

async function reserveWorkspaceBatch() {
  const db = getDb();
  return db.transaction(async (tx) => {
    const cursorResult = await tx.execute(sql`
      SELECT last_workspace_id, lease_expires_at > now() AS lease_active FROM automation_worker_alert_sweep_state
      WHERE id = 1 FOR UPDATE
    `) as unknown as { rows?: Array<{ last_workspace_id: number | string; lease_active: boolean }> };
    const cursor = cursorResult.rows?.[0];
    if (cursor?.lease_active) return null;
    const lastWorkspaceId = Number(cursor?.last_workspace_id ?? 0);
    const batchSize = getAutomationWorkerAlertPolicy().workspaceBatchSize;
    let result = await tx.execute(sql`
      SELECT id FROM workspaces WHERE id > ${lastWorkspaceId}
      ORDER BY id ASC LIMIT ${batchSize}
    `) as unknown as { rows?: Array<{ id: number | string }> };
    if (!result.rows?.length) {
      result = await tx.execute(sql`
        SELECT id FROM workspaces ORDER BY id ASC LIMIT ${batchSize}
      `) as unknown as { rows?: Array<{ id: number | string }> };
    }
    const ids = (result.rows ?? []).map((row) => Number(row.id));
    const leaseToken = randomUUID();
    await tx.execute(sql`
      UPDATE automation_worker_alert_sweep_state
      SET lease_token = ${leaseToken}::uuid, lease_expires_at = now() + interval '5 minutes', updated_at = now()
      WHERE id = 1
    `);
    return { workspaceIds: ids, leaseToken, nextWorkspaceId: ids[ids.length - 1] ?? lastWorkspaceId };
  });
}

async function releaseWorkspaceBatch(leaseToken: string, nextWorkspaceId: number, retryFrom?: number) {
  await getDb().execute(sql`UPDATE automation_worker_alert_sweep_state SET last_workspace_id = CASE WHEN ${retryFrom ?? null}::bigint IS NULL THEN ${nextWorkspaceId} ELSE LEAST(last_workspace_id, ${retryFrom ?? null}::bigint) END, lease_token = NULL, lease_expires_at = NULL, updated_at = now() WHERE id = 1 AND lease_token = ${leaseToken}::uuid`);
}

async function enqueueAlertDelivery(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  input: {
    workspaceId: number;
    alertId: string;
    occurrence: number;
    eventType: "automation.worker.alert.opened" | "automation.worker.alert.recovered";
    payload: Record<string, unknown>;
  },
) {
  const idempotencyKey = `worker-alert:${input.alertId}:${input.occurrence}:${input.eventType}`;
  await tx.execute(sql`
    INSERT INTO workspace_notification_deliveries
      (workspace_id, destination_id, event_type, incident_id, idempotency_key, payload)
    SELECT destination.workspace_id, destination.id, ${input.eventType}, NULL,
      ${idempotencyKey}, ${JSON.stringify(input.payload)}::jsonb
    FROM workspace_notification_destinations destination
    WHERE destination.workspace_id = ${input.workspaceId}
      AND destination.enabled = true
      AND ${input.eventType} = ANY(destination.event_types)
    ON CONFLICT (destination_id, idempotency_key) DO NOTHING
  `);
}

async function reconcileWorkspaceAlerts(workspaceId: number, signals: AutomationWorkerAlertSignal[]) {
  const db = getDb();
  const byKey = new Map(signals.map((signal) => [signal.key, signal]));
  return db.transaction(async (tx) => {
    const counts = { opened: 0, recovered: 0, updated: 0 };
    for (const alertKey of ALERT_KEYS) {
      await tx.execute(sql`
        SELECT pg_advisory_xact_lock(hashtextextended(${workspaceId + ":automation-worker-alert:" + alertKey}, 0))
      `);
      const selected = await tx.execute(sql`
        SELECT id, status, occurrence_count
        FROM automation_worker_alerts
        WHERE workspace_id = ${workspaceId} AND alert_key = ${alertKey}
        FOR UPDATE
      `) as unknown as { rows?: AlertRow[] };
      const current = selected.rows?.[0];
      const signal = byKey.get(alertKey) ?? null;
      const transition = planAutomationWorkerAlertTransition(current?.status ?? null, signal !== null);

      if (transition === "unchanged") continue;
      if (transition === "update") {
        await tx.execute(sql`
          UPDATE automation_worker_alerts
          SET title = ${signal!.title}, summary = ${signal!.summary}, severity = ${signal!.severity},
              observed_value = ${signal!.observedValue}, threshold_value = ${signal!.thresholdValue},
              metadata = ${JSON.stringify(signal!.metadata)}::jsonb, last_seen_at = now(), updated_at = now()
          WHERE id = ${current!.id}::uuid
        `);
        counts.updated++;
        continue;
      }
      if (transition === "open" || transition === "reopen") {
        let alert: AlertRow;
        if (transition === "open") {
          const inserted = await tx.execute(sql`
            INSERT INTO automation_worker_alerts
              (workspace_id, alert_key, title, summary, severity, status, observed_value, threshold_value, occurrence_count, metadata)
            VALUES (${workspaceId}, ${alertKey}, ${signal!.title}, ${signal!.summary}, ${signal!.severity},
              'active', ${signal!.observedValue}, ${signal!.thresholdValue}, 1, ${JSON.stringify(signal!.metadata)}::jsonb)
            RETURNING id, status, occurrence_count
          `) as unknown as { rows?: AlertRow[] };
          alert = inserted.rows![0]!;
        } else {
          const updated = await tx.execute(sql`
            UPDATE automation_worker_alerts
            SET title = ${signal!.title}, summary = ${signal!.summary}, severity = ${signal!.severity},
                status = 'active', observed_value = ${signal!.observedValue}, threshold_value = ${signal!.thresholdValue},
                occurrence_count = occurrence_count + 1, metadata = ${JSON.stringify(signal!.metadata)}::jsonb,
                opened_at = now(), last_seen_at = now(), resolved_at = NULL, updated_at = now()
            WHERE id = ${current!.id}::uuid
            RETURNING id, status, occurrence_count
          `) as unknown as { rows?: AlertRow[] };
          alert = updated.rows![0]!;
        }
        await enqueueAlertDelivery(tx, {
          workspaceId, alertId: alert.id, occurrence: alert.occurrence_count,
          eventType: "automation.worker.alert.opened",
          payload: {
            title: signal!.title, severity: signal!.severity, message: signal!.summary,
            alertKey, observedValue: signal!.observedValue, thresholdValue: signal!.thresholdValue,
            occurrence: alert.occurrence_count, metadata: signal!.metadata,
          },
        });
        counts.opened++;
        continue;
      }

      if (transition === "recover") {
        await tx.execute(sql`
          UPDATE automation_worker_alerts
          SET status = 'resolved', resolved_at = now(), updated_at = now()
          WHERE id = ${current!.id}::uuid AND status = 'active'
        `);
        await enqueueAlertDelivery(tx, {
          workspaceId, alertId: current!.id, occurrence: current!.occurrence_count,
          eventType: "automation.worker.alert.recovered",
          payload: {
            title: "Recovered: " + alertKey.replaceAll("_", " "),
            severity: "info", message: "The worker or queue condition has returned below its alert threshold.",
            alertKey, occurrence: current!.occurrence_count,
          },
        });
        counts.recovered++;
      }
    }
    return counts;
  });
}

async function workspaceStillExists(workspaceId: number) {
  const result = await getDb().execute(sql`SELECT EXISTS (SELECT 1 FROM workspaces WHERE id = ${workspaceId}) AS exists`)
    as unknown as { rows?: Array<{ exists: boolean }> };
  return result.rows?.[0]?.exists === true;
}

/**
 * Reconciles a fair, bounded page of workspaces against worker and queue
 * signals. Alert transitions and notification outbox inserts are atomic.
 */
export async function reconcileAutomationWorkerAlerts() {
  const reservation = await reserveWorkspaceBatch();
  const policy = getAutomationWorkerAlertPolicy();
  if (!reservation) {
    return { workspacesChecked: 0, opened: 0, recovered: 0, updated: 0, failed: 0, skipped: true, batchSize: policy.workspaceBatchSize };
  }
  const { workspaceIds, leaseToken, nextWorkspaceId } = reservation;
  let opened = 0;
  let recovered = 0;
  let updated = 0;
  let failed = 0;
  const failedWorkspaceIds: number[] = [];

  for (const workspaceId of workspaceIds) {
    try {
      const snapshot = await getAutomationWorkerHealthSnapshot(workspaceId);
      const signals = deriveAutomationWorkerAlertSignals({
        workerStatus: snapshot.health.alertStatus ?? snapshot.health.status,
        dispatch: snapshot.queues.dispatch,
        steps: snapshot.queues.steps,
        policy,
      });
      const result = await reconcileWorkspaceAlerts(workspaceId, signals);
      opened += result.opened;
      recovered += result.recovered;
      updated += result.updated;
    } catch {
      // Workspace deletion can race a bounded sweep. Cascading deletion is a
      // valid lifecycle event, not an alert reconciliation failure.
      if (await workspaceStillExists(workspaceId)) {
        failed++;
        failedWorkspaceIds.push(workspaceId);
      }
    }
  }

  if (failedWorkspaceIds.length > 0) {
    const retryFrom = Math.max(0, Math.min(...failedWorkspaceIds) - 1);
    await releaseWorkspaceBatch(leaseToken, nextWorkspaceId, retryFrom);
    throw new Error("automation_worker_alert_reconciliation_partial_failure");
  }
  await releaseWorkspaceBatch(leaseToken, nextWorkspaceId);
  return { workspacesChecked: workspaceIds.length, opened, recovered, updated, failed, skipped: false, batchSize: policy.workspaceBatchSize };
}

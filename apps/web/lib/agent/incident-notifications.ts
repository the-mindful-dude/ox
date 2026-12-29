 
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import { getIncidentSuppressionState } from "./incident-operations";
import { claimIncidentNotificationDeliveries } from "./incident-notification-claims";
import { dispatchClaimedIncidentNotificationDeliveries } from "./incident-notification-dispatch";
import { decryptCredential } from "../integrations/credential-vault";
import { postPinnedIncidentNotification, type IncidentNotificationDestinationConfig } from "./incident-notification-transport";
import { settleIncidentNotificationDelivery } from "./incident-notification-settlement";
import { authorizeIncidentNotificationDelivery } from "./incident-notification-authorization";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
export type IncidentNotificationEvent =
  | "monitor.incident.opened"
  | "monitor.incident.acknowledgement_overdue"
  | "monitor.incident.escalated"
  | "monitor.incident.resolved"
  | "monitor.slo.budget_warning"
  | "monitor.slo.budget_critical"
  | "monitor.slo.budget_exhausted"
  | "monitor.slo.budget_recovered"
  | "monitor.slo.fast_burn_started"
  | "monitor.slo.fast_burn_recovered"
  | "monitor.slo.slow_burn_started"
  | "monitor.slo.slow_burn_recovered";

export async function enqueueIncidentNotification(
  tx: Tx,
  input: { workspaceId: number; incidentId?: string | null; eventType: IncidentNotificationEvent; idempotencyKey: string; payload: Record<string, unknown> },
) {
  const suppression = input.incidentId
    ? await getIncidentSuppressionState(tx, { workspaceId: input.workspaceId, incidentId: input.incidentId })
    : { notifications: false, escalations: false };
  if (suppression.notifications) return;
  await tx.execute(sql`
    WITH enabled_destinations AS MATERIALIZED (
      -- Hold a shared destination lock through delivery insertion. Disablement
      -- takes the same row exclusively after locking existing deliveries, so
      -- it either wins first or waits and cancels this newly inserted delivery.
      SELECT d.workspace_id, d.id
      FROM workspace_notification_destinations d
      WHERE d.workspace_id = ${input.workspaceId}
        AND d.enabled = true
        AND ${input.eventType} = ANY(d.event_types)
      FOR SHARE OF d
    )
    INSERT INTO workspace_notification_deliveries
      (workspace_id, destination_id, event_type, incident_id, idempotency_key, payload)
    SELECT d.workspace_id, d.id, ${input.eventType}, ${input.incidentId ?? null}::uuid,
      ${input.idempotencyKey}, ${JSON.stringify(input.payload)}::jsonb
    FROM enabled_destinations d
    ON CONFLICT (destination_id, idempotency_key) DO NOTHING
  `);
}

export async function processIncidentNotificationDeliveries(limit = 4) {
  const startedAt = Date.now();
  let claimDurationMs = 0;
  let dispatchDurationMs = 0;
  let rows: Array<Record<string, unknown>> = [];
  let stage: "claim" | "dispatch" = "claim";
  try {
    const claimStartedAt = Date.now();
    const claimed = await claimIncidentNotificationDeliveries(limit);
    claimDurationMs = Math.max(0, Date.now() - claimStartedAt);
    rows = (claimed as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? [];

    stage = "dispatch";
    const dispatchStartedAt = Date.now();
    const outcome = await dispatchClaimedIncidentNotificationDeliveries(rows, {
      authorize: authorizeIncidentNotificationDelivery,
      decrypt: (secret, context) => decryptCredential<IncidentNotificationDestinationConfig>(secret, context),
      send: (config, provider, payload) => postPinnedIncidentNotification(config.url, provider, config, payload),
      settle: settleIncidentNotificationDelivery,
    });
    dispatchDurationMs = Math.max(0, Date.now() - dispatchStartedAt);
    const summary = {
      ...outcome,
      batchSize: rows.length,
      claimDurationMs,
      dispatchDurationMs,
      durationMs: Math.max(0, Date.now() - startedAt),
    };
    // Emit aggregate counters only. Delivery payloads, endpoints, credentials and
    // provider response excerpts must never enter worker logs.
    console.info("incident_notification_batch_completed", summary);
    return summary;
  } catch (error) {
    console.error("incident_notification_batch_failed", {
      stage,
      batchSize: rows.length,
      claimDurationMs,
      dispatchDurationMs,
      durationMs: Math.max(0, Date.now() - startedAt),
    });
    throw error;
  }
}

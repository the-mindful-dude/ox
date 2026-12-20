 
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { decryptCredential } from "@/lib/integrations/credential-vault";
import { isIncidentDeliveryRetryable, planIncidentDeliveryRetry } from "@/lib/agent/incident-notification-policy";
import { getIncidentSuppressionState } from "@/lib/agent/incident-operations";
import { settleIncidentNotificationDelivery } from "./incident-notification-settlement";
import { claimIncidentNotificationDeliveries } from "./incident-notification-claims";
import { postPinnedIncidentNotification, type IncidentNotificationDestinationConfig, type IncidentNotificationPayload, type IncidentNotificationSendResult } from "./incident-notification-transport";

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
    INSERT INTO workspace_notification_deliveries
      (workspace_id, destination_id, event_type, incident_id, idempotency_key, payload)
    SELECT d.workspace_id, d.id, ${input.eventType}, ${input.incidentId ?? null}::uuid,
      ${input.idempotencyKey}, ${JSON.stringify(input.payload)}::jsonb
    FROM workspace_notification_destinations d
    WHERE d.workspace_id = ${input.workspaceId}
      AND d.enabled = true
      AND ${input.eventType} = ANY(d.event_types)
    ON CONFLICT (destination_id, idempotency_key) DO NOTHING
  `);
}

export async function processIncidentNotificationDeliveries(limit = 4) {
  const claimed = await claimIncidentNotificationDeliveries(limit);
  const rows = (claimed as unknown as { rows?: Array<Record<string, unknown>> }).rows ?? [];
  let succeeded = 0, retrying = 0, deadLettered = 0, reclaimed = 0, cancelled = 0;
  for (const row of rows) {
    if (row.recovery_status === "cancelled") { cancelled++; continue; }
    if (row.recovery_status === "dead_lettered") { deadLettered++; continue; }
    if (row.previous_status === "claimed") reclaimed++;
    if (row.status !== "claimed") continue;

    const id = Number(row.id), workspaceId = Number(row.workspace_id);
    const destinationId = String(row.destination_id), claimToken = String(row.claim_token);
    const provider = String(row.provider), attemptCount = Number(row.attempt_count), maxAttempts = Number(row.max_attempts);
    let result: IncidentNotificationSendResult;
    try {
      const config = decryptCredential<IncidentNotificationDestinationConfig>(row.encrypted_secret as Buffer, `incident-notification:${workspaceId}:${destinationId}`);
      const payload: IncidentNotificationPayload = {
        deliveryId: String(id), destinationId, idempotencyKey: String(row.idempotency_key),
        event: String(row.event_type), incidentId: String(row.incident_id ?? ""),
        workspaceId, occurredAt: new Date(String(row.created_at)).toISOString(),
        data: row.payload as Record<string, unknown>,
      };
      result = await postPinnedIncidentNotification(config.url, provider, config, payload);
    } catch {
      result = { ok: false, statusCode: null, errorCode: "delivery_configuration_invalid", responseExcerpt: "" };
    }

    if (result.ok) {
      const settled = await settleIncidentNotificationDelivery({
        id, claimToken, status: "succeeded", availableAt: null,
        statusCode: result.statusCode, errorCode: null, responseExcerpt: result.responseExcerpt,
      });
      if (settled) succeeded++;
    } else {
      const plan = planIncidentDeliveryRetry(attemptCount, maxAttempts, isIncidentDeliveryRetryable(result), new Date(), result.retryAfterMs ?? null);
      const settled = await settleIncidentNotificationDelivery({
        id, claimToken, status: plan.status, availableAt: plan.availableAt,
        statusCode: result.statusCode, errorCode: result.errorCode, responseExcerpt: result.responseExcerpt,
      });
      if (settled) {
        if (plan.status === "retrying") retrying++; else deadLettered++;
      }
    }
  }
  return { claimed: rows.filter((row) => row.status === "claimed").length, reclaimed, cancelled, succeeded, retrying, deadLettered };
}

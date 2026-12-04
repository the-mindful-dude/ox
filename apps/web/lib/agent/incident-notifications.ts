import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { getDb } from "@/lib/db";
import { workspaceNotificationDeliveries, workspaceNotificationDestinations } from "@/lib/db/schema";
import { decryptCredential } from "@/lib/integrations/credential-vault";
import { isMonitorAddressAllowed, validateHttpMonitorUrl } from "@/lib/agent/http-monitor";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
export type IncidentNotificationEvent =
  | "monitor.incident.opened"
  | "monitor.incident.acknowledgement_overdue"
  | "monitor.incident.escalated"
  | "monitor.incident.resolved";

export async function enqueueIncidentNotification(
  tx: Tx,
  input: { workspaceId: number; incidentId: string; eventType: IncidentNotificationEvent; idempotencyKey: string; payload: Record<string, unknown> },
) {
  await tx.insert(workspaceNotificationDeliveries).select(
    tx.select({
      workspaceId: workspaceNotificationDestinations.workspaceId,
      destinationId: workspaceNotificationDestinations.id,
      eventType: tx.$with ? workspaceNotificationDestinations.provider : workspaceNotificationDestinations.provider,
      incidentId: tx.$with ? workspaceNotificationDestinations.id : workspaceNotificationDestinations.id,
      idempotencyKey: tx.$with ? workspaceNotificationDestinations.id : workspaceNotificationDestinations.id,
      payload: tx.$with ? workspaceNotificationDestinations.id : workspaceNotificationDestinations.id,
    }).from(workspaceNotificationDestinations).where(sql`false`)
  );
}

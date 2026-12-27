import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Rows<T> = { rows?: T[] };

export async function queueIncidentDestinationTest(tx: Tx, input: {
  workspaceId: number;
  actorUserId: string;
  destinationId: string;
  idempotencyKey: string;
}) {
  // Lock the destination before checking enabled state. Disable/delete and test
  // enqueue therefore have a single database-defined ordering.
  const destination = await tx.execute(sql`SELECT id FROM workspace_notification_destinations
    WHERE workspace_id=${input.workspaceId} AND id=${input.destinationId}::uuid AND enabled=true
    FOR UPDATE`);
  if (!(destination as unknown as Rows<{ id: string }>).rows?.length) return { kind: "not_found" as const };

  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.workspaceId + ":" + input.destinationId + ":test"},0))`);
  const count = await tx.execute(sql`SELECT count(*)::int AS count FROM workspace_notification_deliveries
    WHERE workspace_id=${input.workspaceId} AND destination_id=${input.destinationId}::uuid
      AND event_type='monitor.incident.test' AND created_at>now()-interval '60 seconds'`);
  const recent = Number((count as unknown as Rows<{ count: number }>).rows?.[0]?.count ?? 0);
  if (recent >= 3) return { kind: "rate_limited" as const };

  const deliveryResult = await tx.execute(sql`INSERT INTO workspace_notification_deliveries
    (workspace_id,destination_id,event_type,idempotency_key,payload)
    VALUES (${input.workspaceId},${input.destinationId}::uuid,'monitor.incident.test',${input.idempotencyKey},
      ${JSON.stringify({ title: "OX test notification", severity: "info", message: "This is a test delivery from your OX workspace." })}::jsonb)
    RETURNING id`);
  const delivery = (deliveryResult as unknown as Rows<{ id: number }>).rows?.[0];
  if (!delivery) throw new Error("incident_notification_test_delivery_insert_failed");
  await tx.execute(sql`INSERT INTO activity_events
    (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
    VALUES (${input.workspaceId},${input.actorUserId},'monitor.notification_destination.test_queued',
      'notification_destination',${input.destinationId},'Test notification queued',
      ${JSON.stringify({ deliveryId: delivery.id })}::jsonb)`);
  return { kind: "queued" as const, id: delivery.id };
}

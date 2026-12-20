import { sql } from "drizzle-orm";
import { getDb } from "../db";

export async function settleIncidentNotificationDelivery(input: {
  id: number;
  attemptId: number;
  claimToken: string;
  status: "succeeded" | "retrying" | "dead_lettered";
  availableAt: Date | null;
  statusCode: number | null;
  errorCode: string | null;
  responseExcerpt: string;
}) {
  const db = getDb();
  const result = await db.execute(sql`
    WITH settled AS (
      UPDATE workspace_notification_deliveries delivery
      SET status=${input.status},
          delivered_at=CASE WHEN ${input.status} = 'succeeded' THEN now() ELSE delivered_at END,
          available_at=COALESCE(${input.availableAt}::timestamptz, available_at),
          last_status_code=${input.statusCode},
          last_error_code=${input.errorCode},
          response_excerpt=${input.responseExcerpt.slice(0, 512)},
          claim_token=NULL,
          claimed_at=NULL,
          updated_at=now()
      WHERE delivery.id=${input.id}
        AND delivery.claim_token=${input.claimToken}::uuid
        AND delivery.status='claimed'
        AND EXISTS (
          SELECT 1
          FROM workspace_notification_delivery_attempts attempt
          WHERE attempt.id=${input.attemptId}
            AND attempt.workspace_id=delivery.workspace_id
            AND attempt.delivery_id=delivery.id
            AND attempt.claim_token=${input.claimToken}::uuid
            AND attempt.status='started'
        )
      RETURNING delivery.workspace_id, delivery.destination_id, delivery.id
    ), attempt_settled AS (
      UPDATE workspace_notification_delivery_attempts attempt
      SET status=${input.status},
          completed_at=now(),
          duration_ms=GREATEST(0, floor(extract(epoch FROM (now() - attempt.started_at)) * 1000)::int),
          status_code=${input.statusCode},
          error_code=${input.errorCode}
      FROM settled
      WHERE attempt.id=${input.attemptId}
        AND attempt.workspace_id=settled.workspace_id
        AND attempt.delivery_id=settled.id
        AND attempt.claim_token=${input.claimToken}::uuid
        AND attempt.status='started'
      RETURNING attempt.id
    ), destination_updated AS (
      UPDATE workspace_notification_destinations destination
      SET last_delivery_at=now(),
          last_delivery_status=${input.status === "succeeded" ? "succeeded" : "failed"},
          updated_at=now()
      FROM settled
      WHERE destination.workspace_id=settled.workspace_id
        AND destination.id=settled.destination_id
        AND EXISTS (SELECT 1 FROM attempt_settled)
      RETURNING destination.id
    )
    SELECT id FROM destination_updated
  `);
  return result.rows.length > 0;
}

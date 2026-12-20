import { sql } from "drizzle-orm";
import { getDb } from "../db";

export async function settleIncidentNotificationDelivery(input: {
  id: number;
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
      UPDATE workspace_notification_deliveries
      SET status=${input.status},
          delivered_at=CASE WHEN ${input.status} = 'succeeded' THEN now() ELSE delivered_at END,
          available_at=COALESCE(${input.availableAt}::timestamptz, available_at),
          last_status_code=${input.statusCode},
          last_error_code=${input.errorCode},
          response_excerpt=${input.responseExcerpt.slice(0, 512)},
          claim_token=NULL,
          claimed_at=NULL,
          updated_at=now()
      WHERE id=${input.id}
        AND claim_token=${input.claimToken}::uuid
        AND status='claimed'
      RETURNING workspace_id, destination_id
    )
    UPDATE workspace_notification_destinations destination
    SET last_delivery_at=now(),
        last_delivery_status=${input.status === "succeeded" ? "succeeded" : "failed"},
        updated_at=now()
    FROM settled
    WHERE destination.workspace_id=settled.workspace_id
      AND destination.id=settled.destination_id
    RETURNING destination.id
  `);
  return result.rows.length > 0;
}

import { sql } from "drizzle-orm";
import { getDb } from "../db";

/**
 * Claims due notification deliveries and recovers abandoned leases atomically.
 * workspaceId is an optional test/maintenance scope; normal workers claim globally.
 */
export async function claimIncidentNotificationDeliveries(limit = 4, workspaceId?: number) {
  const db = getDb();
  const bounded = Math.max(1, Math.min(limit, 8));
  if (workspaceId !== undefined && (!Number.isSafeInteger(workspaceId) || workspaceId <= 0)) {
    throw new Error("incident_notification_workspace_id_invalid");
  }
  return db.execute(sql`
    WITH candidates AS (
      SELECT q.id,
        q.status AS previous_status,
        destination.enabled AS destination_enabled,
        (
          SELECT COUNT(*)
          FROM workspace_notification_deliveries earlier
          JOIN workspace_notification_destinations earlier_destination
            ON earlier_destination.workspace_id = earlier.workspace_id
            AND earlier_destination.id = earlier.destination_id
          WHERE earlier.workspace_id = q.workspace_id
            AND (
              (earlier.status IN ('queued','retrying') AND (earlier.available_at <= now() OR earlier_destination.enabled = false))
              OR (earlier.status = 'claimed' AND earlier.claimed_at < now() - interval '5 minutes')
            )
            AND (earlier.available_at, earlier.id) < (q.available_at, q.id)
        ) AS workspace_position,
        CASE
          WHEN destination.enabled = false THEN 'cancelled'
          WHEN q.status = 'claimed' AND q.attempt_count >= q.max_attempts THEN 'dead_lettered'
          ELSE 'claimed'
        END AS recovery_status
      FROM workspace_notification_deliveries q
      JOIN workspace_notification_destinations destination
        ON destination.workspace_id = q.workspace_id AND destination.id = q.destination_id
      WHERE (
        (q.status IN ('queued','retrying') AND (q.available_at <= now() OR destination.enabled = false))
        OR (q.status = 'claimed' AND q.claimed_at < now() - interval '5 minutes')
      )
        AND (${workspaceId ?? null}::bigint IS NULL OR q.workspace_id = ${workspaceId ?? null})
      ORDER BY (
        SELECT COUNT(*)
        FROM workspace_notification_deliveries earlier
        JOIN workspace_notification_destinations earlier_destination
          ON earlier_destination.workspace_id = earlier.workspace_id
          AND earlier_destination.id = earlier.destination_id
        WHERE earlier.workspace_id = q.workspace_id
          AND (
            (earlier.status IN ('queued','retrying') AND (earlier.available_at <= now() OR earlier_destination.enabled = false))
            OR (earlier.status = 'claimed' AND earlier.claimed_at < now() - interval '5 minutes')
          )
          AND (earlier.available_at, earlier.id) < (q.available_at, q.id)
      ) ASC,
      q.available_at ASC,
      q.id ASC
      LIMIT ${bounded}
      FOR UPDATE OF q SKIP LOCKED
      FOR SHARE OF destination SKIP LOCKED
    ), updated AS (
      UPDATE workspace_notification_deliveries d
      SET status = c.recovery_status,
          claimed_at = CASE WHEN c.recovery_status = 'claimed' THEN now() ELSE NULL END,
          claim_token = CASE WHEN c.recovery_status = 'claimed' THEN gen_random_uuid() ELSE NULL END,
          attempt_count = CASE WHEN c.recovery_status = 'claimed' THEN d.attempt_count + 1 ELSE d.attempt_count END,
          last_error_code = CASE
            WHEN c.recovery_status = 'cancelled' THEN 'destination_disabled'
            WHEN c.recovery_status = 'dead_lettered' THEN 'worker_lease_expired_attempts_exhausted'
            ELSE d.last_error_code
          END,
          updated_at = now()
      FROM candidates c
      WHERE d.id = c.id
      RETURNING d.*, c.previous_status, c.recovery_status, c.workspace_position
    )
    SELECT u.*, destination.provider, destination.endpoint_url, destination.encrypted_secret,
      destination.key_version, destination.enabled AS destination_enabled
    FROM updated u
    JOIN workspace_notification_destinations destination
      ON destination.workspace_id = u.workspace_id AND destination.id = u.destination_id
    ORDER BY u.workspace_position ASC, u.available_at ASC, u.id ASC
  `);
}
import { sql } from "drizzle-orm";
import { getDb } from "../db";

/**
 * Claims due notification deliveries and recovers abandoned leases atomically.
 * workspaceId is an optional test/maintenance scope; normal workers claim globally.
 */
export async function claimIncidentNotificationDeliveries(limit = 4, workspaceId?: number | number[]) {
  const db = getDb();
  const bounded = Math.max(1, Math.min(limit, 8));
  const workspaceScope = workspaceId === undefined
    ? null
    : Array.isArray(workspaceId) ? workspaceId : [workspaceId];
  if (workspaceScope !== null && (
    workspaceScope.length === 0
    || workspaceScope.some((id) => !Number.isSafeInteger(id) || id <= 0)
  )) {
    throw new Error("incident_notification_workspace_id_invalid");
  }
  // PostgreSQL array parameters are passed as text literals by node-postgres;
  // serialize only after validating every member as a positive safe integer.
  const workspaceScopeValue = workspaceScope === null ? null : `{${workspaceScope.join(",")}}`;
  return db.execute(sql`
    WITH ranked AS MATERIALIZED (
      SELECT q.id, q.workspace_id, q.available_at,
        ROW_NUMBER() OVER (
          PARTITION BY q.workspace_id
          ORDER BY q.available_at ASC, q.id ASC
        ) AS workspace_position
      FROM workspace_notification_deliveries q
      JOIN workspace_notification_destinations destination
        ON destination.workspace_id = q.workspace_id AND destination.id = q.destination_id
      WHERE (
        (q.status IN ('queued','retrying') AND (q.available_at <= now() OR destination.enabled = false))
        OR (q.status = 'claimed' AND q.claimed_at < now() - interval '5 minutes')
      )
        AND (${workspaceScopeValue}::bigint[] IS NULL OR q.workspace_id = ANY(${workspaceScopeValue}::bigint[]))
    ), locked AS MATERIALIZED (
      -- Keep window functions out of the locking SELECT: PostgreSQL rejects
      -- FOR UPDATE on a query level that contains window functions.
      -- Ranking is materialized first, then this plain SELECT locks only the
      -- bounded candidate rows and their destination configuration.
      SELECT q.id
      FROM ranked
      JOIN workspace_notification_deliveries q ON q.id = ranked.id
      JOIN workspace_notification_destinations destination
        ON destination.workspace_id = q.workspace_id AND destination.id = q.destination_id
      -- Recheck eligibility after acquiring the row locks. A delivery may have
      -- settled after the ranking snapshot was materialized.
      WHERE (
        (q.status IN ('queued','retrying') AND (q.available_at <= now() OR destination.enabled = false))
        OR (q.status = 'claimed' AND q.claimed_at < now() - interval '5 minutes')
      )
      ORDER BY ranked.workspace_position ASC, q.available_at ASC, q.id ASC
      LIMIT ${bounded}
      FOR UPDATE OF q SKIP LOCKED
      FOR SHARE OF destination SKIP LOCKED
    ), candidates AS (
      SELECT q.id,
        q.status AS previous_status,
        q.claim_token AS previous_claim_token,
        destination.enabled AS destination_enabled,
        ranked.workspace_position,
        CASE
          WHEN destination.enabled = false THEN 'cancelled'
          WHEN q.status = 'claimed' AND q.attempt_count >= q.max_attempts THEN 'dead_lettered'
          ELSE 'claimed'
        END AS recovery_status
      FROM locked
      JOIN ranked ON ranked.id = locked.id
      JOIN workspace_notification_deliveries q ON q.id = locked.id
      JOIN workspace_notification_destinations destination
        ON destination.workspace_id = q.workspace_id AND destination.id = q.destination_id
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
      RETURNING d.*, c.previous_status, c.previous_claim_token, c.recovery_status, c.workspace_position
    ), abandoned_attempts AS (
      UPDATE workspace_notification_delivery_attempts attempt
      SET status = 'abandoned',
          completed_at = now(),
          duration_ms = GREATEST(0, floor(extract(epoch FROM (now() - attempt.started_at)) * 1000)::int),
          error_code = CASE
            WHEN updated.recovery_status = 'cancelled' THEN 'destination_disabled'
            WHEN updated.recovery_status = 'dead_lettered' THEN 'worker_lease_expired_attempts_exhausted'
            ELSE 'worker_lease_expired'
          END
      FROM updated
      WHERE updated.previous_status = 'claimed'
        AND attempt.workspace_id = updated.workspace_id
        AND attempt.delivery_id = updated.id
        AND attempt.claim_token = updated.previous_claim_token
        AND attempt.status = 'started'
      RETURNING attempt.id
    ), new_attempts AS (
      INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
      SELECT updated.workspace_id, updated.id,
        COALESCE((
          SELECT max(previous.attempt_number) + 1
          FROM workspace_notification_delivery_attempts previous
          WHERE previous.workspace_id = updated.workspace_id
            AND previous.delivery_id = updated.id
        ), 1),
        updated.attempt_count,
        updated.claim_token, 'started', now()
      FROM updated
      CROSS JOIN (SELECT count(*) FROM abandoned_attempts) abandoned_dependency
      WHERE updated.recovery_status = 'claimed'
      RETURNING id, delivery_id, claim_token
    )
    SELECT updated.*, destination.provider, destination.endpoint_url, destination.encrypted_secret,
      destination.key_version, destination.enabled AS destination_enabled,
      new_attempts.id AS attempt_id
    FROM updated
    JOIN workspace_notification_destinations destination
      ON destination.workspace_id = updated.workspace_id AND destination.id = updated.destination_id
    LEFT JOIN new_attempts
      ON new_attempts.delivery_id = updated.id AND new_attempts.claim_token = updated.claim_token
    ORDER BY updated.workspace_position ASC, updated.available_at ASC, updated.id ASC
  `);
}
import { sql } from "drizzle-orm";
import { getDb } from "../db";

type Rows<T> = { rows?: T[] };

/**
 * Establishes the final authorization boundary before a claimed delivery can
 * access its secret or make an external request. Lock order matches destination
 * mutation: delivery first, destination second.
 */
export async function authorizeIncidentNotificationDelivery(input: {
  id: number;
  attemptId: number;
  claimToken: string;
  encryptedSecret: Buffer;
  keyVersion: string;
}): Promise<"authorized" | "cancelled" | "retrying" | "stale"> {
  const db = getDb();
  return db.transaction(async (tx) => {
    const deliveryResult = await tx.execute(sql`SELECT workspace_id, destination_id, status, claim_token
      FROM workspace_notification_deliveries
      WHERE id=${input.id}
      FOR UPDATE`);
    const delivery = (deliveryResult as unknown as Rows<{
      workspace_id: number | string;
      destination_id: string;
      status: string;
      claim_token: string | null;
    }>).rows?.[0];
    if (!delivery || delivery.status !== "claimed" || delivery.claim_token !== input.claimToken) {
      return "stale" as const;
    }

    const destinationResult = await tx.execute(sql`SELECT enabled, encrypted_secret, key_version
      FROM workspace_notification_destinations
      WHERE workspace_id=${delivery.workspace_id} AND id=${delivery.destination_id}::uuid
      FOR SHARE`);
    const destination = (destinationResult as unknown as Rows<{
      enabled: boolean;
      encrypted_secret: Buffer;
      key_version: string;
    }>).rows?.[0];
    if (!destination) return "stale" as const;

    const attemptResult = await tx.execute(sql`SELECT id
      FROM workspace_notification_delivery_attempts
      WHERE id=${input.attemptId}
        AND workspace_id=${delivery.workspace_id}
        AND delivery_id=${input.id}
        AND claim_token=${input.claimToken}::uuid
        AND status='started'
      FOR UPDATE`);
    const attempt = (attemptResult as unknown as Rows<{ id: number }>).rows?.[0];
    if (!attempt) return "stale" as const;

    if (destination.enabled) {
      // A secret rotation may commit after claim but before this gate. Never
      // dispatch with the stale ciphertext snapshot returned by the claim query.
      const currentSecret = Buffer.from(destination.encrypted_secret);
      if (destination.key_version !== input.keyVersion || !currentSecret.equals(input.encryptedSecret)) {
        await tx.execute(sql`UPDATE workspace_notification_deliveries
          SET status='retrying', claim_token=NULL, claimed_at=NULL,
              attempt_count=GREATEST(0, attempt_count - 1), available_at=now(),
              last_error_code='destination_credentials_rotated', updated_at=now()
          WHERE id=${input.id} AND workspace_id=${delivery.workspace_id}
            AND status='claimed' AND claim_token=${input.claimToken}::uuid`);
        await tx.execute(sql`UPDATE workspace_notification_delivery_attempts
          SET status='abandoned', completed_at=now(),
              duration_ms=GREATEST(0, floor(extract(epoch FROM (now() - started_at)) * 1000)::int),
              error_code='destination_credentials_rotated'
          WHERE id=${input.attemptId} AND workspace_id=${delivery.workspace_id}
            AND delivery_id=${input.id} AND claim_token=${input.claimToken}::uuid
            AND status='started'`);
        return "retrying" as const;
      }
      return "authorized" as const;
    }

    await tx.execute(sql`UPDATE workspace_notification_deliveries
      SET status='cancelled', claim_token=NULL, claimed_at=NULL,
          last_error_code='destination_disabled', updated_at=now()
      WHERE id=${input.id} AND workspace_id=${delivery.workspace_id}
        AND status='claimed' AND claim_token=${input.claimToken}::uuid`);
    await tx.execute(sql`UPDATE workspace_notification_delivery_attempts
      SET status='abandoned', completed_at=now(),
          duration_ms=GREATEST(0, floor(extract(epoch FROM (now() - started_at)) * 1000)::int),
          error_code='destination_disabled'
      WHERE id=${input.attemptId} AND workspace_id=${delivery.workspace_id}
        AND delivery_id=${input.id} AND claim_token=${input.claimToken}::uuid
        AND status='started'`);
    return "cancelled" as const;
  });
}

import {
  isIncidentDeliveryRetryable,
  planIncidentDeliveryRetry,
} from "./incident-notification-policy";
import {
  type IncidentNotificationDestinationConfig,
  type IncidentNotificationPayload,
  type IncidentNotificationSendResult,
} from "./incident-notification-transport";

type DeliveryRow = Record<string, unknown>;
type SettlementInput = {
  id: number;
  claimToken: string;
  status: "succeeded" | "retrying" | "dead_lettered";
  availableAt: Date | null;
  statusCode: number | null;
  errorCode: string | null;
  responseExcerpt: string;
};
export type IncidentNotificationDispatchDependencies = {
  authorize: (input: { id: number; attemptId: number; claimToken: string; encryptedSecret: Buffer; keyVersion: string }) => Promise<"authorized" | "cancelled" | "retrying" | "stale">;
  decrypt: (encryptedSecret: Buffer, context: string) => IncidentNotificationDestinationConfig;
  send: (
    config: IncidentNotificationDestinationConfig,
    provider: string,
    payload: IncidentNotificationPayload,
  ) => Promise<IncidentNotificationSendResult>;
  settle: (input: SettlementInput) => Promise<boolean>;
  now?: () => Date;
};

/**
 * Processes one already-claimed batch. Claims are independent and are dispatched
 * concurrently; every result is settled with its own fencing token. A stale
 * settlement contributes no success/retry/dead-letter counter.
 */
export async function dispatchClaimedIncidentNotificationDeliveries(
  rows: DeliveryRow[],
  dependencies: IncidentNotificationDispatchDependencies,
) {
  const settledOutcomes = await Promise.allSettled(rows.map(async (row) => {
    if (row.recovery_status === "cancelled") return "cancelled" as const;
    if (row.recovery_status === "dead_lettered") return "deadLettered" as const;
    if (row.status !== "claimed") return "ignored" as const;

    const id = Number(row.id);
    const attemptId = Number(row.attempt_id);
    if (!Number.isSafeInteger(attemptId) || attemptId < 1) {
      throw new Error("incident_notification_attempt_missing");
    }
    const workspaceId = Number(row.workspace_id);
    const destinationId = String(row.destination_id);
    const claimToken = String(row.claim_token);
    const provider = String(row.provider);
    const attemptCount = Number(row.attempt_count);
    const maxAttempts = Number(row.max_attempts);

    const authorization = await dependencies.authorize({
      id, attemptId, claimToken,
      encryptedSecret: Buffer.from(row.encrypted_secret as Buffer),
      keyVersion: String(row.key_version),
    });
    if (authorization === "cancelled") return "cancelled" as const;
    if (authorization === "retrying") return "retrying" as const;
    if (authorization === "stale") return "stale" as const;

    let result: IncidentNotificationSendResult;
    let config: IncidentNotificationDestinationConfig | null = null;
    try {
      config = dependencies.decrypt(
        row.encrypted_secret as Buffer,
        `incident-notification:${workspaceId}:${destinationId}`,
      );
    } catch {
      // Invalid or undecryptable destination credentials are permanent failures.
    }

    if (config === null) {
      result = {
        ok: false,
        statusCode: null,
        errorCode: "delivery_configuration_invalid",
        responseExcerpt: "",
      };
    } else {
      // A transport rejection is not evidence of invalid credentials. Treat an
      // unexpected request failure as retryable, matching the pinned transport's
      // normal timeout/socket-error result contract.
      try {
        const payload: IncidentNotificationPayload = {
          deliveryId: String(id),
          destinationId,
          idempotencyKey: String(row.idempotency_key),
          event: String(row.event_type),
          incidentId: String(row.incident_id ?? ""),
          workspaceId,
          occurredAt: new Date(String(row.created_at)).toISOString(),
          data: row.payload as Record<string, unknown>,
        };
        result = await dependencies.send(config, provider, payload);
      } catch {
        result = {
          ok: false,
          statusCode: null,
          errorCode: "request_failed",
          responseExcerpt: "",
        };
      }
    }

    if (result.ok) {
      const settled = await dependencies.settle({
        id, claimToken, status: "succeeded", availableAt: null,
        statusCode: result.statusCode, errorCode: null,
        responseExcerpt: result.responseExcerpt,
      });
      return settled ? "succeeded" as const : "stale" as const;
    }

    const plan = planIncidentDeliveryRetry(
      attemptCount,
      maxAttempts,
      isIncidentDeliveryRetryable(result),
      (dependencies.now ?? (() => new Date()))(),
      result.retryAfterMs ?? null,
    );
    const settled = await dependencies.settle({
      id, claimToken, status: plan.status, availableAt: plan.availableAt,
      statusCode: result.statusCode, errorCode: result.errorCode,
      responseExcerpt: result.responseExcerpt,
    });
    if (!settled) return "stale" as const;
    return plan.status === "retrying" ? "retrying" as const : "deadLettered" as const;
  }));
  // Wait for every in-flight delivery before failing the invocation. This keeps
  // sibling sends from being abandoned merely because one DB settlement failed.
  const rejected = settledOutcomes.find((outcome) => outcome.status === "rejected");
  if (rejected?.status === "rejected") throw rejected.reason;
  const outcomes = settledOutcomes.flatMap((outcome) => outcome.status === "fulfilled" ? [outcome.value] : []);

  return {
    claimed: rows.filter((row) => row.status === "claimed").length,
    reclaimed: rows.filter((row) => row.status === "claimed" && row.previous_status === "claimed").length,
    cancelled: outcomes.filter((outcome) => outcome === "cancelled").length,
    succeeded: outcomes.filter((outcome) => outcome === "succeeded").length,
    retrying: outcomes.filter((outcome) => outcome === "retrying").length,
    deadLettered: outcomes.filter((outcome) => outcome === "deadLettered").length,
    staleSettlements: outcomes.filter((outcome) => outcome === "stale").length,
  };
}

import { and, eq, sql } from "drizzle-orm";
import type { getDb } from "../db";
import {
  automationWebhookDeliveries,
  automationWebhookEndpoints,
  workspaceAutomationDispatches,
  workspaceAutomationSignals,
  workspaceAutomationVersions,
  workspaceAutomations,
} from "../db/schema";

type Database = ReturnType<typeof getDb>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface VerifiedWebhookEndpoint {
  endpointId: string;
  workspaceId: number;
  automationId: string;
  encryptedSecret: Uint8Array;
  keyVersion: string;
}

export interface VerifiedWebhookDelivery {
  endpoint: VerifiedWebhookEndpoint;
  deliveryKey: string;
  eventType: string;
  provider: "ox" | "github";
  timestamp: number;
  occurredAt: Date;
  payload: Record<string, unknown>;
}

/**
 * The webhook timestamp header authenticates freshness, not when the producer
 * observed the event. Producers may include a signed RFC3339 `occurredAt`
 * field in the body. Preserve that time when present; otherwise retain the
 * authenticated timestamp as the best available fallback.
 */
export function resolveWebhookOccurredAt(
  payload: Record<string, unknown>,
  fallback: Date,
): Date | null {
  if (!Number.isFinite(fallback.getTime())) return null;
  if (payload.occurredAt === undefined) return new Date(fallback);
  if (typeof payload.occurredAt !== "string") return null;
  const match = payload.occurredAt.match(
    /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(?:[.]([0-9]{1,9}))?(Z|([+-])([0-9]{2}):([0-9]{2}))$/,
  );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const offsetHour = match[10] === undefined ? 0 : Number(match[10]);
  const offsetMinute = match[11] === undefined ? 0 : Number(match[11]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = month === 2
    ? (leapYear ? 29 : 28)
    : [4, 6, 9, 11].includes(month) ? 30 : 31;

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth
    || hour > 23 || minute > 59 || second > 59
    || offsetHour > 23 || offsetMinute > 59) {
    return null;
  }

  const milliseconds = Date.parse(payload.occurredAt);
  return Number.isFinite(milliseconds) ? new Date(milliseconds) : null;
}

/**
 * Persist a webhook only after the HTTP adapter has authenticated the exact
 * raw body and resolved the endpoint's signing secret. This function owns
 * the transactional delivery/signal/dispatch boundary; keep it inside the
 * same transaction so concurrent retries cannot leave partial intake state.
 */
export async function recordAuthenticatedWebhookDelivery(
  tx: Transaction,
  input: VerifiedWebhookDelivery,
) {
  const { endpoint, deliveryKey, eventType, timestamp, occurredAt, payload } = input;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${endpoint.endpointId}, 0))`);

  const [current] = await tx.select({
    workspaceId: automationWebhookEndpoints.workspaceId,
    automationId: automationWebhookEndpoints.automationId,
    revokedAt: automationWebhookEndpoints.revokedAt,
    encryptedSecret: automationWebhookEndpoints.encryptedSecret,
    keyVersion: automationWebhookEndpoints.keyVersion,
  }).from(automationWebhookEndpoints)
    .where(eq(automationWebhookEndpoints.endpointId, endpoint.endpointId))
    .for("update")
    .limit(1);

  if (!current || current.workspaceId !== endpoint.workspaceId
    || current.automationId !== endpoint.automationId
    || current.revokedAt || current.keyVersion !== endpoint.keyVersion
    || !Buffer.from(current.encryptedSecret).equals(Buffer.from(endpoint.encryptedSecret))) {
    return { error: "revoked" as const };
  }

  const [automation] = await tx.select({
    status: workspaceAutomations.status,
    currentVersion: workspaceAutomations.currentVersion,
    triggerType: workspaceAutomations.triggerType,
    triggerConfig: workspaceAutomations.triggerConfig,
  }).from(workspaceAutomations).where(and(
    eq(workspaceAutomations.id, endpoint.automationId),
    eq(workspaceAutomations.workspaceId, endpoint.workspaceId),
  )).limit(1);

  if (!automation || automation.status !== "active"
    || !["webhook", "integration_event"].includes(automation.triggerType)) {
    return { error: "inactive" as const };
  }

  if (automation.triggerType === "integration_event") {
    const config = automation.triggerConfig;
    if (!isRecord(config) || !Array.isArray(config.eventTypes) || !config.eventTypes.includes(eventType)) {
      return { error: "event_not_subscribed" as const };
    }
    if (input.provider === "github" && config.connectorId !== "github") {
      return { error: "provider_mismatch" as const };
    }
    if (input.provider === "ox" && config.connectorId === "github") {
      return { error: "provider_signature_required" as const };
    }
  } else if (input.provider === "github" || automation.triggerType !== "webhook") {
    return { error: "provider_mismatch" as const };
  }

  const [version] = await tx.select({
    snapshot: workspaceAutomationVersions.snapshot,
  }).from(workspaceAutomationVersions).where(and(
    eq(workspaceAutomationVersions.workspaceId, endpoint.workspaceId),
    eq(workspaceAutomationVersions.automationId, endpoint.automationId),
    eq(workspaceAutomationVersions.version, automation.currentVersion),
  )).limit(1);

  const recent = await tx.execute(sql`select count(*)::int as count
    from automation_webhook_deliveries
    where endpoint_id = ${endpoint.endpointId}
      and received_at >= now() - interval '1 minute'`);

  if (Number((recent.rows[0] as { count?: number } | undefined)?.count ?? 0) >= 120) {
    return { error: "rate_limited" as const };
  }
  if (!version || !isRecord(version.snapshot)) return { error: "version_missing" as const };

  const [delivery] = await tx.insert(automationWebhookDeliveries).values({
    workspaceId: endpoint.workspaceId,
    endpointId: endpoint.endpointId,
    deliveryKey,
  }).onConflictDoNothing().returning({ id: automationWebhookDeliveries.id });

  if (!delivery) return { duplicate: true as const };

  const [signal] = await tx.insert(workspaceAutomationSignals).values({
    workspaceId: endpoint.workspaceId,
    automationId: endpoint.automationId,
    triggerId: endpoint.endpointId,
    triggerType: automation.triggerType,
    schemaVersion: 1,
    eventType,
    sourceId: automation.triggerType === "integration_event"
      ? "integration:" + String(isRecord(automation.triggerConfig) ? automation.triggerConfig.connectorId : "unknown")
      : "webhook:" + endpoint.endpointId,
    occurredAt,
    deduplicationKey: deliveryKey,
    provenance: "signed_webhook",
    payload: { body: payload, deliveryId: deliveryKey, receivedTimestamp: timestamp },
    status: "matched",
  }).onConflictDoNothing().returning({
    id: workspaceAutomationSignals.id,
    correlationId: workspaceAutomationSignals.correlationId,
    occurredAt: workspaceAutomationSignals.occurredAt,
    receivedAt: workspaceAutomationSignals.receivedAt,
  });

  if (!signal) return { duplicate: true as const };

  const [dispatch] = await tx.insert(workspaceAutomationDispatches).values({
    workspaceId: endpoint.workspaceId,
    signalId: signal.id,
    automationId: endpoint.automationId,
    automationVersion: automation.currentVersion,
    idempotencyKey: "webhook:" + deliveryKey,
    definitionSnapshot: version.snapshot,
  }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });

  if (!dispatch) return { duplicate: true as const };

  await tx.update(automationWebhookDeliveries).set({ signalId: signal.id })
    .where(eq(automationWebhookDeliveries.id, delivery.id));
  await tx.update(automationWebhookEndpoints).set({
    lastReceivedAt: new Date(),
    updatedAt: new Date(),
  }).where(eq(automationWebhookEndpoints.endpointId, endpoint.endpointId));

  return {
    accepted: true as const,
    signalId: signal.id,
    correlationId: signal.correlationId,
    occurredAt: signal.occurredAt.toISOString(),
    receivedAt: signal.receivedAt.toISOString(),
    deliveryLagMs: signal.receivedAt.getTime() - signal.occurredAt.getTime(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

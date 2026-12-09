import "server-only";

import { and, eq } from "drizzle-orm";
import type { getDb } from "@/lib/db";
import {
  workspaceAutomationDispatches,
  workspaceAutomationSignals,
  workspaceAutomationVersions,
  workspaceAutomations,
  workspaceAgentRuns,
} from "@/lib/db/schema";
import { isTrustedInternalEventProducer, nextInternalEventDepth } from "../../../../packages/agent-runtime/src/internal-event-producers";
import {
  internalEventRunIdempotencyKey,
  MAX_INTERNAL_EVENT_DEPTH,
  resolveInternalEventSubscriptions,
} from "../../../../packages/agent-runtime/src/automation-resolver";

type Database = ReturnType<typeof getDb>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface TrustedInternalEvent {
  workspaceId: number;
  producer: string;
  eventType: string;
  sourceId: string;
  deduplicationKey: string;
  payload: Record<string, unknown>;
  occurredAt?: Date;
  causationId?: string;
  correlationId?: string;
  depth?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Accepts only server-originated domain events. Never expose this function
 * through a route that accepts workspaceId, producer, or provenance from a client.
 * Call it inside the same transaction as the domain mutation whenever possible.
 */
export async function recordTrustedInternalEvent(
  tx: Transaction,
  input: TrustedInternalEvent,
) {
  const depth = input.depth ?? 0;
  const payloadSize = new TextEncoder().encode(JSON.stringify(input.payload)).byteLength;
  if (
    !Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0
    || !isTrustedInternalEventProducer(input.producer, input.eventType)
    || !/^[a-z][a-z0-9_.-]{2,119}$/.test(input.eventType)
    || !/^[A-Za-z0-9._:-]{8,160}$/.test(input.deduplicationKey)
    || typeof input.sourceId !== "string" || input.sourceId.length < 1 || input.sourceId.length > 160
    || !isRecord(input.payload) || payloadSize > 16 * 1024
    || !Number.isSafeInteger(depth) || depth < 0 || depth >= MAX_INTERNAL_EVENT_DEPTH
    || (input.causationId !== undefined && !/^[0-9a-f-]{36}$/i.test(input.causationId))
    || (input.correlationId !== undefined && !/^[0-9a-f-]{36}$/i.test(input.correlationId))
    || (input.occurredAt !== undefined && !Number.isFinite(input.occurredAt.getTime()))
  ) {
    throw new Error("invalid_trusted_internal_event");
  }

  const [signal] = await tx.insert(workspaceAutomationSignals).values({
    workspaceId: input.workspaceId,
    triggerId: input.producer,
    triggerType: "internal_event",
    schemaVersion: 1,
    eventType: input.eventType,
    sourceId: input.sourceId,
    occurredAt: input.occurredAt ?? new Date(),
    deduplicationKey: input.deduplicationKey,
    correlationId: input.correlationId,
    causationId: input.causationId,
    depth,
    provenance: "internal",
    payload: input.payload,
    status: "received",
  }).onConflictDoNothing().returning({
    id: workspaceAutomationSignals.id,
    workspaceId: workspaceAutomationSignals.workspaceId,
    eventType: workspaceAutomationSignals.eventType,
    depth: workspaceAutomationSignals.depth,
    correlationId: workspaceAutomationSignals.correlationId,
  });

  if (!signal) {
    const [existing] = await tx.select({ id: workspaceAutomationSignals.id, correlationId: workspaceAutomationSignals.correlationId })
      .from(workspaceAutomationSignals)
      .where(and(
        eq(workspaceAutomationSignals.workspaceId, input.workspaceId),
        eq(workspaceAutomationSignals.triggerId, input.producer),
        eq(workspaceAutomationSignals.deduplicationKey, input.deduplicationKey),
      )).limit(1);
    return { signalId: existing?.id ?? null, correlationId: existing?.correlationId ?? null, duplicate: true, dispatchesCreated: 0 };
  }

  const subscriptions = await tx.select({
    id: workspaceAutomations.id,
    workspaceId: workspaceAutomations.workspaceId,
    status: workspaceAutomations.status,
    triggerType: workspaceAutomations.triggerType,
    currentVersion: workspaceAutomations.currentVersion,
    triggerConfig: workspaceAutomations.triggerConfig,
  }).from(workspaceAutomations).where(and(
    eq(workspaceAutomations.workspaceId, input.workspaceId),
    eq(workspaceAutomations.status, "active"),
    eq(workspaceAutomations.triggerType, "internal_event"),
  ));

  const matches = resolveInternalEventSubscriptions(signal, subscriptions);
  let dispatchesCreated = 0;
  for (const match of matches) {
    const [version] = await tx.select({
      snapshot: workspaceAutomationVersions.snapshot,
    }).from(workspaceAutomationVersions).where(and(
      eq(workspaceAutomationVersions.workspaceId, input.workspaceId),
      eq(workspaceAutomationVersions.automationId, match.automationId),
      eq(workspaceAutomationVersions.version, match.version),
    )).limit(1);
    if (!version || !isRecord(version.snapshot)) continue;

    const idempotencyKey = internalEventRunIdempotencyKey(signal.id, match.automationId);
    const inserted = await tx.insert(workspaceAutomationDispatches).values({
      workspaceId: input.workspaceId,
      signalId: signal.id,
      automationId: match.automationId,
      automationVersion: match.version,
      idempotencyKey,
      definitionSnapshot: version.snapshot,
    }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });
    if (inserted.length) dispatchesCreated += 1;
  }

  await tx.update(workspaceAutomationSignals).set({
    status: dispatchesCreated > 0 ? "matched" : "ignored",
  }).where(and(
    eq(workspaceAutomationSignals.id, signal.id),
    eq(workspaceAutomationSignals.workspaceId, input.workspaceId),
  ));

  return { signalId: signal.id, correlationId: signal.correlationId, duplicate: false, dispatchesCreated };
}


/**
 * Records an agent terminal transition as a trusted domain event in the same
 * transaction as the run state change. Automation-originated runs inherit
 * causation and increment depth to prevent unbounded event feedback loops.
 */
export async function recordAgentRunLifecycleEvent(
  tx: Transaction,
  input: {
    workspaceId: number;
    runId: number;
    eventType: "agent.run.succeeded" | "agent.run.failed" | "agent.run.cancelled";
    payload?: Record<string, unknown>;
  },
) {
  const [run] = await tx.select({
    inputSnapshot: workspaceAgentRuns.inputSnapshot,
  }).from(workspaceAgentRuns).where(and(
    eq(workspaceAgentRuns.id, input.runId),
    eq(workspaceAgentRuns.workspaceId, input.workspaceId),
  )).limit(1);

  const snapshot = run?.inputSnapshot;
  const execution = isRecord(snapshot) && isRecord(snapshot.automationExecution)
    ? snapshot.automationExecution
    : null;
  const parentSignalId = execution && typeof execution.signalId === "string"
    ? execution.signalId
    : undefined;
  const parentCorrelationId = execution && typeof execution.correlationId === "string"
    ? execution.correlationId
    : undefined;
  const parentDepth = execution && Number.isSafeInteger(execution.depth)
    ? Number(execution.depth)
    : 0;
  const depth = nextInternalEventDepth(parentDepth);
  if (depth === null) {
    return { signalId: null, duplicate: false, dispatchesCreated: 0, suppressed: "max_event_depth" as const };
  }

  return recordTrustedInternalEvent(tx, {
    workspaceId: input.workspaceId,
    producer: "agent.lifecycle",
    eventType: input.eventType,
    sourceId: String(input.runId),
    deduplicationKey: `${input.eventType}:${input.runId}`,
    ...(parentSignalId ? { causationId: parentSignalId } : {}),
    ...(parentCorrelationId ? { correlationId: parentCorrelationId } : {}),
    depth,
    payload: { runId: input.runId, ...(input.payload ?? {}) },
  });
}

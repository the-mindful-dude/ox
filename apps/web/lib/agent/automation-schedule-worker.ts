import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  workspaceAutomationDispatches,
  workspaceAutomationScheduleCursors,
  workspaceAutomationSignals,
  workspaceAutomationVersions,
  workspaceAutomations,
} from "@/lib/db/schema";
import { evaluateAutomationSchedule, parseAutomationScheduleConfig } from "./automation-schedule";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function processDueScheduleTriggers(now = new Date()) {
  const db = getDb();
  const candidates = await db.select({
    id: workspaceAutomations.id,
    workspaceId: workspaceAutomations.workspaceId,
    currentVersion: workspaceAutomations.currentVersion,
    triggerConfig: workspaceAutomations.triggerConfig,
  }).from(workspaceAutomations).where(and(
    eq(workspaceAutomations.status, "active"),
    eq(workspaceAutomations.triggerType, "schedule"),
  )).limit(200);

  let evaluated = 0, enqueued = 0, missed = 0, skipped = 0;
  for (const automation of candidates) {
    const schedule = parseAutomationScheduleConfig(automation.triggerConfig);
    if (!schedule) { skipped++; continue; }

    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${automation.workspaceId + ":" + automation.id}, 0))`);
      const [current] = await tx.select({
        status: workspaceAutomations.status,
        currentVersion: workspaceAutomations.currentVersion,
      }).from(workspaceAutomations).where(and(
        eq(workspaceAutomations.id, automation.id),
        eq(workspaceAutomations.workspaceId, automation.workspaceId),
      )).for("update").limit(1);
      if (!current || current.status !== "active" || current.currentVersion !== automation.currentVersion) {
        return "skipped" as const;
      }

      const [cursor] = await tx.select({
        lastEvaluatedAt: workspaceAutomationScheduleCursors.lastEvaluatedAt,
      }).from(workspaceAutomationScheduleCursors).where(and(
        eq(workspaceAutomationScheduleCursors.workspaceId, automation.workspaceId),
        eq(workspaceAutomationScheduleCursors.automationId, automation.id),
      )).for("update").limit(1);

      // A schedule without a cursor still needs a bounded catch-up window.
      // Starting at now - 1 minute misses the previous daily slot whenever
      // the first worker tick does not coincide with the configured minute.
      const after = cursor?.lastEvaluatedAt ?? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
      const evaluation = evaluateAutomationSchedule({ config: schedule, after, through: now });
      await tx.insert(workspaceAutomationScheduleCursors).values({
        workspaceId: automation.workspaceId,
        automationId: automation.id,
        lastEvaluatedAt: now,
        updatedAt: now,
      }).onConflictDoUpdate({
        target: [workspaceAutomationScheduleCursors.workspaceId, workspaceAutomationScheduleCursors.automationId],
        set: { lastEvaluatedAt: now, updatedAt: now },
      });

      if (evaluation.status === "not_due") return "evaluated" as const;

      const [version] = await tx.select({
        snapshot: workspaceAutomationVersions.snapshot,
      }).from(workspaceAutomationVersions).where(and(
        eq(workspaceAutomationVersions.workspaceId, automation.workspaceId),
        eq(workspaceAutomationVersions.automationId, automation.id),
        eq(workspaceAutomationVersions.version, current.currentVersion),
      )).limit(1);
      if (!version || !isRecord(version.snapshot)) return "skipped" as const;

      const slotKey = schedule.mode === "once"
        ? "schedule:once:" + schedule.runAt
        : "schedule:" + evaluation.slot.toISOString();
      const missedSchedule = evaluation.status === "missed";
      const [signal] = await tx.insert(workspaceAutomationSignals).values({
        workspaceId: automation.workspaceId,
        automationId: automation.id,
        triggerId: automation.id,
        triggerType: "schedule",
        schemaVersion: 1,
        eventType: missedSchedule ? "automation.schedule_missed" : "automation.schedule_due",
        sourceId: "schedule:" + automation.id,
        occurredAt: evaluation.slot,
        deduplicationKey: slotKey,
        provenance: "internal",
        payload: {
          scheduleMode: schedule.mode,
          scheduleSlot: evaluation.slot.toISOString(),
          timezone: schedule.timezone,
          ...(schedule.mode === "once" ? { missedRunPolicy: schedule.missedRunPolicy } : {
            expression: schedule.expression,
            missedRunPolicy: schedule.missedRunPolicy,
          }),
          ...(missedSchedule ? {
            missed: true,
            missedReason: "grace_period_exceeded",
            gracePeriodMinutes: schedule.gracePeriodMinutes,
          } : {}),
        },
        status: missedSchedule ? "ignored" : "matched",
      }).onConflictDoNothing().returning({ id: workspaceAutomationSignals.id });

      if (missedSchedule) return "missed" as const;
      if (!signal) return "evaluated" as const;

      const [dispatch] = await tx.insert(workspaceAutomationDispatches).values({
        workspaceId: automation.workspaceId,
        signalId: signal.id,
        automationId: automation.id,
        automationVersion: current.currentVersion,
        idempotencyKey: slotKey,
        definitionSnapshot: version.snapshot,
      }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });
      return dispatch ? "enqueued" as const : "evaluated" as const;
    });

    evaluated++;
    if (outcome === "enqueued") enqueued++;
    if (outcome === "missed") missed++;
    if (outcome === "skipped") skipped++;
  }

  return { evaluated, enqueued, missed, skipped, cadence: "daily_schedule_evaluation" as const };
}

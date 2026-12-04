import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAutomationDispatches, workspaceAutomationScheduleCursors, workspaceAutomationSignals, workspaceAutomationVersions, workspaceAutomations } from "@/lib/db/schema";
import { latestDueCronSlot } from "./automation-schedule";
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
export async function processDueScheduleTriggers(now = new Date()) {
  const db = getDb();
  const candidates = await db.select({ id: workspaceAutomations.id, workspaceId: workspaceAutomations.workspaceId, currentVersion: workspaceAutomations.currentVersion, triggerConfig: workspaceAutomations.triggerConfig }).from(workspaceAutomations).where(and(eq(workspaceAutomations.status, "active"), eq(workspaceAutomations.triggerType, "schedule"))).limit(200);
  let evaluated = 0, enqueued = 0, skipped = 0;
  for (const automation of candidates) {
    const config = automation.triggerConfig;
    if (!isRecord(config) || typeof config.expression !== "string" || typeof config.timezone !== "string") { skipped++; continue; }
    const expression = config.expression;
    const timezone = config.timezone;
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${automation.workspaceId + ":" + automation.id}, 0))`);
      const [current] = await tx.select({ status: workspaceAutomations.status, currentVersion: workspaceAutomations.currentVersion }).from(workspaceAutomations).where(and(eq(workspaceAutomations.id, automation.id), eq(workspaceAutomations.workspaceId, automation.workspaceId))).for("update").limit(1);
      if (!current || current.status !== "active" || current.currentVersion !== automation.currentVersion) return "skipped" as const;
      const [cursor] = await tx.select({ lastEvaluatedAt: workspaceAutomationScheduleCursors.lastEvaluatedAt }).from(workspaceAutomationScheduleCursors).where(and(eq(workspaceAutomationScheduleCursors.workspaceId, automation.workspaceId), eq(workspaceAutomationScheduleCursors.automationId, automation.id))).for("update").limit(1);
      const after = cursor?.lastEvaluatedAt ?? new Date(now.getTime() - 60000);
      const slot = latestDueCronSlot({ expression, timezone, after, through: now, maxLookbackMinutes: 1440 });
      await tx.insert(workspaceAutomationScheduleCursors).values({ workspaceId: automation.workspaceId, automationId: automation.id, lastEvaluatedAt: now, updatedAt: now }).onConflictDoUpdate({ target: [workspaceAutomationScheduleCursors.workspaceId, workspaceAutomationScheduleCursors.automationId], set: { lastEvaluatedAt: now, updatedAt: now } });
      if (!slot) return "evaluated" as const;
      const [version] = await tx.select({ snapshot: workspaceAutomationVersions.snapshot }).from(workspaceAutomationVersions).where(and(eq(workspaceAutomationVersions.workspaceId, automation.workspaceId), eq(workspaceAutomationVersions.automationId, automation.id), eq(workspaceAutomationVersions.version, current.currentVersion))).limit(1);
      if (!version || !isRecord(version.snapshot)) return "skipped" as const;
      const slotKey = "schedule:" + slot.toISOString();
      const [signal] = await tx.insert(workspaceAutomationSignals).values({ workspaceId: automation.workspaceId, automationId: automation.id, triggerId: automation.id, triggerType: "schedule", schemaVersion: 1, eventType: "automation.schedule_due", sourceId: "schedule:" + automation.id, occurredAt: slot, deduplicationKey: slotKey, provenance: "internal", payload: { scheduleSlot: slot.toISOString(), timezone, expression }, status: "matched" }).onConflictDoNothing().returning({ id: workspaceAutomationSignals.id });
      if (!signal) return "evaluated" as const;
      const [dispatch] = await tx.insert(workspaceAutomationDispatches).values({ workspaceId: automation.workspaceId, signalId: signal.id, automationId: automation.id, automationVersion: current.currentVersion, idempotencyKey: slotKey, definitionSnapshot: version.snapshot }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });
      return dispatch ? "enqueued" as const : "evaluated" as const;
    });
    evaluated++; if (outcome === "enqueued") enqueued++; if (outcome === "skipped") skipped++;
  }
  return { evaluated, enqueued, skipped, cadence: "daily_latest_due_slot" as const };
}
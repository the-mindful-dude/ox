import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { getDb } from "@/lib/db";
import { workspaceAutomationDispatches, workspaceAutomationMonitorCursors, workspaceAutomationMonitorObservations, workspaceAutomationSignals, workspaceAutomationVersions, workspaceAutomations } from "@/lib/db/schema";
import { fingerprintMonitorEntry, matchesMonitorCondition, type MonitorEntry } from "./automation-monitor-matching";
import { isMonitorQuietPeriodActive, shouldEmitMonitorSignal } from "./automation-monitor-state";
type Database = ReturnType<typeof getDb>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const MAX_MONITOR_DISPATCHES_PER_SCAN = 20;
export async function enqueueMonitorConditionMatches(tx: Transaction, input: { workspaceId: number; sourceId: number; runId: number; entries: MonitorEntry[] }) {
  const automations = await tx.select({ id: workspaceAutomations.id, currentVersion: workspaceAutomations.currentVersion, triggerConfig: workspaceAutomations.triggerConfig }).from(workspaceAutomations).where(and(eq(workspaceAutomations.workspaceId, input.workspaceId), eq(workspaceAutomations.status, "active"), eq(workspaceAutomations.triggerType, "monitor_condition")));
  let enqueued = 0;
  let baselined = 0;
  let quietPeriodSuppressed = 0;

  for (const automation of automations) {
    const config = automation.triggerConfig;
    if (config.sourceId !== input.sourceId) continue;
    const quietPeriodMinutes = Number.isSafeInteger(config.quietPeriodMinutes)
      ? Math.min(10080, Math.max(0, Number(config.quietPeriodMinutes))) : 0;
    const baselineMode = config.baselineMode === "suppress_existing" ? "suppress_existing" : "emit_existing";

    const [version] = await tx.select({ snapshot: workspaceAutomationVersions.snapshot }).from(workspaceAutomationVersions).where(and(
      eq(workspaceAutomationVersions.workspaceId, input.workspaceId),
      eq(workspaceAutomationVersions.automationId, automation.id),
      eq(workspaceAutomationVersions.version, automation.currentVersion),
    )).limit(1);
    if (!version || !version.snapshot || typeof version.snapshot !== "object" || Array.isArray(version.snapshot)) continue;

    await tx.insert(workspaceAutomationMonitorCursors).values({
      workspaceId: input.workspaceId, automationId: automation.id, sourceId: input.sourceId, quietPeriodMinutes,
    }).onConflictDoNothing();
    const [cursor] = await tx.select().from(workspaceAutomationMonitorCursors).where(and(
      eq(workspaceAutomationMonitorCursors.workspaceId, input.workspaceId),
      eq(workspaceAutomationMonitorCursors.automationId, automation.id),
      eq(workspaceAutomationMonitorCursors.sourceId, input.sourceId),
    )).for("update").limit(1);
    if (!cursor) continue;

    // Keep the fingerprint ledger bounded without putting a large delete on the ingestion transaction.
    await tx.execute(sql`
      DELETE FROM workspace_automation_monitor_observations
      WHERE ctid IN (
        SELECT ctid FROM workspace_automation_monitor_observations
        WHERE workspace_id = ${input.workspaceId}
          AND automation_id = ${automation.id}
          AND source_id = ${input.sourceId}
          AND last_seen_at < now() - interval '90 days'
        ORDER BY last_seen_at ASC
        LIMIT 500
      )
    `);

    const needsBaseline = cursor.baselineVersion !== automation.currentVersion || !cursor.baselineCompletedAt;
    let lastSignalAt = needsBaseline ? null : cursor.lastSignalAt;
    if (needsBaseline) {
      await tx.update(workspaceAutomationMonitorCursors).set({
        baselineVersion: automation.currentVersion,
        baselineCompletedAt: new Date(),
        lastSignalAt: null,
        quietPeriodMinutes,
        updatedAt: new Date(),
      }).where(and(
        eq(workspaceAutomationMonitorCursors.workspaceId, input.workspaceId),
        eq(workspaceAutomationMonitorCursors.automationId, automation.id),
        eq(workspaceAutomationMonitorCursors.sourceId, input.sourceId),
      ));
    } else if (cursor.quietPeriodMinutes !== quietPeriodMinutes) {
      await tx.update(workspaceAutomationMonitorCursors).set({ quietPeriodMinutes, updatedAt: new Date() }).where(and(
        eq(workspaceAutomationMonitorCursors.workspaceId, input.workspaceId),
        eq(workspaceAutomationMonitorCursors.automationId, automation.id),
        eq(workspaceAutomationMonitorCursors.sourceId, input.sourceId),
      ));
    }

    let observedThisRun = 0;
    let baselinedThisRun = 0;
    let suppressedThisRun = 0;
    let lastSuppressedAt: Date | null = null;
    let dispatchedThisAutomation = 0;
    let baselinePending = false;
    for (const entry of input.entries) {
      // Leave unprocessed entries out of the fingerprint ledger so a later scan can admit them.
      if (dispatchedThisAutomation >= MAX_MONITOR_DISPATCHES_PER_SCAN) break;
      observedThisRun += 1;
      const fingerprint = fingerprintMonitorEntry(entry);
      const [observation] = await tx.select({ contentHash: workspaceAutomationMonitorObservations.contentHash }).from(workspaceAutomationMonitorObservations).where(and(
        eq(workspaceAutomationMonitorObservations.workspaceId, input.workspaceId),
        eq(workspaceAutomationMonitorObservations.automationId, automation.id),
        eq(workspaceAutomationMonitorObservations.sourceId, input.sourceId),
        eq(workspaceAutomationMonitorObservations.externalId, entry.externalId),
      )).for("update").limit(1);
      const isChanged = !observation || observation.contentHash !== fingerprint;
      if (observation) {
        await tx.update(workspaceAutomationMonitorObservations).set({ contentHash: fingerprint, lastSeenAt: new Date() }).where(and(
          eq(workspaceAutomationMonitorObservations.workspaceId, input.workspaceId),
          eq(workspaceAutomationMonitorObservations.automationId, automation.id),
          eq(workspaceAutomationMonitorObservations.sourceId, input.sourceId),
          eq(workspaceAutomationMonitorObservations.externalId, entry.externalId),
        ));
      } else {
        await tx.insert(workspaceAutomationMonitorObservations).values({
          workspaceId: input.workspaceId, automationId: automation.id, sourceId: input.sourceId,
          externalId: entry.externalId, contentHash: fingerprint,
        });
      }

      const matched = matchesMonitorCondition(config, input.sourceId, entry);
      const quietPeriodActive = isMonitorQuietPeriodActive(lastSignalAt, quietPeriodMinutes, new Date());
      if (needsBaseline && baselineMode === "suppress_existing") {
        baselined += 1;
        baselinedThisRun += 1;
      }
      if (!shouldEmitMonitorSignal({
        matched, changed: isChanged, needsBaseline, baselineMode, quietPeriodActive,
      })) {
        const suppressionReason = needsBaseline && baselineMode === "suppress_existing"
          ? "baseline" : matched && quietPeriodActive ? "quiet_period" : null;
        if (suppressionReason) {
          const occurredAt = new Date();
          const deduplicationKey = "monitor-observation:" + createHash("sha256")
            .update([automation.id, input.sourceId, input.runId, entry.externalId, fingerprint, suppressionReason].join(":"))
            .digest("hex");
          await tx.insert(workspaceAutomationSignals).values({
            workspaceId: input.workspaceId, automationId: automation.id, triggerId: automation.id,
            triggerType: "monitor_condition", schemaVersion: 1,
            eventType: suppressionReason === "baseline" ? "monitor.baseline_observed" : "monitor.quiet_period_suppressed",
            sourceId: "research-item:" + entry.externalId.slice(0, 120), occurredAt,
            deduplicationKey, provenance: "trusted_monitor",
            payload: {
              sourceId: input.sourceId, runId: input.runId, automationVersion: automation.currentVersion,
              externalId: entry.externalId, title: entry.title.slice(0, 500), contentHash: fingerprint,
              reason: suppressionReason, matched,
            },
            status: "ignored",
          }).onConflictDoNothing();
          if (suppressionReason === "quiet_period") {
            quietPeriodSuppressed += 1;
            suppressedThisRun += 1;
            lastSuppressedAt = occurredAt;
          }
        }
        continue;
      }

      const deduplicationKey = "monitor:" + createHash("sha256").update([automation.id, automation.currentVersion, input.sourceId, entry.externalId, fingerprint].join(":")).digest("hex");
      const [signal] = await tx.insert(workspaceAutomationSignals).values({
        workspaceId: input.workspaceId, automationId: automation.id, triggerId: automation.id,
        triggerType: "monitor_condition", schemaVersion: 1, eventType: "monitor.condition_matched",
        sourceId: "research-item:" + entry.externalId.slice(0, 120), occurredAt: new Date(),
        deduplicationKey, provenance: "trusted_monitor",
        payload: { sourceId: input.sourceId, runId: input.runId, automationVersion: automation.currentVersion, externalId: entry.externalId, title: entry.title.slice(0, 500), contentHash: fingerprint },
        status: "matched",
      }).onConflictDoNothing().returning({ id: workspaceAutomationSignals.id });
      if (!signal) continue;
      const [dispatch] = await tx.insert(workspaceAutomationDispatches).values({
        workspaceId: input.workspaceId, signalId: signal.id, automationId: automation.id,
        automationVersion: automation.currentVersion, idempotencyKey: deduplicationKey,
        definitionSnapshot: version.snapshot,
      }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });
      if (dispatch) {
        enqueued += 1;
        dispatchedThisAutomation += 1;
        lastSignalAt = new Date();
        await tx.update(workspaceAutomationMonitorCursors).set({ lastSignalAt, updatedAt: lastSignalAt }).where(and(
          eq(workspaceAutomationMonitorCursors.workspaceId, input.workspaceId),
          eq(workspaceAutomationMonitorCursors.automationId, automation.id),
          eq(workspaceAutomationMonitorCursors.sourceId, input.sourceId),
        ));
      }
    }
    baselinePending = needsBaseline
      && dispatchedThisAutomation >= MAX_MONITOR_DISPATCHES_PER_SCAN
      && observedThisRun < input.entries.length;
    const observedAt = new Date();
    await tx.update(workspaceAutomationMonitorCursors).set({
      ...(needsBaseline ? { baselineCompletedAt: baselinePending ? null : observedAt } : {}),
      observedEntryCount: sql`${workspaceAutomationMonitorCursors.observedEntryCount} + ${observedThisRun}`,
      baselineEntryCount: sql`${workspaceAutomationMonitorCursors.baselineEntryCount} + ${baselinedThisRun}`,
      quietPeriodSuppressedCount: sql`${workspaceAutomationMonitorCursors.quietPeriodSuppressedCount} + ${suppressedThisRun}`,
      lastObservedAt: observedAt,
      ...(lastSuppressedAt ? { lastSuppressedAt } : {}),
      updatedAt: observedAt,
    }).where(and(
      eq(workspaceAutomationMonitorCursors.workspaceId, input.workspaceId),
      eq(workspaceAutomationMonitorCursors.automationId, automation.id),
      eq(workspaceAutomationMonitorCursors.sourceId, input.sourceId),
    ));
  }
  return { enqueued, baselined, quietPeriodSuppressed };
}

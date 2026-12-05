import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAutomations, workspaceMonitorSloEvents, workspaceMonitorSloStates, workspaceMonitorSlos, workspaceMembers, workspaceNotificationPreferences } from "@/lib/db/schema";
import { enqueueIncidentNotification, type IncidentNotificationEvent } from "@/lib/agent/incident-notifications";
import { evaluateSlo, sloStateTransitionEvents, type SloBudgetState } from "@/lib/agent/monitor-slo-policy";

type Counts = {
  total_checks: number | string;
  good_checks: number | string;
  fast_total: number | string;
  fast_good: number | string;
  slow_total: number | string;
  slow_good: number | string;
};

const EVENT_COPY: Record<string, string> = {
  "monitor.slo.budget_warning": "SLO error budget crossed its warning threshold",
  "monitor.slo.budget_critical": "SLO error budget crossed its critical threshold",
  "monitor.slo.budget_exhausted": "SLO error budget is exhausted",
  "monitor.slo.budget_recovered": "SLO error budget returned below its alert threshold",
  "monitor.slo.fast_burn_started": "SLO fast error-budget burn detected",
  "monitor.slo.fast_burn_recovered": "SLO fast error-budget burn recovered",
  "monitor.slo.slow_burn_started": "SLO slow error-budget burn detected",
  "monitor.slo.slow_burn_recovered": "SLO slow error-budget burn recovered",
};

function numberValue(value: number | string) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export async function processMonitorSloEvaluations(limit = 50) {
  const db = getDb();
  const bounded = Math.max(1, Math.min(limit, 100));
  const slos = await db.select({
    id: workspaceMonitorSlos.id,
    workspaceId: workspaceMonitorSlos.workspaceId,
    automationId: workspaceMonitorSlos.automationId,
    name: workspaceMonitorSlos.name,
    sliType: workspaceMonitorSlos.sliType,
    objectiveBasisPoints: workspaceMonitorSlos.objectiveBasisPoints,
    rollingWindowDays: workspaceMonitorSlos.rollingWindowDays,
    latencyThresholdMs: workspaceMonitorSlos.latencyThresholdMs,
    warningBudgetPercent: workspaceMonitorSlos.warningBudgetPercent,
    criticalBudgetPercent: workspaceMonitorSlos.criticalBudgetPercent,
    fastBurnRateThresholdMilli: workspaceMonitorSlos.fastBurnRateThresholdMilli,
    slowBurnRateThresholdMilli: workspaceMonitorSlos.slowBurnRateThresholdMilli,
    fastBurnMinimumSamples: workspaceMonitorSlos.fastBurnMinimumSamples,
    slowBurnMinimumSamples: workspaceMonitorSlos.slowBurnMinimumSamples,
    excludeMaintenance: workspaceMonitorSlos.excludeMaintenance,
  }).from(workspaceMonitorSlos)
    .innerJoin(workspaceAutomations, and(
      eq(workspaceAutomations.workspaceId, workspaceMonitorSlos.workspaceId),
      eq(workspaceAutomations.id, workspaceMonitorSlos.automationId),
      eq(workspaceAutomations.status, "active"),
      eq(workspaceAutomations.triggerType, "monitor_condition"),
    ))
    .where(and(
      eq(workspaceMonitorSlos.enabled, true),
      sql`${workspaceAutomations.triggerConfig}->>'monitorType' = 'http_endpoint'`,
    ))
    .leftJoin(workspaceMonitorSloStates, and(
      eq(workspaceMonitorSloStates.workspaceId, workspaceMonitorSlos.workspaceId),
      eq(workspaceMonitorSloStates.sloId, workspaceMonitorSlos.id),
    ))
    .orderBy(sql`${workspaceMonitorSloStates.lastEvaluatedAt} ASC NULLS FIRST`, asc(workspaceMonitorSlos.createdAt))
    .limit(bounded);

  let evaluated = 0;
  let transitioned = 0;
  let alerts = 0;
  let skipped = 0;
  let eventsPruned = 0;

  for (const slo of slos) {
    const countsResult = await db.execute(sql`
      WITH samples AS (
        SELECT history.checked_at, history.condition_met, history.status_code, history.latency_ms
        FROM workspace_http_monitor_history history
        WHERE history.workspace_id = ${slo.workspaceId}
          AND history.automation_id = ${slo.automationId}
          AND history.checked_at >= now() - make_interval(days => ${slo.rollingWindowDays})
          AND (
            ${slo.excludeMaintenance} = false
            OR (
              NOT EXISTS (
                SELECT 1 FROM workspace_monitor_maintenance_windows window
                WHERE window.workspace_id = history.workspace_id
                  AND window.enabled = true
                  AND window.starts_at <= history.checked_at AND window.ends_at > history.checked_at
                  AND (window.automation_id IS NULL OR window.automation_id = history.automation_id)
              )
              AND NOT EXISTS (
                SELECT 1
                FROM workspace_monitor_maintenance_occurrences occurrence
                JOIN workspace_monitor_maintenance_schedules schedule
                  ON schedule.workspace_id = occurrence.workspace_id AND schedule.id = occurrence.schedule_id
                WHERE schedule.workspace_id = history.workspace_id
                  AND schedule.enabled = true
                  AND occurrence.starts_at <= history.checked_at AND occurrence.ends_at > history.checked_at
                  AND (schedule.automation_id IS NULL OR schedule.automation_id = history.automation_id)
              )
            )
          )
      )
      SELECT
        COUNT(*)::int AS total_checks,
        COUNT(*) FILTER (WHERE status_code >= 100 AND CASE
          WHEN ${slo.sliType} = 'availability' THEN status_code < 500
          ELSE status_code BETWEEN 200 AND 399 AND latency_ms <= ${slo.latencyThresholdMs ?? 0}
        END)::int AS good_checks,
        COUNT(*) FILTER (WHERE checked_at >= now() - interval '1 hour')::int AS fast_total,
        COUNT(*) FILTER (WHERE checked_at >= now() - interval '1 hour' AND status_code >= 100 AND CASE
          WHEN ${slo.sliType} = 'availability' THEN status_code < 500
          ELSE status_code BETWEEN 200 AND 399 AND latency_ms <= ${slo.latencyThresholdMs ?? 0}
        END)::int AS fast_good,
        COUNT(*) FILTER (WHERE checked_at >= now() - interval '6 hours')::int AS slow_total,
        COUNT(*) FILTER (WHERE checked_at >= now() - interval '6 hours' AND status_code >= 100 AND CASE
          WHEN ${slo.sliType} = 'availability' THEN status_code < 500
          ELSE status_code BETWEEN 200 AND 399 AND latency_ms <= ${slo.latencyThresholdMs ?? 0}
        END)::int AS slow_good
      FROM samples
    `);
    const counts = (countsResult as unknown as { rows?: Counts[] }).rows?.[0];
    if (!counts) { skipped++; continue; }
    const totalChecks = numberValue(counts.total_checks);
    const evaluation = evaluateSlo({
      totalChecks,
      goodChecks: numberValue(counts.good_checks),
      objectiveBasisPoints: slo.objectiveBasisPoints,
      warningBudgetPercent: slo.warningBudgetPercent,
      criticalBudgetPercent: slo.criticalBudgetPercent,
      fastWindow: { totalChecks: numberValue(counts.fast_total), goodChecks: numberValue(counts.fast_good) },
      slowWindow: { totalChecks: numberValue(counts.slow_total), goodChecks: numberValue(counts.slow_good) },
      fastBurnRateThresholdMilli: slo.fastBurnRateThresholdMilli,
      slowBurnRateThresholdMilli: slo.slowBurnRateThresholdMilli,
      fastBurnMinimumSamples: slo.fastBurnMinimumSamples,
      slowBurnMinimumSamples: slo.slowBurnMinimumSamples,
    });
    if (!evaluation) { skipped++; continue; }

    const windowEnd = new Date();
    const windowStart = new Date(windowEnd.getTime() - slo.rollingWindowDays * 86_400_000);
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${slo.workspaceId + ":" + slo.id}, 0))`);
      const previousResult = await tx.execute(sql`
        SELECT current_state, fast_burn_active, slow_burn_active
        FROM workspace_monitor_slo_states
        WHERE workspace_id = ${slo.workspaceId} AND slo_id = ${slo.id}::uuid
        FOR UPDATE
      `);
      const previousRow = (previousResult as unknown as { rows?: Array<{ current_state: SloBudgetState; fast_burn_active: boolean; slow_burn_active: boolean; fast_burn_rate_milli: number | null; slow_burn_rate_milli: number | null }> }).rows?.[0];
      const previous = previousRow ? {
        state: previousRow.current_state,
        fastBurnActive: previousRow.fast_burn_active,
        slowBurnActive: previousRow.slow_burn_active,
      } : null;
      // A missing short-window sample cohort is not evidence that a previous
      // burn alert recovered. Keep the last known burn flag until it can be
      // evaluated again with sufficient samples.
      const nextEvaluation = {
        ...evaluation,
        fastBurnActive: evaluation.fastBurnEvaluated ? evaluation.fastBurnActive : (previous?.fastBurnActive ?? false),
        slowBurnActive: evaluation.slowBurnEvaluated ? evaluation.slowBurnActive : (previous?.slowBurnActive ?? false),
        fastBurnRateMilli: evaluation.fastBurnEvaluated ? evaluation.fastBurnRateMilli : (previousRow?.fast_burn_rate_milli ?? null),
        slowBurnRateMilli: evaluation.slowBurnEvaluated ? evaluation.slowBurnRateMilli : (previousRow?.slow_burn_rate_milli ?? null),
      };
      await tx.insert(workspaceMonitorSloStates).values({
        workspaceId: slo.workspaceId, sloId: slo.id, currentState: nextEvaluation.state,
        fastBurnActive: nextEvaluation.fastBurnActive, slowBurnActive: nextEvaluation.slowBurnActive,
        windowStart, windowEnd, totalChecks: nextEvaluation.totalChecks, goodChecks: nextEvaluation.goodChecks,
        badChecks: nextEvaluation.badChecks, actualSliBasisPoints: nextEvaluation.actualSliBasisPoints,
        budgetConsumedBasisPoints: nextEvaluation.budgetConsumedBasisPoints,
        budgetRemainingBasisPoints: nextEvaluation.budgetRemainingBasisPoints,
        fastBurnRateMilli: nextEvaluation.fastBurnRateMilli, slowBurnRateMilli: nextEvaluation.slowBurnRateMilli,
        lastEvaluatedAt: windowEnd,
      }).onConflictDoUpdate({
        target: [workspaceMonitorSloStates.workspaceId, workspaceMonitorSloStates.sloId],
        set: {
          currentState: nextEvaluation.state, fastBurnActive: nextEvaluation.fastBurnActive,
          slowBurnActive: nextEvaluation.slowBurnActive, windowStart, windowEnd,
          totalChecks: nextEvaluation.totalChecks, goodChecks: nextEvaluation.goodChecks,
          badChecks: nextEvaluation.badChecks, actualSliBasisPoints: nextEvaluation.actualSliBasisPoints,
          budgetConsumedBasisPoints: nextEvaluation.budgetConsumedBasisPoints,
          budgetRemainingBasisPoints: nextEvaluation.budgetRemainingBasisPoints,
          fastBurnRateMilli: nextEvaluation.fastBurnRateMilli, slowBurnRateMilli: nextEvaluation.slowBurnRateMilli,
          lastEvaluatedAt: windowEnd,
        },
      });

      const events = sloStateTransitionEvents(previous, nextEvaluation);
      for (const eventType of events) {
        const summary = EVENT_COPY[eventType] ?? "SLO state changed";
        const metadata = {
          title: "SLO: " + slo.name, sloId: slo.id, sloName: slo.name, automationId: slo.automationId,
          sliType: slo.sliType, objectiveBasisPoints: slo.objectiveBasisPoints,
          actualSliBasisPoints: nextEvaluation.actualSliBasisPoints,
          budgetConsumedBasisPoints: nextEvaluation.budgetConsumedBasisPoints,
          budgetRemainingBasisPoints: nextEvaluation.budgetRemainingBasisPoints,
          totalChecks: nextEvaluation.totalChecks, goodChecks: nextEvaluation.goodChecks,
          fastBurnRateMilli: nextEvaluation.fastBurnRateMilli, slowBurnRateMilli: nextEvaluation.slowBurnRateMilli,
          previousState: previous?.state ?? null, currentState: nextEvaluation.state,
        };
        const [event] = await tx.insert(workspaceMonitorSloEvents).values({
          workspaceId: slo.workspaceId, sloId: slo.id, eventType,
          previousState: previous?.state ?? null, currentState: nextEvaluation.state,
          summary, metadata,
        }).returning({ id: workspaceMonitorSloEvents.id });
        const [activity] = await tx.insert(activityEvents).values({
          workspaceId: slo.workspaceId, eventType, entityType: "monitor_slo", entityId: slo.id,
          summary, metadata,
        }).returning({ id: activityEvents.id });
        if (activity?.id) {
          const recipients = await tx.select({ userId: workspaceMembers.userId })
            .from(workspaceMembers)
            .leftJoin(workspaceNotificationPreferences, and(
              eq(workspaceNotificationPreferences.workspaceId, workspaceMembers.workspaceId),
              eq(workspaceNotificationPreferences.userId, workspaceMembers.userId),
            ))
            .where(and(
              eq(workspaceMembers.workspaceId, slo.workspaceId),
              sql`COALESCE(${workspaceNotificationPreferences.monitoring}, true) = true`,
            ));
          if (recipients.length) await tx.execute(sql`
            INSERT INTO workspace_notifications (workspace_id, user_id, activity_event_id)
            SELECT ${slo.workspaceId}, recipient.user_id, ${activity.id}
            FROM workspace_members recipient
            WHERE recipient.workspace_id = ${slo.workspaceId}
              AND recipient.user_id = ANY(${recipients.map((item) => item.userId)}::text[])
            ON CONFLICT (user_id, activity_event_id) DO NOTHING
          `);
        }
        if (event) {
          await enqueueIncidentNotification(tx, {
            workspaceId: slo.workspaceId, incidentId: null,
            eventType: eventType as IncidentNotificationEvent,
            idempotencyKey: slo.id + ":event:" + event.id,
            payload: metadata,
          });
        }
        alerts++;
      }
      if (previous?.state !== nextEvaluation.state || previous?.fastBurnActive !== nextEvaluation.fastBurnActive
        || previous?.slowBurnActive !== nextEvaluation.slowBurnActive) transitioned++;
    });
    evaluated++;
  }
  const pruned = await db.execute(sql`WITH expired AS (
    SELECT id FROM workspace_monitor_slo_events
    WHERE created_at < now() - interval '365 days'
    ORDER BY created_at ASC, id ASC LIMIT 1000
  )
  DELETE FROM workspace_monitor_slo_events event
  USING expired WHERE event.id = expired.id
  RETURNING event.id`);
  eventsPruned = (pruned as unknown as { rows?: unknown[] }).rows?.length ?? 0;
  return { evaluated, transitioned, alerts, skipped, eventsPruned };
}

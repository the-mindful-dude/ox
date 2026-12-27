import { desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { automationWorkerRuns } from "../db/schema";
import { deriveAutomationWorkerHealth } from "./automation-worker-health";
import { deriveAutomationWorkerAlertSweepHealth } from "./automation-worker-alert-sweep-health";
import { getAutomationWorkerSchedulerPolicy } from "./automation-worker-scheduler-health";
import { getAutomationWorkerRetentionPolicy } from "./automation-worker-retention-policy";

export async function getAutomationWorkerHealthSnapshot(workspaceId: number) {
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) throw new Error("automation_worker_workspace_id_invalid");
  const schedulerPolicy = getAutomationWorkerSchedulerPolicy();
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`);
    const [latestRun] = await tx.select({
      id: automationWorkerRuns.id, invokedBy: automationWorkerRuns.invokedBy, status: automationWorkerRuns.status,
      startedAt: automationWorkerRuns.startedAt, completedAt: automationWorkerRuns.completedAt,
      durationMs: automationWorkerRuns.durationMs, stageResults: automationWorkerRuns.stageResults,
      failedStages: automationWorkerRuns.failedStages,
    }).from(automationWorkerRuns).orderBy(desc(automationWorkerRuns.startedAt)).limit(1);
    const [latestCompletedRun] = await tx.select({
      status: automationWorkerRuns.status, startedAt: automationWorkerRuns.startedAt, completedAt: automationWorkerRuns.completedAt,
    }).from(automationWorkerRuns).where(sql`${automationWorkerRuns.status} <> 'running'`)
      .orderBy(desc(automationWorkerRuns.startedAt)).limit(1);
    const [lastSuccessfulRun] = await tx.select({
      startedAt: automationWorkerRuns.startedAt, completedAt: automationWorkerRuns.completedAt, status: automationWorkerRuns.status,
    }).from(automationWorkerRuns).where(eq(automationWorkerRuns.status, "succeeded"))
      .orderBy(desc(automationWorkerRuns.completedAt)).limit(1);
    const staleRunsResult = await tx.execute(sql`
      SELECT count(*)::int AS count FROM automation_worker_runs
      WHERE status = 'running' AND started_at <= now() - interval '3 minutes'
    `) as unknown as { rows: Array<{ count: number }> };
    const executionResult = await tx.execute(sql`
      SELECT
        count(*)::int AS invocations_last_24_hours,
        count(*) FILTER (WHERE status = 'succeeded')::int AS succeeded_last_24_hours,
        count(*) FILTER (WHERE status = 'partial_failure')::int AS partial_failures_last_24_hours,
        count(*) FILTER (WHERE status = 'failed')::int AS failed_last_24_hours,
        count(*) FILTER (WHERE status = 'running')::int AS still_running_last_24_hours,
        COALESCE(
          round(
            100.0 * count(*) FILTER (WHERE status = 'succeeded')
            / NULLIF(count(*) FILTER (WHERE status <> 'running'), 0),
            1
          ),
          0
        ) AS success_rate_percent,
        percentile_cont(0.50) WITHIN GROUP (ORDER BY duration_ms)
          FILTER (WHERE status <> 'running' AND duration_ms IS NOT NULL)::int AS p50_duration_ms,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms)
          FILTER (WHERE status <> 'running' AND duration_ms IS NOT NULL)::int AS p95_duration_ms,
        max(completed_at) FILTER (WHERE status = 'succeeded') AS last_success_at,
        max(completed_at) FILTER (WHERE status IN ('partial_failure','failed')) AS last_failure_at
      FROM automation_worker_runs
      WHERE started_at >= now() - interval '24 hours'
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const stagePerformanceResult = await tx.execute(sql`
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'name', name,
            'runs', runs,
            'failed', failed,
            'average_duration_ms', round(average_duration_ms)::int,
            'p95_duration_ms', p95_duration_ms
          ) ORDER BY name
        ),
        '[]'::jsonb
      ) AS stages
      FROM (
        SELECT
          stage.value->>'name' AS name,
          count(*)::int AS runs,
          count(*) FILTER (WHERE stage.value->>'status' = 'failed')::int AS failed,
          avg(NULLIF(stage.value->>'durationMs', '')::numeric) AS average_duration_ms,
          percentile_cont(0.95) WITHIN GROUP (
            ORDER BY NULLIF(stage.value->>'durationMs', '')::numeric
          ) FILTER (WHERE NULLIF(stage.value->>'durationMs', '') IS NOT NULL)::int AS p95_duration_ms
        FROM automation_worker_runs run
        CROSS JOIN LATERAL jsonb_array_elements(run.stage_results) AS stage(value)
        WHERE run.started_at >= now() - interval '24 hours'
          AND stage.value->>'name' IS NOT NULL
        GROUP BY stage.value->>'name'
      ) AS stage_stats
    `) as unknown as { rows: Array<{ stages: Array<{
      name: string;
      runs: number;
      failed: number;
      average_duration_ms: number | null;
      p95_duration_ms: number | null;
    }> }> };
    const dispatchResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (WHERE dispatch.status = 'queued')::int AS queued,
        count(*) FILTER (WHERE dispatch.status = 'queued' AND dispatch.available_at <= now())::int AS due,
        count(*) FILTER (WHERE dispatch.status = 'claimed')::int AS claimed,
        count(*) FILTER (WHERE dispatch.status = 'claimed' AND dispatch.claimed_at <= now() - interval '5 minutes')::int AS stale_claims,
        count(*) FILTER (WHERE dispatch.status = 'dead_lettered')::int AS dead_lettered,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(dispatch.created_at) FILTER (WHERE dispatch.status = 'queued')))::int, 0) AS oldest_queued_age_seconds,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(dispatch.available_at) FILTER (WHERE dispatch.status = 'queued' AND dispatch.available_at <= now())))::int, 0) AS oldest_due_age_seconds,
        count(*) FILTER (WHERE dispatch.status = 'claimed' AND NOT EXISTS (
          SELECT 1 FROM workspace_automation_dispatch_attempts attempt
          WHERE attempt.workspace_id = dispatch.workspace_id
            AND attempt.dispatch_id = dispatch.id
            AND attempt.claim_token = dispatch.claim_token
            AND attempt.status = 'started'
        ))::int AS claimed_without_started_attempt,
        (
          SELECT count(*)::int
          FROM workspace_automation_dispatch_attempts attempt
          WHERE attempt.workspace_id = ${workspaceId}
            AND attempt.status = 'started'
            AND NOT EXISTS (
              SELECT 1 FROM workspace_automation_dispatches dispatch
              WHERE dispatch.workspace_id = attempt.workspace_id
                AND dispatch.id = attempt.dispatch_id
                AND dispatch.status = 'claimed'
                AND dispatch.claim_token = attempt.claim_token
            )
        ) AS started_attempts_without_active_claim,
        (
          SELECT count(*) FILTER (WHERE attempt.completed_at >= now() - interval '1 hour')::int
          FROM workspace_automation_dispatch_attempts attempt
          WHERE attempt.workspace_id = ${workspaceId} AND attempt.status = 'abandoned'
        ) AS abandoned_last_hour,
        (
          SELECT count(*) FILTER (WHERE attempt.completed_at >= now() - interval '24 hours')::int
          FROM workspace_automation_dispatch_attempts attempt
          WHERE attempt.workspace_id = ${workspaceId} AND attempt.status = 'abandoned'
        ) AS abandoned_last_24_hours,
        COALESCE((
          SELECT EXTRACT(EPOCH FROM (now() - min(attempt.completed_at) FILTER (
            WHERE attempt.completed_at >= now() - interval '24 hours'
          )))::int
          FROM workspace_automation_dispatch_attempts attempt
          WHERE attempt.workspace_id = ${workspaceId} AND attempt.status = 'abandoned'
        ), 0) AS oldest_abandoned_age_seconds
      FROM workspace_automation_dispatches dispatch
      WHERE dispatch.workspace_id = ${workspaceId}
    `) as unknown as { rows: Array<Record<string, number>> };
    const workflowReconciliationResult = await tx.execute(sql`
      SELECT
        count(*)::int AS active_runs,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(
          COALESCE(agent_run.workflow_status_checked_at, agent_run.created_at)
        )))::int, 0) AS oldest_inspection_age_seconds,
        count(*) FILTER (
          WHERE agent_run.workflow_status_check_result = 'unavailable'
            AND agent_run.workflow_status_checked_at >= now() - interval '1 hour'
        )::int AS provider_unavailable_last_hour,
        count(*) FILTER (
          WHERE agent_run.workflow_status_check_result = 'not_found'
            AND agent_run.workflow_status_checked_at >= now() - interval '1 hour'
        )::int AS provider_not_found_last_hour,
        count(*) FILTER (
          WHERE agent_run.workflow_status_check_result = 'expired'
            AND agent_run.workflow_status_checked_at >= now() - interval '1 hour'
        )::int AS provider_expired_last_hour,
        count(*) FILTER (
          WHERE agent_run.workflow_status_check_result = 'completed_without_agent_result'
            AND agent_run.workflow_status_checked_at >= now() - interval '1 hour'
        )::int AS completed_without_agent_result_last_hour,
        count(*) FILTER (
          WHERE agent_run.workflow_status_check_result IN ('not_found', 'expired', 'completed_without_agent_result')
            AND agent_run.workflow_status_checked_at >= now() - interval '1 hour'
        )::int AS provider_unresolved_last_hour,
        count(*) FILTER (
          WHERE agent_run.workflow_status_check_result = 'checking'
            AND agent_run.workflow_status_checked_at <= now() - interval '5 minutes'
        )::int AS checking_runs
      FROM workspace_agent_runs agent_run
      WHERE agent_run.workspace_id = ${workspaceId}
        AND agent_run.workflow_run_id IS NOT NULL
        AND agent_run.status IN ('queued', 'running')
    `) as unknown as { rows: Array<Record<string, number>> };
    const workflowLinkIntegrityResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (
          WHERE attempt.workflow_run_id IS NOT NULL
            AND agent_run.workflow_run_id IS NOT NULL
            AND attempt.workflow_run_id <> agent_run.workflow_run_id
        )::int AS workflow_link_mismatches,
        count(*) FILTER (
          WHERE attempt.workflow_run_id IS NULL
            AND agent_run.workflow_run_id IS NOT NULL
            AND dispatch.status IN ('queued', 'claimed', 'dispatched')
            AND (
              attempt.status = 'succeeded'
              OR (attempt.status = 'abandoned' AND attempt.error_code = 'dispatch_claim_lease_expired')
            )
            AND agent_run.workflow_run_linked_at >= attempt.started_at
            AND agent_run.workflow_run_linked_at <= attempt.completed_at
        )::int AS workflow_link_repairable
      FROM workspace_automation_dispatch_attempts attempt
      JOIN workspace_automation_dispatches dispatch
        ON dispatch.workspace_id = attempt.workspace_id
       AND dispatch.id = attempt.dispatch_id
      JOIN workspace_automation_runs automation_run
        ON automation_run.workspace_id = dispatch.workspace_id
       AND automation_run.automation_id = dispatch.automation_id
       AND automation_run.idempotency_key = dispatch.idempotency_key
       AND automation_run.agent_run_id = attempt.agent_run_id
      JOIN workspace_agent_runs agent_run
        ON agent_run.workspace_id = automation_run.workspace_id
       AND agent_run.id = automation_run.agent_run_id
      WHERE attempt.workspace_id = ${workspaceId}
    `) as unknown as { rows: Array<Record<string, number>> };
    const stepResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (WHERE status = 'pending')::int AS pending,
        count(*) FILTER (WHERE status = 'running')::int AS running,
        count(*) FILTER (WHERE status = 'running' AND lease_expires_at <= now())::int AS stale_leases,
        count(*) FILTER (WHERE status = 'failed')::int AS failed,
        count(*) FILTER (WHERE status = 'blocked')::int AS blocked,
        count(*) FILTER (WHERE status = 'awaiting_approval')::int AS awaiting_approval,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE status = 'pending')))::int, 0) AS oldest_pending_age_seconds
      FROM workspace_automation_steps WHERE workspace_id = ${workspaceId}
    `) as unknown as { rows: Array<Record<string, number>> };
    const notificationResult = await tx.execute(sql`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE status = 'queued')::int AS queued,
        count(*) FILTER (WHERE status = 'queued' AND available_at <= now())::int AS due,
        count(*) FILTER (WHERE status = 'retrying')::int AS retrying,
        count(*) FILTER (WHERE status = 'retrying' AND available_at <= now())::int AS retry_due,
        count(*) FILTER (WHERE status = 'claimed')::int AS claimed,
        count(*) FILTER (WHERE status = 'claimed' AND claimed_at <= now() - interval '5 minutes')::int AS expired_claims,
        count(*) FILTER (WHERE status = 'succeeded')::int AS succeeded,
        count(*) FILTER (WHERE status = 'dead_lettered')::int AS dead_lettered,
        count(*) FILTER (WHERE status = 'dead_lettered' AND last_error_code = 'worker_lease_expired_attempts_exhausted')::int AS exhausted_worker_leases,
        count(*) FILTER (WHERE status = 'cancelled')::int AS cancelled,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE status IN ('queued','retrying'))))::int, 0) AS oldest_waiting_age_seconds,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(available_at) FILTER (WHERE status IN ('queued','retrying') AND available_at <= now())))::int, 0) AS oldest_due_age_seconds,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(claimed_at) FILTER (WHERE status = 'claimed')))::int, 0) AS oldest_claim_age_seconds,
        min(available_at) FILTER (WHERE status IN ('queued','retrying')) AS next_or_overdue_at,
        min(claimed_at) FILTER (WHERE status = 'claimed') AS oldest_claimed_at,
        max(delivered_at) FILTER (WHERE status = 'succeeded') AS last_succeeded_at,
        max(updated_at) FILTER (WHERE status = 'dead_lettered') AS last_dead_lettered_at
      FROM workspace_notification_deliveries WHERE workspace_id = ${workspaceId}
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const abandonedAttemptResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (WHERE completed_at >= now() - interval '1 hour')::int AS abandoned_last_hour,
        count(*) FILTER (WHERE completed_at >= now() - interval '24 hours')::int AS abandoned_last_24_hours,
        COALESCE(EXTRACT(EPOCH FROM (now() - min(completed_at) FILTER (
          WHERE completed_at >= now() - interval '24 hours'
        )))::int, 0) AS oldest_abandoned_age_seconds,
        max(completed_at) AS last_abandoned_at
      FROM workspace_notification_delivery_attempts
      WHERE workspace_id = ${workspaceId}
        AND status = 'abandoned'
        AND completed_at >= now() - interval '24 hours'
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const monitorFreshnessResult = await tx.execute(sql`
      WITH active_monitors AS (
        SELECT automation.id, automation.name,
          automation.trigger_config->>'monitorType' AS monitor_type,
          CASE
            WHEN length(COALESCE(automation.trigger_config->>'intervalMinutes', '')) BETWEEN 1 AND 4
              AND translate(automation.trigger_config->>'intervalMinutes', '0123456789', '') = ''
            THEN (automation.trigger_config->>'intervalMinutes')::int
            ELSE 60
          END AS interval_minutes,
          state.last_checked_at
        FROM workspace_automations automation
        LEFT JOIN workspace_http_monitor_states state
          ON state.workspace_id = automation.workspace_id AND state.automation_id = automation.id
        WHERE automation.workspace_id = ${workspaceId} AND automation.status = 'active'
          AND automation.trigger_type = 'monitor_condition'
          AND automation.trigger_config->>'monitorType' IN ('http_endpoint','dns_records','tls_certificate')
      ), scored AS (
        SELECT *,
          GREATEST(interval_minutes * 120, ${Math.max(120, schedulerPolicy.expectedIntervalSeconds * 2)})::int AS stale_after_seconds,
          CASE WHEN last_checked_at IS NULL THEN NULL
            ELSE GREATEST(0, EXTRACT(EPOCH FROM (now() - last_checked_at))::int) END AS age_seconds
        FROM active_monitors
      )
      SELECT count(*)::int AS active_monitors,
        count(*) FILTER (WHERE last_checked_at IS NULL)::int AS never_checked,
        count(*) FILTER (WHERE last_checked_at IS NOT NULL AND age_seconds > stale_after_seconds)::int AS stale_monitors,
        COALESCE(max(age_seconds) FILTER (WHERE last_checked_at IS NOT NULL AND age_seconds > stale_after_seconds),0)::int AS oldest_stale_age_seconds,
        COALESCE((SELECT jsonb_agg(jsonb_build_object('id', detail.id, 'name', detail.name,
          'monitorType', detail.monitor_type, 'lastCheckedAt', detail.last_checked_at,
          'ageSeconds', detail.age_seconds, 'staleAfterSeconds', detail.stale_after_seconds)
          ORDER BY detail.age_seconds DESC NULLS FIRST)
          FROM (SELECT * FROM scored WHERE last_checked_at IS NULL OR age_seconds > stale_after_seconds
            ORDER BY age_seconds DESC NULLS FIRST LIMIT 20) detail), '[]'::jsonb) AS stale_monitor_details
      FROM scored
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const monitorSuppressionResult = await tx.execute(sql`
      WITH active_suppressions AS (
        SELECT 'maintenance_window'::text AS source, maintenance.id::text AS id, maintenance.name,
          maintenance.reason, maintenance.automation_id::text AS automation_id, NULL::text AS severity,
          maintenance.starts_at, maintenance.ends_at,
          maintenance.suppress_notifications AS suppress_notifications,
          maintenance.suppress_escalations AS suppress_escalations
        FROM workspace_monitor_maintenance_windows maintenance
        WHERE maintenance.workspace_id = ${workspaceId} AND maintenance.enabled = true
          AND (maintenance.suppress_notifications = true OR maintenance.suppress_escalations = true)
          AND maintenance.starts_at <= now() AND maintenance.ends_at > now()
        UNION ALL
        SELECT 'alert_suppression'::text, rule.id::text, 'Alert suppression',
          rule.reason, rule.automation_id::text, rule.severity,
          rule.starts_at, rule.ends_at, true, true
        FROM workspace_monitor_alert_suppressions rule
        WHERE rule.workspace_id = ${workspaceId} AND rule.enabled = true
          AND rule.starts_at <= now() AND rule.ends_at > now()
        UNION ALL
        SELECT 'maintenance_schedule'::text, schedule.id::text, schedule.name,
          schedule.reason, schedule.automation_id::text, NULL::text,
          occurrence.starts_at, occurrence.ends_at,
          schedule.suppress_notifications, schedule.suppress_escalations
        FROM workspace_monitor_maintenance_occurrences occurrence
        JOIN workspace_monitor_maintenance_schedules schedule
          ON schedule.workspace_id = occurrence.workspace_id AND schedule.id = occurrence.schedule_id
        WHERE schedule.workspace_id = ${workspaceId} AND schedule.enabled = true
          AND (schedule.suppress_notifications = true OR schedule.suppress_escalations = true)
          AND occurrence.starts_at <= now() AND occurrence.ends_at > now()
      )
      SELECT count(*)::int AS active_count,
        count(*) FILTER (WHERE automation_id IS NULL)::int AS workspace_wide_count,
        count(*) FILTER (WHERE automation_id IS NOT NULL)::int AS automation_scoped_count,
        count(*) FILTER (WHERE suppress_notifications)::int AS notification_suppression_count,
        count(*) FILTER (WHERE suppress_escalations)::int AS escalation_suppression_count,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', detail.id, 'source', detail.source, 'name', detail.name, 'reason', detail.reason,
            'automationId', detail.automation_id, 'severity', detail.severity,
            'startsAt', detail.starts_at, 'endsAt', detail.ends_at,
            'suppressNotifications', detail.suppress_notifications,
            'suppressEscalations', detail.suppress_escalations
          ) ORDER BY detail.ends_at ASC)
          FROM (SELECT * FROM active_suppressions ORDER BY ends_at ASC, source ASC LIMIT 10) detail
        ), '[]'::jsonb) AS details
      FROM active_suppressions
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const attemptIntegrityResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (WHERE delivery.status = 'claimed' AND NOT EXISTS (
          SELECT 1
          FROM workspace_notification_delivery_attempts attempt
          WHERE attempt.workspace_id = delivery.workspace_id
            AND attempt.delivery_id = delivery.id
            AND attempt.claim_token = delivery.claim_token
            AND attempt.status = 'started'
        ))::int AS claimed_without_started_attempt,
        (
          SELECT count(*)::int
          FROM workspace_notification_delivery_attempts attempt
          WHERE attempt.workspace_id = ${workspaceId}
            AND attempt.status = 'started'
            AND NOT EXISTS (
              SELECT 1
              FROM workspace_notification_deliveries delivery
              WHERE delivery.workspace_id = attempt.workspace_id
                AND delivery.id = attempt.delivery_id
                AND delivery.status = 'claimed'
                AND delivery.claim_token = attempt.claim_token
            )
        ) AS started_attempts_without_active_claim
      FROM workspace_notification_deliveries delivery
      WHERE delivery.workspace_id = ${workspaceId}
    `) as unknown as { rows: Array<Record<string, number>> };
    const staleRunningCount = Number(staleRunsResult.rows[0]?.count ?? 0);
    const alertHealth = deriveAutomationWorkerHealth({
      latestRun: latestCompletedRun ? { status: latestCompletedRun.status, startedAt: latestCompletedRun.startedAt, completedAt: latestCompletedRun.completedAt } : null,
      lastSuccessfulRun: lastSuccessfulRun ? { status: lastSuccessfulRun.status, startedAt: lastSuccessfulRun.startedAt, completedAt: lastSuccessfulRun.completedAt } : null,
      staleRunningCount, expectedIntervalSeconds: schedulerPolicy.expectedIntervalSeconds,
    });
    const retentionPolicy = getAutomationWorkerRetentionPolicy();
    const retentionResult = await tx.execute(sql`
      SELECT
        count(*) FILTER (
          WHERE status <> 'running'
            AND started_at < now() - (${retentionPolicy.retentionDays} * interval '1 day')
        )::int AS expired_completed_count,
        min(started_at) FILTER (
          WHERE status <> 'running'
            AND started_at < now() - (${retentionPolicy.retentionDays} * interval '1 day')
        ) AS oldest_expired_completed_at,
        count(*) FILTER (
          WHERE status = 'running'
            AND started_at < now() - (${retentionPolicy.retentionDays} * interval '1 day')
        )::int AS old_running_count
      FROM automation_worker_runs
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const retentionRow = retentionResult.rows[0] ?? {};
    const sweepResult = await tx.execute(sql`
      SELECT now() AS database_now, last_sweep_status, last_started_at, last_finished_at,
        last_success_at, lease_expires_at, last_lease_expired_at, last_error_code,
        last_workspace_count, last_opened_count, last_recovered_count, last_updated_count,
        last_failed_workspace_count, consecutive_failures, lease_expirations_total
      FROM automation_worker_alert_sweep_state
      WHERE id = 1
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const sweep = sweepResult.rows[0];
    const alertSweep = deriveAutomationWorkerAlertSweepHealth({
      lastSweepStatus: sweep?.last_sweep_status as string | null | undefined,
      lastStartedAt: sweep?.last_started_at as Date | string | null | undefined,
      lastFinishedAt: sweep?.last_finished_at as Date | string | null | undefined,
      lastSuccessAt: sweep?.last_success_at as Date | string | null | undefined,
      leaseExpiresAt: sweep?.lease_expires_at as Date | string | null | undefined,
      lastLeaseExpiredAt: sweep?.last_lease_expired_at as Date | string | null | undefined,
      lastErrorCode: sweep?.last_error_code as string | null | undefined,
      lastWorkspaceCount: sweep?.last_workspace_count as number | string | null | undefined,
      lastOpenedCount: sweep?.last_opened_count as number | string | null | undefined,
      lastRecoveredCount: sweep?.last_recovered_count as number | string | null | undefined,
      lastUpdatedCount: sweep?.last_updated_count as number | string | null | undefined,
      lastFailedWorkspaceCount: sweep?.last_failed_workspace_count as number | string | null | undefined,
      consecutiveFailures: sweep?.consecutive_failures as number | string | null | undefined,
      leaseExpirationsTotal: sweep?.lease_expirations_total as number | string | null | undefined,
      expectedIntervalSeconds: schedulerPolicy.expectedIntervalSeconds,
      graceSeconds: schedulerPolicy.graceSeconds,
      nowMs: sweep?.database_now ? new Date(String(sweep.database_now)).getTime() : Date.now(),
    });
    const alertsResult = await tx.execute(sql`
      SELECT id, alert_key, title, summary, severity, status, observed_value, threshold_value,
        occurrence_count, opened_at, last_seen_at, resolved_at
      FROM automation_worker_alerts
      WHERE workspace_id = ${workspaceId} AND status = 'active'
      ORDER BY CASE severity WHEN 'critical' THEN 0 ELSE 1 END, opened_at ASC
      LIMIT 20
    `) as unknown as { rows: Array<Record<string, unknown>> };
    const health = deriveAutomationWorkerHealth({
      latestRun: latestRun ? { status: latestRun.status, startedAt: latestRun.startedAt, completedAt: latestRun.completedAt } : null,
      lastSuccessfulRun: lastSuccessfulRun ? { status: lastSuccessfulRun.status, startedAt: lastSuccessfulRun.startedAt, completedAt: lastSuccessfulRun.completedAt } : null,
      staleRunningCount, expectedIntervalSeconds: schedulerPolicy.expectedIntervalSeconds,
    });
    return {
      monitoring: (() => { const row = monitorFreshnessResult.rows[0] ?? {}; return {
        activeMonitors: Number(row.active_monitors ?? 0), staleMonitors: Number(row.stale_monitors ?? 0),
        neverChecked: Number(row.never_checked ?? 0), oldestStaleAgeSeconds: Number(row.oldest_stale_age_seconds ?? 0),
        staleMonitorDetails: (row.stale_monitor_details ?? []) as Array<{ id: string; name: string; monitorType: string; lastCheckedAt: string | null; ageSeconds: number | null; staleAfterSeconds: number }>,
        notificationSuppressions: (() => { const suppression = monitorSuppressionResult.rows[0] ?? {}; return {
          activeCount: Number(suppression.active_count ?? 0),
          workspaceWideCount: Number(suppression.workspace_wide_count ?? 0),
          automationScopedCount: Number(suppression.automation_scoped_count ?? 0),
          notificationSuppressionCount: Number(suppression.notification_suppression_count ?? 0),
          escalationSuppressionCount: Number(suppression.escalation_suppression_count ?? 0),
          details: (suppression.details ?? []) as Array<{ id: string; source: string; name: string; reason: string; automationId: string | null; severity: string | null; startsAt: string; endsAt: string; suppressNotifications: boolean; suppressEscalations: boolean }>,
        }; })(),
      }; })(),
      retention: {
        retentionDays: retentionPolicy.retentionDays,
        batchSize: retentionPolicy.batchSize,
        expiredCompletedCount: Number(retentionRow.expired_completed_count ?? 0),
        oldestExpiredCompletedAt: retentionRow.oldest_expired_completed_at ?? null,
        oldRunningCount: Number(retentionRow.old_running_count ?? 0),
      },
      alertSweep,
      execution: executionResult.rows[0] ?? {},
      stagePerformance: stagePerformanceResult.rows[0]?.stages ?? [],
      health: {
        ...health,
        latestRun: latestRun ? {
          id: latestRun.id, invokedBy: latestRun.invokedBy, status: latestRun.status,
          startedAt: latestRun.startedAt, completedAt: latestRun.completedAt,
          durationMs: latestRun.durationMs, stages: latestRun.stageResults, failedStages: latestRun.failedStages,
        } : null,
        lastSuccessfulAt: lastSuccessfulRun?.completedAt ?? null,
        alertStatus: alertHealth.status,
        activeAlerts: alertsResult.rows ?? [],
      },
      queues: {
        dispatch: dispatchResult.rows[0] ?? {},
        steps: stepResult.rows[0] ?? {},
        notifications: { ...(notificationResult.rows[0] ?? {}), ...(abandonedAttemptResult.rows[0] ?? {}), ...(attemptIntegrityResult.rows[0] ?? {}) },
        workflowReconciliation: { ...(workflowReconciliationResult.rows[0] ?? {}), ...(workflowLinkIntegrityResult.rows[0] ?? {}) },
      },
    };
  });
}

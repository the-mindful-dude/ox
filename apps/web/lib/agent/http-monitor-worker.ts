import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAutomations, workspaceHttpMonitorHistory } from "@/lib/db/schema";
import { applyMonitorIncidentState } from "./monitor-incidents";
import { classifyMonitorSeverity } from "./monitor-incident-policy";
import { parseHttpMonitorConfig, probeHttpEndpoint, readSafeJsonPath } from "./http-monitor";
import { evaluateMonitorHysteresis } from "./monitor-hysteresis";
type ClaimRow = { previous_condition_met: boolean | null; previous_content_hash: string | null; consecutive_failure_count: number; consecutive_recovery_count: number };
function conditionMatches(config: NonNullable<ReturnType<typeof parseHttpMonitorConfig>>, result: Awaited<ReturnType<typeof probeHttpEndpoint>>) {
  if (!result.ok) return true;
  if (result.statusCode !== (config.expectedStatus ?? 200)) return true;
  if (config.maxLatencyMs !== undefined && result.latencyMs > config.maxLatencyMs) return true;
  if (config.containsText !== undefined && !result.bodyText.includes(config.containsText)) return true;
  if (config.jsonPath && config.jsonExpected !== undefined) {
    let parsed: unknown; try { parsed = JSON.parse(result.bodyText); } catch { return true; }
    const selected = readSafeJsonPath(parsed, config.jsonPath);
    if (!selected.found || JSON.stringify(selected.value) !== config.jsonExpected) return true;
  }
  return false;
}
export async function processHttpEndpointMonitors(limit = 5) {
  const db = getDb();
  const automations = await db.select({ name: workspaceAutomations.name, id: workspaceAutomations.id, workspaceId: workspaceAutomations.workspaceId, currentVersion: workspaceAutomations.currentVersion, triggerConfig: workspaceAutomations.triggerConfig })
    .from(workspaceAutomations)
    .where(and(
      eq(workspaceAutomations.status, "active"),
      eq(workspaceAutomations.triggerType, "monitor_condition"),
      sql`${workspaceAutomations.triggerConfig} ->> 'monitorType' = 'http_endpoint'`,
      sql`NOT EXISTS (
        SELECT 1 FROM workspace_http_monitor_states state
        WHERE state.workspace_id = ${workspaceAutomations.workspaceId}
          AND state.automation_id = ${workspaceAutomations.id}
          AND state.last_checked_at > now() - make_interval(mins => CASE
            WHEN ${workspaceAutomations.triggerConfig}->>'intervalMinutes' ~ '^[0-9]{1,4}$'
            THEN (${workspaceAutomations.triggerConfig}->>'intervalMinutes')::int ELSE 60 END)
      )`,
    ))
    .orderBy(asc(workspaceAutomations.updatedAt))
    .limit(Math.max(1, Math.min(limit, 5)));
  let checked = 0; let enqueued = 0; let skipped = 0;
  for (const automation of automations) {
    const config = parseHttpMonitorConfig(automation.triggerConfig);
    if (!config) { skipped += 1; continue; }
    const claim = await db.execute(sql`
      WITH prior AS (
        SELECT last_condition_met, last_content_hash, consecutive_failure_count, consecutive_recovery_count FROM workspace_http_monitor_states
        WHERE workspace_id = ${automation.workspaceId} AND automation_id = ${automation.id}
      ), claimed AS (
        INSERT INTO workspace_http_monitor_states (workspace_id, automation_id, last_checked_at)
        VALUES (${automation.workspaceId}, ${automation.id}, now())
        ON CONFLICT (workspace_id, automation_id) DO UPDATE
          SET last_checked_at = now(), updated_at = now()
          WHERE workspace_http_monitor_states.last_checked_at <= now() - make_interval(mins => ${config.intervalMinutes})
        RETURNING automation_id
      )
      SELECT (SELECT last_condition_met FROM prior) AS previous_condition_met,
             (SELECT last_content_hash FROM prior) AS previous_content_hash,
             COALESCE((SELECT consecutive_failure_count FROM prior), 0)::int AS consecutive_failure_count,
             COALESCE((SELECT consecutive_recovery_count FROM prior), 0)::int AS consecutive_recovery_count
      FROM claimed
    `) as unknown as { rows: ClaimRow[] };
    const previous = claim.rows[0];
    if (!previous) { skipped += 1; continue; }
    const result = await probeHttpEndpoint(config.url);
    const rawConditionMet = conditionMatches(config, result);
    const hysteresis = evaluateMonitorHysteresis({ previousConditionMet: previous.previous_condition_met,
      consecutiveFailureCount: previous.consecutive_failure_count, consecutiveRecoveryCount: previous.consecutive_recovery_count,
      observedConditionMet: rawConditionMet, failureThreshold: config.failureThreshold, recoveryThreshold: config.recoveryThreshold });
    const conditionMet = hysteresis.conditionMet;
    const contentChanged = Boolean(config.alertOnContentChange && previous.previous_content_hash && result.contentHash && previous.previous_content_hash !== result.contentHash);
    const transitioned = previous.previous_condition_met !== null && previous.previous_condition_met !== conditionMet;
    const eventType = contentChanged ? "monitor.content_changed" : transitioned ? (conditionMet ? "monitor.condition_met" : "monitor.condition_cleared") : previous.previous_condition_met === null && conditionMet ? "monitor.condition_met" : null;
    await db.transaction(async (tx) => {
      await tx.execute(sql`
        UPDATE workspace_http_monitor_states SET last_condition_met = ${conditionMet},
          consecutive_failure_count = ${hysteresis.consecutiveFailureCount}, consecutive_recovery_count = ${hysteresis.consecutiveRecoveryCount},
          last_status_code = ${result.statusCode}, last_latency_ms = ${result.latencyMs},
          last_content_hash = ${result.contentHash}, last_error_code = ${result.errorCode}, updated_at = now()
        WHERE workspace_id = ${automation.workspaceId} AND automation_id = ${automation.id}
      `);      await tx.insert(workspaceHttpMonitorHistory).values({
        workspaceId: automation.workspaceId, automationId: automation.id, conditionMet: rawConditionMet,
        statusCode: result.statusCode, latencyMs: result.latencyMs, errorCode: result.errorCode,
      });
      if (!eventType) return;
      const fingerprint = result.contentHash ?? `${result.statusCode ?? "none"}:${result.errorCode ?? "ok"}:${result.latencyMs}`;
      const deduplicationKey = `http-monitor:${eventType}:${fingerprint}:${randomUUID()}`;
      const payload = { monitorType: "http_endpoint", hostname: new URL(config.url).hostname, eventType, statusCode: result.statusCode, latencyMs: result.latencyMs, errorCode: result.errorCode, conditionMet, observedConditionMet: rawConditionMet, consecutiveFailureCount: hysteresis.consecutiveFailureCount, consecutiveRecoveryCount: hysteresis.consecutiveRecoveryCount, contentChanged };
      await applyMonitorIncidentState(tx, {
        workspaceId: automation.workspaceId, automationId: automation.id, automationName: automation.name,
        source: "http_endpoint", conditionMet,
        severity: classifyMonitorSeverity({ source: "http_endpoint", conditionMet, errorCode: result.errorCode, statusCode: result.statusCode, ...(config.expectedStatus !== undefined ? { expectedStatus: config.expectedStatus } : {}) }),
        title: new URL(config.url).hostname + " HTTP monitor",
        description: result.errorCode ? "Probe failed: " + result.errorCode : conditionMet ? "The endpoint did not satisfy its configured health conditions." : "The endpoint is responding within its configured conditions.",
        payload: { hostname: new URL(config.url).hostname, statusCode: result.statusCode, latencyMs: result.latencyMs, errorCode: result.errorCode, contentChanged },
      });
      await tx.execute(sql`
        WITH current_version AS (
          SELECT v.snapshot FROM workspace_automation_versions v
          JOIN workspace_automations a ON a.workspace_id = v.workspace_id AND a.id = v.automation_id
          WHERE v.workspace_id = ${automation.workspaceId} AND v.automation_id = ${automation.id}
            AND v.version = ${automation.currentVersion} AND a.current_version = ${automation.currentVersion} AND a.status = 'active'
          LIMIT 1
        ), inserted_signal AS (
          INSERT INTO workspace_automation_signals (workspace_id, automation_id, trigger_id, trigger_type, event_type, source_id, occurred_at, deduplication_key, provenance, payload, status)
          SELECT ${automation.workspaceId}, ${automation.id}, ${automation.id}, 'monitor_condition', ${eventType}, ${new URL(config.url).hostname}, now(), ${deduplicationKey}, 'monitor_adapter', ${JSON.stringify(payload)}::jsonb, 'matched'
          FROM current_version
          ON CONFLICT (workspace_id, trigger_id, deduplication_key) DO NOTHING
          RETURNING id
        )
        INSERT INTO workspace_automation_dispatches (workspace_id, signal_id, automation_id, automation_version, idempotency_key, definition_snapshot, status, available_at)
        SELECT ${automation.workspaceId}, inserted_signal.id, ${automation.id}, ${automation.currentVersion}, ${deduplicationKey}, current_version.snapshot, 'queued', now()
        FROM inserted_signal CROSS JOIN current_version
        ON CONFLICT (workspace_id, automation_id, idempotency_key) DO NOTHING
      `);
    });
    checked += 1; if (eventType) enqueued += 1;
  }
  return { checked, enqueued, skipped };
}

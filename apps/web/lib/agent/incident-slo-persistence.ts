import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Input = {
  workspaceId: number; actorUserId: string; sloId: string; automationId: string; name: string;
  sliType: "availability" | "latency"; objectiveBasisPoints: number; rollingWindowDays: number;
  latencyThresholdMs: number | null; warningBudgetPercent: number; criticalBudgetPercent: number;
  fastBurnRateThresholdMilli: number; slowBurnRateThresholdMilli: number;
  fastBurnMinimumSamples: number; slowBurnMinimumSamples: number; excludeMaintenance: boolean;
};
type Rows<T> = { rows?: T[] };

export async function setIncidentSloEnabled(tx: Tx, input: {
  workspaceId: number; actorUserId: string; sloId: string; enabled: boolean;
}) {
  const result = await tx.execute(sql`UPDATE workspace_monitor_slos SET enabled=${input.enabled},updated_at=now()
    WHERE workspace_id=${input.workspaceId} AND id=${input.sloId}::uuid
    RETURNING id,enabled`);
  const row = (result as unknown as Rows<{ id: string; enabled: boolean }>).rows?.[0];
  if (!row) return null;
  await tx.execute(sql`INSERT INTO activity_events
    (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
    VALUES (${input.workspaceId},${input.actorUserId},'monitor.slo.updated','monitor_slo',${row.id},
      ${"Service-level objective " + (input.enabled ? "enabled" : "disabled")},
      ${JSON.stringify({ enabled: input.enabled })}::jsonb)`);
  return row;
}

export async function updateIncidentSloConfiguration(tx: Tx, input: Input) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"monitor-slos:" + input.workspaceId},0))`);
  const existingResult = await tx.execute(sql`SELECT id,automation_id AS "automationId",name,
      sli_type AS "sliType",objective_basis_points AS "objectiveBasisPoints",
      rolling_window_days AS "rollingWindowDays",latency_threshold_ms AS "latencyThresholdMs",
      warning_budget_percent AS "warningBudgetPercent",critical_budget_percent AS "criticalBudgetPercent",
      fast_burn_rate_threshold_milli AS "fastBurnRateThresholdMilli",
      slow_burn_rate_threshold_milli AS "slowBurnRateThresholdMilli",
      fast_burn_minimum_samples AS "fastBurnMinimumSamples",
      slow_burn_minimum_samples AS "slowBurnMinimumSamples",exclude_maintenance AS "excludeMaintenance"
    FROM workspace_monitor_slos WHERE workspace_id=${input.workspaceId} AND id=${input.sloId}::uuid FOR UPDATE`);
  const existing=(existingResult as unknown as Rows<Record<string,unknown>>).rows?.[0];
  if(!existing) return {kind:"not_found" as const};
  const monitor=await tx.execute(sql`SELECT id FROM workspace_automations
    WHERE workspace_id=${input.workspaceId} AND id=${input.automationId}::uuid
      AND status='active' AND trigger_type='monitor_condition'
      AND trigger_config->>'monitorType'='http_endpoint' FOR SHARE`);
  if(!(monitor as unknown as Rows<{id:string}>).rows?.length) return {kind:"invalid_automation" as const};
  const duplicate=await tx.execute(sql`SELECT id FROM workspace_monitor_slos
    WHERE workspace_id=${input.workspaceId} AND automation_id=${input.automationId}::uuid
      AND name=${input.name} AND id<>${input.sloId}::uuid LIMIT 1`);
  if((duplicate as unknown as Rows<{id:string}>).rows?.length) return {kind:"duplicate" as const};
  const update=await tx.execute(sql`UPDATE workspace_monitor_slos SET
      automation_id=${input.automationId}::uuid,name=${input.name},sli_type=${input.sliType},
      objective_basis_points=${input.objectiveBasisPoints},rolling_window_days=${input.rollingWindowDays},
      latency_threshold_ms=${input.latencyThresholdMs},warning_budget_percent=${input.warningBudgetPercent},
      critical_budget_percent=${input.criticalBudgetPercent},exclude_maintenance=${input.excludeMaintenance},
      fast_burn_rate_threshold_milli=${input.fastBurnRateThresholdMilli},
      slow_burn_rate_threshold_milli=${input.slowBurnRateThresholdMilli},
      fast_burn_minimum_samples=${input.fastBurnMinimumSamples},slow_burn_minimum_samples=${input.slowBurnMinimumSamples},
      updated_at=now() WHERE workspace_id=${input.workspaceId} AND id=${input.sloId}::uuid RETURNING id`);
  const row=(update as unknown as Rows<{id:string}>).rows?.[0];
  if(!row) return {kind:"not_found" as const};
  await tx.execute(sql`DELETE FROM workspace_monitor_slo_states
    WHERE workspace_id=${input.workspaceId} AND slo_id=${input.sloId}::uuid`);
  const current={
    automationId:input.automationId,name:input.name,sliType:input.sliType,
    objectiveBasisPoints:input.objectiveBasisPoints,rollingWindowDays:input.rollingWindowDays,
    latencyThresholdMs:input.latencyThresholdMs,warningBudgetPercent:input.warningBudgetPercent,
    criticalBudgetPercent:input.criticalBudgetPercent,fastBurnRateThresholdMilli:input.fastBurnRateThresholdMilli,
    slowBurnRateThresholdMilli:input.slowBurnRateThresholdMilli,fastBurnMinimumSamples:input.fastBurnMinimumSamples,
    slowBurnMinimumSamples:input.slowBurnMinimumSamples,excludeMaintenance:input.excludeMaintenance,
  };
  await tx.execute(sql`INSERT INTO activity_events
    (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
    VALUES (${input.workspaceId},${input.actorUserId},'monitor.slo.updated','monitor_slo',${input.sloId},
      'Service-level objective configuration updated; rolling budget recalculation reset',
      ${JSON.stringify({previous:existing,current,stateReset:true})}::jsonb)`);
  return {kind:"updated" as const,id:row.id};
}

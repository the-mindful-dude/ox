import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAutomations, workspaceHttpMonitorHistory } from "@/lib/db/schema";
import { applyMonitorIncidentState } from "./monitor-incidents";
import { classifyMonitorSeverity } from "./monitor-incident-policy";
import { evaluateMonitorHysteresis } from "./monitor-hysteresis";
import { getDnsTlsMonitorEvents, inspectDnsRecords, inspectTlsCertificate, parseDnsMonitorConfig, parseTlsMonitorConfig } from "./dns-tls-monitor";

type MonitorRow={id:string;name:string;workspaceId:number;currentVersion:number;triggerConfig:Record<string,unknown>};
export async function processDnsTlsMonitors(limit=5,workspaceId?:number){
 if(workspaceId!==undefined&&(!Number.isSafeInteger(workspaceId)||workspaceId<=0))throw new Error("dns_tls_monitor_workspace_id_invalid");
 const db=getDb();
 const rows=await db.select({name:workspaceAutomations.name,id:workspaceAutomations.id,workspaceId:workspaceAutomations.workspaceId,currentVersion:workspaceAutomations.currentVersion,triggerConfig:workspaceAutomations.triggerConfig})
  .from(workspaceAutomations).where(and(
   eq(workspaceAutomations.status,"active"),eq(workspaceAutomations.triggerType,"monitor_condition"),
   sql`${workspaceAutomations.triggerConfig}->>'monitorType' IN ('dns_records','tls_certificate')`,
   sql`NOT EXISTS (
    SELECT 1 FROM workspace_http_monitor_states state
    WHERE state.workspace_id=${workspaceAutomations.workspaceId} AND state.automation_id=${workspaceAutomations.id}
      AND state.last_checked_at > now() - make_interval(mins => CASE WHEN ${workspaceAutomations.triggerConfig}->>'intervalMinutes' ~ '^[0-9]{1,4}
  .orderBy(asc(workspaceAutomations.updatedAt)).limit(Math.max(1,Math.min(limit,5))) as MonitorRow[];
 let checked=0,enqueued=0,skipped=0;
 for(const row of rows){
  const dns=parseDnsMonitorConfig(row.triggerConfig),tls=parseTlsMonitorConfig(row.triggerConfig);
  const interval=dns?.intervalMinutes??tls?.intervalMinutes;if(!interval){skipped++;continue;}
  const claim=await db.execute(sql`
   WITH prior AS (SELECT last_condition_met,last_content_hash,consecutive_failure_count,consecutive_recovery_count FROM workspace_http_monitor_states WHERE workspace_id=${row.workspaceId} AND automation_id=${row.id}),
   claimed AS (INSERT INTO workspace_http_monitor_states(workspace_id,automation_id,last_checked_at) VALUES(${row.workspaceId},${row.id},now())
    ON CONFLICT(workspace_id,automation_id) DO UPDATE SET last_checked_at=now(),updated_at=now()
    WHERE workspace_http_monitor_states.last_checked_at<=now()-make_interval(mins=>${interval}) RETURNING automation_id)
   SELECT (SELECT last_condition_met FROM prior) AS previous_condition_met,(SELECT last_content_hash FROM prior) AS previous_content_hash, COALESCE((SELECT consecutive_failure_count FROM prior),0)::int AS consecutive_failure_count, COALESCE((SELECT consecutive_recovery_count FROM prior),0)::int AS consecutive_recovery_count FROM claimed
  `) as unknown as {rows:Array<{previous_condition_met:boolean|null;previous_content_hash:string|null;consecutive_failure_count:number;consecutive_recovery_count:number}>};
  const previous=claim.rows[0];if(!previous){skipped++;continue;}
  let fingerprint:string|null=null,observedConditionMet=false,latency=0,errorCode:string|null=null,payload:Record<string,unknown>={};
  const started=performance.now();
  try{
   if(dns){const result=await inspectDnsRecords(dns.hostname,dns.recordTypes);fingerprint=result.fingerprint;payload={monitorType:"dns_records",hostname:result.hostname,recordTypes:dns.recordTypes,recordFingerprint:fingerprint};}
   else if(tls){const result=await inspectTlsCertificate(tls.hostname,tls.warningDays);fingerprint=result.fingerprint;observedConditionMet=result.warning;payload={monitorType:"tls_certificate",hostname:result.hostname,daysRemaining:result.daysRemaining,validTo:result.validTo,expired:result.expired,warning:result.warning};}
  }catch(error){errorCode=error instanceof Error&&/^(blocked_address|invalid_target|dns_lookup_failed|tls_timeout|tls_validation_failed)$/.test(error.message)?error.message:"monitor_probe_failed";observedConditionMet=true;}
  latency=Math.round(performance.now()-started);
  const hysteresis=evaluateMonitorHysteresis({previousConditionMet:previous.previous_condition_met,consecutiveFailureCount:previous.consecutive_failure_count,consecutiveRecoveryCount:previous.consecutive_recovery_count,observedConditionMet,failureThreshold:dns?.failureThreshold??tls!.failureThreshold,recoveryThreshold:dns?.recoveryThreshold??tls!.recoveryThreshold});
  const conditionMet=hysteresis.conditionMet;
  const changed=Boolean(dns&&previous.previous_content_hash&&fingerprint&&previous.previous_content_hash!==fingerprint);
  const eventTypes=getDnsTlsMonitorEvents({dnsRecordsChanged:changed,previousConditionMet:previous.previous_condition_met,conditionMet});
  await db.transaction(async tx=>{
   await tx.execute(sql`UPDATE workspace_http_monitor_states SET last_condition_met=${conditionMet},consecutive_failure_count=${hysteresis.consecutiveFailureCount},consecutive_recovery_count=${hysteresis.consecutiveRecoveryCount},last_status_code=NULL,last_latency_ms=${latency},last_content_hash=COALESCE(${fingerprint},last_content_hash),last_error_code=${errorCode},updated_at=now() WHERE workspace_id=${row.workspaceId} AND automation_id=${row.id}`);
   await tx.insert(workspaceHttpMonitorHistory).values({workspaceId:row.workspaceId,automationId:row.id,conditionMet:observedConditionMet,statusCode:null,latencyMs:latency,errorCode});
   await applyMonitorIncidentState(tx,{
    workspaceId:row.workspaceId,automationId:row.id,automationName:row.name,
    source:dns?"dns_records":"tls_certificate",conditionMet,
    severity:classifyMonitorSeverity({source:dns?"dns_records":"tls_certificate",conditionMet,errorCode,expired:Boolean(payload.expired)}),
    title:(dns?.hostname??tls?.hostname??"Monitor")+" "+(dns?"DNS":"TLS")+" monitor",
    description:errorCode?"Monitor probe failed: "+errorCode:tls&&conditionMet?"TLS certificate is expired or within its configured warning window.":conditionMet?"The monitor condition is not healthy.":"The monitor condition returned to normal.",
    payload:{...payload,conditionMet,observedConditionMet,consecutiveFailureCount:hysteresis.consecutiveFailureCount,consecutiveRecoveryCount:hysteresis.consecutiveRecoveryCount,errorCode,latencyMs:latency},
   });
   for(const eventType of eventTypes){
    const key=`dns-tls-monitor:${eventType}:${fingerprint??errorCode??"condition"}:${randomUUID()}`;
    await tx.execute(sql`
     WITH current_version AS (SELECT v.snapshot FROM workspace_automation_versions v JOIN workspace_automations a ON a.workspace_id=v.workspace_id AND a.id=v.automation_id
      WHERE v.workspace_id=${row.workspaceId} AND v.automation_id=${row.id} AND v.version=${row.currentVersion} AND a.current_version=${row.currentVersion} AND a.status='active' LIMIT 1),
     inserted AS (INSERT INTO workspace_automation_signals(workspace_id,automation_id,trigger_id,trigger_type,event_type,source_id,occurred_at,deduplication_key,provenance,payload,status)
      SELECT ${row.workspaceId},${row.id},${row.id},'monitor_condition',${eventType},${dns?.hostname??tls?.hostname},now(),${key},'monitor_adapter',${JSON.stringify({...payload,eventType,conditionMet,observedConditionMet,consecutiveFailureCount:hysteresis.consecutiveFailureCount,consecutiveRecoveryCount:hysteresis.consecutiveRecoveryCount,errorCode,latencyMs:latency})}::jsonb,'matched' FROM current_version
      ON CONFLICT(workspace_id,trigger_id,deduplication_key) DO NOTHING RETURNING id)
     INSERT INTO workspace_automation_dispatches(workspace_id,signal_id,automation_id,automation_version,idempotency_key,definition_snapshot,status,available_at)
      SELECT ${row.workspaceId},inserted.id,${row.id},${row.currentVersion},${key},current_version.snapshot,'queued',now() FROM inserted CROSS JOIN current_version
      ON CONFLICT(workspace_id,automation_id,idempotency_key) DO NOTHING
    `);
   }
  });
  checked++;enqueued+=eventTypes.length;
 }
 return {checked,enqueued,skipped};
}
 THEN (${workspaceAutomations.triggerConfig}->>'intervalMinutes')::int ELSE 60 END)
   )`,
   workspaceId===undefined?undefined:eq(workspaceAutomations.workspaceId,workspaceId),
  ))
  .orderBy(asc(workspaceAutomations.updatedAt)).limit(Math.max(1,Math.min(limit,5))) as MonitorRow[];
 let checked=0,enqueued=0,skipped=0;
 for(const row of rows){
  const dns=parseDnsMonitorConfig(row.triggerConfig),tls=parseTlsMonitorConfig(row.triggerConfig);
  const interval=dns?.intervalMinutes??tls?.intervalMinutes;if(!interval){skipped++;continue;}
  const claim=await db.execute(sql`
   WITH prior AS (SELECT last_condition_met,last_content_hash,consecutive_failure_count,consecutive_recovery_count FROM workspace_http_monitor_states WHERE workspace_id=${row.workspaceId} AND automation_id=${row.id}),
   claimed AS (INSERT INTO workspace_http_monitor_states(workspace_id,automation_id,last_checked_at) VALUES(${row.workspaceId},${row.id},now())
    ON CONFLICT(workspace_id,automation_id) DO UPDATE SET last_checked_at=now(),updated_at=now()
    WHERE workspace_http_monitor_states.last_checked_at<=now()-make_interval(mins=>${interval}) RETURNING automation_id)
   SELECT (SELECT last_condition_met FROM prior) AS previous_condition_met,(SELECT last_content_hash FROM prior) AS previous_content_hash, COALESCE((SELECT consecutive_failure_count FROM prior),0)::int AS consecutive_failure_count, COALESCE((SELECT consecutive_recovery_count FROM prior),0)::int AS consecutive_recovery_count FROM claimed
  `) as unknown as {rows:Array<{previous_condition_met:boolean|null;previous_content_hash:string|null;consecutive_failure_count:number;consecutive_recovery_count:number}>};
  const previous=claim.rows[0];if(!previous){skipped++;continue;}
  let fingerprint:string|null=null,observedConditionMet=false,latency=0,errorCode:string|null=null,payload:Record<string,unknown>={};
  const started=performance.now();
  try{
   if(dns){const result=await inspectDnsRecords(dns.hostname,dns.recordTypes);fingerprint=result.fingerprint;payload={monitorType:"dns_records",hostname:result.hostname,recordTypes:dns.recordTypes,recordFingerprint:fingerprint};}
   else if(tls){const result=await inspectTlsCertificate(tls.hostname,tls.warningDays);fingerprint=result.fingerprint;observedConditionMet=result.warning;payload={monitorType:"tls_certificate",hostname:result.hostname,daysRemaining:result.daysRemaining,validTo:result.validTo,expired:result.expired,warning:result.warning};}
  }catch(error){errorCode=error instanceof Error&&/^(blocked_address|invalid_target|dns_lookup_failed|tls_timeout|tls_validation_failed)$/.test(error.message)?error.message:"monitor_probe_failed";observedConditionMet=true;}
  latency=Math.round(performance.now()-started);
  const hysteresis=evaluateMonitorHysteresis({previousConditionMet:previous.previous_condition_met,consecutiveFailureCount:previous.consecutive_failure_count,consecutiveRecoveryCount:previous.consecutive_recovery_count,observedConditionMet,failureThreshold:dns?.failureThreshold??tls!.failureThreshold,recoveryThreshold:dns?.recoveryThreshold??tls!.recoveryThreshold});
  const conditionMet=hysteresis.conditionMet;
  const changed=Boolean(dns&&previous.previous_content_hash&&fingerprint&&previous.previous_content_hash!==fingerprint);
  const eventTypes=getDnsTlsMonitorEvents({dnsRecordsChanged:changed,previousConditionMet:previous.previous_condition_met,conditionMet});
  await db.transaction(async tx=>{
   await tx.execute(sql`UPDATE workspace_http_monitor_states SET last_condition_met=${conditionMet},consecutive_failure_count=${hysteresis.consecutiveFailureCount},consecutive_recovery_count=${hysteresis.consecutiveRecoveryCount},last_status_code=NULL,last_latency_ms=${latency},last_content_hash=${fingerprint},last_error_code=${errorCode},updated_at=now() WHERE workspace_id=${row.workspaceId} AND automation_id=${row.id}`);
   await tx.insert(workspaceHttpMonitorHistory).values({workspaceId:row.workspaceId,automationId:row.id,conditionMet:observedConditionMet,statusCode:null,latencyMs:latency,errorCode});
   await applyMonitorIncidentState(tx,{
    workspaceId:row.workspaceId,automationId:row.id,automationName:row.name,
    source:dns?"dns_records":"tls_certificate",conditionMet,
    severity:classifyMonitorSeverity({source:dns?"dns_records":"tls_certificate",conditionMet,errorCode,expired:Boolean(payload.expired)}),
    title:(dns?.hostname??tls?.hostname??"Monitor")+" "+(dns?"DNS":"TLS")+" monitor",
    description:errorCode?"Monitor probe failed: "+errorCode:tls&&conditionMet?"TLS certificate is expired or within its configured warning window.":conditionMet?"The monitor condition is not healthy.":"The monitor condition returned to normal.",
    payload:{...payload,conditionMet,observedConditionMet,consecutiveFailureCount:hysteresis.consecutiveFailureCount,consecutiveRecoveryCount:hysteresis.consecutiveRecoveryCount,errorCode,latencyMs:latency},
   });
   for(const eventType of eventTypes){
    const key=`dns-tls-monitor:${eventType}:${fingerprint??errorCode??"condition"}:${randomUUID()}`;
    await tx.execute(sql`
     WITH current_version AS (SELECT v.snapshot FROM workspace_automation_versions v JOIN workspace_automations a ON a.workspace_id=v.workspace_id AND a.id=v.automation_id
      WHERE v.workspace_id=${row.workspaceId} AND v.automation_id=${row.id} AND v.version=${row.currentVersion} AND a.current_version=${row.currentVersion} AND a.status='active' LIMIT 1),
     inserted AS (INSERT INTO workspace_automation_signals(workspace_id,automation_id,trigger_id,trigger_type,event_type,source_id,occurred_at,deduplication_key,provenance,payload,status)
      SELECT ${row.workspaceId},${row.id},${row.id},'monitor_condition',${eventType},${dns?.hostname??tls?.hostname},now(),${key},'monitor_adapter',${JSON.stringify({...payload,eventType,conditionMet,observedConditionMet,consecutiveFailureCount:hysteresis.consecutiveFailureCount,consecutiveRecoveryCount:hysteresis.consecutiveRecoveryCount,errorCode,latencyMs:latency})}::jsonb,'matched' FROM current_version
      ON CONFLICT(workspace_id,trigger_id,deduplication_key) DO NOTHING RETURNING id)
     INSERT INTO workspace_automation_dispatches(workspace_id,signal_id,automation_id,automation_version,idempotency_key,definition_snapshot,status,available_at)
      SELECT ${row.workspaceId},inserted.id,${row.id},${row.currentVersion},${key},current_version.snapshot,'queued',now() FROM inserted CROSS JOIN current_version
      ON CONFLICT(workspace_id,automation_id,idempotency_key) DO NOTHING
    `);
   }
  });
  checked++;enqueued+=eventTypes.length;
 }
 return {checked,enqueued,skipped};
}

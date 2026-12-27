import { sql } from "drizzle-orm";
import { getDb } from "../db";
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type RuleKind = "window" | "suppression" | "schedule";
const tableByKind: Record<RuleKind,string> = { window:"workspace_monitor_maintenance_windows", suppression:"workspace_monitor_alert_suppressions", schedule:"workspace_monitor_maintenance_schedules" };
const rows = (result:unknown) => (result as {rows?:Record<string,unknown>[]}).rows ?? [];

export async function createMaintenanceWindow(tx:Tx,input:{workspaceId:number;actorUserId:string;automationId:string|null;name:string;reason:string;startsAt:Date;endsAt:Date;suppressNotifications:boolean;suppressEscalations:boolean}) {
 const result=await tx.execute(sql`INSERT INTO workspace_monitor_maintenance_windows
 (workspace_id,automation_id,name,reason,starts_at,ends_at,suppress_notifications,suppress_escalations,created_by)
 VALUES (${input.workspaceId},${input.automationId}::uuid,${input.name},${input.reason},${input.startsAt.toISOString()}::timestamptz,${input.endsAt.toISOString()}::timestamptz,${input.suppressNotifications},${input.suppressEscalations},${input.actorUserId})
 RETURNING id,name,starts_at AS "startsAt",ends_at AS "endsAt",enabled`);
 const row=rows(result)[0]; if(!row)return null;
 await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
 VALUES (${input.workspaceId},${input.actorUserId},'monitor.maintenance.created','monitor_maintenance_window',${String(row.id)},${"Maintenance window created: "+input.name},
 ${JSON.stringify({automationId:input.automationId,suppressNotifications:input.suppressNotifications,suppressEscalations:input.suppressEscalations})}::jsonb)`);
 return row;
}
export async function createAlertSuppression(tx:Tx,input:{workspaceId:number;actorUserId:string;automationId:string|null;severity:"info"|"warning"|"critical"|null;reason:string;startsAt:Date;endsAt:Date}) {
 const result=await tx.execute(sql`INSERT INTO workspace_monitor_alert_suppressions
 (workspace_id,automation_id,severity,reason,starts_at,ends_at,created_by)
 VALUES (${input.workspaceId},${input.automationId}::uuid,${input.severity},${input.reason},${input.startsAt.toISOString()}::timestamptz,${input.endsAt.toISOString()}::timestamptz,${input.actorUserId})
 RETURNING id,reason,severity,starts_at AS "startsAt",ends_at AS "endsAt",enabled`);
 const row=rows(result)[0]; if(!row)return null;
 await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
 VALUES (${input.workspaceId},${input.actorUserId},'monitor.alert_suppression.created','monitor_alert_suppression',${String(row.id)},${"Alert suppression created: "+input.reason},
 ${JSON.stringify({automationId:input.automationId,severity:input.severity,startsAt:input.startsAt.toISOString(),endsAt:input.endsAt.toISOString()})}::jsonb)`);
 return row;
}
export async function updateMaintenanceRule(tx:Tx,input:{workspaceId:number;actorUserId:string;kind:RuleKind;id:string;enabled:boolean;operation:"updated"|"disabled"}) {
 const result=await tx.execute(sql`UPDATE ${sql.raw(tableByKind[input.kind])} SET enabled=${input.enabled},updated_at=now()
 WHERE workspace_id=${input.workspaceId} AND id=${input.id}::uuid RETURNING id,enabled`);
 const row=rows(result)[0]; if(!row)return null;
 await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
 VALUES (${input.workspaceId},${input.actorUserId},${input.operation==="disabled"?"monitor.maintenance_rule.disabled":"monitor.maintenance_rule.updated"},
 ${input.kind},${input.id},${input.operation==="disabled"?"Maintenance rule disabled":"Maintenance rule "+(input.enabled?"enabled":"disabled")},
 ${JSON.stringify({enabled:input.enabled,kind:input.kind})}::jsonb)`);
 return row;
}

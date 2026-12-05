import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { wouldCreateServiceDependencyCycle, type ServiceDependencyEdge } from "@/lib/agent/service-catalog-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canManage = (role: string) => role === "owner" || role === "admin";
const rows = (result: unknown) => (result as { rows?: Record<string, unknown>[] }).rows ?? [];
const validTier = (value: unknown): value is "critical" | "high" | "standard" | "low" =>
  value === "critical" || value === "high" || value === "standard" || value === "low";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const [servicesResult, monitorsResult, linksResult, dependenciesResult, membersResult] = await Promise.all([
    db.execute(sql`SELECT s.id, s.name, s.slug, s.description, s.tier, s.owner_user_id AS "ownerUserId",
      owner.name AS "ownerName", owner.email AS "ownerEmail",
      s.created_at AS "createdAt", s.updated_at AS "updatedAt",
      COUNT(DISTINCT sm.automation_id)::int AS "monitorCount",
      COUNT(DISTINCT i.id) FILTER (WHERE i.status IN ('open','acknowledged'))::int AS "activeIncidents",
      COUNT(DISTINCT i.id) FILTER (WHERE i.status='resolved')::int AS "resolvedIncidents",
      COALESCE(metrics.active_monitor_count,0)::int AS "activeMonitorCount",
      COALESCE(metrics.healthy_count,0)::int AS "healthyMonitorCount",
      COALESCE(metrics.failing_count,0)::int AS "failingMonitorCount",
      COALESCE(metrics.stale_count,0)::int AS "staleMonitorCount",
      COALESCE(metrics.uninitialized_count,0)::int AS "uninitializedMonitorCount",
      CASE
        WHEN COUNT(DISTINCT sm.automation_id)=0 OR COALESCE(metrics.active_monitor_count,0)=0 THEN 'unknown'
        WHEN COALESCE(metrics.failing_count,0)>0 THEN 'failing'
        WHEN COALESCE(metrics.stale_count,0)+COALESCE(metrics.uninitialized_count,0)>0 THEN 'stale'
        ELSE 'healthy'
      END AS "healthStatus"
      FROM workspace_monitor_services s
      LEFT JOIN "user" owner ON owner.id=s.owner_user_id
      LEFT JOIN workspace_monitor_service_monitors sm ON sm.workspace_id=s.workspace_id AND sm.service_id=s.id
      LEFT JOIN workspace_monitor_incidents i ON i.workspace_id=sm.workspace_id AND i.automation_id=sm.automation_id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*) FILTER (WHERE a.status='active')::int AS active_monitor_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NULL)::int AS uninitialized_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NOT NULL
            AND state.last_checked_at < now() - make_interval(mins => (CASE
              WHEN a.trigger_config->>'intervalMinutes' ~ '^[0-9]{1,5}$'
              THEN LEAST(GREATEST((a.trigger_config->>'intervalMinutes')::int,1),1440)
              ELSE 60 END) * 2))::int AS stale_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NOT NULL
            AND state.last_checked_at >= now() - make_interval(mins => (CASE
              WHEN a.trigger_config->>'intervalMinutes' ~ '^[0-9]{1,5}$'
              THEN LEAST(GREATEST((a.trigger_config->>'intervalMinutes')::int,1),1440)
              ELSE 60 END) * 2)
            AND (state.last_error_code IS NOT NULL OR state.last_condition_met=false))::int AS failing_count,
          COUNT(*) FILTER (WHERE a.status='active' AND state.automation_id IS NOT NULL
            AND state.last_checked_at >= now() - make_interval(mins => (CASE
              WHEN a.trigger_config->>'intervalMinutes' ~ '^[0-9]{1,5}$'
              THEN LEAST(GREATEST((a.trigger_config->>'intervalMinutes')::int,1),1440)
              ELSE 60 END) * 2)
            AND state.last_error_code IS NULL AND state.last_condition_met=true)::int AS healthy_count
        FROM workspace_monitor_service_monitors service_link
        JOIN workspace_automations a ON a.workspace_id=service_link.workspace_id AND a.id=service_link.automation_id
        LEFT JOIN workspace_http_monitor_states state ON state.workspace_id=a.workspace_id AND state.automation_id=a.id
        WHERE service_link.workspace_id=s.workspace_id AND service_link.service_id=s.id
          AND a.trigger_config->>'monitorType' IN ('http_endpoint','dns_records','tls_certificate')
      ) metrics ON true
      WHERE s.workspace_id=${workspace.id}
      GROUP BY s.id,owner.name,owner.email,metrics.active_monitor_count,metrics.healthy_count,
        metrics.failing_count,metrics.stale_count,metrics.uninitialized_count
      ORDER BY CASE s.tier WHEN 'critical' THEN 1 WHEN 'high' THEN 2 WHEN 'standard' THEN 3 ELSE 4 END, s.name LIMIT 200`),
    db.execute(sql`SELECT id, name, status
      FROM workspace_automations WHERE workspace_id=${workspace.id} AND trigger_type='monitor_condition'
      ORDER BY name LIMIT 200`),
    db.execute(sql`SELECT sm.id, sm.service_id AS "serviceId", sm.automation_id AS "automationId",
      sm.relationship, a.name AS "automationName", a.status AS "automationStatus",
      state.last_checked_at AS "lastCheckedAt", state.last_condition_met AS "lastConditionMet",
      state.last_error_code AS "lastErrorCode", state.last_status_code AS "lastStatusCode",
      state.last_latency_ms AS "lastLatencyMs"
      FROM workspace_monitor_service_monitors sm
      JOIN workspace_automations a ON a.workspace_id=sm.workspace_id AND a.id=sm.automation_id
      LEFT JOIN workspace_http_monitor_states state ON state.workspace_id=a.workspace_id AND state.automation_id=a.id
      WHERE sm.workspace_id=${workspace.id} ORDER BY a.name LIMIT 1000`),
    db.execute(sql`SELECT d.id, d.service_id AS "serviceId", d.depends_on_service_id AS "dependsOnServiceId",
      d.relationship, s.name AS "serviceName", target.name AS "dependsOnServiceName"
      FROM workspace_monitor_service_dependencies d
      JOIN workspace_monitor_services s ON s.workspace_id=d.workspace_id AND s.id=d.service_id
      JOIN workspace_monitor_services target ON target.workspace_id=d.workspace_id AND target.id=d.depends_on_service_id
      WHERE d.workspace_id=${workspace.id}
      ORDER BY s.name,target.name LIMIT 1000`),
    db.execute(sql`SELECT member.user_id AS id, account.name, account.email, member.role
      FROM workspace_members member JOIN "user" account ON account.id=member.user_id
      WHERE member.workspace_id=${workspace.id} ORDER BY account.name LIMIT 250`),
  ]);
  return NextResponse.json({
    services: rows(servicesResult), monitors: rows(monitorsResult),
    monitorLinks: rows(linksResult), dependencies: rows(dependenciesResult),
    members: rows(membersResult), canManage: canManage(workspace.role),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can manage the service catalog." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "A service catalog action is required." }, { status: 400 });
  const input = body as Record<string, unknown>;
  const action = input.action;
  const db = getDb();


  if (action === "create_service") {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const description = typeof input.description === "string" ? input.description.trim().slice(0, 2000) : "";
    const tier = validTier(input.tier) ? input.tier : "standard";
    const ownerUserId = input.ownerUserId === null || input.ownerUserId === "unassigned" ? null : typeof input.ownerUserId === "string" ? input.ownerUserId : null;
    if (name.length < 2 || name.length > 100) return NextResponse.json({ error: "Service name must be 2–100 characters." }, { status: 400 });
    if (ownerUserId) {
      const membership = rows(await db.execute(sql`SELECT 1 FROM workspace_members WHERE workspace_id=${workspace.id} AND user_id=${ownerUserId} LIMIT 1`))[0];
      if (!membership) return NextResponse.json({ error: "Service owners must be members of this workspace." }, { status: 400 });
    }
    const id = randomUUID();
    const slug = name.toLocaleLowerCase("en").normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90) + "-" + id.slice(0, 8);
    const created = await db.transaction(async (tx) => {
      const result = await tx.execute(sql`INSERT INTO workspace_monitor_services
        (id,workspace_id,name,slug,description,tier,owner_user_id,created_by)
        VALUES (${id}::uuid,${workspace.id},${name},${slug},${description},${tier},${ownerUserId},${session.user.id})
        RETURNING id,name,slug,description,tier,created_at AS "createdAt"`);
      const row = rows(result)[0];
      await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES (${workspace.id},${session.user.id},'monitor.service.created','monitor_service',${id},${"Service created: " + name},${JSON.stringify({ tier })}::jsonb)`);
      return row;
    });
    return NextResponse.json({ service: created }, { status: 201 });
  }

  if (action === "update_service") {
    const id = typeof input.serviceId === "string" && UUID.test(input.serviceId) ? input.serviceId : null;
    const name = typeof input.name === "string" ? input.name.trim() : "";
    const description = typeof input.description === "string" ? input.description.trim().slice(0, 2000) : "";
    const tier = validTier(input.tier) ? input.tier : null;
    const ownerUserId = input.ownerUserId === null || input.ownerUserId === "unassigned" ? null : typeof input.ownerUserId === "string" ? input.ownerUserId : null;
    if (!id || name.length < 2 || name.length > 100 || !tier) return NextResponse.json({ error: "A valid service ID, name and tier are required." }, { status: 400 });
    if (ownerUserId) {
      const membership = rows(await db.execute(sql`SELECT 1 FROM workspace_members WHERE workspace_id=${workspace.id} AND user_id=${ownerUserId} LIMIT 1`))[0];
      if (!membership) return NextResponse.json({ error: "Service owners must be members of this workspace." }, { status: 400 });
    }
    const result = await db.transaction(async (tx) => {
      const updated = await tx.execute(sql`UPDATE workspace_monitor_services SET name=${name},description=${description},tier=${tier},owner_user_id=${ownerUserId},updated_at=now()
        WHERE workspace_id=${workspace.id} AND id=${id}::uuid RETURNING id,name,slug,description,tier,owner_user_id AS "ownerUserId"`);
      const row = rows(updated)[0];
      if (row) await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES (${workspace.id},${session.user.id},'monitor.service.updated','monitor_service',${id},${"Service updated: " + name},${JSON.stringify({ tier })}::jsonb)`);
      return row;
    });
    if (!result) return NextResponse.json({ error: "Service not found." }, { status: 404 });
    return NextResponse.json({ service: result });
  }

  if (action === "delete_service") {
    const id = typeof input.serviceId === "string" && UUID.test(input.serviceId) ? input.serviceId : null;
    if (!id) return NextResponse.json({ error: "A valid service ID is required." }, { status: 400 });
    const deleted = await db.transaction(async (tx) => {
      const result = await tx.execute(sql`DELETE FROM workspace_monitor_services WHERE workspace_id=${workspace.id} AND id=${id}::uuid RETURNING name`);
      const row = rows(result)[0];
      if (row) await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary)
        VALUES (${workspace.id},${session.user.id},'monitor.service.deleted','monitor_service',${id},${"Service deleted: " + String(row.name)})`);
      return row;
    });
    if (!deleted) return NextResponse.json({ error: "Service not found." }, { status: 404 });
    return NextResponse.json({ deleted: true });
  }

  if (action === "attach_monitor") {
    const serviceId = typeof input.serviceId === "string" && UUID.test(input.serviceId) ? input.serviceId : null;
    const automationId = typeof input.automationId === "string" && UUID.test(input.automationId) ? input.automationId : null;
    const relationship = input.relationship === "supporting" ? "supporting" : "primary";
    if (!serviceId || !automationId) return NextResponse.json({ error: "A service and monitor are required." }, { status: 400 });
    const linked = await db.transaction(async (tx) => {
      const result = await tx.execute(sql`INSERT INTO workspace_monitor_service_monitors (workspace_id,service_id,automation_id,relationship)
        SELECT ${workspace.id},s.id,a.id,${relationship} FROM workspace_monitor_services s
        JOIN workspace_automations a ON a.workspace_id=s.workspace_id AND a.id=${automationId}::uuid AND a.trigger_type='monitor_condition'
        WHERE s.workspace_id=${workspace.id} AND s.id=${serviceId}::uuid
        ON CONFLICT (workspace_id,service_id,automation_id) DO UPDATE SET relationship=EXCLUDED.relationship
        RETURNING id`);
      if (!rows(result)[0]) return false;
      await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES (${workspace.id},${session.user.id},'monitor.service.monitor_attached','monitor_service',${serviceId},'Monitor linked to service',jsonb_build_object('automationId',${automationId}))`);
      return true;
    });
    if (!linked) return NextResponse.json({ error: "Service or monitor not found in this workspace." }, { status: 404 });
    return NextResponse.json({ linked: true });
  }

  if (action === "detach_monitor") {
    const id = typeof input.linkId === "string" && UUID.test(input.linkId) ? input.linkId : null;
    if (!id) return NextResponse.json({ error: "A valid monitor link is required." }, { status: 400 });
    const row = await db.transaction(async (tx) => {
      const result = await tx.execute(sql`DELETE FROM workspace_monitor_service_monitors WHERE workspace_id=${workspace.id} AND id=${id}::uuid RETURNING service_id`);
      const deleted = rows(result)[0];
      if (deleted) await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary)
        VALUES (${workspace.id},${session.user.id},'monitor.service.monitor_detached','monitor_service',${String(deleted.service_id)},'Monitor unlinked from service')`);
      return deleted;
    });
    if (!row) return NextResponse.json({ error: "Monitor link not found." }, { status: 404 });
    return NextResponse.json({ detached: true });
  }

  if (action === "add_dependency") {
    const serviceId = typeof input.serviceId === "string" && UUID.test(input.serviceId) ? input.serviceId : null;
    const dependsOnServiceId = typeof input.dependsOnServiceId === "string" && UUID.test(input.dependsOnServiceId) ? input.dependsOnServiceId : null;
    const relationship = ["depends_on","calls","hosted_on","data_from"].includes(String(input.relationship)) ? String(input.relationship) : "depends_on";
    if (!serviceId || !dependsOnServiceId) return NextResponse.json({ error: "Two valid services are required." }, { status: 400 });
    const result = await db.transaction(async (tx) => {
      // Serialize graph mutations per workspace so concurrent requests cannot
      // both pass cycle validation against the same stale edge set.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"ox-service-graph:" + workspace.id},0))`);
      const existing = rows(await tx.execute(sql`SELECT service_id AS "serviceId",depends_on_service_id AS "dependsOnServiceId"
        FROM workspace_monitor_service_dependencies WHERE workspace_id=${workspace.id}`)) as ServiceDependencyEdge[];
      if (wouldCreateServiceDependencyCycle(existing, serviceId, dependsOnServiceId)) return "cycle" as const;
      const inserted = await tx.execute(sql`INSERT INTO workspace_monitor_service_dependencies (workspace_id,service_id,depends_on_service_id,relationship)
        SELECT ${workspace.id},source.id,target.id,${relationship} FROM workspace_monitor_services source
        JOIN workspace_monitor_services target ON target.workspace_id=source.workspace_id AND target.id=${dependsOnServiceId}::uuid
        WHERE source.workspace_id=${workspace.id} AND source.id=${serviceId}::uuid
        ON CONFLICT (workspace_id,service_id,depends_on_service_id) DO NOTHING RETURNING id`);
      if (!rows(inserted)[0]) return "missing" as const;
      await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES (${workspace.id},${session.user.id},'monitor.service.dependency_added','monitor_service',${serviceId},'Service dependency added',jsonb_build_object('dependsOnServiceId',${dependsOnServiceId},'relationship',${relationship}))`);
      return "created" as const;
    });
    if (result === "cycle") return NextResponse.json({ error: "This dependency would create a cycle. Dependency graphs must remain acyclic." }, { status: 409 });
    if (result === "missing") return NextResponse.json({ error: "Services were not found or this dependency already exists." }, { status: 409 });
    return NextResponse.json({ linked: true }, { status: 201 });
  }

  if (action === "remove_dependency") {
    const id = typeof input.dependencyId === "string" && UUID.test(input.dependencyId) ? input.dependencyId : null;
    if (!id) return NextResponse.json({ error: "A valid dependency ID is required." }, { status: 400 });
    const row = await db.transaction(async (tx) => {
      const result = await tx.execute(sql`DELETE FROM workspace_monitor_service_dependencies WHERE workspace_id=${workspace.id} AND id=${id}::uuid RETURNING service_id`);
      const deleted = rows(result)[0];
      if (deleted) await tx.execute(sql`INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary)
        VALUES (${workspace.id},${session.user.id},'monitor.service.dependency_removed','monitor_service',${String(deleted.service_id)},'Service dependency removed')`);
      return deleted;
    });
    if (!row) return NextResponse.json({ error: "Dependency not found." }, { status: 404 });
    return NextResponse.json({ removed: true });
  }

  return NextResponse.json({ error: "Unsupported service catalog action." }, { status: 400 });
}

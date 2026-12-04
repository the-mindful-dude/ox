import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  activityEvents, workspaceAutomations,
  workspaceMonitorIncidentEvents, workspaceMonitorIncidents,
} from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { canTransitionIncident, incidentStatusAfterAction } from "@/lib/agent/monitor-incident-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const incidents = await db.select({
    id: workspaceMonitorIncidents.id, automationId: workspaceMonitorIncidents.automationId,
    automationName: workspaceAutomations.name, title: workspaceMonitorIncidents.title,
    description: workspaceMonitorIncidents.description, severity: workspaceMonitorIncidents.severity,
    status: workspaceMonitorIncidents.status, fingerprint: workspaceMonitorIncidents.fingerprint,
    firstSeenAt: workspaceMonitorIncidents.firstSeenAt, lastSeenAt: workspaceMonitorIncidents.lastSeenAt,
    occurrenceCount: workspaceMonitorIncidents.occurrenceCount,
    acknowledgedBy: workspaceMonitorIncidents.acknowledgedBy, acknowledgedAt: workspaceMonitorIncidents.acknowledgedAt,
    resolvedBy: workspaceMonitorIncidents.resolvedBy, resolvedAt: workspaceMonitorIncidents.resolvedAt,
    resolutionReason: workspaceMonitorIncidents.resolutionReason,
  }).from(workspaceMonitorIncidents)
    .innerJoin(workspaceAutomations, and(
      eq(workspaceAutomations.id, workspaceMonitorIncidents.automationId),
      eq(workspaceAutomations.workspaceId, workspaceMonitorIncidents.workspaceId),
    ))
    .where(eq(workspaceMonitorIncidents.workspaceId, workspace.id))
    .orderBy(sql`CASE WHEN ${workspaceMonitorIncidents.status} = 'open' THEN 0 WHEN ${workspaceMonitorIncidents.status} = 'acknowledged' THEN 1 ELSE 2 END`, desc(workspaceMonitorIncidents.lastSeenAt))
    .limit(100);
  const ids = incidents.map((incident) => incident.id);
  const events = ids.length ? await db.select({
    id: workspaceMonitorIncidentEvents.id, incidentId: workspaceMonitorIncidentEvents.incidentId,
    eventType: workspaceMonitorIncidentEvents.eventType, actorUserId: workspaceMonitorIncidentEvents.actorUserId,
    summary: workspaceMonitorIncidentEvents.summary, metadata: workspaceMonitorIncidentEvents.metadata,
    createdAt: workspaceMonitorIncidentEvents.createdAt,
  }).from(workspaceMonitorIncidentEvents)
    .where(and(eq(workspaceMonitorIncidentEvents.workspaceId, workspace.id), inArray(workspaceMonitorIncidentEvents.incidentId, ids)))
    .orderBy(desc(workspaceMonitorIncidentEvents.createdAt)).limit(300) : [];
  const timelines = events.reduce<Record<string, typeof events>>((groups, event) => {
    (groups[event.incidentId] ??= []).push(event);
    return groups;
  }, {});
  const [counts] = await db.select({
    open: sql<number>`count(*) FILTER (WHERE status = 'open')::int`,
    acknowledged: sql<number>`count(*) FILTER (WHERE status = 'acknowledged')::int`,
    resolved: sql<number>`count(*) FILTER (WHERE status = 'resolved')::int`,
  }).from(workspaceMonitorIncidents).where(eq(workspaceMonitorIncidents.workspaceId, workspace.id));
  return NextResponse.json({
    incidents: incidents.map((incident) => ({ ...incident, events: timelines[incident.id] ?? [] })),
    counts: { open: Number(counts?.open ?? 0), acknowledged: Number(counts?.acknowledged ?? 0), resolved: Number(counts?.resolved ?? 0) },
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "An incident action is required." }, { status: 400 });
  const input = body as { incidentId?: unknown; action?: unknown; reason?: unknown };
  const incidentId = typeof input.incidentId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.incidentId) ? input.incidentId : null;
  const action = input.action;
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : "";
  if (!incidentId || (action !== "acknowledge" && action !== "resolve")) return NextResponse.json({ error: "A valid incident ID and action are required." }, { status: 400 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (action === "resolve" && !["owner", "admin", "editor"].includes(workspace.role)) return NextResponse.json({ error: "Your workspace role cannot resolve incidents." }, { status: 403 });

  const result = await getDb().transaction(async (tx) => {
    const [incident] = await tx.select({
      id: workspaceMonitorIncidents.id, status: workspaceMonitorIncidents.status,
      title: workspaceMonitorIncidents.title, automationId: workspaceMonitorIncidents.automationId,
    }).from(workspaceMonitorIncidents).where(and(
      eq(workspaceMonitorIncidents.id, incidentId), eq(workspaceMonitorIncidents.workspaceId, workspace.id),
    )).for("update").limit(1);
    if (!incident) return { error: "not_found" as const };
    if (action === "acknowledge") {
      if (!canTransitionIncident(incident.status, "acknowledge")) return { error: "not_open" as const };
      await tx.update(workspaceMonitorIncidents).set({
        status: "acknowledged", acknowledgedBy: session.user.id, acknowledgedAt: new Date(), updatedAt: new Date(),
      }).where(and(eq(workspaceMonitorIncidents.id, incident.id), eq(workspaceMonitorIncidents.workspaceId, workspace.id)));
    } else {
      if (!canTransitionIncident(incident.status, "resolve")) return { error: "already_resolved" as const };
      await tx.update(workspaceMonitorIncidents).set({
        status: "resolved", resolvedBy: session.user.id, resolvedAt: new Date(),
        resolutionReason: reason || "Manually resolved by workspace operator", updatedAt: new Date(),
      }).where(and(eq(workspaceMonitorIncidents.id, incident.id), eq(workspaceMonitorIncidents.workspaceId, workspace.id)));
    }
    const eventType = action === "acknowledge" ? "acknowledged" : "resolved";
    const summary = action === "acknowledge" ? "Incident acknowledged" : "Incident manually resolved";
    await tx.insert(workspaceMonitorIncidentEvents).values({
      workspaceId: workspace.id, incidentId: incident.id, eventType,
      actorUserId: session.user.id, summary, metadata: { reason: reason || null },
    });
    const [activity] = await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "monitor.incident." + action, entityType: "monitor_incident", entityId: incident.id,
      summary: summary + ": " + incident.title, metadata: { automationId: incident.automationId, reason: reason || null },
    }).returning({ id: activityEvents.id });
    if (action === "resolve" && activity) {
      await tx.execute(sql`
        INSERT INTO workspace_notifications (workspace_id, user_id, activity_event_id)
        SELECT members.workspace_id, members.user_id, ${activity.id}
        FROM workspace_members members
        LEFT JOIN workspace_notification_preferences preferences
          ON preferences.workspace_id = members.workspace_id AND preferences.user_id = members.user_id
        WHERE members.workspace_id = ${workspace.id} AND COALESCE(preferences.monitoring, true) = true
        ON CONFLICT (user_id, activity_event_id) DO NOTHING
      `);
    }
    return { incidentId: incident.id, status: incidentStatusAfterAction(action) };
  });
  if ("error" in result) {
    const errors: Record<string, { message: string; status: number }> = {
      not_found: { message: "Incident not found.", status: 404 },
      not_open: { message: "Only open incidents can be acknowledged.", status: 409 },
      already_resolved: { message: "This incident is already resolved.", status: 409 },
    };
    const error = errors[result.error] ?? { message: "Invalid incident transition.", status: 400 };
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  return NextResponse.json({ incident: result });
}

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  activityEvents, workspaceAutomations,
  workspaceMonitorIncidentEvents, workspaceMonitorIncidents, workspaceMembers, user, workspaceMonitorPolicies, workspaceMonitorEscalationSteps, workspaceMonitorOnCallRotations,
  workspaceMonitorServices, workspaceMonitorServiceMonitors, workspaceMonitorServiceDependencies,
} from "@/lib/db/schema";
import { getTransitiveServiceImpact } from "@/lib/agent/service-catalog-policy";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { canTransitionIncident, incidentStatusAfterAction } from "@/lib/agent/monitor-incident-policy";
import { enqueueIncidentNotification } from "@/lib/agent/incident-notifications";
import { getIncidentSuppressionState } from "@/lib/agent/incident-operations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const incidents = await db.select({
    id: workspaceMonitorIncidents.id, automationId: workspaceMonitorIncidents.automationId,
    correlationGroupId: workspaceMonitorIncidents.correlationGroupId,
    runbookSnapshot: workspaceMonitorIncidents.runbookSnapshot,
    automationName: workspaceAutomations.name, title: workspaceMonitorIncidents.title,
    description: workspaceMonitorIncidents.description, severity: workspaceMonitorIncidents.severity,
    status: workspaceMonitorIncidents.status, fingerprint: workspaceMonitorIncidents.fingerprint,
    firstSeenAt: workspaceMonitorIncidents.firstSeenAt, lastSeenAt: workspaceMonitorIncidents.lastSeenAt,
    occurrenceCount: workspaceMonitorIncidents.occurrenceCount,
    acknowledgedBy: workspaceMonitorIncidents.acknowledgedBy, acknowledgedAt: workspaceMonitorIncidents.acknowledgedAt,
    assignedTo: workspaceMonitorIncidents.assignedTo, assignedAt: workspaceMonitorIncidents.assignedAt,
    acknowledgementDueAt: workspaceMonitorIncidents.acknowledgementDueAt, escalatedAt: workspaceMonitorIncidents.escalatedAt,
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
  const automationIds = [...new Set(incidents.map((incident) => incident.automationId))];
  const [serviceRows, serviceLinks, serviceDependencies] = automationIds.length ? await Promise.all([
    db.select({
      id: workspaceMonitorServices.id,
      name: workspaceMonitorServices.name,
      tier: workspaceMonitorServices.tier,
      ownerUserId: workspaceMonitorServices.ownerUserId,
      ownerName: user.name,
    }).from(workspaceMonitorServices)
      .leftJoin(user, eq(user.id, workspaceMonitorServices.ownerUserId))
      .where(eq(workspaceMonitorServices.workspaceId, workspace.id)),
    db.select({
      automationId: workspaceMonitorServiceMonitors.automationId,
      serviceId: workspaceMonitorServiceMonitors.serviceId,
    }).from(workspaceMonitorServiceMonitors)
      .where(and(eq(workspaceMonitorServiceMonitors.workspaceId, workspace.id), inArray(workspaceMonitorServiceMonitors.automationId, automationIds))),
    db.select({
      serviceId: workspaceMonitorServiceDependencies.serviceId,
      dependsOnServiceId: workspaceMonitorServiceDependencies.dependsOnServiceId,
    }).from(workspaceMonitorServiceDependencies)
      .where(eq(workspaceMonitorServiceDependencies.workspaceId, workspace.id)),
  ]) : [[], [], []];
  const serviceById = new Map(serviceRows.map((service) => [service.id, service]));
  const serviceIdsByAutomation = new Map<string, string[]>();
  for (const link of serviceLinks) {
    const linked = serviceIdsByAutomation.get(link.automationId) ?? [];
    linked.push(link.serviceId);
    serviceIdsByAutomation.set(link.automationId, linked);
  }
  const serviceEdges = serviceDependencies.map((edge) => ({ serviceId: edge.serviceId, dependsOnServiceId: edge.dependsOnServiceId }));
  const affectedServicesByIncident = new Map<string, { direct: Array<{ id: string; name: string; tier: string; ownerUserId: string | null; ownerName: string | null }>; potentialDownstream: Array<{ id: string; name: string; tier: string; ownerUserId: string | null; ownerName: string | null }> }>();
  for (const incident of incidents) {
    const directIds = [...new Set(serviceIdsByAutomation.get(incident.automationId) ?? [])];
    const downstreamIds = [...new Set(directIds.flatMap((serviceId) => getTransitiveServiceImpact(serviceEdges, serviceId)))].filter((id) => !directIds.includes(id));
    const project = (id: string) => {
      const service = serviceById.get(id);
      return service ? { id: service.id, name: service.name, tier: service.tier, ownerUserId: service.ownerUserId, ownerName: service.ownerName } : null;
    };
    affectedServicesByIncident.set(incident.id, {
      direct: directIds.map(project).filter((service): service is NonNullable<ReturnType<typeof project>> => service !== null),
      potentialDownstream: downstreamIds.map(project).filter((service): service is NonNullable<ReturnType<typeof project>> => service !== null),
    });
  }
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
  const [members, policyRows, escalationSteps] = await Promise.all([
    db.select({ id: user.id, name: user.name, role: workspaceMembers.role })
      .from(workspaceMembers).innerJoin(user, eq(user.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, workspace.id)).orderBy(user.name),
    db.select().from(workspaceMonitorPolicies).where(eq(workspaceMonitorPolicies.workspaceId, workspace.id)).limit(1),
    db.select().from(workspaceMonitorEscalationSteps).where(eq(workspaceMonitorEscalationSteps.workspaceId, workspace.id)).orderBy(workspaceMonitorEscalationSteps.stepOrder),
  ]);
  return NextResponse.json({
    incidents: incidents.map((incident) => ({ ...incident, events: timelines[incident.id] ?? [], affectedServices: affectedServicesByIncident.get(incident.id) ?? { direct: [], potentialDownstream: [] } })),
    counts: { open: Number(counts?.open ?? 0), acknowledged: Number(counts?.acknowledged ?? 0), resolved: Number(counts?.resolved ?? 0) },
    members, policy: policyRows[0] ?? { acknowledgementSlaMinutes: 60, escalationAfterMinutes: 240, minimumEscalationSeverity: "warning", escalationEnabled: true },
    escalationSteps,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "An incident action is required." }, { status: 400 });
  const input = body as { incidentId?: unknown; action?: unknown; reason?: unknown; assignedTo?: unknown; policy?: unknown; escalationSteps?: unknown };
  const incidentId = typeof input.incidentId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.incidentId) ? input.incidentId : null;
  const action = input.action;
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : "";
  if (action !== "update_policy" && (!incidentId || (action !== "acknowledge" && action !== "resolve" && action !== "assign"))) return NextResponse.json({ error: "A valid incident ID and action are required." }, { status: 400 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (action === "resolve" && !["owner", "admin", "editor"].includes(workspace.role)) return NextResponse.json({ error: "Your workspace role cannot resolve incidents." }, { status: 403 });
  if ((action === "assign" || action === "update_policy") && !["owner", "admin"].includes(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can change incident operations settings." }, { status: 403 });
  if (action === "update_policy") {
    const policy = input.policy as { acknowledgementSlaMinutes?: unknown; escalationAfterMinutes?: unknown; minimumEscalationSeverity?: unknown; escalationEnabled?: unknown } | undefined;
    const ack = policy?.acknowledgementSlaMinutes, escalation = policy?.escalationAfterMinutes;
    const steps = Array.isArray(input.escalationSteps) ? input.escalationSteps : [];
    if (!policy || !Number.isInteger(ack) || Number(ack) < 5 || Number(ack) > 10080 || !Number.isInteger(escalation) || Number(escalation) < 5 || Number(escalation) > 10080 || !["info","warning","critical"].includes(String(policy.minimumEscalationSeverity)) || typeof policy.escalationEnabled !== "boolean" || steps.length > 10) return NextResponse.json({ error: "Invalid incident escalation policy." }, { status: 400 });
    const escalationEnabled = policy?.escalationEnabled === true;
    const minimumEscalationSeverity = policy?.minimumEscalationSeverity as "info"|"warning"|"critical";
    const normalizedSteps: Array<{ afterMinutes: number; minimumSeverity: "info"|"warning"|"critical"; recipientType: "assignee"|"workspace_admins"|"workspace_owners"|"member"|"on_call_rotation"|"service_owners"; recipientUserId: string | null; recipientRotationId: string | null }> = [];
    for (const raw of steps) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return NextResponse.json({ error: "Invalid escalation step." }, { status: 400 });
      const step = raw as Record<string, unknown>;
      if (!Number.isInteger(step.afterMinutes) || Number(step.afterMinutes) < 5 || Number(step.afterMinutes) > 10080 || !["info","warning","critical"].includes(String(step.minimumSeverity)) || !["assignee","workspace_admins","workspace_owners","member","on_call_rotation","service_owners"].includes(String(step.recipientType))) return NextResponse.json({ error: "Invalid escalation step." }, { status: 400 });
      const recipientUserId = step.recipientType === "member" && typeof step.recipientUserId === "string" && step.recipientUserId.length <= 256 ? step.recipientUserId : null;
      if (step.recipientType === "member" && !recipientUserId) return NextResponse.json({ error: "Member escalation steps require a workspace member." }, { status: 400 });
      if (recipientUserId) {
        const [membership] = await getDb().select({ userId: workspaceMembers.userId }).from(workspaceMembers).where(and(eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, recipientUserId))).limit(1);
        if (!membership) return NextResponse.json({ error: "Escalation recipients must belong to this workspace." }, { status: 400 });
      }
      const recipientRotationId = step.recipientType === "on_call_rotation" && typeof step.recipientRotationId === "string" ? step.recipientRotationId : null;
      if (step.recipientType === "on_call_rotation" && (!recipientRotationId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(recipientRotationId))) return NextResponse.json({ error: "On-call escalation steps require a valid rotation." }, { status: 400 });
      if (recipientRotationId) {
        const [rotation] = await getDb().select({ id: workspaceMonitorOnCallRotations.id }).from(workspaceMonitorOnCallRotations)
          .where(and(eq(workspaceMonitorOnCallRotations.workspaceId, workspace.id), eq(workspaceMonitorOnCallRotations.id, recipientRotationId), eq(workspaceMonitorOnCallRotations.enabled, true))).limit(1);
        if (!rotation) return NextResponse.json({ error: "Escalation rotations must be enabled in this workspace." }, { status: 400 });
      }
      normalizedSteps.push({ afterMinutes: Number(step.afterMinutes), minimumSeverity: step.minimumSeverity as "info"|"warning"|"critical", recipientType: step.recipientType as "assignee"|"workspace_admins"|"workspace_owners"|"member"|"on_call_rotation"|"service_owners", recipientUserId, recipientRotationId });
    }
    for (let index = 1; index < normalizedSteps.length; index++) {
      if (normalizedSteps[index]!.afterMinutes <= normalizedSteps[index - 1]!.afterMinutes) return NextResponse.json({ error: "Escalation stages must be ordered by increasing delay." }, { status: 400 });
    }
    await getDb().transaction(async (tx) => {
      await tx.insert(workspaceMonitorPolicies).values({ workspaceId: workspace.id, acknowledgementSlaMinutes: Number(ack), escalationAfterMinutes: Number(escalation), minimumEscalationSeverity, escalationEnabled, updatedBy: session.user.id, updatedAt: new Date() }).onConflictDoUpdate({ target: workspaceMonitorPolicies.workspaceId, set: { acknowledgementSlaMinutes: Number(ack), escalationAfterMinutes: Number(escalation), minimumEscalationSeverity, escalationEnabled, updatedBy: session.user.id, updatedAt: new Date() } });
      await tx.delete(workspaceMonitorEscalationSteps).where(eq(workspaceMonitorEscalationSteps.workspaceId, workspace.id));
      if (normalizedSteps.length) await tx.insert(workspaceMonitorEscalationSteps).values(normalizedSteps.map((step, index) => ({ workspaceId: workspace.id, stepOrder: index + 1, ...step })));
      await tx.insert(activityEvents).values({ workspaceId: workspace.id, actorUserId: session.user.id, eventType: "monitor.incident.policy_updated", entityType: "monitor_policy", entityId: String(workspace.id), summary: "Incident escalation policy updated", metadata: { steps: normalizedSteps.length } });
    });
    return NextResponse.json({ policy, escalationSteps: normalizedSteps });
  }
  if (!incidentId) return NextResponse.json({ error: "A valid incident ID is required." }, { status: 400 });

  const result = await getDb().transaction(async (tx) => {
    const [incident] = await tx.select({
      id: workspaceMonitorIncidents.id, status: workspaceMonitorIncidents.status,
      title: workspaceMonitorIncidents.title, automationId: workspaceMonitorIncidents.automationId, assignedTo: workspaceMonitorIncidents.assignedTo,
    }).from(workspaceMonitorIncidents).where(and(
      eq(workspaceMonitorIncidents.id, incidentId), eq(workspaceMonitorIncidents.workspaceId, workspace.id),
    )).for("update").limit(1);
    if (!incident) return { error: "not_found" as const };
    if (action === "assign") {
      const assignedTo = input.assignedTo === null ? null : typeof input.assignedTo === "string" ? input.assignedTo : undefined;
      if (assignedTo === undefined) return { error: "invalid_assignee" as const };
      if (assignedTo) {
        const [membership] = await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, workspace.id), eq(workspaceMembers.userId, assignedTo))).limit(1);
        if (!membership) return { error: "invalid_assignee" as const };
      }
      await tx.update(workspaceMonitorIncidents).set({ assignedTo, assignedAt: assignedTo ? new Date() : null, updatedAt: new Date() })
        .where(and(eq(workspaceMonitorIncidents.id, incident.id), eq(workspaceMonitorIncidents.workspaceId, workspace.id)));
      await tx.insert(workspaceMonitorIncidentEvents).values({ workspaceId: workspace.id, incidentId: incident.id, eventType: "assigned", actorUserId: session.user.id, summary: assignedTo ? "Incident assigned" : "Incident unassigned", metadata: { assignedTo } });
      await tx.insert(activityEvents).values({ workspaceId: workspace.id, actorUserId: session.user.id, eventType: "monitor.incident.assigned", entityType: "monitor_incident", entityId: incident.id, summary: (assignedTo ? "Incident assigned: " : "Incident unassigned: ") + incident.title, metadata: { assignedTo } });
      return { incidentId: incident.id, assignedTo };
    }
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
      const suppression = await getIncidentSuppressionState(tx, { workspaceId: workspace.id, incidentId: incident.id });
      if (!suppression.notifications) await enqueueIncidentNotification(tx, {
        workspaceId: workspace.id, incidentId: incident.id, eventType: "monitor.incident.resolved",
        idempotencyKey: incident.id + ":resolved",
        payload: { title: incident.title, automationId: incident.automationId, resolution: reason || "Manually resolved by workspace operator" },
      });
      if (!suppression.notifications) await tx.execute(sql`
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
      invalid_assignee: { message: "The selected assignee is not a member of this workspace.", status: 400 },
      not_open: { message: "Only open incidents can be acknowledged.", status: 409 },
      already_resolved: { message: "This incident is already resolved.", status: 409 },
    };
    const error = errors[result.error] ?? { message: "Invalid incident transition.", status: 400 };
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  return NextResponse.json({ incident: result });
}

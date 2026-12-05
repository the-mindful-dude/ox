import { and, asc, eq, inArray, isNull, lte, or } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  activityEvents, workspaceMembers, workspaceMonitorEscalationSteps,
  workspaceMonitorIncidentEscalationRuns, workspaceMonitorIncidentEvents,
  workspaceMonitorIncidents, workspaceMonitorPolicies, workspaceMonitorOnCallRotations, workspaceMonitorOnCallRotationMembers,
  workspaceNotificationPreferences, workspaceNotifications,
  workspaceMonitorServiceMonitors, workspaceMonitorServices,
} from "@/lib/db/schema";
import { enqueueIncidentNotification } from "@/lib/agent/incident-notifications";
import { isEscalationStageDue, type MonitorSeverity } from "@/lib/agent/monitor-escalation-policy";
import { getCurrentOnCallMember } from "@/lib/agent/on-call-rotation";
import { getIncidentSuppressionState } from "@/lib/agent/incident-operations";
import { resolveServiceOwnerRecipients } from "@/lib/agent/service-owner-escalation";

type Severity = MonitorSeverity;

async function notifyRecipients(tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0], workspaceId: number, activityId: number, userIds: string[]) {
  if (!userIds.length) return;
  const preferences = await tx.select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .leftJoin(workspaceNotificationPreferences, and(
      eq(workspaceNotificationPreferences.workspaceId, workspaceMembers.workspaceId),
      eq(workspaceNotificationPreferences.userId, workspaceMembers.userId),
    ))
    .where(and(
      eq(workspaceMembers.workspaceId, workspaceId),
      inArray(workspaceMembers.userId, userIds),
      or(isNull(workspaceNotificationPreferences.userId), eq(workspaceNotificationPreferences.monitoring, true)),
    ));
  const enabled = new Set(preferences.map((row) => row.userId));
  for (const userId of userIds) {
    if (!enabled.has(userId)) continue;
    await tx.insert(workspaceNotifications).values({ workspaceId, userId, activityEventId: activityId }).onConflictDoNothing();
  }
}

async function createEscalationActivity(
  tx: Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0],
  input: { workspaceId: number; incidentId: string; title: string; severity: Severity; eventType: "monitor.incident.acknowledgement_overdue" | "monitor.incident.escalated"; summary: string; metadata: Record<string, unknown>; recipientIds: string[]; idempotencyKey: string },
) {
  await tx.insert(workspaceMonitorIncidentEvents).values({
    workspaceId: input.workspaceId, incidentId: input.incidentId,
    eventType: input.eventType.endsWith("overdue") ? "acknowledgement_overdue" : "escalated",
    summary: input.summary, metadata: input.metadata,
  });
  const [activity] = await tx.insert(activityEvents).values({
    workspaceId: input.workspaceId, eventType: input.eventType,
    entityType: "monitor_incident", entityId: input.incidentId,
    summary: input.summary, metadata: input.metadata,
  }).returning({ id: activityEvents.id });
  const suppression = await getIncidentSuppressionState(tx, { workspaceId: input.workspaceId, incidentId: input.incidentId });
  if (activity && !suppression.notifications) await notifyRecipients(tx, input.workspaceId, activity.id, input.recipientIds);
  if (!suppression.notifications) await enqueueIncidentNotification(tx, {
    workspaceId: input.workspaceId, incidentId: input.incidentId,
    eventType: input.eventType, idempotencyKey: input.idempotencyKey,
    payload: { title: input.title, severity: input.severity, ...input.metadata },
  });
}

export async function processMonitorIncidentEscalations(limit = 50) {
  const db = getDb();
  const bounded = Math.max(1, Math.min(limit, 100));
  let acknowledgementOverdue = 0;
  let escalated = 0;

  const overdueCandidates = await db.select({
    workspaceId: workspaceMonitorIncidents.workspaceId,
    id: workspaceMonitorIncidents.id,
    title: workspaceMonitorIncidents.title,
    severity: workspaceMonitorIncidents.severity,
    assignedTo: workspaceMonitorIncidents.assignedTo,
  }).from(workspaceMonitorIncidents)
    .innerJoin(workspaceMonitorPolicies, and(
      eq(workspaceMonitorPolicies.workspaceId, workspaceMonitorIncidents.workspaceId),
      eq(workspaceMonitorPolicies.escalationEnabled, true),
    ))
    .where(and(
      eq(workspaceMonitorIncidents.status, "open"),
      lte(workspaceMonitorIncidents.acknowledgementDueAt, new Date()),
      isNull(workspaceMonitorIncidents.acknowledgementOverdueAt),
    )).orderBy(asc(workspaceMonitorIncidents.acknowledgementDueAt)).limit(bounded);

  for (const candidate of overdueCandidates) {
    const didProcess = await db.transaction(async (tx) => {
      const [policy] = await tx.select({ workspaceId: workspaceMonitorPolicies.workspaceId }).from(workspaceMonitorPolicies).where(and(
        eq(workspaceMonitorPolicies.workspaceId, candidate.workspaceId),
        eq(workspaceMonitorPolicies.escalationEnabled, true),
      )).for("update").limit(1);
      if (!policy) return false;
      const [incident] = await tx.select().from(workspaceMonitorIncidents).where(and(
        eq(workspaceMonitorIncidents.workspaceId, candidate.workspaceId),
        eq(workspaceMonitorIncidents.id, candidate.id),
        eq(workspaceMonitorIncidents.status, "open"),
        isNull(workspaceMonitorIncidents.acknowledgementOverdueAt),
      )).for("update").limit(1);
      if (!incident) return false;
      const suppression = await getIncidentSuppressionState(tx, { workspaceId: incident.workspaceId, incidentId: incident.id });
      if (suppression.escalations) return false;
      await tx.update(workspaceMonitorIncidents).set({ acknowledgementOverdueAt: new Date(), updatedAt: new Date() })
        .where(and(eq(workspaceMonitorIncidents.workspaceId, incident.workspaceId), eq(workspaceMonitorIncidents.id, incident.id)));
      let recipientIds: string[] = [];
      if (incident.assignedTo) {
        const [assignee] = await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, incident.workspaceId), eq(workspaceMembers.userId, incident.assignedTo))).limit(1);
        if (assignee) recipientIds = [assignee.userId];
      }
      if (!recipientIds.length) recipientIds = (await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
        .where(and(eq(workspaceMembers.workspaceId, incident.workspaceId), inArray(workspaceMembers.role, ["owner", "admin"])))).map((row) => row.userId);
      await createEscalationActivity(tx, {
        workspaceId: incident.workspaceId, incidentId: incident.id, title: incident.title,
        severity: incident.severity as Severity, eventType: "monitor.incident.acknowledgement_overdue",
        summary: "Acknowledgement deadline missed: " + incident.title,
        metadata: { stage: "acknowledgement_sla", severity: incident.severity },
        recipientIds, idempotencyKey: incident.id + ":acknowledgement_overdue",
      });
      return true;
    });
    if (didProcess) acknowledgementOverdue++;
  }

  const incidents = await db.select({
    workspaceId: workspaceMonitorIncidents.workspaceId, id: workspaceMonitorIncidents.id,
    title: workspaceMonitorIncidents.title, severity: workspaceMonitorIncidents.severity,
    assignedTo: workspaceMonitorIncidents.assignedTo, firstSeenAt: workspaceMonitorIncidents.firstSeenAt,
  }).from(workspaceMonitorIncidents).innerJoin(workspaceMonitorPolicies, and(
    eq(workspaceMonitorPolicies.workspaceId, workspaceMonitorIncidents.workspaceId),
    eq(workspaceMonitorPolicies.escalationEnabled, true),
  )).where(eq(workspaceMonitorIncidents.status, "open"))
    .orderBy(asc(workspaceMonitorIncidents.firstSeenAt)).limit(bounded);

  for (const incident of incidents) {
    const steps = await db.select().from(workspaceMonitorEscalationSteps)
      .where(and(eq(workspaceMonitorEscalationSteps.workspaceId, incident.workspaceId), eq(workspaceMonitorEscalationSteps.enabled, true)))
      .orderBy(asc(workspaceMonitorEscalationSteps.stepOrder));
    for (const step of steps) {
      const suppressionState = await db.transaction(async (tx) => getIncidentSuppressionState(tx, { workspaceId: incident.workspaceId, incidentId: incident.id }));
      if (suppressionState.escalations) continue;
      if (!isEscalationStageDue({
        status: "open", severity: incident.severity as Severity, minimumSeverity: step.minimumSeverity as Severity,
        firstSeenAt: incident.firstSeenAt, now: new Date(), afterMinutes: step.afterMinutes, alreadyExecuted: false,
      })) continue;
      const didProcess = await db.transaction(async (tx) => {
        const [policy] = await tx.select({ workspaceId: workspaceMonitorPolicies.workspaceId }).from(workspaceMonitorPolicies).where(and(
          eq(workspaceMonitorPolicies.workspaceId, incident.workspaceId),
          eq(workspaceMonitorPolicies.escalationEnabled, true),
        )).for("update").limit(1);
        if (!policy) return false;
        const [currentStep] = await tx.select().from(workspaceMonitorEscalationSteps).where(and(
          eq(workspaceMonitorEscalationSteps.id, step.id),
          eq(workspaceMonitorEscalationSteps.workspaceId, incident.workspaceId),
          eq(workspaceMonitorEscalationSteps.enabled, true),
        )).for("update").limit(1);
        if (!currentStep) return false;
        const [locked] = await tx.select().from(workspaceMonitorIncidents).where(and(
          eq(workspaceMonitorIncidents.workspaceId, incident.workspaceId),
          eq(workspaceMonitorIncidents.id, incident.id),
          eq(workspaceMonitorIncidents.status, "open"),
        )).for("update").limit(1);
        if (!locked) return false;
        const suppression = await getIncidentSuppressionState(tx, { workspaceId: locked.workspaceId, incidentId: locked.id });
        if (suppression.escalations) return false;
        if (!isEscalationStageDue({
          status: locked.status, severity: locked.severity as Severity, minimumSeverity: currentStep.minimumSeverity as Severity,
          firstSeenAt: locked.firstSeenAt, now: new Date(), afterMinutes: currentStep.afterMinutes, alreadyExecuted: false,
        })) return false;
        const [run] = await tx.insert(workspaceMonitorIncidentEscalationRuns).values({
          workspaceId: incident.workspaceId, incidentId: incident.id, stepId: currentStep.id,
          recipientType: currentStep.recipientType, recipientUserId: currentStep.recipientUserId,
          recipientRotationId: currentStep.recipientRotationId, recipientUserIds: [],
        }).onConflictDoNothing().returning({ id: workspaceMonitorIncidentEscalationRuns.id });
        if (!run) return false;
        if (!locked.escalatedAt) await tx.update(workspaceMonitorIncidents).set({ escalatedAt: new Date(), updatedAt: new Date() })
          .where(and(eq(workspaceMonitorIncidents.workspaceId, locked.workspaceId), eq(workspaceMonitorIncidents.id, locked.id)));
        let recipientIds: string[] = [];
        if (currentStep.recipientType === "assignee") {
          if (locked.assignedTo) {
            const [assignee] = await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
              .where(and(eq(workspaceMembers.workspaceId, locked.workspaceId), eq(workspaceMembers.userId, locked.assignedTo))).limit(1);
            if (assignee) recipientIds = [assignee.userId];
          }
          if (!recipientIds.length) recipientIds = (await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
            .where(and(eq(workspaceMembers.workspaceId, locked.workspaceId), inArray(workspaceMembers.role, ["owner", "admin"])))).map((row) => row.userId);
        } else if (currentStep.recipientType === "workspace_admins" || currentStep.recipientType === "workspace_owners") {
          const roles: Array<"owner" | "admin"> = currentStep.recipientType === "workspace_admins" ? ["owner", "admin"] : ["owner"];
          recipientIds = (await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
            .where(and(eq(workspaceMembers.workspaceId, locked.workspaceId), inArray(workspaceMembers.role, roles)))).map((row) => row.userId);
        } else if (currentStep.recipientType === "member" && currentStep.recipientUserId) {
          const [membership] = await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
            .where(and(eq(workspaceMembers.workspaceId, locked.workspaceId), eq(workspaceMembers.userId, currentStep.recipientUserId))).limit(1);
          if (membership) recipientIds = [membership.userId];
        } else if (currentStep.recipientType === "service_owners") {
          const owners = await tx.select({ userId: workspaceMonitorServices.ownerUserId })
            .from(workspaceMonitorServiceMonitors)
            .innerJoin(workspaceMonitorServices, and(
              eq(workspaceMonitorServices.workspaceId, workspaceMonitorServiceMonitors.workspaceId),
              eq(workspaceMonitorServices.id, workspaceMonitorServiceMonitors.serviceId),
            ))
            .where(and(
              eq(workspaceMonitorServiceMonitors.workspaceId, locked.workspaceId),
              eq(workspaceMonitorServiceMonitors.automationId, locked.automationId),
            ));
          const adminIds = (await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
            .where(and(eq(workspaceMembers.workspaceId, locked.workspaceId), inArray(workspaceMembers.role, ["owner", "admin"])))).map((row) => row.userId);
          recipientIds = resolveServiceOwnerRecipients(
            owners.map((owner) => owner.userId ?? "").filter(Boolean),
            adminIds,
          );
        } else if (currentStep.recipientType === "on_call_rotation" && currentStep.recipientRotationId) {
          const [rotation] = await tx.select().from(workspaceMonitorOnCallRotations).where(and(
            eq(workspaceMonitorOnCallRotations.workspaceId, locked.workspaceId),
            eq(workspaceMonitorOnCallRotations.id, currentStep.recipientRotationId),
            eq(workspaceMonitorOnCallRotations.enabled, true),
          )).for("update").limit(1);
          if (rotation) {
            const roster = await tx.select({ userId: workspaceMonitorOnCallRotationMembers.userId, position: workspaceMonitorOnCallRotationMembers.position })
              .from(workspaceMonitorOnCallRotationMembers).where(and(
                eq(workspaceMonitorOnCallRotationMembers.workspaceId, locked.workspaceId),
                eq(workspaceMonitorOnCallRotationMembers.rotationId, rotation.id),
              )).orderBy(asc(workspaceMonitorOnCallRotationMembers.position));
            const onCallUserId = getCurrentOnCallMember({
              startsAt: rotation.startsAt, intervalMinutes: rotation.rotationIntervalMinutes,
              now: new Date(), members: roster,
            });
            if (onCallUserId) recipientIds = [onCallUserId];
          }
          if (!recipientIds.length) recipientIds = (await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
            .where(and(eq(workspaceMembers.workspaceId, locked.workspaceId), inArray(workspaceMembers.role, ["owner", "admin"])))).map((row) => row.userId);
        }
        if (run) await tx.update(workspaceMonitorIncidentEscalationRuns).set({
          recipientUserId: recipientIds[0] ?? null,
          recipientUserIds: recipientIds,
        }).where(and(
          eq(workspaceMonitorIncidentEscalationRuns.workspaceId, locked.workspaceId),
          eq(workspaceMonitorIncidentEscalationRuns.incidentId, locked.id),
          eq(workspaceMonitorIncidentEscalationRuns.stepId, currentStep.id),
        ));
        await createEscalationActivity(tx, {
          workspaceId: locked.workspaceId, incidentId: locked.id, title: locked.title,
          severity: locked.severity as Severity, eventType: "monitor.incident.escalated",
          summary: "Escalation stage " + currentStep.stepOrder + ": " + locked.title,
          metadata: { stage: "escalation_chain", stepOrder: currentStep.stepOrder, afterMinutes: currentStep.afterMinutes, recipientType: currentStep.recipientType, recipientRotationId: currentStep.recipientRotationId, recipientUserIds: recipientIds, severity: locked.severity },
          recipientIds, idempotencyKey: locked.id + ":escalation:" + step.id,
        });
        return true;
      });
      if (didProcess) escalated++;
    }
  }
  return { acknowledgementOverdue, escalated };
}

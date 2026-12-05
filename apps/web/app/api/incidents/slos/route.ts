import { and, desc, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAutomations, workspaceMonitorSloEvents, workspaceMonitorSloStates, workspaceMonitorSlos } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canManage = (role: string) => role === "owner" || role === "admin";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const [slos, monitors, events] = await Promise.all([
    db.select({
      id: workspaceMonitorSlos.id, automationId: workspaceMonitorSlos.automationId,
      automationName: workspaceAutomations.name, name: workspaceMonitorSlos.name,
      sliType: workspaceMonitorSlos.sliType, objectiveBasisPoints: workspaceMonitorSlos.objectiveBasisPoints,
      rollingWindowDays: workspaceMonitorSlos.rollingWindowDays,
      latencyThresholdMs: workspaceMonitorSlos.latencyThresholdMs,
      warningBudgetPercent: workspaceMonitorSlos.warningBudgetPercent,
      criticalBudgetPercent: workspaceMonitorSlos.criticalBudgetPercent,
      fastBurnRateThresholdMilli: workspaceMonitorSlos.fastBurnRateThresholdMilli,
      slowBurnRateThresholdMilli: workspaceMonitorSlos.slowBurnRateThresholdMilli,
      fastBurnMinimumSamples: workspaceMonitorSlos.fastBurnMinimumSamples,
      slowBurnMinimumSamples: workspaceMonitorSlos.slowBurnMinimumSamples,
      excludeMaintenance: workspaceMonitorSlos.excludeMaintenance,
      enabled: workspaceMonitorSlos.enabled, createdAt: workspaceMonitorSlos.createdAt,
      currentState: workspaceMonitorSloStates.currentState,
      fastBurnActive: workspaceMonitorSloStates.fastBurnActive,
      slowBurnActive: workspaceMonitorSloStates.slowBurnActive,
      totalChecks: workspaceMonitorSloStates.totalChecks,
      goodChecks: workspaceMonitorSloStates.goodChecks,
      badChecks: workspaceMonitorSloStates.badChecks,
      actualSliBasisPoints: workspaceMonitorSloStates.actualSliBasisPoints,
      budgetConsumedBasisPoints: workspaceMonitorSloStates.budgetConsumedBasisPoints,
      budgetRemainingBasisPoints: workspaceMonitorSloStates.budgetRemainingBasisPoints,
      fastBurnRateMilli: workspaceMonitorSloStates.fastBurnRateMilli,
      slowBurnRateMilli: workspaceMonitorSloStates.slowBurnRateMilli,
      lastEvaluatedAt: workspaceMonitorSloStates.lastEvaluatedAt,
    }).from(workspaceMonitorSlos)
      .innerJoin(workspaceAutomations, and(
        eq(workspaceAutomations.workspaceId, workspaceMonitorSlos.workspaceId),
        eq(workspaceAutomations.id, workspaceMonitorSlos.automationId),
      ))
      .leftJoin(workspaceMonitorSloStates, and(
        eq(workspaceMonitorSloStates.workspaceId, workspaceMonitorSlos.workspaceId),
        eq(workspaceMonitorSloStates.sloId, workspaceMonitorSlos.id),
      ))
      .where(eq(workspaceMonitorSlos.workspaceId, workspace.id))
      .orderBy(desc(workspaceMonitorSlos.createdAt)),
    db.select({ id: workspaceAutomations.id, name: workspaceAutomations.name })
      .from(workspaceAutomations)
      .where(and(
        eq(workspaceAutomations.workspaceId, workspace.id),
        eq(workspaceAutomations.status, "active"),
        eq(workspaceAutomations.triggerType, "monitor_condition"),
        sql`${workspaceAutomations.triggerConfig}->>'monitorType' = 'http_endpoint'`,
      ))
      .orderBy(workspaceAutomations.name),
    db.select({
      id: workspaceMonitorSloEvents.id, sloId: workspaceMonitorSloEvents.sloId,
      sloName: workspaceMonitorSlos.name, eventType: workspaceMonitorSloEvents.eventType,
      previousState: workspaceMonitorSloEvents.previousState, currentState: workspaceMonitorSloEvents.currentState,
      summary: workspaceMonitorSloEvents.summary, metadata: workspaceMonitorSloEvents.metadata,
      createdAt: workspaceMonitorSloEvents.createdAt,
    }).from(workspaceMonitorSloEvents)
      .innerJoin(workspaceMonitorSlos, and(
        eq(workspaceMonitorSlos.workspaceId, workspaceMonitorSloEvents.workspaceId),
        eq(workspaceMonitorSlos.id, workspaceMonitorSloEvents.sloId),
      ))
      .where(eq(workspaceMonitorSloEvents.workspaceId, workspace.id))
      .orderBy(desc(workspaceMonitorSloEvents.createdAt)).limit(30),
  ]);
  return NextResponse.json({ slos, monitors, events }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can manage service-level objectives." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "An SLO definition is required." }, { status: 400 });
  const input = body as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const automationId = typeof input.automationId === "string" && UUID.test(input.automationId) ? input.automationId : null;
  const sliType = input.sliType;
  const objectiveBasisPoints = Number(input.objectiveBasisPoints);
  const rollingWindowDays = Number(input.rollingWindowDays);
  const latencyThresholdMs = input.latencyThresholdMs === null || input.latencyThresholdMs === undefined || input.latencyThresholdMs === "" ? null : Number(input.latencyThresholdMs);
  const warningBudgetPercent = input.warningBudgetPercent === undefined ? 50 : Number(input.warningBudgetPercent);
  const criticalBudgetPercent = input.criticalBudgetPercent === undefined ? 80 : Number(input.criticalBudgetPercent);
  const fastBurnRateThresholdMilli = input.fastBurnRateThresholdMilli === undefined ? 14000 : Number(input.fastBurnRateThresholdMilli);
  const slowBurnRateThresholdMilli = input.slowBurnRateThresholdMilli === undefined ? 6000 : Number(input.slowBurnRateThresholdMilli);
  const fastBurnMinimumSamples = input.fastBurnMinimumSamples === undefined ? 5 : Number(input.fastBurnMinimumSamples);
  const slowBurnMinimumSamples = input.slowBurnMinimumSamples === undefined ? 20 : Number(input.slowBurnMinimumSamples);
  const excludeMaintenance = input.excludeMaintenance === true;
  if (name.length < 2 || name.length > 80 || !automationId
    || (sliType !== "availability" && sliType !== "latency")
    || !Number.isInteger(objectiveBasisPoints) || objectiveBasisPoints < 9000 || objectiveBasisPoints > 9999
    || ![7,30,90].includes(rollingWindowDays)
    || (sliType === "availability" && latencyThresholdMs !== null)
    || (sliType === "latency" && (!Number.isInteger(latencyThresholdMs) || Number(latencyThresholdMs) < 50 || Number(latencyThresholdMs) > 30000))
    || !Number.isInteger(warningBudgetPercent) || warningBudgetPercent < 1 || warningBudgetPercent > 99
    || !Number.isInteger(criticalBudgetPercent) || criticalBudgetPercent <= warningBudgetPercent || criticalBudgetPercent > 99
    || !Number.isInteger(fastBurnRateThresholdMilli) || fastBurnRateThresholdMilli < 1000 || fastBurnRateThresholdMilli > 100000
    || !Number.isInteger(slowBurnRateThresholdMilli) || slowBurnRateThresholdMilli < 1000 || slowBurnRateThresholdMilli > 100000
    || !Number.isInteger(fastBurnMinimumSamples) || fastBurnMinimumSamples < 1 || fastBurnMinimumSamples > 10000
    || !Number.isInteger(slowBurnMinimumSamples) || slowBurnMinimumSamples < fastBurnMinimumSamples || slowBurnMinimumSamples > 100000) {
    return NextResponse.json({ error: "Invalid SLO. Targets must be 90–99.99%, windows 7/30/90 days and latency objectives need a 50–30,000 ms threshold." }, { status: 400 });
  }
  const db = getDb();
  const [automation] = await db.select({ id: workspaceAutomations.id }).from(workspaceAutomations)
    .where(and(
      eq(workspaceAutomations.workspaceId, workspace.id),
      eq(workspaceAutomations.id, automationId),
      eq(workspaceAutomations.status, "active"),
      eq(workspaceAutomations.triggerType, "monitor_condition"),
      sql`${workspaceAutomations.triggerConfig}->>'monitorType' = 'http_endpoint'`,
    )).limit(1);
  if (!automation) return NextResponse.json({ error: "SLOs can only target active HTTP endpoint monitors in this workspace." }, { status: 400 });

  const created = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"monitor-slos:" + workspace.id}, 0))`);
    const duplicate = await tx.execute(sql`SELECT id FROM workspace_monitor_slos WHERE workspace_id=${workspace.id} AND automation_id=${automationId}::uuid AND name=${name} LIMIT 1`);
    if ((duplicate as unknown as { rows?: unknown[] }).rows?.length) return { kind: "duplicate" as const };
    const countResult = await tx.execute(sql`SELECT COUNT(*)::int AS count FROM workspace_monitor_slos WHERE workspace_id=${workspace.id}`);
    const count = Number((countResult as unknown as { rows?: Array<{ count: number }> }).rows?.[0]?.count ?? 0);
    if (count >= 30) return { kind: "limit" as const };
    const [slo] = await tx.insert(workspaceMonitorSlos).values({
      workspaceId: workspace.id, automationId, name, sliType,
      objectiveBasisPoints, rollingWindowDays, latencyThresholdMs,
      warningBudgetPercent, criticalBudgetPercent, excludeMaintenance,
      fastBurnRateThresholdMilli, slowBurnRateThresholdMilli, fastBurnMinimumSamples, slowBurnMinimumSamples,
      createdBy: session.user.id,
    }).returning({ id: workspaceMonitorSlos.id });
    if (slo) await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "monitor.slo.created", entityType: "monitor_slo", entityId: slo.id,
      summary: "Service-level objective created: " + name,
      metadata: { automationId, sliType, objectiveBasisPoints, rollingWindowDays, latencyThresholdMs, warningBudgetPercent, criticalBudgetPercent, fastBurnRateThresholdMilli, slowBurnRateThresholdMilli, fastBurnMinimumSamples, slowBurnMinimumSamples, excludeMaintenance },
    });
    return slo ? { kind: "created" as const, slo } : { kind: "not_created" as const };
  });
  if (created.kind === "duplicate") return NextResponse.json({ error: "An SLO with this name already exists for the selected monitor." }, { status: 409 });
  if (created.kind === "limit") return NextResponse.json({ error: "A workspace can have at most 30 SLO definitions." }, { status: 409 });
  if (created.kind !== "created") return NextResponse.json({ error: "Unable to create SLO." }, { status: 500 });
  return NextResponse.json({ slo: created.slo }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can change SLO definitions." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "An SLO update is required." }, { status: 400 });
  const input = body as Record<string, unknown>;
  if (typeof input.id !== "string" || !UUID.test(input.id)) return NextResponse.json({ error: "A valid SLO ID is required." }, { status: 400 });
  const db = getDb();
  if (typeof input.enabled === "boolean" && Object.keys(input).every((key) => ["id","enabled"].includes(key))) {
    const [updated] = await db.update(workspaceMonitorSlos).set({ enabled: input.enabled, updatedAt: new Date() })
      .where(and(eq(workspaceMonitorSlos.workspaceId, workspace.id), eq(workspaceMonitorSlos.id, input.id)))
      .returning({ id: workspaceMonitorSlos.id });
    if (!updated) return NextResponse.json({ error: "SLO not found." }, { status: 404 });
    await db.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "monitor.slo.updated", entityType: "monitor_slo", entityId: input.id,
      summary: "Service-level objective " + (input.enabled ? "enabled" : "disabled"),
      metadata: { enabled: input.enabled },
    });
    return NextResponse.json({ slo: updated });
  }

  const name = typeof input.name === "string" ? input.name.trim() : "";
  const automationId = typeof input.automationId === "string" && UUID.test(input.automationId) ? input.automationId : null;
  const sliType = input.sliType;
  const objectiveBasisPoints = Number(input.objectiveBasisPoints);
  const rollingWindowDays = Number(input.rollingWindowDays);
  const latencyThresholdMs = input.latencyThresholdMs === null || input.latencyThresholdMs === undefined || input.latencyThresholdMs === "" ? null : Number(input.latencyThresholdMs);
  const warningBudgetPercent = Number(input.warningBudgetPercent);
  const criticalBudgetPercent = Number(input.criticalBudgetPercent);
  const fastBurnRateThresholdMilli = Number(input.fastBurnRateThresholdMilli);
  const slowBurnRateThresholdMilli = Number(input.slowBurnRateThresholdMilli);
  const fastBurnMinimumSamples = Number(input.fastBurnMinimumSamples);
  const slowBurnMinimumSamples = Number(input.slowBurnMinimumSamples);
  const excludeMaintenance = input.excludeMaintenance === true;
  if (name.length < 2 || name.length > 80 || !automationId
    || (sliType !== "availability" && sliType !== "latency")
    || !Number.isInteger(objectiveBasisPoints) || objectiveBasisPoints < 9000 || objectiveBasisPoints > 9999
    || ![7,30,90].includes(rollingWindowDays)
    || (sliType === "availability" && latencyThresholdMs !== null)
    || (sliType === "latency" && (!Number.isInteger(latencyThresholdMs) || Number(latencyThresholdMs) < 50 || Number(latencyThresholdMs) > 30000))
    || !Number.isInteger(warningBudgetPercent) || warningBudgetPercent < 1 || warningBudgetPercent > 99
    || !Number.isInteger(criticalBudgetPercent) || criticalBudgetPercent <= warningBudgetPercent || criticalBudgetPercent > 99
    || !Number.isInteger(fastBurnRateThresholdMilli) || fastBurnRateThresholdMilli < 1000 || fastBurnRateThresholdMilli > 100000
    || !Number.isInteger(slowBurnRateThresholdMilli) || slowBurnRateThresholdMilli < 1000 || slowBurnRateThresholdMilli > 100000
    || !Number.isInteger(fastBurnMinimumSamples) || fastBurnMinimumSamples < 1 || fastBurnMinimumSamples > 10000
    || !Number.isInteger(slowBurnMinimumSamples) || slowBurnMinimumSamples < fastBurnMinimumSamples || slowBurnMinimumSamples > 100000) {
    return NextResponse.json({ error: "Invalid SLO configuration." }, { status: 400 });
  }
  const [automation] = await db.select({ id: workspaceAutomations.id }).from(workspaceAutomations)
    .where(and(
      eq(workspaceAutomations.workspaceId, workspace.id), eq(workspaceAutomations.id, automationId),
      eq(workspaceAutomations.status, "active"), eq(workspaceAutomations.triggerType, "monitor_condition"),
      sql`${workspaceAutomations.triggerConfig}->>'monitorType' = 'http_endpoint'`,
    )).limit(1);
  if (!automation) return NextResponse.json({ error: "SLOs can only target active HTTP endpoint monitors in this workspace." }, { status: 400 });
  const selectedSloId = input.id;
  const selectedAutomationId = automationId as string;
  const selectedSliType = sliType as "availability" | "latency";
  const updated = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"monitor-slos:" + workspace.id}, 0))`);
    const [existing] = await tx.select({ id: workspaceMonitorSlos.id }).from(workspaceMonitorSlos)
      .where(and(eq(workspaceMonitorSlos.workspaceId, workspace.id), eq(workspaceMonitorSlos.id, selectedSloId)))
      .for("update").limit(1);
    if (!existing) return { kind: "not_found" as const };
    const duplicate = await tx.execute(sql`SELECT id FROM workspace_monitor_slos
      WHERE workspace_id=${workspace.id} AND automation_id=${selectedAutomationId}::uuid
        AND name=${name} AND id<>${selectedSloId}::uuid LIMIT 1`);
    if ((duplicate as unknown as { rows?: unknown[] }).rows?.length) return { kind: "duplicate" as const };
    const [row] = await tx.update(workspaceMonitorSlos).set({
      name, automationId: selectedAutomationId, sliType: selectedSliType, objectiveBasisPoints, rollingWindowDays,
      latencyThresholdMs, warningBudgetPercent, criticalBudgetPercent, excludeMaintenance,
      fastBurnRateThresholdMilli, slowBurnRateThresholdMilli, fastBurnMinimumSamples, slowBurnMinimumSamples, updatedAt: new Date(),
    }).where(and(eq(workspaceMonitorSlos.workspaceId, workspace.id), eq(workspaceMonitorSlos.id, selectedSloId)))
      .returning({ id: workspaceMonitorSlos.id });
    if (!row) return { kind: "not_found" as const };
    // A changed objective or monitor changes the denominator and sample cohort.
    // Reset only the current calculation; immutable event history remains intact.
    await tx.delete(workspaceMonitorSloStates).where(and(
      eq(workspaceMonitorSloStates.workspaceId, workspace.id),
      eq(workspaceMonitorSloStates.sloId, selectedSloId),
    ));
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id,
      eventType: "monitor.slo.updated", entityType: "monitor_slo", entityId: selectedSloId,
      summary: "Service-level objective configuration updated; rolling budget recalculation reset",
      metadata: { automationId: selectedAutomationId, sliType: selectedSliType, objectiveBasisPoints, rollingWindowDays, latencyThresholdMs, warningBudgetPercent, criticalBudgetPercent, fastBurnRateThresholdMilli, slowBurnRateThresholdMilli, fastBurnMinimumSamples, slowBurnMinimumSamples, excludeMaintenance, previousAutomationId: null },
    });
    return { kind: "updated" as const, row };
  });
  if (updated.kind === "not_found") return NextResponse.json({ error: "SLO not found." }, { status: 404 });
  if (updated.kind === "duplicate") return NextResponse.json({ error: "An SLO with this name already exists for the selected monitor." }, { status: 409 });
  return NextResponse.json({ slo: updated.row, stateReset: true });
}

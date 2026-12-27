import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, user, workspaceMembers, workspaceMonitorOnCallRotationMembers, workspaceMonitorOnCallRotations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authorize() {
  const session = await getCurrentSession();
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner","admin"].includes(workspace.role)) return { response: NextResponse.json({ error: "Only workspace owners and admins can manage on-call rotations." }, { status: 403 }) } as const;
  return { session, workspace } as const;
}
async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = []; let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 8 * 1024) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}
function parseRotationInput(body: Record<string, unknown>) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const intervalMinutes = body.rotationIntervalMinutes;
  const startsAt = body.startsAt === undefined ? new Date() : new Date(String(body.startsAt));
  const memberIds = Array.isArray(body.memberIds) ? body.memberIds : [];
  if (name.length < 2 || name.length > 80 || !Number.isInteger(intervalMinutes) || Number(intervalMinutes) < 60 || Number(intervalMinutes) > 10_080 || !Number.isFinite(startsAt.getTime()) || memberIds.length < 1 || memberIds.length > 50 || memberIds.some((id) => typeof id !== "string" || id.length < 1 || id.length > 256) || new Set(memberIds).size !== memberIds.length) return null;
  return { name, rotationIntervalMinutes: Number(intervalMinutes), startsAt, memberIds: memberIds as string[] };
}

export async function GET() {
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const db = getDb();
  const rotations = await db.select().from(workspaceMonitorOnCallRotations)
    .where(eq(workspaceMonitorOnCallRotations.workspaceId, auth.workspace.id))
    .orderBy(desc(workspaceMonitorOnCallRotations.createdAt));
  const members = rotations.length ? await db.select({
    rotationId: workspaceMonitorOnCallRotationMembers.rotationId,
    userId: workspaceMonitorOnCallRotationMembers.userId,
    name: user.name, position: workspaceMonitorOnCallRotationMembers.position,
  }).from(workspaceMonitorOnCallRotationMembers)
    .innerJoin(user, eq(user.id, workspaceMonitorOnCallRotationMembers.userId))
    .where(and(eq(workspaceMonitorOnCallRotationMembers.workspaceId, auth.workspace.id), inArray(workspaceMonitorOnCallRotationMembers.rotationId, rotations.map((rotation) => rotation.id))))
    .orderBy(workspaceMonitorOnCallRotationMembers.rotationId, workspaceMonitorOnCallRotationMembers.position) : [];
  return NextResponse.json({ rotations: rotations.map((rotation) => ({ ...rotation, members: members.filter((member) => member.rotationId === rotation.id) })) }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  const input = body ? parseRotationInput(body) : null;
  if (!input) return NextResponse.json({ error: "Provide a name, a 1–7 day handoff interval and 1–50 unique workspace members." }, { status: 400 });
  const id = randomUUID();
  const created = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${auth.workspace.id + ":on-call-rotations"}, 0))`);
    const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(workspaceMonitorOnCallRotations)
      .where(and(eq(workspaceMonitorOnCallRotations.workspaceId, auth.workspace.id), eq(workspaceMonitorOnCallRotations.enabled, true)));
    if (Number(count?.count ?? 0) >= 20) return false;
    const memberships = await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, auth.workspace.id), inArray(workspaceMembers.userId, input.memberIds)));
    if (memberships.length !== input.memberIds.length) return null;
    await tx.insert(workspaceMonitorOnCallRotations).values({
      id, workspaceId: auth.workspace.id, name: input.name,
      rotationIntervalMinutes: input.rotationIntervalMinutes, startsAt: input.startsAt,
      createdBy: auth.session.user.id,
    });
    await tx.insert(workspaceMonitorOnCallRotationMembers).values(input.memberIds.map((userId, index) => ({
      workspaceId: auth.workspace.id, rotationId: id, userId, position: index + 1,
    })));
    await tx.insert(activityEvents).values({
      workspaceId: auth.workspace.id, actorUserId: auth.session.user.id,
      eventType: "monitor.on_call_rotation.created", entityType: "on_call_rotation", entityId: id,
      summary: "On-call rotation created", metadata: { name: input.name, memberCount: input.memberIds.length, rotationIntervalMinutes: input.rotationIntervalMinutes },
    });
    return true;
  });
  if (created === false) return NextResponse.json({ error: "A workspace can have at most 20 active on-call rotations." }, { status: 409 });
  if (created === null) return NextResponse.json({ error: "Every rotation member must belong to this workspace." }, { status: 400 });
  return NextResponse.json({ rotation: { id, ...input, enabled: true } }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body || typeof body.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)) return NextResponse.json({ error: "A valid rotation ID is required." }, { status: 400 });
  const [existing] = await getDb().select().from(workspaceMonitorOnCallRotations).where(and(
    eq(workspaceMonitorOnCallRotations.id, body.id), eq(workspaceMonitorOnCallRotations.workspaceId, auth.workspace.id),
  )).limit(1);
  if (!existing) return NextResponse.json({ error: "On-call rotation not found." }, { status: 404 });
  const updates: { updatedAt: Date; enabled?: boolean; name?: string; rotationIntervalMinutes?: number; startsAt?: Date } = { updatedAt: new Date() };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") return NextResponse.json({ error: "enabled must be boolean." }, { status: 400 });
    updates.enabled = body.enabled;
  }
  let parsed: ReturnType<typeof parseRotationInput> = null;
  if (body.name !== undefined || body.rotationIntervalMinutes !== undefined || body.startsAt !== undefined || body.memberIds !== undefined) {
    parsed = parseRotationInput({ name: body.name ?? existing.name, rotationIntervalMinutes: body.rotationIntervalMinutes ?? existing.rotationIntervalMinutes, startsAt: body.startsAt ?? existing.startsAt.toISOString(), memberIds: body.memberIds ?? (await getDb().select({ userId: workspaceMonitorOnCallRotationMembers.userId }).from(workspaceMonitorOnCallRotationMembers).where(and(eq(workspaceMonitorOnCallRotationMembers.workspaceId, auth.workspace.id), eq(workspaceMonitorOnCallRotationMembers.rotationId, existing.id))).orderBy(workspaceMonitorOnCallRotationMembers.position)).map((member) => member.userId) });
    if (!parsed) return NextResponse.json({ error: "Invalid rotation settings or member roster." }, { status: 400 });
  }
  try {
    await getDb().transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${auth.workspace.id + ":on-call-rotations"}, 0))`);
      if (updates.enabled === true && !existing.enabled) {
        const [count] = await tx.select({ count: sql<number>`count(*)::int` }).from(workspaceMonitorOnCallRotations)
          .where(and(eq(workspaceMonitorOnCallRotations.workspaceId, auth.workspace.id), eq(workspaceMonitorOnCallRotations.enabled, true)));
        if (Number(count?.count ?? 0) >= 20) throw new Error("rotation_active_limit");
      }
      if (parsed) {
        const memberships = await tx.select({ userId: workspaceMembers.userId }).from(workspaceMembers)
          .where(and(eq(workspaceMembers.workspaceId, auth.workspace.id), inArray(workspaceMembers.userId, parsed.memberIds)));
        if (memberships.length !== parsed.memberIds.length) throw new Error("rotation_membership_invalid");
        updates.name = parsed.name; updates.rotationIntervalMinutes = parsed.rotationIntervalMinutes; updates.startsAt = parsed.startsAt;
        await tx.delete(workspaceMonitorOnCallRotationMembers).where(and(eq(workspaceMonitorOnCallRotationMembers.workspaceId, auth.workspace.id), eq(workspaceMonitorOnCallRotationMembers.rotationId, existing.id)));
        await tx.insert(workspaceMonitorOnCallRotationMembers).values(parsed.memberIds.map((userId, index) => ({ workspaceId: auth.workspace.id, rotationId: existing.id, userId, position: index + 1 })));
      }
      await tx.update(workspaceMonitorOnCallRotations).set(updates).where(and(eq(workspaceMonitorOnCallRotations.workspaceId, auth.workspace.id), eq(workspaceMonitorOnCallRotations.id, existing.id)));
      await tx.insert(activityEvents).values({ workspaceId: auth.workspace.id, actorUserId: auth.session.user.id, eventType: "monitor.on_call_rotation.updated", entityType: "on_call_rotation", entityId: existing.id, summary: "On-call rotation updated", metadata: { enabled: updates.enabled ?? existing.enabled } });
    });
  } catch (error) {
    if (error instanceof Error && error.message === "rotation_membership_invalid") return NextResponse.json({ error: "Every rotation member must belong to this workspace." }, { status: 400 });
    if (error instanceof Error && error.message === "rotation_active_limit") return NextResponse.json({ error: "A workspace can have at most 20 active on-call rotations." }, { status: 409 });
    throw error;
  }
  return NextResponse.json({ updated: true });
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const auth = await authorize(); if ("response" in auth) return auth.response;
  const body = await readBody(request);
  if (!body || typeof body.id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.id)) return NextResponse.json({ error: "A valid rotation ID is required." }, { status: 400 });
  const disabled = await getDb().transaction(async (tx) => {
    const [row] = await tx.update(workspaceMonitorOnCallRotations).set({ enabled: false, updatedAt: new Date() })
      .where(and(eq(workspaceMonitorOnCallRotations.id, body.id as string), eq(workspaceMonitorOnCallRotations.workspaceId, auth.workspace.id)))
      .returning({ id: workspaceMonitorOnCallRotations.id });
    if (!row) return false;
    await tx.insert(activityEvents).values({
      workspaceId: auth.workspace.id, actorUserId: auth.session.user.id,
      eventType: "monitor.on_call_rotation.disabled", entityType: "on_call_rotation",
      entityId: row.id, summary: "On-call rotation disabled", metadata: {},
    });
    return true;
  });
  if (!disabled) return NextResponse.json({ error: "On-call rotation not found." }, { status: 404 });
  return NextResponse.json({ disabled: true });
}

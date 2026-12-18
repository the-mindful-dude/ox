import { and, desc, eq, ilike, lt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, user } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CATEGORIES: Record<string, string> = {
  content: "content.%",
  publishing: "publishing.%",
  agent: "agent.run.%",
  research: "research.%",
};

export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const params = new URL(request.url).searchParams;
  const rawLimit = Number(params.get("limit") ?? 30);
  const limit = Number.isSafeInteger(rawLimit) ? Math.max(1, Math.min(50, rawLimit)) : 30;
  const rawCursor = params.get("cursor");
  const cursor = rawCursor === null ? null : Number(rawCursor);
  if (cursor !== null && (!Number.isSafeInteger(cursor) || cursor <= 0)) {
    return NextResponse.json({ error: "Invalid activity cursor." }, { status: 400 });
  }
  const category = params.get("category") ?? "all";
  if (category !== "all" && !CATEGORIES[category]) {
    return NextResponse.json({ error: "Unsupported activity category." }, { status: 400 });
  }

  const conditions = [eq(activityEvents.workspaceId, workspace.id)];
  if (cursor !== null) conditions.push(lt(activityEvents.id, cursor));
  if (category !== "all") conditions.push(ilike(activityEvents.eventType, CATEGORIES[category]!));

  const rows = await getDb().select({
    id: activityEvents.id,
    eventType: activityEvents.eventType,
    entityType: activityEvents.entityType,
    entityId: activityEvents.entityId,
    summary: activityEvents.summary,
    metadata: activityEvents.metadata,
    createdAt: activityEvents.createdAt,
    actorName: sql<string | null>`COALESCE(${activityEvents.actorNameSnapshot}, ${user.name})`,
  }).from(activityEvents)
    .leftJoin(user, eq(user.id, activityEvents.actorUserId))
    .where(and(...conditions))
    .orderBy(desc(activityEvents.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const events = rows.slice(0, limit);
  return NextResponse.json({
    events,
    hasMore,
    nextCursor: hasMore ? events[events.length - 1]?.id ?? null : null,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

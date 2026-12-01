import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, researchSources } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { normalizeCanonicalUrl } from "@/lib/research/website";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const sourceTypes = new Set(["reddit", "daily_dev", "rss", "website", "x", "linkedin", "hacker_news", "custom"]);

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const rows = await getDb().select({
    id: researchSources.id, provider: researchSources.provider, sourceType: researchSources.sourceType,
    label: researchSources.label, sourceUrl: researchSources.sourceUrl, isEnabled: researchSources.isEnabled,
    pollIntervalMinutes: researchSources.pollIntervalMinutes, lastAttemptAt: researchSources.lastAttemptAt,
    lastCheckedAt: researchSources.lastCheckedAt, createdAt: researchSources.createdAt,
  }).from(researchSources).where(eq(researchSources.workspaceId, workspace.id)).orderBy(desc(researchSources.createdAt));
  return NextResponse.json({ sources: rows });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!payload || typeof payload !== "object") return NextResponse.json({ error: "A source object is required." }, { status: 400 });
  const input = payload as { label?: unknown; sourceType?: unknown; sourceUrl?: unknown };
  const label = typeof input.label === "string" ? input.label.trim() : "";
  const sourceType = typeof input.sourceType === "string" ? input.sourceType : "custom";
  let sourceUrl = typeof input.sourceUrl === "string" && input.sourceUrl.trim() ? input.sourceUrl.trim() : null;
  if (label.length < 2 || label.length > 140) return NextResponse.json({ error: "Source label must be between 2 and 140 characters." }, { status: 400 });
  if (!sourceTypes.has(sourceType)) return NextResponse.json({ error: "Unsupported source type." }, { status: 400 });
  if (sourceUrl) {
    try {
      sourceUrl = sourceType === "website" ? normalizeCanonicalUrl(sourceUrl) : new URL(sourceUrl).toString();
      if (new URL(sourceUrl).protocol !== "https:" || new URL(sourceUrl).username || new URL(sourceUrl).password) throw new Error("HTTPS required");
    } catch {
      return NextResponse.json({ error: "Source URLs must be valid public HTTPS URLs without credentials." }, { status: 400 });
    }
  }
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) return NextResponse.json({ error: "Your workspace role cannot manage sources." }, { status: 403 });
  const created = await getDb().transaction(async (tx) => {
    const [source] = await tx.insert(researchSources).values({
      workspaceId: workspace.id, provider: sourceType, sourceType, label, sourceUrl, createdBy: session.user.id,
    }).returning({
      id: researchSources.id, sourceType: researchSources.sourceType, label: researchSources.label,
      sourceUrl: researchSources.sourceUrl, isEnabled: researchSources.isEnabled, createdAt: researchSources.createdAt,
    });
    if (!source) throw new Error("Source insert did not return a row.");
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id, eventType: "research_source.created",
      entityType: "research_source", entityId: String(source.id), summary: "Research source added",
      metadata: { sourceType, label },
    });
    return source;
  });
  return NextResponse.json({ source: created }, { status: 201 });
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const id = Number(new URL(request.url).searchParams.get("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return NextResponse.json({ error: "A valid source ID is required." }, { status: 400 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) return NextResponse.json({ error: "Your workspace role cannot manage sources." }, { status: 403 });
  const deleted = await getDb().transaction(async (tx) => {
    const [source] = await tx.delete(researchSources)
      .where(and(eq(researchSources.id, id), eq(researchSources.workspaceId, workspace.id)))
      .returning({ id: researchSources.id, label: researchSources.label });
    if (!source) return null;
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id, eventType: "research_source.deleted",
      entityType: "research_source", entityId: String(source.id), summary: "Research source removed",
      metadata: { label: source.label },
    });
    return source;
  });
  if (!deleted) return NextResponse.json({ error: "Source not found." }, { status: 404 });
  return NextResponse.json({ deleted: true });
}

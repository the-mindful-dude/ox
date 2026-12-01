import { and, asc, eq, gte, lte } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { contentDrafts, socialAccounts } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const url = new URL(request.url);
  const now = new Date();
  const from = url.searchParams.has("from") ? new Date(url.searchParams.get("from")!) : new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const to = url.searchParams.has("to") ? new Date(url.searchParams.get("to")!) : new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || to <= from || to.getTime() - from.getTime() > 92 * 24 * 60 * 60 * 1000) {
    return NextResponse.json({ error: "Calendar range must be valid and no wider than 92 days." }, { status: 400 });
  }
  const entries = await getDb().select({
    id: contentDrafts.id,
    platform: contentDrafts.platform,
    body: contentDrafts.body,
    revision: contentDrafts.revision,
    approvedRevision: contentDrafts.approvedRevision,
    scheduledAt: contentDrafts.scheduledAt,
    targetAccountId: contentDrafts.targetAccountId,
    accountHandle: socialAccounts.handle,
    accountDisplayName: socialAccounts.displayName,
  }).from(contentDrafts)
    .leftJoin(socialAccounts, and(
      eq(socialAccounts.id, contentDrafts.targetAccountId),
      eq(socialAccounts.workspaceId, workspace.id),
    ))
    .where(and(
      eq(contentDrafts.workspaceId, workspace.id),
      eq(contentDrafts.status, "scheduled"),
      gte(contentDrafts.scheduledAt, from),
      lte(contentDrafts.scheduledAt, to),
    ))
    .orderBy(asc(contentDrafts.scheduledAt));
  return NextResponse.json({ entries, range: { from: from.toISOString(), to: to.toISOString() }, timezone: workspace.timezone });
}

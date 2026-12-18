import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceNotificationPreferences } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  parseNotificationPreferenceUpdate,
} from "@/lib/notifications/notification-preferences";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [stored] = await getDb().select().from(workspaceNotificationPreferences).where(and(
    eq(workspaceNotificationPreferences.workspaceId, workspace.id),
    eq(workspaceNotificationPreferences.userId, session.user.id),
  )).limit(1);

  return NextResponse.json({
    preferences: stored ? {
      content: stored.content,
      publishing: stored.publishing,
      agent: stored.agent,
      research: stored.research,
      system: stored.system,
      monitoring: stored.monitoring,
    } : DEFAULT_NOTIFICATION_PREFERENCES,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const parsed = parseNotificationPreferenceUpdate(payload);
  if (!parsed.ok) return NextResponse.json({ error: "Choose a supported category and boolean enabled value." }, { status: 400 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const updatedAt = new Date();
  const set = parsed.category === "content" ? { content: parsed.enabled, updatedAt }
    : parsed.category === "publishing" ? { publishing: parsed.enabled, updatedAt }
    : parsed.category === "agent" ? { agent: parsed.enabled, updatedAt }
    : parsed.category === "research" ? { research: parsed.enabled, updatedAt }
    : parsed.category === "system" ? { system: parsed.enabled, updatedAt }
    : { monitoring: parsed.enabled, updatedAt };

  // Membership is no longer a cascading FK because preferences must survive
  // offboarding. Lock the membership row in the same transaction as the
  // upsert so a concurrent removal cannot race an authorized write.
  const updated = await getDb().transaction(async (tx) => {
    const membership = await tx.execute(sql`
      SELECT 1
      FROM workspace_members
      WHERE workspace_id = ${workspace.id}
        AND user_id = ${session.user.id}
      FOR KEY SHARE
    `);
    if (membership.rows.length === 0) return false;

    await tx.insert(workspaceNotificationPreferences).values({
      workspaceId: workspace.id,
      userId: session.user.id,
    }).onConflictDoUpdate({
      target: [workspaceNotificationPreferences.workspaceId, workspaceNotificationPreferences.userId],
      set,
    });
    return true;
  });

  if (!updated) {
    return NextResponse.json({ error: "You are no longer a member of this workspace." }, { status: 403 });
  }

  return NextResponse.json({ category: parsed.category, enabled: parsed.enabled });
}

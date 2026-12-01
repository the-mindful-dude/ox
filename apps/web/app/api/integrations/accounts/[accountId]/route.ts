import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, socialAccounts } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function DELETE(request: Request, context: { params: Promise<{ accountId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { accountId: raw } = await context.params;
  const accountId = Number(raw);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) return NextResponse.json({ error: "Invalid account ID." }, { status: 400 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can disconnect accounts." }, { status: 403 });
  const [account] = await getDb().select({ id: socialAccounts.id, platform: socialAccounts.platform }).from(socialAccounts)
    .where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.workspaceId, workspace.id))).limit(1);
  if (!account) return NextResponse.json({ error: "Social account not found." }, { status: 404 });
  const active = await getDb().execute(sql`
    SELECT id FROM publishing_jobs WHERE workspace_id=${workspace.id}
      AND target_account_id=${accountId} AND status='publishing' LIMIT 1
  `);
  if (active.rows.length) return NextResponse.json({ error: "This account has a publishing request in progress. Disconnect after it finishes." }, { status: 409 });

  await getDb().transaction(async (tx) => {
    await tx.execute(sql`UPDATE integration_credentials SET revoked_at=now(),updated_at=now()
      WHERE workspace_id=${workspace.id} AND social_account_id=${accountId} AND revoked_at IS NULL`);
    await tx.update(socialAccounts).set({ status: "revoked", capabilities: { read: false, publish: false }, updatedAt: new Date() })
      .where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.workspaceId, workspace.id)));
    await tx.execute(sql`UPDATE publishing_jobs SET status='cancelled',finished_at=now(),error_code='social_account_disconnected'
      WHERE workspace_id=${workspace.id} AND target_account_id=${accountId} AND status='queued'`);
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id, eventType: "social_account.disconnected",
      entityType: "social_account", entityId: String(accountId), summary: "Social account disconnected",
      metadata: { provider: account.platform },
    });
  });
  return NextResponse.json({ disconnected: true, accountId });
}

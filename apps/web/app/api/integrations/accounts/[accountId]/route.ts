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
  const outcome = await getDb().transaction(async (tx) => {
    const account = await tx.execute(sql`
      SELECT id,platform FROM social_accounts
      WHERE id=${accountId} AND workspace_id=${workspace.id}
      FOR UPDATE
    `);
    const row = account.rows[0] as { id: number; platform: string } | undefined;
    if (!row) return "not_found" as const;
    const active = await tx.execute(sql`
      SELECT id FROM publishing_jobs
      WHERE workspace_id=${workspace.id} AND target_account_id=${accountId}
        AND status='publishing' LIMIT 1
    `);
    if (active.rows.length) return "publishing" as const;

    await tx.execute(sql`UPDATE integration_credentials SET revoked_at=now(),refresh_lease_token=NULL,refresh_lease_expires_at=NULL,updated_at=now()
      WHERE workspace_id=${workspace.id} AND social_account_id=${accountId} AND revoked_at IS NULL`);
    await tx.update(socialAccounts).set({
      status: "revoked", capabilities: { read: false, publish: false }, updatedAt: new Date(),
    }).where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.workspaceId, workspace.id)));
    await tx.execute(sql`UPDATE publishing_jobs SET status='cancelled',finished_at=now(),error_code='social_account_disconnected'
      WHERE workspace_id=${workspace.id} AND target_account_id=${accountId} AND status='queued'`);
    await tx.insert(activityEvents).values({
      workspaceId: workspace.id, actorUserId: session.user.id, eventType: "social_account.disconnected",
      entityType: "social_account", entityId: String(accountId), summary: "Social account disconnected",
      metadata: { provider: row.platform },
    });
    return "disconnected" as const;
  });
  if (outcome === "not_found") return NextResponse.json({ error: "Social account not found." }, { status: 404 });
  if (outcome === "publishing") return NextResponse.json({ error: "This account has a publishing request in progress. Disconnect after it finishes." }, { status: 409 });
  return NextResponse.json({ disconnected: true, accountId });
}

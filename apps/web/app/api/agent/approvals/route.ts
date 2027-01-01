import { and, desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentRuns, workspaceAgentToolApprovals, workspaceMembers } from "@/lib/db/schema";
import { getAutomationAction } from "@/lib/agent/automation-actions";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [membership] = await getDb().select({ role: workspaceMembers.role })
    .from(workspaceMembers).where(and(
      eq(workspaceMembers.workspaceId, workspace.id),
      eq(workspaceMembers.userId, session.user.id),
    )).limit(1);
  if (!membership) return NextResponse.json({ error: "Workspace membership required." }, { status: 403 });

  const conditions = [eq(workspaceAgentToolApprovals.workspaceId, workspace.id)];
  if (!["owner", "admin", "reviewer"].includes(membership.role)) {
    conditions.push(eq(workspaceAgentToolApprovals.requestedByUserId, session.user.id));
  }
  const approvals = await getDb().select({
    approvalId: workspaceAgentToolApprovals.approvalId,
    runId: workspaceAgentToolApprovals.runId,
    conversationId: workspaceAgentRuns.conversationId,
    toolCallId: workspaceAgentToolApprovals.toolCallId,
    toolName: workspaceAgentToolApprovals.toolName,
    actionId: workspaceAgentToolApprovals.actionId,
    actionVersion: workspaceAgentToolApprovals.actionVersion,
    inputHash: workspaceAgentToolApprovals.inputHash,
    inputSnapshot: workspaceAgentToolApprovals.inputSnapshot,
    requestedByUserId: workspaceAgentToolApprovals.requestedByUserId,
    status: workspaceAgentToolApprovals.status,
    decidedByUserId: workspaceAgentToolApprovals.decidedByUserId,
    decisionComment: workspaceAgentToolApprovals.decisionComment,
    expiresAt: workspaceAgentToolApprovals.expiresAt,
    decidedAt: workspaceAgentToolApprovals.decidedAt,
    createdAt: workspaceAgentToolApprovals.createdAt,
  }).from(workspaceAgentToolApprovals).innerJoin(workspaceAgentRuns, and(
    eq(workspaceAgentRuns.workspaceId, workspaceAgentToolApprovals.workspaceId),
    eq(workspaceAgentRuns.id, workspaceAgentToolApprovals.runId),
  )).where(and(...conditions)).orderBy(desc(workspaceAgentToolApprovals.createdAt)).limit(50);

  return NextResponse.json({
    approvals: approvals.map((approval) => ({
      ...approval,
      actionTitle: getAutomationAction(approval.actionId)?.title ?? approval.actionId,
      expired: approval.status === "pending" && approval.expiresAt <= new Date(),
      canDecide: ["owner", "admin", "reviewer"].includes(membership.role)
        && approval.requestedByUserId !== session.user.id
        && approval.status === "pending"
        && approval.expiresAt > new Date(),
    })),
    workspaceRole: membership.role,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

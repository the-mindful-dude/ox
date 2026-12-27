import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { recoverExhaustedAgentWorkflowDispatch } from "@/lib/agent/agent-workflow-dispatch-recovery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ runId: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can recover agent Workflow dispatches." }, { status: 403 });
  }

  const { runId: rawRunId } = await context.params;
  const runId = Number(rawRunId);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    return NextResponse.json({ error: "Invalid agent run ID." }, { status: 400 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const idempotencyKey = payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as { idempotencyKey?: unknown }).idempotencyKey
    : null;

  const result = await recoverExhaustedAgentWorkflowDispatch({
    workspaceId: workspace.id,
    actorUserId: session.user.id,
    runId,
    idempotencyKey,
  }, getDb());

  if ("error" in result) {
    if (result.error === "not_found") {
      return NextResponse.json({ error: "Agent run not found." }, { status: 404 });
    }
    if (result.error === "invalid_scope" || result.error === "invalid_input") {
      return NextResponse.json({ error: "A valid run ID and idempotency key are required." }, { status: 400 });
    }
    return NextResponse.json({
      error: result.error === "not_recoverable"
        ? "This run is not eligible for operator dispatch recovery."
        : "The agent dispatch outbox is not in a recoverable exhausted state.",
      code: result.error,
    }, { status: 409 });
  }

  return NextResponse.json(result, {
    status: result.replayed ? 200 : 202,
    headers: { "Cache-Control": "private, no-store" },
  });
}

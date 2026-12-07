import { NextResponse } from "next/server";
import { recordAutomationStepApproval } from "@/lib/agent/automation-execution-store";
import { isSameOriginRequest } from "@/lib/http-security";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ automationId: string; runId: string; stepId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { automationId, runId: runIdValue, stepId } = await context.params;
  const runId = Number(runIdValue);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(automationId)
    || !Number.isSafeInteger(runId) || runId <= 0
    || !/^[a-zA-Z0-9_-]{1,64}$/.test(stepId)) {
    return NextResponse.json({ error: "Invalid automation step approval target." }, { status: 400 });
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > 8192) {
    return NextResponse.json({ error: "Approval requests cannot exceed 8 KB." }, { status: 413 });
  }
  let body: unknown;
  try {
    const rawBody = await request.text();
    if (new TextEncoder().encode(rawBody).byteLength > 8192) {
      return NextResponse.json({ error: "Approval requests cannot exceed 8 KB." }, { status: 413 });
    }
    body = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "A valid JSON approval decision is required." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "A valid approval decision is required." }, { status: 400 });
  }
  const payload = body as Record<string, unknown>;
  if (Object.keys(payload).some((key) => !["decision", "comment", "expiresAt"].includes(key))) {
    return NextResponse.json({ error: "Unsupported approval request property." }, { status: 400 });
  }
  if (payload.decision !== "approved" && payload.decision !== "rejected") {
    return NextResponse.json({ error: "Decision must be approved or rejected." }, { status: 400 });
  }
  if (payload.comment !== undefined && typeof payload.comment !== "string") {
    return NextResponse.json({ error: "Comment must be a string." }, { status: 400 });
  }
  let expiresAt: Date | null = null;
  if (payload.expiresAt !== undefined && payload.expiresAt !== null) {
    if (typeof payload.expiresAt !== "string" || !Number.isFinite(Date.parse(payload.expiresAt))) {
      return NextResponse.json({ error: "Expiry must be a valid ISO date string." }, { status: 400 });
    }
    expiresAt = new Date(payload.expiresAt);
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  try {
    const result = await recordAutomationStepApproval({
      workspaceId: workspace.id,
      automationRunId: runId,
      automationId,
      stepId,
      actorUserId: session.user.id,
      decision: payload.decision,
      ...(typeof payload.comment === "string" ? { comment: payload.comment } : {}),
      expiresAt,
    });
    return NextResponse.json({ approval: result }, {
      status: 200,
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "automation_approval_failed";
    const issues: Record<string, { message: string; status: number }> = {
      automation_approval_forbidden: { message: "Only workspace owners and admins can decide automation approvals.", status: 403 },
      automation_step_not_found: { message: "Automation step not found in this workspace.", status: 404 },
      automation_step_not_awaiting_approval: { message: "This step is not awaiting an approval decision.", status: 409 },
      automation_approval_run_binding_mismatch: { message: "The approval does not match the immutable automation run.", status: 409 },
      automation_approval_binding_invalid: { message: "The action or input is not eligible for approval under the pinned version.", status: 409 },
      automation_approval_separation_of_duties_required: { message: "The automation requester cannot approve their own step.", status: 403 },
      automation_approval_conflict: { message: "A different decision already exists for this exact step input.", status: 409 },
      automation_approval_step_transition_conflict: { message: "The step changed while the approval was being recorded.", status: 409 },
      automation_approval_expiry_invalid: { message: "Approval expiry must be in the future and within 30 days.", status: 400 },
      automation_approval_comment_too_long: { message: "Approval comments cannot exceed 2,000 characters.", status: 400 },
      automation_approval_identity_invalid: { message: "Invalid approval identity.", status: 400 },
    };
    const issue = issues[code] ?? { message: "Unable to record the automation approval.", status: 500 };
    return NextResponse.json({ error: issue.message, code }, { status: issue.status });
  }
}

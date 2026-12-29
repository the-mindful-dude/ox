import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { reconcileLegacyAutomationDispatchWorkflowLink } from "@/lib/agent/automation-dispatch-legacy-link-reconciliation";
import {
  parseAutomationDispatchReplaySelection,
  replayAutomationDispatchBatch,
  reconcileAutomationDispatchHandoff,
  retryAmbiguousAutomationDispatchHandoff,
  verifyAutomationDispatchWorkflow,
} from "@/lib/agent/automation-dispatch-operations";
import { getDb } from "@/lib/db";
import { getAutomationDispatchQueueSnapshot } from "@/lib/agent/automation-dispatch-read-model";
import { activityEvents, workspaceAutomationDispatches } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const snapshot = await getAutomationDispatchQueueSnapshot(workspace.id);
  return NextResponse.json(snapshot, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can operate the dispatch queue." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "A dispatch operation is required." }, { status: 400 });
  }
  const input = body as Record<string, unknown>;
  const id = typeof input.id === "number" && Number.isSafeInteger(input.id) && input.id > 0 ? input.id : null;
  const action = input.action;
  if (action === "verify_workflow") {
    const result = await verifyAutomationDispatchWorkflow({
      workspaceId: workspace.id,
      dispatchId: id,
    });
    if ("error" in result) {
      const issues: Record<string, { message: string; status: number }> = {
        invalid_input: { message: "A valid dispatch ID is required.", status: 400 },
        invalid_scope: { message: "Workflow verification requires a valid workspace.", status: 403 },
        not_found: { message: "Dispatch not found in this workspace.", status: 404 },
        workflow_run_missing: { message: "No persisted workflow run is linked to this dispatch yet.", status: 409 },
      };
      const issue = issues[result.error] ?? { message: "Unable to verify the workflow provider status.", status: 502 };
      return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
    }
    return NextResponse.json({ verification: result }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (action === "reconcile_legacy_workflow_link") {
    const result = await reconcileLegacyAutomationDispatchWorkflowLink({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      dispatchId: id,
      attemptId: input.attemptId,
      workflowRunId: input.workflowRunId,
    });
    if ("error" in result) {
      const issues: Record<string, { message: string; status: number }> = {
        invalid_input: { message: "A valid dispatch, attempt and workflow run ID are required.", status: 400 },
        invalid_scope: { message: "The reconciliation requires a valid workspace and actor.", status: 403 },
        not_found: { message: "Dispatch attempt not found in this workspace.", status: 404 },
        not_legacy_candidate: { message: "This attempt is not an eligible legacy handoff. Refresh the queue and inspect its history.", status: 409 },
        workflow_id_mismatch: { message: "The supplied workflow ID does not match the workflow ID already persisted on this agent run.", status: 409 },
        workflow_run_unverifiable: { message: "The workflow provider could not confirm a live or terminal run. No link was changed.", status: 502 },
        workflow_run_conflict: { message: "The workflow ID is already linked to another attempt or agent run.", status: 409 },
      };
      const issue = issues[result.error] ?? { message: "Unable to reconcile the legacy workflow link.", status: 409 };
      return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
    }
    return NextResponse.json({ reconciliation: result }, { headers: { "Cache-Control": "private, no-store" } });
  }

  if (action === "retry_ambiguous_handoff") {
    const result = await retryAmbiguousAutomationDispatchHandoff({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      dispatchId: id,
    });
    if ("error" in result) {
      const issues: Record<string, { message: string; status: number }> = {
        invalid_input: { message: "A valid dispatch ID is required.", status: 400 },
        invalid_scope: { message: "The handoff retry requires a valid workspace and actor.", status: 403 },
        not_found: { message: "Dispatch not found in this workspace.", status: 404 },
        not_reconcilable: { message: "This dispatch is not an exhausted, expired handoff with an unresolved agent run.", status: 409 },
        claim_lease_active: { message: "The worker lease is still active. Wait for lease expiry before retrying.", status: 409 },
        workspace_paused: { message: "Workspace automation execution is paused. Resume execution before authorizing a handoff retry.", status: 409 },
        attempt_not_found: { message: "The current claim has no started attempt record.", status: 409 },
        attempt_agent_run_missing: { message: "The current attempt is not linked to an agent run.", status: 409 },
        agent_run_not_reconcilable: { message: "The linked agent run no longer exists in this workspace.", status: 409 },
        workflow_already_linked: { message: "A Workflow ID is already linked. Verify or reconcile that existing run instead.", status: 409 },
        hook_recovery_window_expired: { message: "The provider hook-token retention safety window has expired. Verify the existing Workflow in the provider and use manual handoff reconciliation instead.", status: 409 },
      };
      const issue = issues[result.error] ?? { message: "Unable to authorize the idempotent handoff retry.", status: 409 };
      return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
    }
    return NextResponse.json({ retry: result }, { headers: { "Cache-Control": "private, no-store" } });
  }

  if (action === "reconcile_handoff") {
    const result = await reconcileAutomationDispatchHandoff({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      dispatchId: id,
      workflowRunId: input.workflowRunId,
    });
    if ("error" in result) {
      const issues: Record<string, { message: string; status: number }> = {
        invalid_input: { message: "A valid dispatch ID and verified workflow run ID are required. Workflow run IDs are limited to 256 characters.", status: 400 },
        invalid_scope: { message: "The handoff reconciliation requires a valid workspace and actor.", status: 403 },
        not_found: { message: "Dispatch not found in this workspace.", status: 404 },
        not_reconcilable: { message: "This dispatch does not have an expired claim with an unresolved started attempt. Refresh the queue before retrying.", status: 409 },
        claim_lease_active: { message: "The dispatch claim is still within its worker lease. Wait for lease expiry before reconciling it.", status: 409 },
        attempt_not_found: { message: "The current claim has no started attempt record.", status: 409 },
        attempt_agent_run_missing: { message: "The current attempt is not linked to an agent run.", status: 409 },
        attempt_workflow_already_linked: { message: "The current attempt already has a workflow run ID; refresh the queue and inspect its run history.", status: 409 },
        agent_run_not_reconcilable: { message: "The linked agent run is missing or already linked to another workflow.", status: 409 },
        workflow_run_id_conflict: { message: "That workflow run ID is already linked to another agent run.", status: 409 },
        already_reconciled_conflict: { message: "This dispatch was already reconciled to a different workflow run. Refresh the queue and inspect its audit history.", status: 409 },
      };
      const issue = issues[result.error] ?? { message: "Invalid workflow handoff reconciliation.", status: 400 };
      return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
    }
    return NextResponse.json({ dispatch: result });
  }
  if (action === "replay_many") {
    const selection = parseAutomationDispatchReplaySelection(input.ids);
    if (!selection.valid) {
      const messages = {
        empty: "Select at least one dead-lettered dispatch to replay.",
        too_many: "A single replay operation is limited to 25 dispatches.",
        invalid_id: "Every dispatch ID must be a positive safe integer.",
        duplicate_id: "A dispatch may only appear once in a replay batch.",
      };
      return NextResponse.json({ error: messages[selection.reason], code: selection.reason }, { status: 400 });
    }

    const result = await replayAutomationDispatchBatch({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      ids: selection.ids,
    });
    if ("error" in result) {
      const issues: Record<string, { message: string; status: number }> = {
        invalid_selection: { message: "The replay selection is invalid.", status: 400 },
        invalid_scope: { message: "The replay operation requires a valid workspace and actor.", status: 403 },
        not_found: { message: "One or more selected dispatches were not found in this workspace.", status: 404 },
        not_replayable: { message: "The batch was not replayed because every selected dispatch must still be dead-lettered.", status: 409 },
      };
      const issue = issues[result.error] ?? { message: "Invalid dispatch replay operation.", status: 400 };
      return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
    }
    return NextResponse.json({ replay: result });
  }

  if (!id || (action !== "replay" && action !== "cancel")) {
    return NextResponse.json({ error: "A valid dispatch ID and replay/cancel action are required." }, { status: 400 });
  }

  const result = await getDb().transaction(async (tx) => {
    const [dispatch] = await tx.select({
      id: workspaceAutomationDispatches.id,
      automationId: workspaceAutomationDispatches.automationId,
      status: workspaceAutomationDispatches.status,
      attemptCount: workspaceAutomationDispatches.attemptCount,
    }).from(workspaceAutomationDispatches).where(and(
      eq(workspaceAutomationDispatches.id, id),
      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
    )).for("update").limit(1);
    if (!dispatch) return { error: "not_found" as const };
    if (action === "replay" && dispatch.status !== "dead_lettered") return { error: "not_replayable" as const };
    if (action === "cancel" && !["queued", "dead_lettered"].includes(dispatch.status)) return { error: "not_cancellable" as const };

    const now = new Date();
    await tx.update(workspaceAutomationDispatches).set(action === "replay" ? {
      status: "queued",
      availableAt: now,
      claimedAt: null,
      claimToken: null,
      attemptCount: 0,
      lastErrorCode: null,
      deadLetteredAt: null,
      updatedAt: now,
    } : {
      status: "cancelled",
      claimedAt: null,
      claimToken: null,
      updatedAt: now,
    }).where(and(
      eq(workspaceAutomationDispatches.id, dispatch.id),
      eq(workspaceAutomationDispatches.workspaceId, workspace.id),
    ));

    await tx.insert(activityEvents).values({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
      eventType: action === "replay" ? "automation.dispatch.replayed" : "automation.dispatch.cancelled",
      entityType: "automation_dispatch",
      entityId: String(dispatch.id),
      summary: action === "replay" ? "Dead-lettered automation dispatch replayed" : "Automation dispatch cancelled",
      metadata: { automationId: dispatch.automationId, previousStatus: dispatch.status, previousAttemptCount: dispatch.attemptCount },
    });
    return { id: dispatch.id, status: action === "replay" ? "queued" : "cancelled" };
  });

  if ("error" in result) {
    const issues: Record<string, { message: string; status: number }> = {
      not_found: { message: "Dispatch not found.", status: 404 },
      not_replayable: { message: "Only dead-lettered dispatches can be replayed.", status: 409 },
      not_cancellable: { message: "Only queued or dead-lettered dispatches can be cancelled.", status: 409 },
    };
    const issue = issues[result.error] ?? { message: "Invalid dispatch operation.", status: 400 };
    return NextResponse.json({ error: issue.message, code: result.error }, { status: issue.status });
  }
  return NextResponse.json({ dispatch: result });
}

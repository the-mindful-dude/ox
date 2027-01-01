import { and, asc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { start } from "workflow/api";
import { getDb } from "@/lib/db";
import {
  activityEvents,
  workspaceAgentConversations,
  workspaceAgentMessages,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  workspaceAgentPreferences,
  workspaceAgentBudgets,
  workspaceAgentFiles,
} from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { agentRunWorkflow } from "@/lib/agent/agent-workflow";
import { consumeAgentMessageRateLimit } from "@/lib/agent/agent-message-rate-limit";
import { parseConversationReferenceIds } from "@/lib/agent/conversation-reference-policy";
import { parseAgentFileIds } from "@/lib/agent/file-storage-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ conversationId: string }>;
};

async function resolveConversation(conversationIdValue: string, userId: string) {
  const conversationId = Number(conversationIdValue);
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return null;

  const workspace = await ensurePersonalWorkspace(userId);
  const [conversation] = await getDb()
    .select({
      id: workspaceAgentConversations.id,
      workspaceId: workspaceAgentConversations.workspaceId,
      title: workspaceAgentConversations.title,
      status: workspaceAgentConversations.status,
    })
    .from(workspaceAgentConversations)
    .where(and(
      eq(workspaceAgentConversations.id, conversationId),
      eq(workspaceAgentConversations.workspaceId, workspace.id),
    ))
    .limit(1);

  return conversation ? { ...conversation, role: workspace.role } : null;
}

export async function GET(_request: Request, context: RouteContext) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { conversationId } = await context.params;
  const conversation = await resolveConversation(conversationId, session.user.id);
  if (!conversation) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });

  const messages = await getDb()
    .select({
      id: workspaceAgentMessages.id,
      role: workspaceAgentMessages.role,
      content: workspaceAgentMessages.content,
      metadata: workspaceAgentMessages.metadata,
      createdAt: workspaceAgentMessages.createdAt,
    })
    .from(workspaceAgentMessages)
    .where(and(
      eq(workspaceAgentMessages.workspaceId, conversation.workspaceId),
      eq(workspaceAgentMessages.conversationId, conversation.id),
    ))
    .orderBy(asc(workspaceAgentMessages.id))
    .limit(500);

  return NextResponse.json({ conversation, messages });
}

export async function POST(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rateLimit = await consumeAgentMessageRateLimit({ userId: session.user.id, request });
  if (!rateLimit.allowed) {
    return NextResponse.json({
      error: "Too many agent message requests. Wait for the current rate-limit window to reset.",
      code: rateLimit.scope === "ip" ? "agent_ip_rate_limited" : "agent_user_rate_limited",
      retryAfterSeconds: rateLimit.retryAfterSeconds,
    }, {
      status: 429,
      headers: {
        "Retry-After": String(rateLimit.retryAfterSeconds),
        "RateLimit-Limit": String(rateLimit.limit),
        "RateLimit-Remaining": "0",
        "Cache-Control": "no-store",
      },
    });
  }

  const { conversationId } = await context.params;
  const conversation = await resolveConversation(conversationId, session.user.id);
  if (!conversation) return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
  if (conversation.status !== "active") {
    return NextResponse.json({ error: "This conversation is archived." }, { status: 409 });
  }

  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? "";
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    return NextResponse.json({
      error: "A valid Idempotency-Key header (8–128 characters) is required.",
    }, { status: 400 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const input = payload && typeof payload === "object"
    ? payload as { content?: unknown; referencedConversationIds?: unknown; attachmentIds?: unknown }
    : {};
  const content = typeof input.content === "string" ? input.content.trim() : "";
  if (!content || content.length > 20000) {
    return NextResponse.json({
      error: "Message content must be between 1 and 20,000 characters.",
    }, { status: 400 });
  }

  const attachmentIds = parseAgentFileIds(input.attachmentIds);
  if (!attachmentIds) return NextResponse.json({ error: "Attachment references must contain at most five unique valid file IDs." }, { status: 400 });

  const referenceIds = parseConversationReferenceIds(input.referencedConversationIds, conversation.id);
  if (!referenceIds) {
    return NextResponse.json({ error: "Conversation references must contain at most five unique valid IDs and cannot reference the current conversation." }, { status: 400 });
  }
  if (referenceIds.length) {
    const accessibleReferences = await getDb().select({ id: workspaceAgentConversations.id })
      .from(workspaceAgentConversations).where(and(
        eq(workspaceAgentConversations.workspaceId, conversation.workspaceId),
        eq(workspaceAgentConversations.status, "active"),
        inArray(workspaceAgentConversations.id, referenceIds),
      ));
    if (accessibleReferences.length !== referenceIds.length) {
      return NextResponse.json({ error: "One or more referenced conversations are unavailable in this workspace." }, { status: 404 });
    }
  }

  const result = await getDb().transaction(async (tx) => {
    const attachmentMetadata: Array<{ id: string; name: string; contentType: string; size: number; downloadUrl: string }> = [];
    const [idempotentRun] = await tx.select({ id: workspaceAgentRuns.id })
      .from(workspaceAgentRuns)
      .where(and(
        eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
        eq(workspaceAgentRuns.conversationId, conversation.id),
        eq(workspaceAgentRuns.idempotencyKey, idempotencyKey),
      )).limit(1);

    if (!idempotentRun) {
      await tx.execute(sql`select pg_advisory_xact_lock(${conversation.workspaceId}::bigint)`);
      const [idempotentAfterLock] = await tx.select({ id: workspaceAgentRuns.id })
        .from(workspaceAgentRuns)
        .where(and(
          eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
          eq(workspaceAgentRuns.conversationId, conversation.id),
          eq(workspaceAgentRuns.idempotencyKey, idempotencyKey),
        )).limit(1);
      if (!idempotentAfterLock) {
      if (attachmentIds.length) {
        const ownedFiles = await tx.select({
          id: workspaceAgentFiles.id,
          uploadedBy: workspaceAgentFiles.uploadedBy,
          messageId: workspaceAgentFiles.messageId,
          conversationId: workspaceAgentFiles.conversationId,
          name: workspaceAgentFiles.fileName,
          contentType: workspaceAgentFiles.contentType,
          size: workspaceAgentFiles.byteSize,
        }).from(workspaceAgentFiles).where(and(
          eq(workspaceAgentFiles.workspaceId, conversation.workspaceId),
          inArray(workspaceAgentFiles.id, attachmentIds),
        )).for("update");
        if (ownedFiles.length !== attachmentIds.length
          || ownedFiles.some((file) => file.uploadedBy !== session.user.id
            || file.messageId !== null || file.conversationId !== null)) {
          return { run: null, duplicate: false, message: null, payloadMismatch: false, attachmentInvalid: true as const };
        }
        attachmentMetadata.push(...ownedFiles.map((file) => ({
          id: file.id,
          name: file.name,
          contentType: file.contentType,
          size: file.size,
          downloadUrl: `/api/agent/files/${file.id}`,
        })));
      }
      await tx.insert(workspaceAgentBudgets).values({ workspaceId: conversation.workspaceId })
        .onConflictDoNothing();
      const [budget] = await tx.select({
        dailyRunLimit: workspaceAgentBudgets.dailyRunLimit,
        concurrentRunLimit: workspaceAgentBudgets.concurrentRunLimit,
      }).from(workspaceAgentBudgets)
        .where(eq(workspaceAgentBudgets.workspaceId, conversation.workspaceId))
        .limit(1);
      const [daily] = await tx.select({ value: sql<number>`count(*)::int` })
        .from(workspaceAgentRuns)
        .where(and(
          eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
          gte(workspaceAgentRuns.createdAt, sql`date_trunc('day', now())`),
        ));
      const [active] = await tx.select({ value: sql<number>`count(*)::int` })
        .from(workspaceAgentRuns)
        .where(and(
          eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
          inArray(workspaceAgentRuns.status, ["queued", "running"]),
        ));
      if ((daily?.value ?? 0) >= (budget?.dailyRunLimit ?? 50)) {
        return { run: null, duplicate: false, message: null, payloadMismatch: false, budgetExceeded: "daily" as const };
      }
      if ((active?.value ?? 0) >= (budget?.concurrentRunLimit ?? 3)) {
        return { run: null, duplicate: false, message: null, payloadMismatch: false, budgetExceeded: "concurrent" as const };
      }
      }
    }
    const [savedPreference] = await tx
      .select({
        modelGateway: workspaceAgentPreferences.modelGateway,
        modelProvider: workspaceAgentPreferences.modelProvider,
        modelId: workspaceAgentPreferences.modelId,
        operatingInstructions: workspaceAgentPreferences.operatingInstructions,
        autonomyMode: workspaceAgentPreferences.autonomyMode,
      })
      .from(workspaceAgentPreferences)
      .where(eq(workspaceAgentPreferences.workspaceId, conversation.workspaceId))
      .limit(1);

    const modelSelection = {
      gatewayId: savedPreference?.modelGateway ?? "demo",
      providerId: savedPreference?.modelProvider ?? "ox",
      modelId: savedPreference?.modelId ?? "ox-deterministic-demo-v1",
    };
    const agentPreferences = {
      operatingInstructions: savedPreference?.operatingInstructions ?? "",
      autonomyMode: savedPreference?.autonomyMode ?? "prepare",
    };

    const [createdRun] = await tx
      .insert(workspaceAgentRuns)
      .values({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        requestedBy: session.user.id,
        idempotencyKey,
        inputSnapshot: { message: content, modelSelection, agentPreferences, referencedConversationIds: referenceIds, attachmentIds },
      })
      .onConflictDoNothing({
        target: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.conversationId, workspaceAgentRuns.idempotencyKey],
      })
      .returning({
        id: workspaceAgentRuns.id,
        status: workspaceAgentRuns.status,
        createdAt: workspaceAgentRuns.createdAt,
        inputSnapshot: workspaceAgentRuns.inputSnapshot,
        workflowRunId: workspaceAgentRuns.workflowRunId,
        traceId: workspaceAgentRuns.traceId,
      });

    if (!createdRun) {
      const [existingRun] = await tx
        .select({
          id: workspaceAgentRuns.id,
          status: workspaceAgentRuns.status,
          createdAt: workspaceAgentRuns.createdAt,
          inputSnapshot: workspaceAgentRuns.inputSnapshot,
          workflowRunId: workspaceAgentRuns.workflowRunId,
          traceId: workspaceAgentRuns.traceId,
        })
        .from(workspaceAgentRuns)
        .where(and(
          eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
          eq(workspaceAgentRuns.conversationId, conversation.id),
          eq(workspaceAgentRuns.idempotencyKey, idempotencyKey),
        ))
        .limit(1);

      const existingReferences = Array.isArray(existingRun?.inputSnapshot.referencedConversationIds)
        ? existingRun.inputSnapshot.referencedConversationIds
        : [];
      const existingAttachmentIds = Array.isArray(existingRun?.inputSnapshot.attachmentIds)
        ? existingRun.inputSnapshot.attachmentIds
        : [];
      const payloadMismatch = existingRun?.inputSnapshot.message !== content
        || JSON.stringify(existingReferences) !== JSON.stringify(referenceIds)
        || JSON.stringify(existingAttachmentIds) !== JSON.stringify(attachmentIds);
      return { run: existingRun ?? null, duplicate: true, message: null, payloadMismatch };
    }

    const [message] = await tx
      .insert(workspaceAgentMessages)
      .values({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        role: "user",
        content,
        metadata: { attachmentIds, attachments: attachmentMetadata },
      })
      .returning({
        id: workspaceAgentMessages.id,
        role: workspaceAgentMessages.role,
        content: workspaceAgentMessages.content,
        createdAt: workspaceAgentMessages.createdAt,
      });
    if (!message) throw new Error("Message insert did not return a row.");

    if (attachmentIds.length) {
      const attached = await tx.update(workspaceAgentFiles).set({
        conversationId: conversation.id,
        messageId: message.id,
        attachedAt: new Date(),
      }).where(and(
        eq(workspaceAgentFiles.workspaceId, conversation.workspaceId),
        eq(workspaceAgentFiles.uploadedBy, session.user.id),
        inArray(workspaceAgentFiles.id, attachmentIds),
        isNull(workspaceAgentFiles.messageId),
      )).returning({ id: workspaceAgentFiles.id });
      if (attached.length !== attachmentIds.length) {
        throw new Error("agent_file_attachment_conflict");
      }
    }

    await tx
      .update(workspaceAgentRuns)
      .set({ inputSnapshot: { messageId: message.id, message: content, modelSelection, agentPreferences, referencedConversationIds: referenceIds, attachmentIds, attachments: attachmentMetadata }, updatedAt: new Date() })
      .where(eq(workspaceAgentRuns.id, createdRun.id));

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: conversation.workspaceId,
      runId: createdRun.id,
      sequence: 1,
      eventType: "run.queued",
      payload: { messageId: message.id },
    });

    await tx.insert(workspaceAgentOutbox).values({
      workspaceId: conversation.workspaceId,
      runId: createdRun.id,
      payload: { conversationId: conversation.id },
    });

    await tx
      .update(workspaceAgentConversations)
      .set({ lastMessageAt: new Date(), updatedAt: new Date() })
      .where(and(
        eq(workspaceAgentConversations.id, conversation.id),
        eq(workspaceAgentConversations.workspaceId, conversation.workspaceId),
      ));

    return { run: createdRun, duplicate: false, message, payloadMismatch: false };
  });

  if ("attachmentInvalid" in result && result.attachmentInvalid) {
    return NextResponse.json({ error: "One or more files are unavailable, belong to another workspace or have already been attached." }, { status: 409 });
  }
  if ("budgetExceeded" in result && result.budgetExceeded) {
    return NextResponse.json({
      error: result.budgetExceeded === "daily"
        ? "This workspace has reached its daily agent run limit."
        : "This workspace has reached its concurrent agent run limit.",
      code: result.budgetExceeded === "daily" ? "agent_daily_budget_exceeded" : "agent_concurrency_limit",
    }, { status: 429, headers: { "Retry-After": result.budgetExceeded === "daily" ? "3600" : "60" } });
  }
  if (!result.run) {
    return NextResponse.json({ error: "Unable to resolve the idempotent run." }, { status: 500 });
  }
  if (result.payloadMismatch) {
    return NextResponse.json({
      error: "This Idempotency-Key was already used with a different message.",
    }, { status: 409 });
  }

  let workflowRunId = result.run.workflowRunId ?? null;
  if (!result.duplicate && result.run.status === "queued" && !workflowRunId) {
    try {
      const workflowRun = await start(agentRunWorkflow, [{
        runId: result.run.id,
        workspaceId: conversation.workspaceId,
        userId: session.user.id,
        role: conversation.role,
      }]);
      workflowRunId = workflowRun.runId;
      await getDb().update(workspaceAgentRuns).set({
        workflowRunId,
        updatedAt: new Date(),
      }).where(and(
        eq(workspaceAgentRuns.id, result.run.id),
        eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
      ));
    } catch {
      await getDb().transaction(async (tx) => {
        await tx.update(workspaceAgentRuns).set({
          status: "failed",
          errorCode: "workflow_enqueue_failed",
          resultSummary: "The agent workflow could not be started. The saved message can be retried with a new idempotency key.",
          finishedAt: new Date(),
          updatedAt: new Date(),
        }).where(and(
          eq(workspaceAgentRuns.id, result.run!.id),
          eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
          eq(workspaceAgentRuns.status, "queued"),
        ));
        await tx.insert(workspaceAgentRunEvents).values({
          workspaceId: conversation.workspaceId,
          runId: result.run!.id,
          sequence: 2,
          eventType: "run.failed",
          payload: { errorCode: "workflow_enqueue_failed" },
        }).onConflictDoNothing();
        await tx.insert(activityEvents).values({
          workspaceId: conversation.workspaceId,
          actorUserId: session.user.id,
          eventType: "agent.run.failed",
          entityType: "agent_run",
          entityId: String(result.run!.id),
          summary: "Agent workflow could not be started",
          metadata: { errorCode: "workflow_enqueue_failed" },
        });
        await tx.update(workspaceAgentOutbox).set({
          completedAt: new Date(),
          lastError: "workflow_enqueue_failed",
        }).where(and(
          eq(workspaceAgentOutbox.runId, result.run!.id),
          eq(workspaceAgentOutbox.workspaceId, conversation.workspaceId),
        ));
      });
      return NextResponse.json({
        error: "The message was saved, but the durable agent workflow could not be started.",
        code: "workflow_enqueue_failed",
        runId: result.run.id,
      }, { status: 503 });
    }
  }

  const snapshot = result.run.inputSnapshot;
  const storedSelection = snapshot.modelSelection && typeof snapshot.modelSelection === "object"
    ? snapshot.modelSelection as Record<string, unknown>
    : {};
  const gatewayId = storedSelection.gatewayId === "vercel" || storedSelection.gatewayId === "cloudflare"
    ? storedSelection.gatewayId
    : "demo";

  return NextResponse.json({
    run: {
      ...result.run,
      workflowRunId,
      status: result.run.status,
    },
    message: result.message,
    assistantMessage: null,
    duplicate: result.duplicate,
    gateway: gatewayId,
    provider: typeof storedSelection.providerId === "string" ? storedSelection.providerId : "ox",
    model: typeof storedSelection.modelId === "string" ? storedSelection.modelId : "ox-deterministic-demo-v1",
    dispatch: result.duplicate ? "duplicate" : "queued",
  }, { status: result.duplicate ? 200 : 202 });
}

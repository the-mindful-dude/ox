import { and, asc, count, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import {
  workspaceAgentConversations,
  workspaceAgentMessages,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
  researchSources,
  contentDrafts,
  workspaceAgentPreferences,
} from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { processDemoRun } from "@/lib/agent/demo-provider";
import { processGatewayRun } from "@/lib/agent/gateway-provider";
import type { ModelSelection } from "@/lib/agent/model-gateways";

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
    ? payload as { content?: unknown }
    : {};
  const content = typeof input.content === "string" ? input.content.trim() : "";
  if (!content || content.length > 20000) {
    return NextResponse.json({
      error: "Message content must be between 1 and 20,000 characters.",
    }, { status: 400 });
  }

  const result = await getDb().transaction(async (tx) => {
    const [savedPreference] = await tx
      .select({
        modelGateway: workspaceAgentPreferences.modelGateway,
        modelProvider: workspaceAgentPreferences.modelProvider,
        modelId: workspaceAgentPreferences.modelId,
      })
      .from(workspaceAgentPreferences)
      .where(eq(workspaceAgentPreferences.workspaceId, conversation.workspaceId))
      .limit(1);

    const modelSelection = {
      gatewayId: savedPreference?.modelGateway ?? "demo",
      providerId: savedPreference?.modelProvider ?? "ox",
      modelId: savedPreference?.modelId ?? "ox-deterministic-demo-v1",
    };

    const [createdRun] = await tx
      .insert(workspaceAgentRuns)
      .values({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        requestedBy: session.user.id,
        idempotencyKey,
        inputSnapshot: { message: content, modelSelection },
      })
      .onConflictDoNothing({
        target: [workspaceAgentRuns.workspaceId, workspaceAgentRuns.conversationId, workspaceAgentRuns.idempotencyKey],
      })
      .returning({
        id: workspaceAgentRuns.id,
        status: workspaceAgentRuns.status,
        createdAt: workspaceAgentRuns.createdAt,
        inputSnapshot: workspaceAgentRuns.inputSnapshot,
      });

    if (!createdRun) {
      const [existingRun] = await tx
        .select({
          id: workspaceAgentRuns.id,
          status: workspaceAgentRuns.status,
          createdAt: workspaceAgentRuns.createdAt,
          inputSnapshot: workspaceAgentRuns.inputSnapshot,
        })
        .from(workspaceAgentRuns)
        .where(and(
          eq(workspaceAgentRuns.workspaceId, conversation.workspaceId),
          eq(workspaceAgentRuns.conversationId, conversation.id),
          eq(workspaceAgentRuns.idempotencyKey, idempotencyKey),
        ))
        .limit(1);

      const payloadMismatch = existingRun?.inputSnapshot.message !== content;
      return { run: existingRun ?? null, duplicate: true, message: null, payloadMismatch };
    }

    const [message] = await tx
      .insert(workspaceAgentMessages)
      .values({
        workspaceId: conversation.workspaceId,
        conversationId: conversation.id,
        role: "user",
        content,
      })
      .returning({
        id: workspaceAgentMessages.id,
        role: workspaceAgentMessages.role,
        content: workspaceAgentMessages.content,
        createdAt: workspaceAgentMessages.createdAt,
      });
    if (!message) throw new Error("Message insert did not return a row.");

    await tx
      .update(workspaceAgentRuns)
      .set({ inputSnapshot: { messageId: message.id, message: content, modelSelection }, updatedAt: new Date() })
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

  if (!result.run) {
    return NextResponse.json({ error: "Unable to resolve the idempotent run." }, { status: 500 });
  }
  if (result.payloadMismatch) {
    return NextResponse.json({
      error: "This Idempotency-Key was already used with a different message.",
    }, { status: 409 });
  }

  const snapshot = result.run.inputSnapshot;
  const storedSelection = snapshot.modelSelection && typeof snapshot.modelSelection === "object"
    ? snapshot.modelSelection as Record<string, unknown>
    : {};
  const gatewayId = storedSelection.gatewayId === "vercel" || storedSelection.gatewayId === "cloudflare"
    ? storedSelection.gatewayId
    : "demo";
  const modelSelection: ModelSelection = {
    gatewayId,
    providerId: typeof storedSelection.providerId === "string" ? storedSelection.providerId : "ox",
    modelId: typeof storedSelection.modelId === "string" ? storedSelection.modelId : "ox-deterministic-demo-v1",
  };

  let execution: Awaited<ReturnType<typeof processDemoRun>> | Awaited<ReturnType<typeof processGatewayRun>> | null = null;
  if (result.run.status === "queued") {
    try {
      if (modelSelection.gatewayId === "demo") {
        const [sourceSummary] = await getDb()
          .select({ total: count() })
          .from(researchSources)
          .where(eq(researchSources.workspaceId, conversation.workspaceId));
        const [draftSummary] = await getDb()
          .select({ total: count() })
          .from(contentDrafts)
          .where(eq(contentDrafts.workspaceId, conversation.workspaceId));

        execution = await processDemoRun({
          runId: result.run.id,
          workspaceId: conversation.workspaceId,
          sourceCount: sourceSummary?.total ?? 0,
          draftCount: draftSummary?.total ?? 0,
        });
      } else {
        execution = await processGatewayRun({
          runId: result.run.id,
          workspaceId: conversation.workspaceId,
          userId: session.user.id,
          role: conversation.role,
        });
      }
    } catch {
      // The durable run remains available for a future worker to recover.
    }
  }

  const dispatch = execution?.status === "succeeded"
    ? "completed"
    : execution?.status === "failed"
      ? "failed"
      : "queued";

  return NextResponse.json({
    run: {
      ...result.run,
      status: execution?.status ?? result.run.status,
    },
    message: result.message,
    assistantMessage: execution && "assistantMessage" in execution ? execution.assistantMessage : null,
    duplicate: result.duplicate,
    gateway: modelSelection.gatewayId,
    provider: modelSelection.providerId,
    model: modelSelection.modelId,
    dispatch,
  }, { status: result.duplicate ? 200 : 202 });
}

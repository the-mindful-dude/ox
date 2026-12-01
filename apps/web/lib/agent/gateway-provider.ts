import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  workspaceAgentMessages,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
} from "@/lib/db/schema";
import {
  generateChatCompletion,
  ModelGatewayError,
  type ChatMessage,
  type ModelSelection,
} from "@/lib/agent/model-gateways";

function readSelection(value: Record<string, unknown>): ModelSelection | null {
  const candidate = value.modelSelection;
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return null;

  const selection = candidate as Record<string, unknown>;
  if (
    (selection.gatewayId !== "vercel" && selection.gatewayId !== "cloudflare")
    || typeof selection.providerId !== "string"
    || typeof selection.modelId !== "string"
  ) return null;

  return {
    gatewayId: selection.gatewayId,
    providerId: selection.providerId,
    modelId: selection.modelId,
  };
}

function failureCode(error: unknown) {
  return error instanceof ModelGatewayError ? error.code : "agent_provider_failed";
}

function failureMessage(error: unknown) {
  return error instanceof ModelGatewayError
    ? error.message
    : "The agent could not complete this run through the selected model gateway.";
}

/**
 * Claims and executes one queued run through the workspace's saved model gateway.
 * The selected gateway and model are read from the immutable run input snapshot.
 */
export async function processGatewayRun(input: {
  runId: number;
  workspaceId: number;
}) {
  const db = getDb();
  const [claimed] = await db
    .update(workspaceAgentRuns)
    .set({
      status: "running",
      attemptCount: sql.raw("attempt_count + 1"),
      startedAt: new Date(),
      updatedAt: new Date(),
      leaseOwner: "inline-model-gateway",
      leaseExpiresAt: new Date(Date.now() + 60_000),
    })
    .where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.status, "queued"),
    ))
    .returning({
      id: workspaceAgentRuns.id,
      conversationId: workspaceAgentRuns.conversationId,
      inputSnapshot: workspaceAgentRuns.inputSnapshot,
    });

  if (!claimed) {
    const [existing] = await db
      .select({
        status: workspaceAgentRuns.status,
        resultSummary: workspaceAgentRuns.resultSummary,
      })
      .from(workspaceAgentRuns)
      .where(and(
        eq(workspaceAgentRuns.id, input.runId),
        eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      ))
      .limit(1);
    return {
      processed: false,
      status: existing?.status ?? "not_found",
      result: existing?.resultSummary ?? null,
    };
  }

  try {
    const selection = readSelection(claimed.inputSnapshot);
    if (!selection) {
      throw new ModelGatewayError("model_selection_missing", "This run does not contain a valid model selection.");
    }

    const storedMessages = await db
      .select({
        role: workspaceAgentMessages.role,
        content: workspaceAgentMessages.content,
      })
      .from(workspaceAgentMessages)
      .where(and(
        eq(workspaceAgentMessages.workspaceId, input.workspaceId),
        eq(workspaceAgentMessages.conversationId, claimed.conversationId),
      ))
      .orderBy(asc(workspaceAgentMessages.id))
      .limit(80);

    const messages: ChatMessage[] = [
      {
        role: "system",
        content: [
          "You are OX, an AI operator for research and social content workflows.",
          "Be precise, distinguish evidence from assumptions, and ask for missing context when needed.",
          "Never claim that you searched, inspected sources, created a draft, or performed an external action unless a connected OX tool actually did so.",
          "External actions such as publishing always require explicit approval through OX.",
        ].join(" "),
      },
      ...storedMessages.flatMap((message): ChatMessage[] => {
        if (message.role !== "user" && message.role !== "assistant") return [];
        return [{ role: message.role, content: message.content }];
      }),
    ];

    const generated = await generateChatCompletion({ selection, messages });
    const assistantMessage = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(workspaceAgentMessages)
        .values({
          workspaceId: input.workspaceId,
          conversationId: claimed.conversationId,
          role: "assistant",
          content: generated.text,
          metadata: {
            gateway: selection.gatewayId,
            provider: selection.providerId,
            model: selection.modelId,
            requestId: generated.requestId,
            ...(generated.usage ? { usage: generated.usage } : {}),
          },
        })
        .returning({
          id: workspaceAgentMessages.id,
          role: workspaceAgentMessages.role,
          content: workspaceAgentMessages.content,
          createdAt: workspaceAgentMessages.createdAt,
          metadata: workspaceAgentMessages.metadata,
        });

      if (!created) throw new Error("The assistant message was not persisted.");

      await tx
        .update(workspaceAgentRuns)
        .set({
          status: "succeeded",
          resultSummary: generated.text.slice(0, 1000),
          finishedAt: new Date(),
          updatedAt: new Date(),
          leaseOwner: null,
          leaseExpiresAt: null,
        })
        .where(and(
          eq(workspaceAgentRuns.id, input.runId),
          eq(workspaceAgentRuns.workspaceId, input.workspaceId),
          eq(workspaceAgentRuns.status, "running"),
        ));

      await tx.insert(workspaceAgentRunEvents).values({
        workspaceId: input.workspaceId,
        runId: input.runId,
        sequence: 2,
        eventType: "run.succeeded",
        payload: {
          messageId: created.id,
          gateway: selection.gatewayId,
          provider: selection.providerId,
          model: selection.modelId,
          ...(generated.requestId ? { requestId: generated.requestId } : {}),
        },
      });

      await tx
        .update(workspaceAgentOutbox)
        .set({
          completedAt: new Date(),
          claimedAt: new Date(),
          claimToken: "inline-model-gateway",
        })
        .where(and(
          eq(workspaceAgentOutbox.runId, input.runId),
          eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
          isNull(workspaceAgentOutbox.completedAt),
        ));

      return created;
    });

    return {
      processed: true,
      status: "succeeded" as const,
      result: generated.text,
      assistantMessage,
    };
  } catch (error) {
    const code = failureCode(error);
    const message = failureMessage(error);

    await db.transaction(async (tx) => {
      await tx
        .update(workspaceAgentRuns)
        .set({
          status: "failed",
          errorCode: code,
          resultSummary: message,
          finishedAt: new Date(),
          updatedAt: new Date(),
          leaseOwner: null,
          leaseExpiresAt: null,
        })
        .where(and(
          eq(workspaceAgentRuns.id, input.runId),
          eq(workspaceAgentRuns.workspaceId, input.workspaceId),
          eq(workspaceAgentRuns.status, "running"),
        ));

      await tx.insert(workspaceAgentRunEvents).values({
        workspaceId: input.workspaceId,
        runId: input.runId,
        sequence: 2,
        eventType: "run.failed",
        payload: { errorCode: code },
      });

      await tx
        .update(workspaceAgentOutbox)
        .set({
          completedAt: new Date(),
          claimedAt: new Date(),
          claimToken: "inline-model-gateway",
          lastError: code,
        })
        .where(and(
          eq(workspaceAgentOutbox.runId, input.runId),
          eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
          isNull(workspaceAgentOutbox.completedAt),
        ));
    });

    return { processed: true, status: "failed" as const, result: message };
  }
}

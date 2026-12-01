import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  workspaceAgentMessages,
  workspaceAgentOutbox,
  workspaceAgentRunEvents,
  workspaceAgentRuns,
} from "@/lib/db/schema";

type DemoContext = {
  message: string;
  sourceCount?: number;
  draftCount?: number;
};

function createDemoResponse({ message, sourceCount = 0, draftCount = 0 }: DemoContext) {
  const normalized = message.trim();
  const lower = normalized.toLowerCase();

  if (/^(hi|hello|hey|good morning|good afternoon|good evening)\b/.test(lower)) {
    return "Hello. I'm OX running in local demo mode. I can help structure a research question, outline a content brief, or turn an idea into a draft. No external model or API key is being used.";
  }

  if (/(research|investigate|analyse|analyze|trend|audience|competitor)/.test(lower)) {
    return [
      "## Research plan",
      "",
      "**1. Define the question**",
      "Turn the request into one answerable question. Specify the audience, market, geography, and time period.",
      "",
      "**2. Gather evidence**",
      `There are currently ${sourceCount} saved source(s) in this workspace. In demo mode I cannot fetch or verify their contents, so treat evidence collection as a pending step.`,
      "",
      "**3. Synthesize findings**",
      "Separate observed facts from interpretation. Record the source and publication date for every material claim.",
      "",
      "**4. Decide what to publish**",
      "Extract three useful audience insights, identify the strongest supporting evidence, and send proposed claims through human review.",
      "",
      "**Suggested next input:** Tell me the target audience, market, and the decision this research should support.",
    ].join("\n");
  }

  if (/(draft|write|post|linkedin|instagram|facebook|social|caption|thread)/.test(lower)) {
    return [
      "## Content brief",
      "",
      "**Working angle:** Lead with one specific audience problem, then explain the practical implication.",
      "",
      "**Suggested structure**",
      "1. Hook: state the problem in one clear sentence.",
      "2. Context: explain why it matters to the intended audience.",
      "3. Value: provide one actionable insight or example.",
      "4. Close: ask a focused question or propose a next step.",
      "",
      `**Workspace status:** ${draftCount} saved draft(s). No draft has been created by this demo response.`,
      "",
      "This is a planning response, not a generated, fact-checked or publish-ready post. Tell me the platform, audience, and key point to develop a full draft.",
    ].join("\n");
  }

  if (/(help|what can you do|capabilities)/.test(lower)) {
    return [
      "## OX demo capabilities",
      "",
      "- Structure research questions and evidence plans.",
      "- Outline social content and platform-aware briefs.",
      "- Help turn broad requests into clear next steps.",
      "- Keep conversation history and run status in your workspace.",
      "",
      "This demo uses deterministic local response rules. It does not call an LLM, browse the web, inspect saved source contents, or publish content.",
    ].join("\n");
  }

  return [
    "I’ve received your request and saved it to this workspace conversation.",
    "",
    "I'm currently running the deterministic OX demo provider. I don't have an external language model connected, so I won't pretend to have researched or verified information that I haven't accessed.",
    "",
    "**To move this forward:** specify the outcome you want, the intended audience, and any constraints or source material I should use.",
  ].join("\n");
}

/**
 * Claims one queued run and completes it using the deterministic demo provider.
 * The claim is a conditional UPDATE, so concurrent retries cannot execute a run twice.
 */
export async function processDemoRun(input: {
  runId: number;
  workspaceId: number;
  sourceCount?: number;
  draftCount?: number;
}) {
  const db = getDb();

  const [claimed] = await db
    .update(workspaceAgentRuns)
    .set({
      status: "running",
      attemptCount: sql`${workspaceAgentRuns.attemptCount} + 1`,
      startedAt: new Date(),
      updatedAt: new Date(),
      leaseOwner: "inline-demo-provider",
      leaseExpiresAt: new Date(Date.now() + 60_000),
    })
    .where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.status, "queued"),
      isNull(workspaceAgentRuns.cancelRequestedAt),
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
    return { processed: false, status: existing?.status ?? "not_found", result: existing?.resultSummary ?? null };
  }

  const message = typeof claimed.inputSnapshot.message === "string"
    ? claimed.inputSnapshot.message
    : "";
  const response = createDemoResponse({
    message,
    ...(input.sourceCount !== undefined ? { sourceCount: input.sourceCount } : {}),
    ...(input.draftCount !== undefined ? { draftCount: input.draftCount } : {}),
  });

  try {
    return await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
    const [currentRun] = await tx.select({
      status: workspaceAgentRuns.status,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
    )).limit(1);

    if (currentRun?.cancelRequestedAt || currentRun?.status === "cancelled") {
      await tx.update(workspaceAgentRuns).set({
        status: "cancelled",
        finishedAt: new Date(),
        updatedAt: new Date(),
        leaseOwner: null,
        leaseExpiresAt: null,
      }).where(and(
        eq(workspaceAgentRuns.id, input.runId),
        eq(workspaceAgentRuns.workspaceId, input.workspaceId),
        eq(workspaceAgentRuns.status, "running"),
      ));
      const [lastEvent] = await tx.select({
        sequence: workspaceAgentRunEvents.sequence,
      }).from(workspaceAgentRunEvents).where(and(
        eq(workspaceAgentRunEvents.runId, input.runId),
        eq(workspaceAgentRunEvents.workspaceId, input.workspaceId),
      )).orderBy(desc(workspaceAgentRunEvents.sequence)).limit(1);
      await tx.insert(workspaceAgentRunEvents).values({
        workspaceId: input.workspaceId,
        runId: input.runId,
        sequence: (lastEvent?.sequence ?? 0) + 1,
        eventType: "run.cancelled",
        payload: {},
      }).onConflictDoNothing();
      await tx.update(workspaceAgentOutbox).set({
        completedAt: new Date(),
        claimedAt: new Date(),
        claimToken: "agent-workflow",
      }).where(and(
        eq(workspaceAgentOutbox.runId, input.runId),
        eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
        isNull(workspaceAgentOutbox.completedAt),
      ));
      return { processed: true, status: "cancelled" as const, result: null };
    }

    const [assistantMessage] = await tx
      .insert(workspaceAgentMessages)
      .values({
        workspaceId: input.workspaceId,
        conversationId: claimed.conversationId,
        role: "assistant",
        content: response,
        metadata: { provider: "demo", model: "ox-deterministic-demo-v1" },
      })
      .returning({
        id: workspaceAgentMessages.id,
        role: workspaceAgentMessages.role,
        content: workspaceAgentMessages.content,
        createdAt: workspaceAgentMessages.createdAt,
      });

    if (!assistantMessage) throw new Error("Demo provider did not persist an assistant message.");

    const [finished] = await tx.update(workspaceAgentRuns).set({
      status: "succeeded",
      resultSummary: response.slice(0, 1000),
      finishedAt: new Date(),
      updatedAt: new Date(),
      leaseOwner: null,
      leaseExpiresAt: null,
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.status, "running"),
      isNull(workspaceAgentRuns.cancelRequestedAt),
    )).returning({ id: workspaceAgentRuns.id });
    if (!finished) throw new Error("The agent run changed state before completion.");

    await tx.insert(workspaceAgentRunEvents).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      sequence: 2,
      eventType: "run.succeeded",
      payload: { messageId: assistantMessage.id, provider: "demo" },
    });

    await tx
      .update(workspaceAgentOutbox)
      .set({ completedAt: new Date(), claimedAt: new Date(), claimToken: "agent-workflow" })
      .where(and(
        eq(workspaceAgentOutbox.runId, input.runId),
        eq(workspaceAgentOutbox.workspaceId, input.workspaceId),
        isNull(workspaceAgentOutbox.completedAt),
      ));

      return { processed: true, status: "succeeded" as const, result: response, assistantMessage };
    });
  } catch (error) {
    // Release the claim if persistence fails so a later worker can safely retry.
    await db
      .update(workspaceAgentRuns)
      .set({
        status: "queued",
        leaseOwner: null,
        leaseExpiresAt: null,
        startedAt: null,
        updatedAt: new Date(),
      })
      .where(and(
        eq(workspaceAgentRuns.id, input.runId),
        eq(workspaceAgentRuns.workspaceId, input.workspaceId),
        eq(workspaceAgentRuns.status, "running"),
      ));
    throw error;
  }
}

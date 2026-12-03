import { and, desc, eq, isNull, lte, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { AGENT_RUN_LEASE_DURATION_MS } from "@/lib/agent/agent-run-lease-policy";
import { startAgentTraceSpan, finishAgentTraceSpan } from "@/lib/agent/agent-tracing";
import { recordAgentRunLifecycleEvent } from "@/lib/agent/trusted-internal-events";
import {
  activityEvents,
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
  userId: string;
  sourceCount?: number;
  draftCount?: number;
}) {
  const db = getDb();

  const leaseToken = crypto.randomUUID();
  const [claimed] = await db
    .update(workspaceAgentRuns)
    .set({
      status: "running",
      attemptCount: sql`${workspaceAgentRuns.attemptCount} + 1`,
      startedAt: sql`coalesce(${workspaceAgentRuns.startedAt}, now())`,
      updatedAt: new Date(),
      leaseOwner: "inline-demo-provider",
      leaseToken,
      leaseExpiresAt: new Date(Date.now() + AGENT_RUN_LEASE_DURATION_MS),
    })
    .where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      lt(workspaceAgentRuns.attemptCount, workspaceAgentRuns.maxAttempts),
      isNull(workspaceAgentRuns.cancelRequestedAt),
      or(
        eq(workspaceAgentRuns.status, "queued"),
        and(eq(workspaceAgentRuns.status, "running"), or(
          isNull(workspaceAgentRuns.leaseExpiresAt),
          lte(workspaceAgentRuns.leaseExpiresAt, new Date()),
        )),
      ),
    ))
    .returning({
      id: workspaceAgentRuns.id,
      conversationId: workspaceAgentRuns.conversationId,
      inputSnapshot: workspaceAgentRuns.inputSnapshot,
      traceId: workspaceAgentRuns.traceId,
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

  let rootSpan: { spanId: string; startedAtMs: number } | null = null;
  try {
    rootSpan = await startAgentTraceSpan({
      traceId: claimed.traceId, workspaceId: input.workspaceId, runId: input.runId,
      name: "agent.run", kind: "run", attributes: { provider_mode: "demo" },
    });
  } catch { /* tracing is best-effort */ }
  const finishRoot = async (status: "succeeded" | "failed" | "cancelled") => {
    if (!rootSpan) return;
    try { await finishAgentTraceSpan({ ...rootSpan, status }); } catch { /* best-effort */ }
  };

  const message = typeof claimed.inputSnapshot.message === "string"
    ? claimed.inputSnapshot.message
    : "";
  let demoSpan: { spanId: string; startedAtMs: number } | null = null;
  try {
    demoSpan = await startAgentTraceSpan({
      traceId: claimed.traceId, workspaceId: input.workspaceId, runId: input.runId,
      parentSpanId: rootSpan?.spanId ?? null, name: "model.demo_response", kind: "model",
      attributes: { provider: "ox-demo" },
    });
  } catch { /* tracing is best-effort */ }
  const response = createDemoResponse({
    message,
    ...(input.sourceCount !== undefined ? { sourceCount: input.sourceCount } : {}),
    ...(input.draftCount !== undefined ? { draftCount: input.draftCount } : {}),
  });
  if (demoSpan) {
    try { await finishAgentTraceSpan({ ...demoSpan, status: "succeeded" }); } catch { /* best-effort */ }
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.runId}::bigint)`);
    const [currentRun] = await tx.select({
      status: workspaceAgentRuns.status,
      cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      leaseToken: workspaceAgentRuns.leaseToken,
      leaseExpiresAt: workspaceAgentRuns.leaseExpiresAt,
    }).from(workspaceAgentRuns).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
    )).for("update").limit(1);

    if (currentRun?.leaseToken !== leaseToken || !currentRun.leaseExpiresAt || currentRun.leaseExpiresAt <= new Date()) return { processed: false, status: "running" as const, result: null };
    if (currentRun?.cancelRequestedAt || currentRun?.status === "cancelled") {
      await tx.update(workspaceAgentRuns).set({
        status: "cancelled",
        finishedAt: new Date(),
        updatedAt: new Date(),
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
      }).where(and(
        eq(workspaceAgentRuns.id, input.runId),
        eq(workspaceAgentRuns.workspaceId, input.workspaceId),
        eq(workspaceAgentRuns.status, "running"),
        eq(workspaceAgentRuns.leaseToken, leaseToken),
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
      await tx.insert(activityEvents).values({
        workspaceId: input.workspaceId,
        actorUserId: input.userId,
        eventType: "agent.run.cancelled",
        entityType: "agent_run",
        entityId: String(input.runId),
        summary: "Agent run cancelled",
        metadata: {},
      });
      await recordAgentRunLifecycleEvent(tx, {
        workspaceId: input.workspaceId,
        runId: input.runId,
        eventType: "agent.run.cancelled",
      });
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
      leaseToken: null,
      leaseExpiresAt: null,
    }).where(and(
      eq(workspaceAgentRuns.id, input.runId),
      eq(workspaceAgentRuns.workspaceId, input.workspaceId),
      eq(workspaceAgentRuns.status, "running"),
      eq(workspaceAgentRuns.leaseToken, leaseToken),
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
    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      eventType: "agent.run.succeeded",
      entityType: "agent_run",
      entityId: String(input.runId),
      summary: "Agent run completed",
      metadata: { provider: "demo" },
    });
    await recordAgentRunLifecycleEvent(tx, {
      workspaceId: input.workspaceId,
      runId: input.runId,
      eventType: "agent.run.succeeded",
      payload: { provider: "demo" },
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
  }).catch(async (error) => {
    await finishRoot("failed");
    throw error;
  });
  await finishRoot(result.status === "succeeded" ? "succeeded" : "cancelled");
  return result;
}

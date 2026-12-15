import { and, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { AutomationActionDefinition } from "./automation-actions";
import { hashAutomationStepInput } from "./automation-execution";
import { getDb } from "../db";
import {
  activityEvents,
  contentDrafts,
  contentRevisions,
  researchBriefItems,
  researchBriefs,
  researchItems,
  researchSources,
  workspaceAgentRuns,
  workspaceAutomationRuns,
  workspaceAutomationStepApprovals,
  workspaceAutomationStepEffects,
  workspaceAutomationSteps,
  workspaceMembers,
} from "../db/schema";
import { validateDraftContent } from "../content/platform-constraints";
import { recordTrustedInternalEvent } from "./trusted-internal-events";

export interface AutomationStepAdapterContext {
  workspaceId: number;
  actorUserId: string;
  actorRole: "owner" | "admin" | "editor" | "reviewer" | "member";
  automationRunId: number;
  automationId: string;
  automationVersion: number;
  definitionDigest: string;
  stepId: string;
  correlationId: string;
  causationId: string | null;
  actionId: string;
  actionVersion: number;
  inputHash: string;
  idempotencyKey: string;
  /** Current fenced claim; write adapters must verify it inside their transaction. */
  leaseToken: string;
  input: Record<string, unknown>;
  signal: AbortSignal;
}

export interface AutomationStepAdapter {
  actionId: string;
  actionVersion: number;
  execute(context: AutomationStepAdapterContext): Promise<Record<string, unknown>>;
}

function abortIfRequested(signal: AbortSignal) {
  if (signal.aborted) throw new Error("automation_step_cancelled");
}

export function escapeAutomationSearchLikePattern(value: string) {
  return value.split("").map((character) =>
    character.charCodeAt(0) === 92 || character === "%" || character === "_"
      ? String.fromCharCode(92) + character
      : character,
  ).join("");
}

export function parseAutomationSearchInput(input: Record<string, unknown>) {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const limit = input.limit === undefined ? 4 : input.limit;
  if (query.length < 2 || query.length > 200 || !Number.isInteger(limit)
    || Number(limit) < 1 || Number(limit) > 4
    || Object.keys(input).some((key) => !["query", "limit"].includes(key))) {
    throw new Error("automation_research_search_input_invalid");
  }
  return { query, limit: Number(limit) };
}

const searchSavedEvidenceAdapter: AutomationStepAdapter = {
  actionId: "research.search_saved_evidence",
  actionVersion: 1,
  async execute(context) {
    abortIfRequested(context.signal);
    const { query, limit } = parseAutomationSearchInput(context.input);
    const pattern = `%${escapeAutomationSearchLikePattern(query)}%`;
    const rows = await getDb().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '8000ms'`);
      const [membership] = await tx.select({
        role: workspaceMembers.role,
      }).from(workspaceMembers).where(and(
        eq(workspaceMembers.workspaceId, context.workspaceId),
        eq(workspaceMembers.userId, context.actorUserId),
      )).for("share").limit(1);
      if (!membership || membership.role !== context.actorRole) {
        throw new Error("automation_step_principal_membership_changed");
      }
      abortIfRequested(context.signal);
      return tx.select({
        id: researchItems.id,
        title: researchItems.title,
        url: researchItems.url,
        summary: researchItems.summary,
        description: researchItems.description,
        author: researchItems.author,
        publishedAt: researchItems.publishedAt,
        fetchedAt: researchItems.fetchedAt,
        sourceLabel: researchSources.label,
      }).from(researchItems).innerJoin(
        researchSources,
        and(
          eq(researchSources.id, researchItems.sourceId),
          eq(researchSources.workspaceId, context.workspaceId),
        ),
      ).where(and(
        eq(researchItems.workspaceId, context.workspaceId),
        or(
          ilike(researchItems.title, pattern),
          ilike(researchItems.summary, pattern),
          ilike(researchItems.description, pattern),
        ),
      )).orderBy(
        sql`${researchItems.publishedAt} DESC NULLS LAST`,
        desc(researchItems.fetchedAt),
      ).limit(limit);
    });

    abortIfRequested(context.signal);
    return {
      query,
      count: rows.length,
      items: rows.map((item) => ({
        id: item.id,
        title: item.title.slice(0, 500),
        url: item.url.slice(0, 2048),
        summary: item.summary.slice(0, 4000),
        description: item.description.slice(0, 4000),
        author: item.author?.slice(0, 300) ?? null,
        source: item.sourceLabel.slice(0, 300),
        publishedAt: item.publishedAt?.toISOString() ?? null,
        fetchedAt: item.fetchedAt.toISOString(),
      })),
    };
  },
};

export function parseAutomationCreateBriefInput(input: Record<string, unknown>) {
  const allowed = new Set(["title", "researchQuestion", "summary", "evidenceItemIds"]);
  if (Object.keys(input).some((key) => !allowed.has(key))) {
    throw new Error("automation_research_brief_input_invalid");
  }

  const title = typeof input.title === "string" ? input.title.trim() : "";
  const researchQuestion = typeof input.researchQuestion === "string" ? input.researchQuestion.trim() : "";
  const summary = input.summary === undefined
    ? ""
    : typeof input.summary === "string" ? input.summary.trim() : null;
  const evidenceItemIds = input.evidenceItemIds === undefined ? [] : input.evidenceItemIds;

  if (title.length < 2 || title.length > 160
    || researchQuestion.length < 5 || researchQuestion.length > 2_000
    || summary === null || summary.length > 12_000
    || !Array.isArray(evidenceItemIds) || evidenceItemIds.length > 10
    || evidenceItemIds.some((id) => typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)
    || new Set(evidenceItemIds).size !== evidenceItemIds.length) {
    throw new Error("automation_research_brief_input_invalid");
  }

  return { title, researchQuestion, summary, evidenceItemIds: evidenceItemIds as number[] };
}

export function parseAutomationCreateContentDraftInput(input: Record<string, unknown>) {
  if (Object.keys(input).some((key) => !["platform", "body"].includes(key))) throw new Error("automation_content_draft_input_invalid");
  const platform = typeof input.platform === "string" ? input.platform : "";
  const body = typeof input.body === "string" ? input.body.trim() : "";
  const validation = validateDraftContent(platform, body);
  if (!validation.ok || body.length > 20_000) throw new Error("automation_content_draft_input_invalid");
  return { platform, body, characterCount: validation.count };
}

const createResearchBriefAdapter: AutomationStepAdapter = {
  actionId: "research.create_brief",
  actionVersion: 1,
  async execute(context) {
    abortIfRequested(context.signal);
    const input = parseAutomationCreateBriefInput(context.input);
    const expectedInputHash = hashAutomationStepInput({
      workspaceId: context.workspaceId,
      automationRunId: context.automationRunId,
      automationId: context.automationId,
      automationVersion: context.automationVersion,
      definitionDigest: context.definitionDigest,
      stepId: context.stepId,
      actionId: context.actionId,
      actionVersion: context.actionVersion,
      actionClass: "workspace_write",
      input: context.input,
    });
    const expectedIdempotencyKey = `ox-automation-step:${context.workspaceId}:${context.automationRunId}:${context.stepId}:${context.inputHash}`;
    if (expectedInputHash !== context.inputHash || context.idempotencyKey !== expectedIdempotencyKey
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(context.leaseToken)) {
      throw new Error("automation_research_brief_binding_invalid");
    }

    return getDb().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '8000ms'`);

      const [run] = await tx.select({
        agentRunId: workspaceAutomationRuns.agentRunId,
        automationId: workspaceAutomationRuns.automationId,
        version: workspaceAutomationRuns.version,
        requestedBy: workspaceAutomationRuns.requestedBy,
      }).from(workspaceAutomationRuns).where(and(
        eq(workspaceAutomationRuns.workspaceId, context.workspaceId),
        eq(workspaceAutomationRuns.id, context.automationRunId),
      )).limit(1);
      if (!run || run.automationId !== context.automationId || run.version !== context.automationVersion) {
        throw new Error("automation_step_run_binding_invalid");
      }

      // Serialize the write against cancellation and checkpoint completion for this parent run.
      await tx.execute(sql`select pg_advisory_xact_lock(${run.agentRunId}::bigint)`);
      abortIfRequested(context.signal);

      const [agentRun] = await tx.select({
        status: workspaceAgentRuns.status,
        cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      }).from(workspaceAgentRuns).where(and(
        eq(workspaceAgentRuns.workspaceId, context.workspaceId),
        eq(workspaceAgentRuns.id, run.agentRunId),
      )).for("update").limit(1);
      if (!agentRun) throw new Error("automation_step_agent_run_missing");

      const [step] = await tx.select({
        automationId: workspaceAutomationSteps.automationId,
        automationVersion: workspaceAutomationSteps.automationVersion,
        definitionDigest: workspaceAutomationSteps.definitionDigest,
        correlationId: workspaceAutomationSteps.correlationId,
        causationId: workspaceAutomationSteps.causationId,
        stepId: workspaceAutomationSteps.stepId,
        actionId: workspaceAutomationSteps.actionId,
        actionVersion: workspaceAutomationSteps.actionVersion,
        actionClass: workspaceAutomationSteps.actionClass,
        inputHash: workspaceAutomationSteps.inputHash,
        inputSnapshot: workspaceAutomationSteps.inputSnapshot,
        approvalRequired: workspaceAutomationSteps.approvalRequired,
        status: workspaceAutomationSteps.status,
        claimToken: workspaceAutomationSteps.claimToken,
        leaseExpiresAt: workspaceAutomationSteps.leaseExpiresAt,
      }).from(workspaceAutomationSteps).where(and(
        eq(workspaceAutomationSteps.workspaceId, context.workspaceId),
        eq(workspaceAutomationSteps.automationRunId, context.automationRunId),
        eq(workspaceAutomationSteps.stepId, context.stepId),
      )).for("update").limit(1);

      const now = new Date();
      if (!step || step.status !== "running" || step.claimToken !== context.leaseToken
        || !step.leaseExpiresAt || step.leaseExpiresAt <= now
        || step.automationId !== context.automationId
        || step.automationVersion !== context.automationVersion
        || step.definitionDigest !== context.definitionDigest
        || step.correlationId !== context.correlationId
        || step.causationId !== context.causationId
        || step.actionId !== "research.create_brief" || step.actionVersion !== 1
        || step.actionClass !== "workspace_write" || !step.approvalRequired
        || step.inputHash !== context.inputHash
        || hashAutomationStepInput(step.inputSnapshot) !== hashAutomationStepInput(context.input)
        || run.requestedBy !== context.actorUserId) {
        throw new Error("automation_step_lease_or_binding_lost");
      }

      const [existingEffect] = await tx.select({
        actionId: workspaceAutomationStepEffects.actionId,
        actionVersion: workspaceAutomationStepEffects.actionVersion,
        inputHash: workspaceAutomationStepEffects.inputHash,
        idempotencyKey: workspaceAutomationStepEffects.idempotencyKey,
        claimToken: workspaceAutomationStepEffects.claimToken,
        leaseExpiresAt: workspaceAutomationStepEffects.leaseExpiresAt,
        output: workspaceAutomationStepEffects.output,
        createdAt: workspaceAutomationStepEffects.createdAt,
      }).from(workspaceAutomationStepEffects).where(and(
        eq(workspaceAutomationStepEffects.workspaceId, context.workspaceId),
        eq(workspaceAutomationStepEffects.automationRunId, context.automationRunId),
        eq(workspaceAutomationStepEffects.stepId, context.stepId),
      )).for("update").limit(1);

      if (existingEffect) {
        if (existingEffect.actionId !== context.actionId || existingEffect.actionVersion !== context.actionVersion
          || existingEffect.inputHash !== context.inputHash
          || existingEffect.idempotencyKey !== context.idempotencyKey
          || existingEffect.createdAt > existingEffect.leaseExpiresAt
          || !existingEffect.output || !Number.isSafeInteger(existingEffect.output.briefId)
          || Number(existingEffect.output.briefId) <= 0) {
          throw new Error("automation_step_effect_binding_conflict");
        }
        // The effect is already committed. Replaying its bounded result is safe even if
        // the original approval has since expired or the requester's membership changed.
        return structuredClone(existingEffect.output);
      }

      if (agentRun.status === "cancelled" || agentRun.cancelRequestedAt) {
        throw new Error("automation_step_run_cancelled");
      }
      if (!["queued", "running", "waiting_for_approval"].includes(agentRun.status)) {
        throw new Error("automation_step_run_inactive");
      }

      const [membership] = await tx.select({ role: workspaceMembers.role })
        .from(workspaceMembers).where(and(
          eq(workspaceMembers.workspaceId, context.workspaceId),
          eq(workspaceMembers.userId, context.actorUserId),
        )).for("share").limit(1);
      if (!membership || membership.role !== context.actorRole) {
        throw new Error("automation_step_principal_membership_changed");
      }
      if (!["owner", "admin", "editor"].includes(membership.role)) {
        throw new Error("automation_step_principal_not_authorized");
      }

      const [approval] = await tx.select({
        automationId: workspaceAutomationStepApprovals.automationId,
        automationVersion: workspaceAutomationStepApprovals.automationVersion,
        definitionDigest: workspaceAutomationStepApprovals.definitionDigest,
        actionId: workspaceAutomationStepApprovals.actionId,
        actionVersion: workspaceAutomationStepApprovals.actionVersion,
        inputHash: workspaceAutomationStepApprovals.inputHash,
        correlationId: workspaceAutomationStepApprovals.correlationId,
        causationId: workspaceAutomationStepApprovals.causationId,
        decision: workspaceAutomationStepApprovals.decision,
        actorUserId: workspaceAutomationStepApprovals.actorUserId,
        expiresAt: workspaceAutomationStepApprovals.expiresAt,
      }).from(workspaceAutomationStepApprovals).where(and(
        eq(workspaceAutomationStepApprovals.workspaceId, context.workspaceId),
        eq(workspaceAutomationStepApprovals.automationRunId, context.automationRunId),
        eq(workspaceAutomationStepApprovals.stepId, context.stepId),
      )).for("share").limit(1);
      if (!approval || approval.decision !== "approved" || approval.actorUserId === context.actorUserId
        || approval.automationId !== context.automationId
        || approval.automationVersion !== context.automationVersion
        || approval.definitionDigest !== context.definitionDigest
        || approval.actionId !== context.actionId || approval.actionVersion !== context.actionVersion
        || approval.inputHash !== context.inputHash
        || approval.correlationId !== context.correlationId || approval.causationId !== context.causationId
        || (approval.expiresAt && approval.expiresAt <= now)) {
        throw new Error("automation_step_approval_required");
      }

      abortIfRequested(context.signal);
      if (input.evidenceItemIds.length) {
        const evidence = await tx.select({ id: researchItems.id }).from(researchItems).innerJoin(
          researchSources,
          and(
            eq(researchSources.id, researchItems.sourceId),
            eq(researchSources.workspaceId, context.workspaceId),
          ),
        ).where(and(
          eq(researchItems.workspaceId, context.workspaceId),
          inArray(researchItems.id, input.evidenceItemIds),
        ));
        if (evidence.length !== input.evidenceItemIds.length) {
          throw new Error("automation_research_brief_evidence_not_found");
        }
      }

      abortIfRequested(context.signal);
      const [brief] = await tx.insert(researchBriefs).values({
        workspaceId: context.workspaceId,
        title: input.title,
        researchQuestion: input.researchQuestion,
        summary: input.summary,
        status: "draft",
        createdBy: context.actorUserId,
        updatedBy: context.actorUserId,
      }).returning({
        id: researchBriefs.id,
        title: researchBriefs.title,
        status: researchBriefs.status,
      });
      if (!brief) throw new Error("automation_research_brief_insert_failed");

      if (input.evidenceItemIds.length) {
        await tx.insert(researchBriefItems).values(input.evidenceItemIds.map((researchItemId) => ({
          workspaceId: context.workspaceId,
          briefId: brief.id,
          researchItemId,
          addedBy: context.actorUserId,
        })));
      }

      await tx.insert(activityEvents).values({
        workspaceId: context.workspaceId,
        actorUserId: context.actorUserId,
        eventType: "research.brief_created",
        entityType: "research_brief",
        entityId: String(brief.id),
        summary: "Research brief created by automation",
        metadata: {
          automationId: context.automationId,
          automationVersion: context.automationVersion,
          automationRunId: context.automationRunId,
          stepId: context.stepId,
          inputHash: context.inputHash,
          correlationId: context.correlationId,
          causationId: context.causationId,
          evidenceCount: input.evidenceItemIds.length,
        },
      });

      abortIfRequested(context.signal);
      const effectCreatedAt = new Date();
      if (!step.leaseExpiresAt || step.leaseExpiresAt <= effectCreatedAt) {
        throw new Error("automation_step_lease_lost");
      }
      const output = {
        briefId: brief.id,
        title: brief.title.slice(0, 160),
        status: brief.status,
        linkedEvidenceCount: input.evidenceItemIds.length,
      };
      await tx.insert(workspaceAutomationStepEffects).values({
        workspaceId: context.workspaceId,
        automationRunId: context.automationRunId,
        stepId: context.stepId,
        actionId: context.actionId,
        actionVersion: context.actionVersion,
        inputHash: context.inputHash,
        idempotencyKey: context.idempotencyKey,
        claimToken: context.leaseToken,
        leaseExpiresAt: step.leaseExpiresAt,
        output,
        createdAt: effectCreatedAt,
      });
      return output;
    });
  },
};

const createContentDraftAdapter: AutomationStepAdapter = {
  actionId: "content.create_draft",
  actionVersion: 1,
  async execute(context) {
    abortIfRequested(context.signal);
    const input = parseAutomationCreateContentDraftInput(context.input);
    const expectedInputHash = hashAutomationStepInput({
      workspaceId: context.workspaceId,
      automationRunId: context.automationRunId,
      automationId: context.automationId,
      automationVersion: context.automationVersion,
      definitionDigest: context.definitionDigest,
      stepId: context.stepId,
      actionId: context.actionId,
      actionVersion: context.actionVersion,
      actionClass: "workspace_write",
      input: context.input,
    });
    const expectedIdempotencyKey = `ox-automation-step:${context.workspaceId}:${context.automationRunId}:${context.stepId}:${context.inputHash}`;
    if (expectedInputHash !== context.inputHash || context.idempotencyKey !== expectedIdempotencyKey
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(context.leaseToken)) {
      throw new Error("automation_content_draft_binding_invalid");
    }

    return getDb().transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '8000ms'`);

      const [run] = await tx.select({
        agentRunId: workspaceAutomationRuns.agentRunId,
        automationId: workspaceAutomationRuns.automationId,
        version: workspaceAutomationRuns.version,
        requestedBy: workspaceAutomationRuns.requestedBy,
      }).from(workspaceAutomationRuns).where(and(
        eq(workspaceAutomationRuns.workspaceId, context.workspaceId),
        eq(workspaceAutomationRuns.id, context.automationRunId),
      )).limit(1);
      if (!run || run.automationId !== context.automationId || run.version !== context.automationVersion) {
        throw new Error("automation_step_run_binding_invalid");
      }

      // Serialize the write against cancellation and checkpoint completion for this parent run.
      await tx.execute(sql`select pg_advisory_xact_lock(${run.agentRunId}::bigint)`);
      abortIfRequested(context.signal);

      const [agentRun] = await tx.select({
        status: workspaceAgentRuns.status,
        cancelRequestedAt: workspaceAgentRuns.cancelRequestedAt,
      }).from(workspaceAgentRuns).where(and(
        eq(workspaceAgentRuns.workspaceId, context.workspaceId),
        eq(workspaceAgentRuns.id, run.agentRunId),
      )).for("update").limit(1);
      if (!agentRun) throw new Error("automation_step_agent_run_missing");

      const [step] = await tx.select({
        automationId: workspaceAutomationSteps.automationId,
        automationVersion: workspaceAutomationSteps.automationVersion,
        definitionDigest: workspaceAutomationSteps.definitionDigest,
        correlationId: workspaceAutomationSteps.correlationId,
        causationId: workspaceAutomationSteps.causationId,
        stepId: workspaceAutomationSteps.stepId,
        actionId: workspaceAutomationSteps.actionId,
        actionVersion: workspaceAutomationSteps.actionVersion,
        actionClass: workspaceAutomationSteps.actionClass,
        inputHash: workspaceAutomationSteps.inputHash,
        inputSnapshot: workspaceAutomationSteps.inputSnapshot,
        approvalRequired: workspaceAutomationSteps.approvalRequired,
        status: workspaceAutomationSteps.status,
        claimToken: workspaceAutomationSteps.claimToken,
        leaseExpiresAt: workspaceAutomationSteps.leaseExpiresAt,
      }).from(workspaceAutomationSteps).where(and(
        eq(workspaceAutomationSteps.workspaceId, context.workspaceId),
        eq(workspaceAutomationSteps.automationRunId, context.automationRunId),
        eq(workspaceAutomationSteps.stepId, context.stepId),
      )).for("update").limit(1);

      const now = new Date();
      if (!step || step.status !== "running" || step.claimToken !== context.leaseToken
        || !step.leaseExpiresAt || step.leaseExpiresAt <= now
        || step.automationId !== context.automationId
        || step.automationVersion !== context.automationVersion
        || step.definitionDigest !== context.definitionDigest
        || step.correlationId !== context.correlationId
        || step.causationId !== context.causationId
        || step.actionId !== "content.create_draft" || step.actionVersion !== 1
        || step.actionClass !== "workspace_write" || !step.approvalRequired
        || step.inputHash !== context.inputHash
        || hashAutomationStepInput(step.inputSnapshot) !== hashAutomationStepInput(context.input)
        || run.requestedBy !== context.actorUserId) {
        throw new Error("automation_step_lease_or_binding_lost");
      }

      const [existingEffect] = await tx.select({
        actionId: workspaceAutomationStepEffects.actionId,
        actionVersion: workspaceAutomationStepEffects.actionVersion,
        inputHash: workspaceAutomationStepEffects.inputHash,
        idempotencyKey: workspaceAutomationStepEffects.idempotencyKey,
        claimToken: workspaceAutomationStepEffects.claimToken,
        leaseExpiresAt: workspaceAutomationStepEffects.leaseExpiresAt,
        output: workspaceAutomationStepEffects.output,
        createdAt: workspaceAutomationStepEffects.createdAt,
      }).from(workspaceAutomationStepEffects).where(and(
        eq(workspaceAutomationStepEffects.workspaceId, context.workspaceId),
        eq(workspaceAutomationStepEffects.automationRunId, context.automationRunId),
        eq(workspaceAutomationStepEffects.stepId, context.stepId),
      )).for("update").limit(1);

      if (existingEffect) {
        if (existingEffect.actionId !== context.actionId || existingEffect.actionVersion !== context.actionVersion
          || existingEffect.inputHash !== context.inputHash
          || existingEffect.idempotencyKey !== context.idempotencyKey
          || existingEffect.createdAt > existingEffect.leaseExpiresAt
          || !existingEffect.output || !Number.isSafeInteger(existingEffect.output.draftId)
          || Number(existingEffect.output.draftId) <= 0) {
          throw new Error("automation_step_effect_binding_conflict");
        }
        // The effect is already committed. Replaying its bounded result is safe even if
        // the original approval has since expired or the requester's membership changed.
        return structuredClone(existingEffect.output);
      }

      if (agentRun.status === "cancelled" || agentRun.cancelRequestedAt) {
        throw new Error("automation_step_run_cancelled");
      }
      if (!["queued", "running", "waiting_for_approval"].includes(agentRun.status)) {
        throw new Error("automation_step_run_inactive");
      }

      const [membership] = await tx.select({ role: workspaceMembers.role })
        .from(workspaceMembers).where(and(
          eq(workspaceMembers.workspaceId, context.workspaceId),
          eq(workspaceMembers.userId, context.actorUserId),
        )).for("share").limit(1);
      if (!membership || membership.role !== context.actorRole) {
        throw new Error("automation_step_principal_membership_changed");
      }
      if (!["owner", "admin", "editor"].includes(membership.role)) {
        throw new Error("automation_step_principal_not_authorized");
      }

      const [approval] = await tx.select({
        automationId: workspaceAutomationStepApprovals.automationId,
        automationVersion: workspaceAutomationStepApprovals.automationVersion,
        definitionDigest: workspaceAutomationStepApprovals.definitionDigest,
        actionId: workspaceAutomationStepApprovals.actionId,
        actionVersion: workspaceAutomationStepApprovals.actionVersion,
        inputHash: workspaceAutomationStepApprovals.inputHash,
        correlationId: workspaceAutomationStepApprovals.correlationId,
        causationId: workspaceAutomationStepApprovals.causationId,
        decision: workspaceAutomationStepApprovals.decision,
        actorUserId: workspaceAutomationStepApprovals.actorUserId,
        expiresAt: workspaceAutomationStepApprovals.expiresAt,
      }).from(workspaceAutomationStepApprovals).where(and(
        eq(workspaceAutomationStepApprovals.workspaceId, context.workspaceId),
        eq(workspaceAutomationStepApprovals.automationRunId, context.automationRunId),
        eq(workspaceAutomationStepApprovals.stepId, context.stepId),
      )).for("share").limit(1);
      if (!approval || approval.decision !== "approved" || approval.actorUserId === context.actorUserId
        || approval.automationId !== context.automationId
        || approval.automationVersion !== context.automationVersion
        || approval.definitionDigest !== context.definitionDigest
        || approval.actionId !== context.actionId || approval.actionVersion !== context.actionVersion
        || approval.inputHash !== context.inputHash
        || approval.correlationId !== context.correlationId || approval.causationId !== context.causationId
        || (approval.expiresAt && approval.expiresAt <= now)) {
        throw new Error("automation_step_approval_required");
      }

      abortIfRequested(context.signal);

      abortIfRequested(context.signal);
      const [draft] = await tx.insert(contentDrafts).values({
        workspaceId: context.workspaceId, platform: input.platform, body: input.body,
        status: "needs_review", createdBy: context.actorUserId,
      }).returning({
        id: contentDrafts.id, platform: contentDrafts.platform, body: contentDrafts.body,
        status: contentDrafts.status, revision: contentDrafts.revision,
      });
      if (!draft) throw new Error("automation_content_draft_insert_failed");
      await tx.insert(contentRevisions).values({
        workspaceId: context.workspaceId, draftId: draft.id, revision: draft.revision,
        platform: draft.platform, body: draft.body,
        changeSummary: "Initial draft created by automation", createdBy: context.actorUserId,
      });
      await recordTrustedInternalEvent(tx, {
        workspaceId: context.workspaceId, producer: "content.lifecycle", eventType: "content.created",
        sourceId: String(draft.id), deduplicationKey: `content.created:${draft.id}:${draft.revision}`,
        correlationId: context.correlationId, causationId: context.causationId ?? undefined,
        payload: { draftId: draft.id, platform: draft.platform, revision: draft.revision, status: draft.status },
      });

      if (input.evidenceItemIds.length) {
        await tx.insert(researchDraftItems).values(input.evidenceItemIds.map((researchItemId) => ({
          workspaceId: context.workspaceId,
          draftId: draft.id,
          researchItemId,
          addedBy: context.actorUserId,
        })));
      }

      await tx.insert(activityEvents).values({
        workspaceId: context.workspaceId, actorUserId: context.actorUserId,
        eventType: "content.created", entityType: "content_draft", entityId: String(draft.id),
        summary: "Content draft created by automation",
        metadata: {
          automationId: context.automationId, automationVersion: context.automationVersion,
          automationRunId: context.automationRunId, stepId: context.stepId,
          inputHash: context.inputHash, correlationId: context.correlationId,
          causationId: context.causationId, platform: draft.platform, revision: draft.revision,
        },
      });;

      abortIfRequested(context.signal);
      const effectCreatedAt = new Date();
      if (!step.leaseExpiresAt || step.leaseExpiresAt <= effectCreatedAt) {
        throw new Error("automation_step_lease_lost");
      }
      const output = {
        draftId: draft.id, platform: draft.platform, status: draft.status,
        revision: draft.revision, characterCount: input.characterCount,
      };
      await tx.insert(workspaceAutomationStepEffects).values({
        workspaceId: context.workspaceId,
        automationRunId: context.automationRunId,
        stepId: context.stepId,
        actionId: context.actionId,
        actionVersion: context.actionVersion,
        inputHash: context.inputHash,
        idempotencyKey: context.idempotencyKey,
        claimToken: context.leaseToken,
        leaseExpiresAt: step.leaseExpiresAt,
        output,
        createdAt: effectCreatedAt,
      });
      return output;
    });
  },
};

/** Only deterministic, workspace-scoped and bounded adapters belong here. */
const ADAPTERS: readonly AutomationStepAdapter[] = [searchSavedEvidenceAdapter, createResearchBriefAdapter, createContentDraftAdapter];

export function getAutomationStepAdapter(
  action: AutomationActionDefinition,
): AutomationStepAdapter | null {
  return ADAPTERS.find((adapter) =>
    adapter.actionId === action.id && adapter.actionVersion === action.version,
  ) ?? null;
}

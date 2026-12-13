import { and, desc, eq, ilike, or, sql } from "drizzle-orm";
import type { AutomationActionDefinition } from "./automation-actions";
import { getDb } from "../db";
import { researchItems, researchSources, workspaceMembers } from "../db/schema";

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

/** Only deterministic, workspace-scoped and bounded adapters belong here. */
const ADAPTERS: readonly AutomationStepAdapter[] = [searchSavedEvidenceAdapter];

export function getAutomationStepAdapter(
  action: AutomationActionDefinition,
): AutomationStepAdapter | null {
  return ADAPTERS.find((adapter) =>
    adapter.actionId === action.id && adapter.actionVersion === action.version,
  ) ?? null;
}

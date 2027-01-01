import { and, desc, eq, lt, or } from "drizzle-orm";
import { getDb } from "../db";
import { workspaceAgentConversations } from "../db/schema";

export type ConversationHistoryCursor = { updatedAt: Date; id: number };
export type AgentConversationHistoryPage = {
  conversations: Array<{
    id: number;
    title: string;
    status: "active" | "archived";
    lastMessageAt: Date | null;
    updatedAt: Date;
  }>;
  nextCursor: string | null;
  hasMore: boolean;
};

export function encodeConversationHistoryCursor(cursor: ConversationHistoryCursor): string {
  return Buffer.from(JSON.stringify({
    updatedAt: cursor.updatedAt.toISOString(),
    id: cursor.id,
  })).toString("base64url");
}

export function decodeConversationHistoryCursor(value: string): ConversationHistoryCursor | null {
  if (value.length > 512 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!decoded || typeof decoded !== "object") return null;
    const candidate = decoded as { updatedAt?: unknown; id?: unknown };
    if (typeof candidate.updatedAt !== "string" || typeof candidate.id !== "number"
      || !Number.isSafeInteger(candidate.id) || candidate.id < 1) return null;
    const updatedAt = new Date(candidate.updatedAt);
    if (!Number.isFinite(updatedAt.getTime()) || updatedAt.toISOString() !== candidate.updatedAt) return null;
    return { updatedAt, id: candidate.id };
  } catch {
    return null;
  }
}

export async function listAgentConversationHistory(input: {
  workspaceId: number;
  limit: number;
  cursor?: ConversationHistoryCursor | null;
}, database: ReturnType<typeof getDb> = getDb()): Promise<AgentConversationHistoryPage> {
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId < 1) {
    throw new Error("conversation_history_workspace_invalid");
  }
  if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 50) {
    throw new Error("conversation_history_limit_invalid");
  }

  const cursorCondition = input.cursor
    ? or(
        lt(workspaceAgentConversations.updatedAt, input.cursor.updatedAt),
        and(
          eq(workspaceAgentConversations.updatedAt, input.cursor.updatedAt),
          lt(workspaceAgentConversations.id, input.cursor.id),
        ),
      )
    : undefined;
  const rows = await database.select({
    id: workspaceAgentConversations.id,
    title: workspaceAgentConversations.title,
    status: workspaceAgentConversations.status,
    lastMessageAt: workspaceAgentConversations.lastMessageAt,
    updatedAt: workspaceAgentConversations.updatedAt,
  }).from(workspaceAgentConversations).where(and(
    eq(workspaceAgentConversations.workspaceId, input.workspaceId),
    cursorCondition,
  )).orderBy(
    desc(workspaceAgentConversations.updatedAt),
    desc(workspaceAgentConversations.id),
  ).limit(input.limit + 1);

  const hasMore = rows.length > input.limit;
  const conversations = hasMore ? rows.slice(0, input.limit) : rows;
  const last = conversations.at(-1);
  return {
    conversations,
    hasMore,
    nextCursor: hasMore && last
      ? encodeConversationHistoryCursor({ updatedAt: last.updatedAt, id: last.id })
      : null,
  };
}

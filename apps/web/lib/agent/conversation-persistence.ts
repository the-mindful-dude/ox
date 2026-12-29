import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db";
import { workspaceAgentConversations } from "../db/schema";

type ConversationRow = { id: number; title: string; status: "active" | "archived"; createdAt: Date };
export type CreateAgentConversationResult =
  | { kind: "created" | "duplicate"; conversation: ConversationRow }
  | { kind: "payload_mismatch" };

/** Creates a conversation once per workspace/idempotency key. */
export async function createAgentConversation(
  input: { workspaceId: number; userId: string; title: string; idempotencyKey: string | null },
  database: ReturnType<typeof getDb> = getDb(),
): Promise<CreateAgentConversationResult> {
  return database.transaction(async (tx) => {
    if (input.idempotencyKey) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(
        hashtextextended(${input.workspaceId}::text || ':' || ${input.userId} || ':' || ${input.idempotencyKey}, 0)
      )`);
      const [existing] = await tx.select({
        id: workspaceAgentConversations.id, title: workspaceAgentConversations.title,
        status: workspaceAgentConversations.status, createdAt: workspaceAgentConversations.createdAt,
      }).from(workspaceAgentConversations).where(and(
        eq(workspaceAgentConversations.workspaceId, input.workspaceId),
        eq(workspaceAgentConversations.createdBy, input.userId),
        eq(workspaceAgentConversations.creationIdempotencyKey, input.idempotencyKey),
      )).limit(1);
      if (existing) return existing.title === input.title
        ? { kind: "duplicate" as const, conversation: existing }
        : { kind: "payload_mismatch" as const };
    }
    const [conversation] = await tx.insert(workspaceAgentConversations).values({
      workspaceId: input.workspaceId, createdBy: input.userId, title: input.title,
      creationIdempotencyKey: input.idempotencyKey,
    }).returning({
      id: workspaceAgentConversations.id, title: workspaceAgentConversations.title,
      status: workspaceAgentConversations.status, createdAt: workspaceAgentConversations.createdAt,
    });
    if (!conversation) throw new Error("agent_conversation_creation_returned_no_row");
    return { kind: "created" as const, conversation };
  });
}

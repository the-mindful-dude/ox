import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
vi.mock("server-only", () => ({}));
import { createAgentConversation } from "./conversation-persistence";
import { decodeConversationHistoryCursor, listAgentConversationHistory } from "./conversation-history";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const fixtures: Array<{ userId: string; workspaceId: number }> = [];
async function createFixture(label: string) {
  const userId = `conversation_idempotency_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [userId, label, `${userId}@example.test`]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [label, `conversation-idempotency-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [workspaceId, userId]);
  fixtures.push({ userId, workspaceId });
  return { userId, workspaceId };
}
integration("agent conversation creation PostgreSQL integration", () => {
  const database = () => drizzle(pool, { schema });
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 6 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
    }
  });
  afterAll(async () => { await pool.end(); });
  it("serializes concurrent first-submission retries into one conversation", async () => {
    const fixture = await createFixture("Conversation idempotency");
    const input = { workspaceId: fixture.workspaceId, userId: fixture.userId,
      title: "Investigate the latest platform changes", idempotencyKey: `first-message:${randomUUID()}` };
    const results = await Promise.all([
      createAgentConversation(input, database()), createAgentConversation(input, database()),
      createAgentConversation(input, database()),
    ]);
    expect(new Set(results.map((result) => result.kind))).toEqual(new Set(["created", "duplicate"]));
    const ids = results.flatMap((result) => "conversation" in result ? [result.conversation.id] : []);
    expect(new Set(ids).size).toBe(1);
    const persisted = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_agent_conversations WHERE workspace_id = $1 AND creation_idempotency_key = $2",
      [fixture.workspaceId, input.idempotencyKey],
    );
    expect(persisted.rows[0].count).toBe(1);
  });
  it("rejects key reuse with a different title and scopes keys by workspace", async () => {
    const first = await createFixture("Conversation idempotency first workspace");
    const second = await createFixture("Conversation idempotency second workspace");
    const key = `first-message:${randomUUID()}`;
    const initial = await createAgentConversation({ workspaceId: first.workspaceId, userId: first.userId, title: "First request", idempotencyKey: key }, database());
    const mismatch = await createAgentConversation({ workspaceId: first.workspaceId, userId: first.userId, title: "Different request", idempotencyKey: key }, database());
    const separateWorkspace = await createAgentConversation({ workspaceId: second.workspaceId, userId: second.userId, title: "Different request", idempotencyKey: key }, database());
    expect(initial.kind).toBe("created");
    expect(mismatch).toEqual({ kind: "payload_mismatch" });
    expect(separateWorkspace.kind).toBe("created");
    if (initial.kind === "created" && separateWorkspace.kind === "created") {
      expect(separateWorkspace.conversation.id).not.toBe(initial.conversation.id);
    }
  });
  it("paginates complete history without gaps or duplicates when timestamps tie", async () => {
    const fixture = await createFixture("Conversation history pagination");
    const otherWorkspace = await createFixture("Conversation history other workspace");
    const otherConversation = await createAgentConversation({ workspaceId: otherWorkspace.workspaceId, userId: otherWorkspace.userId, title: "Private to another workspace", idempotencyKey: null }, database());
    const timestamp = new Date("2026-12-29T12:00:00.000Z");
    const inserted = await pool.query(
      "INSERT INTO workspace_agent_conversations (workspace_id, created_by, title, created_at, updated_at) SELECT $1, $2, 'History ' || position, $3, $3 FROM generate_series(1, 63) AS series(position) RETURNING id",
      [fixture.workspaceId, fixture.userId, timestamp],
    );
    const expectedIds = inserted.rows.map((row: { id: string | number }) => Number(row.id)).sort((a: number, b: number) => b - a);
    const collected: number[] = [];
    let cursor: ReturnType<typeof decodeConversationHistoryCursor> = null;
    let pageCount = 0;
    do {
      const page = await listAgentConversationHistory({ workspaceId: fixture.workspaceId, limit: 17, cursor }, database());
      collected.push(...page.conversations.map((conversation) => conversation.id));
      cursor = page.nextCursor ? decodeConversationHistoryCursor(page.nextCursor) : null;
      pageCount += 1;
      expect(page.conversations.length).toBeLessThanOrEqual(17);
      expect(page.hasMore).toBe(Boolean(page.nextCursor));
    } while (cursor && pageCount < 10);
    expect(pageCount).toBe(4);
    expect(collected).toEqual(expectedIds);
    expect(new Set(collected).size).toBe(63);
    const isolated = await listAgentConversationHistory({ workspaceId: fixture.workspaceId, limit: 50 }, database());
    expect(isolated.conversations.some((conversation) => conversation.id === (otherConversation.kind === "created" ? otherConversation.conversation.id : -1))).toBe(false);
  });

});

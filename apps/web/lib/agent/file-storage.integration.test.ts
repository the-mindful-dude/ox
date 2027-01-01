import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
type Fixture = { userId: string; workspaceId: number; conversationId: number };
const fixtures: Fixture[] = [];

async function createFixture(label: string): Promise<Fixture> {
  const userId = "agent_file_it_" + randomUUID().replaceAll("-", "");
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, label, userId + "@example.test",
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [label, "agent-file-" + randomUUID(), userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const conversation = await pool.query(
    "INSERT INTO workspace_agent_conversations (workspace_id, created_by) VALUES ($1, $2) RETURNING id",
    [workspaceId, userId],
  );
  const fixture = { userId, workspaceId, conversationId: Number(conversation.rows[0].id) };
  fixtures.push(fixture);
  return fixture;
}

async function insertFile(fixture: Fixture, content = Buffer.from("payload")) {
  const result = await pool.query(
    "INSERT INTO workspace_agent_files (workspace_id, uploaded_by, file_name, content_type, byte_size, sha256, content) VALUES ($1, $2, 'notes.txt', 'text/plain; charset=utf-8', $3, $4, $5) RETURNING id",
    [fixture.workspaceId, fixture.userId, content.byteLength, "a".repeat(64), content],
  );
  return result.rows[0].id as string;
}

integration("workspace agent file storage PostgreSQL integration", () => {
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 8 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("persists binary bytes, scopes retrieval by workspace and cascades message cleanup", async () => {
    const owner = await createFixture("Agent file owner");
    const other = await createFixture("Agent file other workspace");
    const fileId = await insertFile(owner, Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff]));

    const hidden = await pool.query(
      "SELECT id FROM workspace_agent_files WHERE id = $1 AND workspace_id = $2",
      [fileId, other.workspaceId],
    );
    expect(hidden.rowCount).toBe(0);

    const message = await pool.query(
      "INSERT INTO workspace_agent_messages (workspace_id, conversation_id, role, content) VALUES ($1, $2, 'user', 'Inspect the attachment') RETURNING id",
      [owner.workspaceId, owner.conversationId],
    );
    await pool.query(
      "UPDATE workspace_agent_files SET conversation_id = $1, message_id = $2, attached_at = now() WHERE id = $3 AND workspace_id = $4 AND message_id IS NULL",
      [owner.conversationId, message.rows[0].id, fileId, owner.workspaceId],
    );

    const stored = await pool.query(
      "SELECT content, byte_size, conversation_id, message_id FROM workspace_agent_files WHERE id = $1 AND workspace_id = $2",
      [fileId, owner.workspaceId],
    );
    expect(stored.rows[0].content).toEqual(Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff]));
    expect(Number(stored.rows[0].byte_size)).toBe(5);
    expect(Number(stored.rows[0].conversation_id)).toBe(owner.conversationId);
    expect(Number(stored.rows[0].message_id)).toBe(Number(message.rows[0].id));

    await pool.query("DELETE FROM workspace_agent_messages WHERE id = $1 AND workspace_id = $2", [message.rows[0].id, owner.workspaceId]);
    const removed = await pool.query("SELECT id FROM workspace_agent_files WHERE id = $1", [fileId]);
    expect(removed.rowCount).toBe(0);
  });

  it("rejects cross-workspace uploader, conversation and message relationships", async () => {
    const owner = await createFixture("Agent file relationship owner");
    const foreign = await createFixture("Agent file foreign workspace");
    const foreignMessage = await pool.query(
      "INSERT INTO workspace_agent_messages (workspace_id, conversation_id, role, content) VALUES ($1, $2, 'user', 'Foreign message') RETURNING id",
      [foreign.workspaceId, foreign.conversationId],
    );
    const ownerMessage = await pool.query(
      "INSERT INTO workspace_agent_messages (workspace_id, conversation_id, role, content) VALUES ($1, $2, 'user', 'Owner message') RETURNING id",
      [owner.workspaceId, owner.conversationId],
    );

    await expect(pool.query(
      "INSERT INTO workspace_agent_files (workspace_id, uploaded_by, file_name, content_type, byte_size, sha256, content) VALUES ($1, $2, 'bad.txt', 'text/plain', 1, $3, decode('61', 'hex'))",
      [owner.workspaceId, foreign.userId, "b".repeat(64)],
    )).rejects.toMatchObject({ code: "23503" });

    await expect(pool.query(
      "INSERT INTO workspace_agent_files (workspace_id, uploaded_by, file_name, content_type, byte_size, sha256, content, conversation_id, message_id) VALUES ($1, $2, 'bad.txt', 'text/plain', 1, $3, decode('61', 'hex'), $4, $5)",
      [owner.workspaceId, owner.userId, "c".repeat(64), foreign.conversationId, Number(ownerMessage.rows[0].id)],
    )).rejects.toMatchObject({ code: "23503" });

    await expect(pool.query(
      "INSERT INTO workspace_agent_files (workspace_id, uploaded_by, file_name, content_type, byte_size, sha256, content, conversation_id, message_id) VALUES ($1, $2, 'bad.txt', 'text/plain', 1, $3, decode('61', 'hex'), $4, $5)",
      [owner.workspaceId, owner.userId, "d".repeat(64), owner.conversationId, Number(foreignMessage.rows[0].id)],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("serializes competing attachment claims and makes an attached file immutable to composer deletion", async () => {
    const fixture = await createFixture("Agent file concurrent attachment");
    const fileId = await insertFile(fixture, Buffer.from("shared upload"));
    const firstMessage = await pool.query(
      "INSERT INTO workspace_agent_messages (workspace_id, conversation_id, role, content) VALUES ($1, $2, 'user', 'First competing message') RETURNING id",
      [fixture.workspaceId, fixture.conversationId],
    );
    const secondMessage = await pool.query(
      "INSERT INTO workspace_agent_messages (workspace_id, conversation_id, role, content) VALUES ($1, $2, 'user', 'Second competing message') RETURNING id",
      [fixture.workspaceId, fixture.conversationId],
    );

    const claim = (messageId: number) => pool.query(
      "UPDATE workspace_agent_files SET conversation_id = $1, message_id = $2, attached_at = now() WHERE id = $3 AND workspace_id = $4 AND uploaded_by = $5 AND message_id IS NULL AND conversation_id IS NULL RETURNING id",
      [fixture.conversationId, messageId, fileId, fixture.workspaceId, fixture.userId],
    );
    const [firstClaim, secondClaim] = await Promise.all([
      claim(Number(firstMessage.rows[0].id)),
      claim(Number(secondMessage.rows[0].id)),
    ]);

    expect(firstClaim.rowCount + secondClaim.rowCount).toBe(1);
    const winningMessageId = Number(firstClaim.rowCount ? firstMessage.rows[0].id : secondMessage.rows[0].id);
    const stored = await pool.query(
      "SELECT message_id, conversation_id FROM workspace_agent_files WHERE id = $1 AND workspace_id = $2",
      [fileId, fixture.workspaceId],
    );
    expect(Number(stored.rows[0].message_id)).toBe(winningMessageId);
    expect(Number(stored.rows[0].conversation_id)).toBe(fixture.conversationId);

    const composerDelete = await pool.query(
      "DELETE FROM workspace_agent_files WHERE id = $1 AND workspace_id = $2 AND uploaded_by = $3 AND message_id IS NULL RETURNING id",
      [fileId, fixture.workspaceId, fixture.userId],
    );
    expect(composerDelete.rowCount).toBe(0);
    const stillAttached = await pool.query(
      "SELECT id FROM workspace_agent_files WHERE id = $1 AND message_id = $2",
      [fileId, winningMessageId],
    );
    expect(stillAttached.rowCount).toBe(1);
  });

  it("rejects byte counts that do not match stored content and files over the per-file limit", async () => {
    const fixture = await createFixture("Agent file size constraints");
    await expect(pool.query(
      "INSERT INTO workspace_agent_files (workspace_id, uploaded_by, file_name, content_type, byte_size, sha256, content) VALUES ($1, $2, 'mismatch.txt', 'text/plain', 6, $3, decode('616263', 'hex'))",
      [fixture.workspaceId, fixture.userId, "e".repeat(64)],
    )).rejects.toMatchObject({ code: "23514" });

    await expect(pool.query(
      "INSERT INTO workspace_agent_files (workspace_id, uploaded_by, file_name, content_type, byte_size, sha256, content) VALUES ($1, $2, 'oversized.txt', 'text/plain', 5242881, $3, decode('61', 'hex'))",
      [fixture.workspaceId, fixture.userId, "f".repeat(64)],
    )).rejects.toMatchObject({ code: "23514" });
  });
});

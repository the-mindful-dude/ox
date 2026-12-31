import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { inArray } from "drizzle-orm";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
vi.mock("server-only", () => ({}));

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;
const fixtures: Array<{ userId: string; workspaceId: number }> = [];

async function createFixture(label: string) {
  const userId = `agent_preferences_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [userId, label, `${userId}@example.test`]);
  const result = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [label, `agent-preferences-${randomUUID()}`, userId],
  );
  const workspaceId = Number(result.rows[0].id);
  await pool.query("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')", [workspaceId, userId]);
  fixtures.push({ userId, workspaceId });
  return { userId, workspaceId };
}

integration("workspace agent operating preferences PostgreSQL integration", () => {
  const database = () => drizzle(pool, { schema });
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 4 }); });
  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (!fixture) continue;
      await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
      await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
    }
  });
  afterAll(async () => { await pool.end(); });

  it("persists updates independently per workspace and preserves actor attribution", async () => {
    const first = await createFixture("Agent preferences primary workspace");
    const second = await createFixture("Agent preferences isolated workspace");
    await database().insert(schema.workspaceAgentPreferences).values({
      workspaceId: first.workspaceId, modelGateway: "demo", modelProvider: "ox",
      modelId: "ox-deterministic-demo-v1", operatingInstructions: "Prefer evidence-linked summaries.",
      autonomyMode: "observe", updatedBy: first.userId,
    });
    await database().insert(schema.workspaceAgentPreferences).values({
      workspaceId: second.workspaceId, modelGateway: "demo", modelProvider: "ox",
      modelId: "ox-deterministic-demo-v1", updatedBy: second.userId,
    });
    await database().insert(schema.workspaceAgentPreferences).values({
      workspaceId: first.workspaceId, operatingInstructions: "Use concise technical reports.",
      autonomyMode: "prepare", updatedBy: first.userId,
    }).onConflictDoUpdate({
      target: schema.workspaceAgentPreferences.workspaceId,
      set: { operatingInstructions: "Use concise technical reports.", autonomyMode: "prepare", updatedBy: first.userId, updatedAt: new Date() },
    });
    const rows = await database().select({
      workspaceId: schema.workspaceAgentPreferences.workspaceId,
      operatingInstructions: schema.workspaceAgentPreferences.operatingInstructions,
      autonomyMode: schema.workspaceAgentPreferences.autonomyMode,
      updatedBy: schema.workspaceAgentPreferences.updatedBy,
    }).from(schema.workspaceAgentPreferences).where(
      inArray(schema.workspaceAgentPreferences.workspaceId, [first.workspaceId, second.workspaceId]),
    );
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.workspaceId === first.workspaceId)).toMatchObject({
      operatingInstructions: "Use concise technical reports.", autonomyMode: "prepare", updatedBy: first.userId,
    });
    expect(rows.find((row) => row.workspaceId === second.workspaceId)).toMatchObject({
      operatingInstructions: "", autonomyMode: "prepare", updatedBy: second.userId,
    });
  });

  it("rejects autonomy values and instruction lengths outside database constraints", async () => {
    const fixture = await createFixture("Agent preferences database constraints");
    await expect(pool.query(
      "INSERT INTO workspace_agent_preferences (workspace_id, autonomy_mode) VALUES ($1, 'unrestricted')",
      [fixture.workspaceId],
    )).rejects.toThrow();
    await expect(pool.query(
      "INSERT INTO workspace_agent_preferences (workspace_id, operating_instructions) VALUES ($1, $2)",
      [fixture.workspaceId, "x".repeat(4001)],
    )).rejects.toThrow();
  });
});

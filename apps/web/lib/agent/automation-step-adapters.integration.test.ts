import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { getAutomationAction } from "./automation-actions";
import { getAutomationStepAdapter } from "./automation-step-adapters";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);

let pool: Pool;

type Fixture = {
  userId: string;
  workspaceId: number;
  sourceId: number;
};

async function createFixture(label: string): Promise<Fixture> {
  const userId = `adapter_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, "Saved Evidence Adapter Integration", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [label, `adapter-it-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const source = await pool.query(
    `INSERT INTO research_sources
      (workspace_id, provider, source_type, label, source_url, created_by)
     VALUES ($1, 'manual', 'custom', $2, 'https://example.test/source', $3)
     RETURNING id`,
    [workspaceId, `${label} research source`, userId],
  );
  return { userId, workspaceId, sourceId: Number(source.rows[0].id) };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

async function insertEvidence(
  fixture: Fixture,
  input: {
    externalId: string;
    title: string;
    url?: string;
    summary?: string;
    description?: string;
    author?: string | null;
    publishedAt?: Date | null;
    sourceId?: number;
  },
) {
  const result = await pool.query(
    `INSERT INTO research_items
      (workspace_id, source_id, external_id, title, url, summary, description,
       author, published_at, fetched_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now())
     RETURNING id`,
    [
      fixture.workspaceId,
      input.sourceId ?? fixture.sourceId,
      input.externalId,
      input.title,
      input.url ?? `https://example.test/items/${input.externalId}`,
      input.summary ?? "",
      input.description ?? "",
      input.author ?? null,
      input.publishedAt ?? null,
    ],
  );
  return Number(result.rows[0].id);
}

function adapterContext(
  fixture: Fixture,
  input: Record<string, unknown>,
  signal = new AbortController().signal,
) {
  return {
    workspaceId: fixture.workspaceId,
    actorUserId: fixture.userId,
    actorRole: "owner" as const,
    automationRunId: 1,
    automationId: randomUUID(),
    automationVersion: 1,
    definitionDigest: "a".repeat(64),
    stepId: "saved-evidence",
    correlationId: randomUUID(),
    causationId: null,
    actionId: "research.search_saved_evidence",
    actionVersion: 1,
    inputHash: "b".repeat(64),
    idempotencyKey: `adapter-it:${randomUUID()}`,
    leaseToken: randomUUID(),
    input,
    signal,
  };
}

async function waitForWorkspaceMembershipLock() {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const waiting = await pool.query(
      `SELECT count(*)::int AS count
       FROM pg_stat_activity
       WHERE datname = current_database()
         AND wait_event_type = 'Lock'
         AND query ILIKE '%workspace_members%'
         AND query ILIKE '%FOR SHARE%'`,
    );
    if (Number(waiting.rows[0]?.count ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for saved-evidence membership lock");
}

integration("saved-evidence automation adapter PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];
  const action = getAutomationAction("research.search_saved_evidence")!;
  const adapter = getAutomationStepAdapter(action);
  if (!adapter) throw new Error("saved_evidence_adapter_missing");

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 12 });
  });

  afterEach(async () => {
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await destroyFixture(fixture);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("isolates evidence by workspace and escapes SQL LIKE wildcards literally", async () => {
    const first = await createFixture("Adapter tenant one");
    const second = await createFixture("Adapter tenant two");
    fixtures.push(first, second);

    const expectedId = await insertEvidence(first, {
      externalId: "literal-wildcards",
      title: "Release notes mention edge%_target behavior",
      summary: "The producer supplied a literal percent and underscore.",
    });
    await insertEvidence(first, {
      externalId: "wildcard-decoy",
      title: "Release notes mention edgeXX_target behavior",
    });
    await insertEvidence(second, {
      externalId: "cross-tenant-match",
      title: "Release notes mention edge%_target behavior",
    });

    // A malformed cross-tenant source reference must not bypass the source
    // workspace predicate even when the item row itself carries the caller's
    // workspace ID. The schema's single-column FK permits this legacy shape.
    await insertEvidence(first, {
      externalId: "cross-workspace-source",
      sourceId: second.sourceId,
      title: "Release notes mention edge%_target behavior",
    });

    const result = await adapter.execute(adapterContext(first, { query: "edge%_target" }));
    const items = result.items as Array<{ id: number; title: string }>;
    expect(result).toMatchObject({ query: "edge%_target", count: 1 });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(expectedId);
  });

  it("rechecks current workspace membership before every read", async () => {
    const fixture = await createFixture("Adapter revoked membership");
    fixtures.push(fixture);
    await insertEvidence(fixture, {
      externalId: "membership-check",
      title: "Membership revoked evidence",
      summary: "This should be readable only while the principal remains a member.",
    });

    await expect(adapter.execute(adapterContext(fixture, { query: "membership revoked" })))
      .resolves.toMatchObject({ count: 1 });

    await pool.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [fixture.workspaceId, fixture.userId],
    );
    await expect(adapter.execute(adapterContext(fixture, { query: "membership revoked" })))
      .rejects.toThrow("automation_step_principal_membership_changed");
  });

  it("honors cancellation while waiting for the membership lock before reading evidence", async () => {
    const fixture = await createFixture("Adapter in-flight cancellation");
    fixtures.push(fixture);
    await insertEvidence(fixture, {
      externalId: "cancelled-read",
      title: "Cancellation boundary evidence",
    });

    const locker = await pool.connect();
    const controller = new AbortController();
    try {
      await locker.query("BEGIN");
      await locker.query(
        "SELECT user_id FROM workspace_members WHERE workspace_id = $1 AND user_id = $2 FOR UPDATE",
        [fixture.workspaceId, fixture.userId],
      );

      const read = adapter.execute(adapterContext(
        fixture,
        { query: "cancellation boundary" },
        controller.signal,
      ));
      const cancelled = expect(read).rejects.toThrow("automation_step_cancelled");
      await waitForWorkspaceMembershipLock();
      controller.abort(new Error("test-cancelled"));
      await locker.query("COMMIT");

      await cancelled;
    } finally {
      await locker.query("ROLLBACK").catch(() => undefined);
      locker.release();
    }
  });

  it("limits result count and truncates every evidence field before returning output", async () => {
    const fixture = await createFixture(`Adapter bounded output ${"s".repeat(500)}`);
    fixtures.push(fixture);
    const long = (length: number) => "bounded evidence " + "x".repeat(length);
    const oversizedId = await insertEvidence(fixture, {
      externalId: "oversized-output",
      title: long(700),
      url: `https://example.test/${"u".repeat(2300)}`,
      summary: long(5000),
      description: long(5000),
      author: "a".repeat(500),
      publishedAt: new Date("2026-12-10T09:00:00.000Z"),
    });
    for (let index = 0; index < 5; index += 1) {
      await insertEvidence(fixture, {
        externalId: `bounded-${index}`,
        title: `bounded evidence item ${index}`,
        publishedAt: new Date(Date.UTC(2026, 11, 10, 8, index)),
      });
    }

    const result = await adapter.execute(adapterContext(fixture, { query: "bounded evidence" }));
    const items = result.items as Array<{
      id: number;
      title: string;
      url: string;
      summary: string;
      description: string;
      author: string | null;
      source: string;
    }>;
    expect(result.count).toBe(4);
    expect(items).toHaveLength(4);
    const oversized = items.find((item) => item.id === oversizedId);
    expect(oversized).toBeDefined();
    expect(oversized!.title.length).toBeLessThanOrEqual(500);
    expect(oversized!.url.length).toBeLessThanOrEqual(2048);
    expect(oversized!.summary.length).toBeLessThanOrEqual(4000);
    expect(oversized!.description.length).toBeLessThanOrEqual(4000);
    expect(oversized!.author.length).toBeLessThanOrEqual(300);
    expect(oversized!.source.length).toBeLessThanOrEqual(300);
  });

  it("rejects an already-aborted request before any database read", async () => {
    const fixture = await createFixture("Adapter pre-aborted signal");
    fixtures.push(fixture);
    const controller = new AbortController();
    controller.abort(new Error("pre-cancelled"));
    await expect(adapter.execute(adapterContext(
      fixture,
      { query: "saved evidence" },
      controller.signal,
    ))).rejects.toThrow("automation_step_cancelled");
  });
});

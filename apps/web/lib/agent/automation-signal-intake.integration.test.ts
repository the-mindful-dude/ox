import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../db/schema";
import {
  recordAuthenticatedWebhookDelivery,
  resolveWebhookOccurredAt,
} from "./automation-webhook-intake";
import { recordAgentRunLifecycleEvent, recordTrustedInternalEvent } from "./trusted-internal-events";
import { MAX_INTERNAL_EVENT_DEPTH } from "../../../../packages/agent-runtime/src/automation-resolver";
import {
  createWebhookSignature,
  isFreshWebhookTimestamp,
  verifyWebhookSignature,
  verifyGitHubWebhookSignature,
} from "./webhook-signature";
import { CREDENTIAL_KEY_VERSION, decryptCredential, encryptCredential } from "../integrations/credential-vault";

vi.mock("server-only", () => ({}));

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number };

async function createFixture(): Promise<Fixture> {
  const userId = `signal_it_${randomUUID().replaceAll("-", "")}`;
  const user = await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3) RETURNING id',
    [userId, "Signal Intake Integration", `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["Signal Intake Integration", `signal-it-${randomUUID()}`, user.rows[0].id],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  return { userId, workspaceId };
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

async function createWebhookFixture(
  fixture: Fixture,
  options: { triggerType?: "webhook" | "integration_event"; triggerConfig?: Record<string, unknown> } = {},
) {
  const triggerType = options.triggerType ?? "webhook";
  const triggerConfig = options.triggerConfig ?? {};
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, trigger_config, autonomy, current_version)
     VALUES ($1, $2, 'Signed webhook integration', 'Exercise authenticated webhook intake', 'active',
       $3, $4::jsonb, 'observe', 1)
     RETURNING id`,
    [fixture.workspaceId, fixture.userId, triggerType, JSON.stringify(triggerConfig)],
  );
  const automationId = automation.rows[0].id as string;
  const snapshot = {
    id: automationId,
    workspaceId: fixture.workspaceId,
    version: 1,
    name: "Signed webhook integration",
  };
  await pool.query(
    `INSERT INTO workspace_automation_versions
      (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [fixture.workspaceId, automationId, JSON.stringify(snapshot), fixture.userId],
  );

  const endpointId = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  const secret = `webhook-test-secret-${randomUUID()}`;
  const encryptionKey = Buffer.alloc(32, 0x5a);
  const context = `automation-webhook:${fixture.workspaceId}:${automationId}:${endpointId}`;
  const encryptedSecret = encryptCredential({ secret }, context, encryptionKey);
  await pool.query(
    `INSERT INTO automation_webhook_endpoints
      (endpoint_id, workspace_id, automation_id, encrypted_secret, key_version, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [endpointId, fixture.workspaceId, automationId, encryptedSecret, CREDENTIAL_KEY_VERSION, fixture.userId],
  );

  return {
    automationId,
    endpoint: {
      endpointId,
      workspaceId: fixture.workspaceId,
      automationId,
      encryptedSecret,
      keyVersion: CREDENTIAL_KEY_VERSION,
    },
    secret,
    encryptionKey,
  };
}

async function createInternalEventSubscription(fixture: Fixture, eventTypes: string[]) {
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, trigger_config, autonomy, current_version)
     VALUES ($1, $2, 'Internal event subscription', 'Exercise trusted internal event intake', 'active',
       'internal_event', $3::jsonb, 'observe', 1)
     RETURNING id`,
    [fixture.workspaceId, fixture.userId, JSON.stringify({ eventTypes })],
  );
  const automationId = automation.rows[0].id as string;
  const snapshot = {
    id: automationId,
    workspaceId: fixture.workspaceId,
    version: 1,
    name: "Internal event subscription",
  };
  await pool.query(
    `INSERT INTO workspace_automation_versions
      (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [fixture.workspaceId, automationId, JSON.stringify(snapshot), fixture.userId],
  );
  return automationId;
}

async function createAgentRunWithAutomationLineage(fixture: Fixture, depth: number) {
  const conversation = await pool.query(
    `INSERT INTO workspace_agent_conversations (workspace_id, created_by, title)
     VALUES ($1, $2, 'Lifecycle event depth integration') RETURNING id`,
    [fixture.workspaceId, fixture.userId],
  );
  const signalId = randomUUID();
  const correlationId = randomUUID();
  const run = await pool.query(
    `INSERT INTO workspace_agent_runs
      (workspace_id, conversation_id, requested_by, idempotency_key, input_snapshot)
     VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
    [fixture.workspaceId, conversation.rows[0].id, fixture.userId, `lifecycle-depth:${randomUUID()}`,
      JSON.stringify({ automationExecution: { signalId, correlationId, depth } })],
  );
  return { runId: Number(run.rows[0].id), signalId, correlationId };
}

function signedWebhookInput(
  webhook: Awaited<ReturnType<typeof createWebhookFixture>>,
  deliveryKey: string,
  occurredAt: string,
) {
  const { endpoint, encryptionKey } = webhook;
  const context = `automation-webhook:${endpoint.workspaceId}:${endpoint.automationId}:${endpoint.endpointId}`;
  const secret = decryptCredential<{ secret: string }>(Buffer.from(endpoint.encryptedSecret), context, encryptionKey).secret;
  const payload = { occurredAt, message: `producer event ${deliveryKey}` };
  const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
  const timestampText = String(Math.floor(Date.now() / 1000));
  const signature = createWebhookSignature(secret, timestampText, rawBody);
  if (!isFreshWebhookTimestamp(timestampText) || !verifyWebhookSignature(secret, timestampText, rawBody, signature)) {
    throw new Error("integration_webhook_signature_invalid");
  }
  const parsed = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
  const producerOccurredAt = resolveWebhookOccurredAt(parsed, new Date(Number(timestampText) * 1000));
  if (!producerOccurredAt) throw new Error("integration_webhook_occurred_at_invalid");

  return {
    endpoint,
    deliveryKey,
    eventType: "webhook.received",
    provider: "ox" as const,
    timestamp: Number(timestampText),
    occurredAt: producerOccurredAt,
    payload: parsed,
  };
}

integration("automation signal intake PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];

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

  it("deduplicates concurrent signed webhook deliveries into one signal and dispatch", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const webhook = await createWebhookFixture(fixture);
    const input = signedWebhookInput(
      webhook,
      `delivery:${randomUUID()}`,
      new Date(Date.now() - 30_000).toISOString(),
    );
    const database = drizzle(pool, { schema });
    const ingest = () => database.transaction((tx) => recordAuthenticatedWebhookDelivery(tx, input));

    const results = await Promise.all([ingest(), ingest()]);
    expect(results.filter((result) => "accepted" in result)).toHaveLength(1);
    expect(results.filter((result) => "duplicate" in result)).toHaveLength(1);

    const stored = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM automation_webhook_deliveries
          WHERE endpoint_id = $1 AND delivery_key = $2) AS deliveries,
         (SELECT count(*)::int FROM workspace_automation_signals
          WHERE workspace_id = $3 AND trigger_id = $1 AND deduplication_key = $2) AS signals,
         (SELECT count(*)::int FROM workspace_automation_dispatches
          WHERE workspace_id = $3 AND automation_id = $4 AND idempotency_key = $5) AS dispatches,
         (SELECT count(*)::int FROM automation_webhook_deliveries
          WHERE endpoint_id = $1 AND delivery_key = $2 AND signal_id IS NOT NULL) AS linked_deliveries`,
      [
        webhook.endpoint.endpointId,
        input.deliveryKey,
        fixture.workspaceId,
        webhook.automationId,
        `webhook:${input.deliveryKey}`,
      ],
    );
    expect(stored.rows[0]).toEqual({
      deliveries: 1,
      signals: 1,
      dispatches: 1,
      linked_deliveries: 1,
    });
  });

  it("enforces GitHub signature mode, connector binding and exact event subscriptions", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const webhook = await createWebhookFixture(fixture, {
      triggerType: "integration_event",
      triggerConfig: { connectorId: "github", eventTypes: ["github.push"] },
    });
    const payload = {
      occurredAt: new Date(Date.now() - 12_000).toISOString(),
      ref: "refs/heads/main",
      repository: { full_name: "example/repository" },
    };
    const rawBody = Buffer.from(JSON.stringify(payload), "utf8");
    const signature = "sha256=" + createHmac("sha256", webhook.secret).update(rawBody).digest("hex");
    expect(verifyGitHubWebhookSignature(webhook.secret, rawBody, signature)).toBe(true);
    expect(verifyGitHubWebhookSignature(webhook.secret, Buffer.concat([rawBody, Buffer.from(" ")]), signature)).toBe(false);

    const parsed = JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>;
    const timestamp = Math.floor(Date.now() / 1000);
    const occurredAt = resolveWebhookOccurredAt(parsed, new Date(timestamp * 1000));
    if (!occurredAt) throw new Error("integration_github_occurred_at_invalid");
    const database = drizzle(pool, { schema });
    const common = {
      endpoint: webhook.endpoint,
      deliveryKey: `github:${randomUUID()}`,
      timestamp,
      occurredAt,
      payload: parsed,
    };

    const genericSignatureAttempt = await database.transaction((tx) =>
      recordAuthenticatedWebhookDelivery(tx, {
        ...common,
        eventType: "github.push",
        provider: "ox",
      }),
    );
    expect(genericSignatureAttempt).toMatchObject({ error: "provider_signature_required" });

    const unsupportedEvent = await database.transaction((tx) =>
      recordAuthenticatedWebhookDelivery(tx, {
        ...common,
        deliveryKey: `github:${randomUUID()}`,
        eventType: "github.issues",
        provider: "github",
      }),
    );
    expect(unsupportedEvent).toMatchObject({ error: "event_not_subscribed" });

    const accepted = await database.transaction((tx) =>
      recordAuthenticatedWebhookDelivery(tx, {
        ...common,
        eventType: "github.push",
        provider: "github",
      }),
    );
    expect(accepted).toMatchObject({ accepted: true });

    const persisted = await pool.query(
      `SELECT signal.source_id, signal.event_type, count(dispatch.id)::int AS dispatches
       FROM workspace_automation_signals AS signal
       LEFT JOIN workspace_automation_dispatches AS dispatch
         ON dispatch.workspace_id = signal.workspace_id
        AND dispatch.signal_id = signal.id
       WHERE signal.workspace_id = $1 AND signal.trigger_id = $2
       GROUP BY signal.source_id, signal.event_type`,
      [fixture.workspaceId, webhook.endpoint.endpointId],
    );
    expect(persisted.rows).toEqual([{
      source_id: "integration:github",
      event_type: "github.push",
      dispatches: 1,
    }]);
  });

  it("preserves signed producer occurrence times when webhook deliveries arrive out of order", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const webhook = await createWebhookFixture(fixture);
    const newerOccurredAt = new Date(Date.now() - 25_000);
    const olderOccurredAt = new Date(Date.now() - 95_000);
    const database = drizzle(pool, { schema });

    const newer = signedWebhookInput(
      webhook,
      `delivery:newer:${randomUUID()}`,
      newerOccurredAt.toISOString(),
    );
    const older = signedWebhookInput(
      webhook,
      `delivery:older:${randomUUID()}`,
      olderOccurredAt.toISOString(),
    );

    await database.transaction((tx) => recordAuthenticatedWebhookDelivery(tx, newer));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await database.transaction((tx) => recordAuthenticatedWebhookDelivery(tx, older));

    const timeline = await pool.query(
      `SELECT signal.occurred_at, signal.received_at, signal.payload->>'deliveryId' AS delivery_id
       FROM workspace_automation_signals AS signal
       WHERE signal.workspace_id = $1 AND signal.trigger_id = $2
       ORDER BY signal.received_at ASC`,
      [fixture.workspaceId, webhook.endpoint.endpointId],
    );
    expect(timeline.rows).toHaveLength(2);
    expect(timeline.rows[0].delivery_id).toBe(newer.deliveryKey);
    expect(timeline.rows[1].delivery_id).toBe(older.deliveryKey);
    expect(timeline.rows[0].occurred_at.toISOString()).toBe(newerOccurredAt.toISOString());
    expect(timeline.rows[1].occurred_at.toISOString()).toBe(olderOccurredAt.toISOString());
    expect(timeline.rows[1].received_at.getTime()).toBeGreaterThan(timeline.rows[0].received_at.getTime());
  });

  it("rejects malformed producer occurrence times instead of silently rewriting them", () => {
    expect(resolveWebhookOccurredAt({ occurredAt: "not-a-date" }, new Date())).toBeNull();
    expect(resolveWebhookOccurredAt({ occurredAt: 1796300000 }, new Date())).toBeNull();
    expect(resolveWebhookOccurredAt({}, new Date("2026-12-10T09:00:00.000Z"))?.toISOString())
      .toBe("2026-12-10T09:00:00.000Z");
  });

  it("deduplicates concurrent trusted internal events and creates one workspace-scoped dispatch", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const automationId = await createInternalEventSubscription(fixture, ["content.created"]);
    const database = drizzle(pool, { schema });
    const event = {
      workspaceId: fixture.workspaceId,
      producer: "content.lifecycle",
      eventType: "content.created",
      sourceId: "content:integration-test",
      deduplicationKey: `content-created:${randomUUID()}`,
      correlationId: randomUUID(),
      causationId: randomUUID(),
      payload: { contentId: "content-it-1", revision: 1 },
      occurredAt: new Date("2026-12-10T08:30:00.000Z"),
    };
    const ingest = () => database.transaction((tx) => recordTrustedInternalEvent(tx, event));

    const results = await Promise.all([ingest(), ingest()]);
    expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
    expect(results.filter((result) => result.duplicate)).toHaveLength(1);
    expect(results[0].signalId).toBe(results[1].signalId);
    expect(results[0].correlationId).toBe(results[1].correlationId);

    const stored = await pool.query(
      `SELECT
         (SELECT count(*)::int FROM workspace_automation_signals
          WHERE workspace_id = $1 AND trigger_id = $2 AND deduplication_key = $3) AS signals,
         (SELECT count(*)::int FROM workspace_automation_dispatches
          WHERE workspace_id = $1 AND automation_id = $4
            AND signal_id = $5::uuid) AS dispatches`,
      [fixture.workspaceId, event.producer, event.deduplicationKey, automationId, results[0].signalId],
    );
    expect(stored.rows[0]).toEqual({ signals: 1, dispatches: 1 });
  });

  it("preserves producer occurrence times for out-of-order trusted internal events", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    await createInternalEventSubscription(fixture, ["content.created"]);
    const database = drizzle(pool, { schema });
    const newerOccurredAt = new Date("2026-12-10T09:50:00.000Z");
    const olderOccurredAt = new Date("2026-12-10T09:20:00.000Z");
    const base = {
      workspaceId: fixture.workspaceId,
      producer: "content.lifecycle",
      eventType: "content.created",
      sourceId: "content:out-of-order",
      payload: { contentId: "content-out-of-order" },
    };

    await database.transaction((tx) => recordTrustedInternalEvent(tx, {
      ...base,
      deduplicationKey: `content-created:newer:${randomUUID()}`,
      occurredAt: newerOccurredAt,
      correlationId: randomUUID(),
    }));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await database.transaction((tx) => recordTrustedInternalEvent(tx, {
      ...base,
      deduplicationKey: `content-created:older:${randomUUID()}`,
      occurredAt: olderOccurredAt,
      correlationId: randomUUID(),
    }));

    const timeline = await pool.query(
      `SELECT occurred_at, received_at, payload->>'contentId' AS content_id
       FROM workspace_automation_signals
       WHERE workspace_id = $1 AND trigger_id = $2 AND event_type = $3
       ORDER BY received_at ASC`,
      [fixture.workspaceId, "content.lifecycle", "content.created"],
    );
    expect(timeline.rows).toHaveLength(2);
    expect(timeline.rows[0].occurred_at.toISOString()).toBe(newerOccurredAt.toISOString());
    expect(timeline.rows[1].occurred_at.toISOString()).toBe(olderOccurredAt.toISOString());
    expect(timeline.rows[1].received_at.getTime()).toBeGreaterThan(timeline.rows[0].received_at.getTime());
  });

  it("does not dispatch a trusted event to another workspace's subscription", async () => {
    const subscribed = await createFixture();
    const unrelated = await createFixture();
    fixtures.push(subscribed, unrelated);
    const subscribedAutomationId = await createInternalEventSubscription(subscribed, ["content.created"]);
    const unrelatedAutomationId = await createInternalEventSubscription(unrelated, ["content.created"]);
    const database = drizzle(pool, { schema });

    const result = await database.transaction((tx) => recordTrustedInternalEvent(tx, {
      workspaceId: subscribed.workspaceId,
      producer: "content.lifecycle",
      eventType: "content.created",
      sourceId: "content:tenant-boundary",
      deduplicationKey: `content-created:${randomUUID()}`,
      payload: { contentId: "content-tenant-boundary" },
    }));
    expect(result.duplicate).toBe(false);
    expect(result.dispatchesCreated).toBe(1);

    const dispatches = await pool.query(
      `SELECT workspace_id, automation_id
       FROM workspace_automation_dispatches
       WHERE signal_id = $1::uuid`,
      [result.signalId],
    );
    expect(dispatches.rows).toEqual([{
      workspace_id: String(subscribed.workspaceId),
      automation_id: subscribedAutomationId,
    }]);
    const otherWorkspaceDispatches = await pool.query(
      "SELECT id FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2",
      [unrelated.workspaceId, unrelatedAutomationId],
    );
    expect(otherWorkspaceDispatches.rowCount).toBe(0);
  });
  it("propagates lifecycle causation and correlation while incrementing event depth", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const parentDepth = MAX_INTERNAL_EVENT_DEPTH - 2;
    const parent = await createAgentRunWithAutomationLineage(fixture, parentDepth);
    const database = drizzle(pool, { schema });

    const result = await database.transaction((tx) => recordAgentRunLifecycleEvent(tx, {
      workspaceId: fixture.workspaceId,
      runId: parent.runId,
      eventType: "agent.run.succeeded",
      payload: { result: "completed" },
    }));

    expect(result).toMatchObject({ duplicate: false, dispatchesCreated: 0 });
    const stored = await pool.query(
      `SELECT causation_id, correlation_id, depth, producer
       FROM (
         SELECT causation_id, correlation_id, depth, trigger_id AS producer
         FROM workspace_automation_signals
         WHERE workspace_id = $1 AND trigger_id = 'agent.lifecycle'
           AND source_id = $2 AND event_type = 'agent.run.succeeded'
       ) lifecycle`,
      [fixture.workspaceId, String(parent.runId)],
    );
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]).toMatchObject({
      causation_id: parent.signalId,
      correlation_id: parent.correlationId,
      depth: MAX_INTERNAL_EVENT_DEPTH - 1,
      producer: "agent.lifecycle",
    });
  });

  it("suppresses lifecycle event emission at the recursion boundary", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const parent = await createAgentRunWithAutomationLineage(fixture, MAX_INTERNAL_EVENT_DEPTH - 1);
    const database = drizzle(pool, { schema });

    const result = await database.transaction((tx) => recordAgentRunLifecycleEvent(tx, {
      workspaceId: fixture.workspaceId,
      runId: parent.runId,
      eventType: "agent.run.succeeded",
    }));

    expect(result).toMatchObject({
      signalId: null,
      duplicate: false,
      dispatchesCreated: 0,
      suppressed: "max_event_depth",
    });
    const stored = await pool.query(
      `SELECT count(*)::int AS count
       FROM workspace_automation_signals
       WHERE workspace_id = $1 AND trigger_id = 'agent.lifecycle' AND source_id = $2`,
      [fixture.workspaceId, String(parent.runId)],
    );
    expect(stored.rows[0].count).toBe(0);
  });

  it("rejects a revoked endpoint without persisting a delivery, signal or dispatch", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const webhook = await createWebhookFixture(fixture);
    const input = signedWebhookInput(webhook, `delivery:revoked:${randomUUID()}`, new Date().toISOString());
    await pool.query("UPDATE automation_webhook_endpoints SET revoked_at = now() WHERE endpoint_id = $1", [webhook.endpoint.endpointId]);

    const database = drizzle(pool, { schema });
    const result = await database.transaction((tx) => recordAuthenticatedWebhookDelivery(tx, input));
    expect(result).toMatchObject({ error: "revoked" });

    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM automation_webhook_deliveries WHERE endpoint_id = $1) AS deliveries,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $2 AND trigger_id = $1) AS signals,
        (SELECT count(*)::int FROM workspace_automation_dispatches WHERE workspace_id = $2 AND automation_id = $3) AS dispatches`,
      [webhook.endpoint.endpointId, fixture.workspaceId, webhook.automationId],
    );
    expect(counts.rows[0]).toEqual({ deliveries: 0, signals: 0, dispatches: 0 });
  });

  it("rejects a delivery authenticated with a secret that was rotated before persistence", async () => {
    const fixture = await createFixture();
    fixtures.push(fixture);
    const webhook = await createWebhookFixture(fixture);
    const input = signedWebhookInput(webhook, `delivery:rotated:${randomUUID()}`, new Date().toISOString());
    const context = `automation-webhook:${fixture.workspaceId}:${webhook.automationId}:${webhook.endpoint.endpointId}`;
    const rotated = encryptCredential({ secret: `rotated-secret-${randomUUID()}` }, context, webhook.encryptionKey);
    await pool.query(
      "UPDATE automation_webhook_endpoints SET encrypted_secret = $2 WHERE endpoint_id = $1",
      [webhook.endpoint.endpointId, rotated],
    );

    const database = drizzle(pool, { schema });
    const result = await database.transaction((tx) => recordAuthenticatedWebhookDelivery(tx, input));
    expect(result).toMatchObject({ error: "revoked" });

    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM automation_webhook_deliveries WHERE endpoint_id = $1) AS deliveries,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE workspace_id = $2 AND trigger_id = $1) AS signals,
        (SELECT count(*)::int FROM workspace_automation_dispatches WHERE workspace_id = $2 AND automation_id = $3) AS dispatches`,
      [webhook.endpoint.endpointId, fixture.workspaceId, webhook.automationId],
    );
    expect(counts.rows[0]).toEqual({ deliveries: 0, signals: 0, dispatches: 0 });
  });

  it("rejects endpoint identity substituted with another workspace's tenant ID", async () => {
    const fixture = await createFixture();
    const unrelated = await createFixture();
    fixtures.push(fixture, unrelated);
    const webhook = await createWebhookFixture(fixture);
    const input = signedWebhookInput(webhook, `delivery:tenant-substitution:${randomUUID()}`, new Date().toISOString());
    const forgedInput = {
      ...input,
      endpoint: { ...input.endpoint, workspaceId: unrelated.workspaceId },
    };

    const database = drizzle(pool, { schema });
    const result = await database.transaction((tx) => recordAuthenticatedWebhookDelivery(tx, forgedInput));
    expect(result).toMatchObject({ error: "revoked" });

    const counts = await pool.query(
      `SELECT
        (SELECT count(*)::int FROM automation_webhook_deliveries WHERE endpoint_id = $1) AS deliveries,
        (SELECT count(*)::int FROM workspace_automation_signals WHERE trigger_id = $1) AS signals,
        (SELECT count(*)::int FROM workspace_automation_dispatches WHERE automation_id = $2) AS dispatches`,
      [webhook.endpoint.endpointId, webhook.automationId],
    );
    expect(counts.rows[0]).toEqual({ deliveries: 0, signals: 0, dispatches: 0 });
  });

});

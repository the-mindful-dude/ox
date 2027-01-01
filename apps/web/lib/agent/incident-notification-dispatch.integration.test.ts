import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { queueIncidentDestinationTest, updateIncidentNotificationDestination } from "./incident-notification-destination-persistence";
import { enqueueIncidentNotification } from "./incident-notifications";
import { claimIncidentNotificationDeliveries } from "./incident-notification-claims";
import { dispatchClaimedIncidentNotificationDeliveries } from "./incident-notification-dispatch";
import { settleIncidentNotificationDelivery } from "./incident-notification-settlement";
import { authorizeIncidentNotificationDelivery } from "./incident-notification-authorization";
import { postPinnedIncidentNotification } from "./incident-notification-transport";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number; destinationId: string };

async function createFixture(label: string): Promise<Fixture> {
  const userId = `notification_dispatch_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, `Notification dispatch ${label}`, `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Notification dispatch ${label}`, `notification-dispatch-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const destination = await pool.query(
    `INSERT INTO workspace_notification_destinations
      (workspace_id, name, provider, endpoint_url, encrypted_secret, key_version)
     VALUES ($1, $2, 'webhook', 'https://receiver.example.test/incident', $3, 'integration-v1')
     RETURNING id`,
    [workspaceId, `Receiver ${label}`, Buffer.from("integration-encrypted-secret")],
  );
  return { userId, workspaceId, destinationId: String(destination.rows[0].id) };
}

async function withDeadlockRetry(operation: () => Promise<unknown>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await operation();
      return;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code !== "40P01" || attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (2 ** attempt)));
    }
  }
}

async function destroyFixture(fixture: Fixture) {
  // Vitest runs PostgreSQL integration files concurrently. Cascading workspace
  // deletes can contend on shared FK indexes even when fixtures are unrelated.
  // Teardown is idempotent, so retry only PostgreSQL's explicit deadlock abort.
  await withDeadlockRetry(() => pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]));
  await withDeadlockRetry(() => pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]));
}

function dispatchDependencies(sendRequest: (input: { headers: Record<string, string>; body: string }) => Promise<{
  ok: boolean; statusCode: number | null; errorCode: string | null; responseExcerpt: string;
}>) {
  return {
    authorize: authorizeIncidentNotificationDelivery,
    decrypt: () => ({ url: "https://receiver.example.test/incident" }),
    send: (config: { url: string }, provider: string, payload: Parameters<typeof postPinnedIncidentNotification>[3]) =>
      postPinnedIncidentNotification(config.url, provider, config, payload, {
        resolveAddresses: async () => [{ address: "93.184.216.34", family: 4 }],
        sendRequest,
      }),
    settle: settleIncidentNotificationDelivery,
    now: () => new Date(),
  };
}

integration("incident notification worker dispatch PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 8 });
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

  it("serializes test enqueue with destination state and enforces workspace scope and the rolling rate limit", async () => {
    const owner = await createFixture("destination-test-owner");
    const other = await createFixture("destination-test-other");
    fixtures.push(owner, other);
    const database = drizzle(pool);
    const input = {
      workspaceId: owner.workspaceId, actorUserId: owner.userId,
      destinationId: owner.destinationId, idempotencyKey: "test:" + randomUUID(),
    };

    const foreign = await database.transaction((tx) => queueIncidentDestinationTest(tx, {
      ...input, workspaceId: other.workspaceId,
    }));
    expect(foreign).toEqual({ kind: "not_found" });

    const first = await database.transaction((tx) => queueIncidentDestinationTest(tx, input));
    const second = await database.transaction((tx) => queueIncidentDestinationTest(tx, { ...input, idempotencyKey: "test:" + randomUUID() }));
    const third = await database.transaction((tx) => queueIncidentDestinationTest(tx, { ...input, idempotencyKey: "test:" + randomUUID() }));
    const fourth = await database.transaction((tx) => queueIncidentDestinationTest(tx, { ...input, idempotencyKey: "test:" + randomUUID() }));
    expect([first.kind, second.kind, third.kind, fourth.kind]).toEqual(["queued", "queued", "queued", "rate_limited"]);

    const persisted = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_notification_deliveries WHERE workspace_id=$1 AND destination_id=$2 AND event_type='monitor.incident.test'",
      [owner.workspaceId, owner.destinationId],
    );
    expect(persisted.rows[0].count).toBe(3);
    const audit = await pool.query(
      "SELECT entity_id,metadata FROM activity_events WHERE workspace_id=$1 AND event_type='monitor.notification_destination.test_queued' AND entity_id=$2",
      [owner.workspaceId, owner.destinationId],
    );
    expect(audit.rows).toHaveLength(3);
    expect(audit.rows.every((row) => Number(row.metadata.deliveryId) > 0)).toBe(true);

    await pool.query("UPDATE workspace_notification_destinations SET enabled=false WHERE workspace_id=$1 AND id=$2", [owner.workspaceId, owner.destinationId]);
    const disabled = await database.transaction((tx) => queueIncidentDestinationTest(tx, {
      ...input, idempotencyKey: "test:" + randomUUID(),
    }));
    expect(disabled).toEqual({ kind: "not_found" });
  });

  it("recovers an accepted-but-timed-out delivery through the real claim, transport and settlement path", async () => {
    const fixture = await createFixture("idempotent-retry");
    fixtures.push(fixture);
    const idempotencyKey = `receiver-retry:${randomUUID()}`;
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, $4::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, idempotencyKey, JSON.stringify({ title: "API degraded" })],
    );
    const deliveryId = Number(inserted.rows[0].id);

    const receiverKeys = new Set<string>();
    const receiverBodies = new Map<string, string>();
    let receiverSideEffects = 0;
    let requests = 0;
    const dependencies = dispatchDependencies(async (input) => {
      requests++;
      const key = input.headers["x-ox-idempotency-key"];
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      if (!receiverKeys.has(key)) {
        receiverKeys.add(key);
        receiverBodies.set(key, input.body);
        receiverSideEffects++;
      } else {
        expect(receiverBodies.get(key)).toBe(input.body);
      }
      // The receiver commits the first request, but its response is lost.
      if (requests === 1) {
        return { ok: false, statusCode: null, errorCode: "timeout", responseExcerpt: "" };
      }
      return { ok: true, statusCode: 204, errorCode: null, responseExcerpt: "" };
    });

    const firstClaim = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(firstClaim.rows).toHaveLength(1);
    expect(Number(firstClaim.rows[0].attempt_id)).toBeGreaterThan(0);
    const firstAttempt = await dispatchClaimedIncidentNotificationDeliveries(firstClaim.rows, dependencies);
    expect(firstAttempt).toMatchObject({ claimed: 1, retrying: 1, succeeded: 0 });

    const retryState = await pool.query(
      "SELECT status, attempt_count, idempotency_key FROM workspace_notification_deliveries WHERE id = $1",
      [deliveryId],
    );
    expect(retryState.rows[0]).toMatchObject({
      status: "retrying", attempt_count: 1, idempotency_key: idempotencyKey,
    });
    const firstHistory = await pool.query(
      "SELECT attempt_number, budget_attempt_number, status, duration_ms, status_code, error_code FROM workspace_notification_delivery_attempts WHERE delivery_id = $1",
      [deliveryId],
    );
    expect(firstHistory.rows).toHaveLength(1);
    expect(firstHistory.rows[0]).toMatchObject({
      attempt_number: 1, budget_attempt_number: 1, status: "retrying", status_code: null, error_code: "timeout",
    });
    expect(firstHistory.rows[0].duration_ms).toBeGreaterThanOrEqual(0);

    // Make the scheduled retry due without changing its persisted identity.
    await pool.query(
      "UPDATE workspace_notification_deliveries SET available_at = now() WHERE id = $1",
      [deliveryId],
    );
    const secondClaim = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(secondClaim.rows).toHaveLength(1);
    const secondAttempt = await dispatchClaimedIncidentNotificationDeliveries(secondClaim.rows, dependencies);
    expect(secondAttempt).toMatchObject({ claimed: 1, reclaimed: 0, succeeded: 1, retrying: 0 });

    const finalState = await pool.query(
      "SELECT status, attempt_count, idempotency_key, claim_token, claimed_at FROM workspace_notification_deliveries WHERE id = $1",
      [deliveryId],
    );
    expect(finalState.rows[0]).toMatchObject({
      status: "succeeded", attempt_count: 2, idempotency_key: idempotencyKey,
      claim_token: null, claimed_at: null,
    });
    const completedHistory = await pool.query(
      "SELECT attempt_number, budget_attempt_number, status, completed_at, duration_ms, status_code FROM workspace_notification_delivery_attempts WHERE delivery_id = $1 ORDER BY attempt_number",
      [deliveryId],
    );
    expect(completedHistory.rows).toHaveLength(2);
    expect(completedHistory.rows.map((attempt) => [attempt.attempt_number, attempt.budget_attempt_number, attempt.status])).toEqual([
      [1, 1, "retrying"], [2, 2, "succeeded"],
    ]);
    expect(completedHistory.rows.every((attempt) => attempt.completed_at && attempt.duration_ms >= 0)).toBe(true);
    expect(completedHistory.rows[1].status_code).toBe(204);
    expect(requests).toBe(2);
    expect(receiverSideEffects).toBe(1);
    expect(receiverBodies.size).toBe(1);
  });

  it("reclaims an abandoned lease, rotates its fencing token and rejects the former worker settlement", async () => {
    const fixture = await createFixture("lease-reclaim");
    fixtures.push(fixture);
    const oldToken = randomUUID();
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status,
         attempt_count, max_attempts, available_at, claimed_at, claim_token)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'claimed',
         1, 8, now() - interval '10 minutes', now() - interval '10 minutes', $4::uuid)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `lease-reclaim:${randomUUID()}`, oldToken],
    );
    const deliveryId = Number(inserted.rows[0].id);
    await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status, started_at)
       VALUES ($1, $2, 1, 1, $3::uuid, 'started', now() - interval '10 minutes')`,
      [fixture.workspaceId, deliveryId, oldToken],
    );

    const reclaimed = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(reclaimed.rows).toHaveLength(1);
    const currentToken = String(reclaimed.rows[0].claim_token);
    expect(currentToken).not.toBe(oldToken);
    expect(reclaimed.rows[0]).toMatchObject({
      status: "claimed", previous_status: "claimed", attempt_count: 2,
    });
    expect(Number(reclaimed.rows[0].id)).toBe(deliveryId);

    expect(Number(reclaimed.rows[0].attempt_id)).toBeGreaterThan(0);
    await expect(settleIncidentNotificationDelivery({
      id: deliveryId, claimToken: oldToken, status: "succeeded", availableAt: null,
      statusCode: 204, errorCode: null, responseExcerpt: "late former worker",
    })).resolves.toBe(false);

    const stateAfterStaleSettlement = await pool.query(
      "SELECT status, claim_token, attempt_count FROM workspace_notification_deliveries WHERE id = $1",
      [deliveryId],
    );
    expect(stateAfterStaleSettlement.rows[0]).toMatchObject({
      status: "claimed", claim_token: currentToken, attempt_count: 2,
    });
    const abandoned = await pool.query(
      "SELECT attempt_number, budget_attempt_number, status, error_code, completed_at, duration_ms FROM workspace_notification_delivery_attempts WHERE delivery_id = $1 ORDER BY attempt_number",
      [deliveryId],
    );
    expect(abandoned.rows).toHaveLength(2);
    expect(abandoned.rows[0]).toMatchObject({
      attempt_number: 1, budget_attempt_number: 1, status: "abandoned", error_code: "worker_lease_expired",
    });
    expect(abandoned.rows[0].completed_at).not.toBeNull();
    expect(abandoned.rows[1]).toMatchObject({
      attempt_number: 2, budget_attempt_number: 2, status: "started",
    });

    const result = await dispatchClaimedIncidentNotificationDeliveries(reclaimed.rows, dispatchDependencies(async () => ({
      ok: true, statusCode: 204, errorCode: null, responseExcerpt: "",
    })));
    expect(result).toMatchObject({ claimed: 1, reclaimed: 1, succeeded: 1, staleSettlements: 0 });

    const completed = await pool.query(
      "SELECT status, claim_token, claimed_at FROM workspace_notification_deliveries WHERE id = $1",
      [deliveryId],
    );
    expect(completed.rows[0]).toMatchObject({ status: "succeeded", claim_token: null, claimed_at: null });
    const finalAttempts = await pool.query(
      "SELECT status, error_code, status_code, completed_at, duration_ms FROM workspace_notification_delivery_attempts WHERE delivery_id = $1 ORDER BY attempt_number",
      [deliveryId],
    );
    expect(finalAttempts.rows.map((attempt) => attempt.status)).toEqual(["abandoned", "succeeded"]);
    expect(finalAttempts.rows[1]).toMatchObject({ status: "succeeded", error_code: null, status_code: 204 });
    expect(finalAttempts.rows.every((attempt) => attempt.completed_at && attempt.duration_ms >= 0)).toBe(true);
  });

  it("keeps lifetime attempt numbering monotonic when replay resets the retry budget", async () => {
    const fixture = await createFixture("replay-attempt-sequence");
    fixtures.push(fixture);
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `replay-sequence:${randomUUID()}`],
    );
    const deliveryId = Number(inserted.rows[0].id);
    const initial = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(initial.rows).toHaveLength(1);
    // Seed a completed permanent-failure attempt before exercising the replay
    // transition. The settlement path itself is covered by the end-to-end retry
    // and success tests above.
    await pool.query(
      `UPDATE workspace_notification_deliveries
       SET status = 'dead_lettered', claim_token = NULL, claimed_at = NULL,
           last_status_code = 400, last_error_code = 'remote_rejected'
       WHERE id = $1 AND status = 'claimed'`,
      [deliveryId],
    );
    await pool.query(
      `UPDATE workspace_notification_delivery_attempts
       SET status = 'dead_lettered', completed_at = now(), duration_ms = 0,
           status_code = 400, error_code = 'remote_rejected'
       WHERE delivery_id = $1 AND claim_token = $2::uuid AND status = 'started'`,
      [deliveryId, String(initial.rows[0].claim_token)],
    );
    // This is the same state transition used by the owner/admin replay action.
    await pool.query(
      `UPDATE workspace_notification_deliveries
       SET status = 'queued', attempt_count = 0, available_at = now()
       WHERE id = $1 AND status = 'dead_lettered'`,
      [deliveryId],
    );
    const replay = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(replay.rows).toHaveLength(1);
    const history = await pool.query(
      "SELECT attempt_number, budget_attempt_number, status FROM workspace_notification_delivery_attempts WHERE delivery_id = $1 ORDER BY attempt_number",
      [deliveryId],
    );
    expect(history.rows.map((attempt) => [attempt.attempt_number, attempt.budget_attempt_number, attempt.status])).toEqual([
      [1, 1, "dead_lettered"], [2, 1, "started"],
    ]);
  });

  it("rejects attempt-history rows that claim another workspace's delivery", async () => {
    const owner = await createFixture("attempt-tenant-owner");
    const foreign = await createFixture("attempt-tenant-foreign");
    fixtures.push(owner, foreign);
    const delivery = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [owner.workspaceId, owner.destinationId, `attempt-tenant:${randomUUID()}`],
    );
    const claimToken = randomUUID();
    await expect(pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status)
       VALUES ($1, $2, 1, 1, $3::uuid, 'started')`,
      [foreign.workspaceId, Number(delivery.rows[0].id), claimToken],
    )).rejects.toMatchObject({ code: "23503" });

    const valid = await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status)
       VALUES ($1, $2, 1, 1, $3::uuid, 'started')
       RETURNING workspace_id, delivery_id`,
      [owner.workspaceId, Number(delivery.rows[0].id), claimToken],
    );
    expect(Number(valid.rows[0].workspace_id)).toBe(owner.workspaceId);
    expect(Number(valid.rows[0].delivery_id)).toBe(Number(delivery.rows[0].id));
  });

  it("allocates notification claim slots across workspaces before taking a second delivery from one tenant", async () => {
    const busy = await createFixture("fairness-busy");
    const quiet = await createFixture("fairness-quiet");
    fixtures.push(busy, quiet);

    for (let index = 0; index < 3; index++) {
      await pool.query(
        `INSERT INTO workspace_notification_deliveries
          (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
         VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)`,
        [busy.workspaceId, busy.destinationId, `busy-${index}-${randomUUID()}`],
      );
    }
    await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)`,
      [quiet.workspaceId, quiet.destinationId, `quiet-${randomUUID()}`],
    );

    const claimed = await claimIncidentNotificationDeliveries(3, [busy.workspaceId, quiet.workspaceId]);
    const workspaceIds = claimed.rows.map((row) => Number(row.workspace_id));
    expect(workspaceIds).toHaveLength(3);
    expect(workspaceIds.filter((id) => id === busy.workspaceId)).toHaveLength(2);
    expect(workspaceIds.filter((id) => id === quiet.workspaceId)).toHaveLength(1);
    // The production claim query returns the selected batch in its fairness order:
    // each workspace's first eligible row precedes any workspace's second row.
    expect(workspaceIds[0]).not.toBe(workspaceIds[1]);
  });

  it("allows concurrent workers to claim disjoint deliveries without skipping the remaining batch", async () => {
    const fixture = await createFixture("concurrent-claim");
    fixtures.push(fixture);

    for (let index = 0; index < 4; index++) {
      await pool.query(
        `INSERT INTO workspace_notification_deliveries
          (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
         VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)`,
        [fixture.workspaceId, fixture.destinationId, `concurrent-${index}-${randomUUID()}`],
      );
    }

    const [firstWorker, secondWorker] = await Promise.all([
      claimIncidentNotificationDeliveries(2, fixture.workspaceId),
      claimIncidentNotificationDeliveries(2, fixture.workspaceId),
    ]);
    const firstIds = firstWorker.rows.map((row) => Number(row.id));
    const secondIds = secondWorker.rows.map((row) => Number(row.id));
    const allIds = [...firstIds, ...secondIds];

    expect(firstIds).toHaveLength(2);
    expect(secondIds).toHaveLength(2);
    expect(new Set(allIds).size).toBe(4);

    const persisted = await pool.query(
      `SELECT id, status, claim_token
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1
       ORDER BY id ASC`,
      [fixture.workspaceId],
    );
    expect(persisted.rows).toHaveLength(4);
    expect(persisted.rows.every((row) => row.status === "claimed" && row.claim_token)).toBe(true);
  });


  it("cancels disabled-destination backlog without consuming attempts and leaves active requests fenced", async () => {
    const fixture = await createFixture("destination-disable");
    fixtures.push(fixture);
    const queued = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `disabled-queued-${randomUUID()}`],
    );
    const retrying = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts, available_at)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'retrying', 3, 8, now() - interval '1 minute')
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `disabled-retrying-${randomUUID()}`],
    );
    const database = drizzle(pool);
    await database.transaction((tx) => enqueueIncidentNotification(tx, {
      workspaceId: fixture.workspaceId,
      eventType: "monitor.incident.opened",
      idempotencyKey: `normal-enqueue-disabled-race:${randomUUID()}`,
      payload: { title: "Incident opened before destination disablement" },
    }));
    const normalEnqueued = await pool.query(
      `SELECT id FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND destination_id = $2 AND event_type = 'monitor.incident.opened'
         AND idempotency_key LIKE 'normal-enqueue-disabled-race:%'`,
      [fixture.workspaceId, fixture.destinationId],
    );
    expect(normalEnqueued.rows).toHaveLength(1);

    const activeToken = randomUUID();
    const active = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status,
         attempt_count, max_attempts, claimed_at, claim_token)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'claimed', 2, 8, now(), $4::uuid)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `disabled-active-${randomUUID()}`, activeToken],
    );

    const disabled = await database.transaction((tx) => updateIncidentNotificationDestination(tx, {
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      destinationId: fixture.destinationId,
      enabled: false,
    }));
    expect(disabled).toEqual({ kind: "updated", cancelledPendingDeliveries: 3 });

    const recovered = await claimIncidentNotificationDeliveries(8, fixture.workspaceId);
    expect(recovered.rows).toHaveLength(0);
    const audit = await pool.query(
      "SELECT event_type, metadata FROM activity_events WHERE workspace_id = $1 AND entity_id = $2 AND event_type = 'monitor.notification_destination.disabled'",
      [fixture.workspaceId, fixture.destinationId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].metadata.cancelledPendingDeliveries).toBe(3);

    const states = await pool.query(
      `SELECT id, status, attempt_count, claim_token, claimed_at
       FROM workspace_notification_deliveries
       WHERE id = ANY($1::bigint[])
       ORDER BY id ASC`,
      [[Number(queued.rows[0].id), Number(retrying.rows[0].id), Number(active.rows[0].id), Number(normalEnqueued.rows[0].id)]],
    );
    const byId = new Map(states.rows.map((row) => [Number(row.id), row]));
    expect(byId.get(Number(queued.rows[0].id))).toMatchObject({
      status: "cancelled", attempt_count: 0, claim_token: null, claimed_at: null,
    });
    expect(byId.get(Number(retrying.rows[0].id))).toMatchObject({
      status: "cancelled", attempt_count: 3, claim_token: null, claimed_at: null,
    });
    expect(byId.get(Number(active.rows[0].id))).toMatchObject({
      status: "claimed", attempt_count: 2, claim_token: activeToken,
    });
    expect(byId.get(Number(normalEnqueued.rows[0].id))).toMatchObject({
      status: "cancelled", attempt_count: 0, claim_token: null, claimed_at: null,
    });
  });

  it("cancels pending deliveries removed by an event-subscription update and preserves retained subscriptions", async () => {
    const fixture = await createFixture("destination-subscription-update");
    fixtures.push(fixture);
    const removed = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `removed-subscription:${randomUUID()}`],
    );
    const retained = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.resolved', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `retained-subscription:${randomUUID()}`],
    );
    const database = drizzle(pool);
    const updated = await database.transaction((tx) => updateIncidentNotificationDestination(tx, {
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      destinationId: fixture.destinationId,
      eventTypes: ["monitor.incident.resolved"],
    }));
    expect(updated).toEqual({ kind: "updated", cancelledPendingDeliveries: 1 });

    const deliveries = await pool.query(
      `SELECT id, status, attempt_count, claim_token
       FROM workspace_notification_deliveries
       WHERE id = ANY($1::bigint[])
       ORDER BY id`,
      [[Number(removed.rows[0].id), Number(retained.rows[0].id)]],
    );
    expect(deliveries.rows).toEqual([
      expect.objectContaining({ id: removed.rows[0].id, status: "cancelled", attempt_count: 0, claim_token: null }),
      expect.objectContaining({ id: retained.rows[0].id, status: "queued", attempt_count: 0, claim_token: null }),
    ]);
    const destination = await pool.query(
      "SELECT enabled, event_types FROM workspace_notification_destinations WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.destinationId],
    );
    expect(destination.rows[0]).toMatchObject({ enabled: true, event_types: ["monitor.incident.resolved"] });
    const audit = await pool.query(
      "SELECT event_type, metadata FROM activity_events WHERE workspace_id = $1 AND entity_id = $2 AND event_type = 'monitor.notification_destination.updated'",
      [fixture.workspaceId, fixture.destinationId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].metadata).toMatchObject({
      eventTypes: ["monitor.incident.resolved"],
      cancelledPendingDeliveries: 1,
    });
    const claimed = await claimIncidentNotificationDeliveries(4, fixture.workspaceId);
    expect(claimed.rows.map((row) => Number(row.id))).toEqual([Number(retained.rows[0].id)]);
  });

  it("releases a claimed delivery for immediate retry when its credential snapshot was rotated", async () => {
    const fixture = await createFixture("credential-rotation-before-send");
    fixtures.push(fixture);
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `credential-rotation:${randomUUID()}`],
    );
    const firstClaim = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(firstClaim.rows).toHaveLength(1);
    await pool.query(
      `UPDATE workspace_notification_destinations
       SET encrypted_secret=$1, key_version='integration-v2'
       WHERE workspace_id=$2 AND id=$3`,
      [Buffer.from("rotated-encrypted-secret"), fixture.workspaceId, fixture.destinationId],
    );

    const decrypted: string[] = [];
    const sent: string[] = [];
    const firstDispatch = await dispatchClaimedIncidentNotificationDeliveries(firstClaim.rows, {
      authorize: authorizeIncidentNotificationDelivery,
      decrypt: () => { decrypted.push("decrypt"); return { url: "https://receiver.example.test/incident" }; },
      send: async () => {
        sent.push("send");
        return { ok: true, statusCode: 204, errorCode: null, responseExcerpt: "" };
      },
      settle: settleIncidentNotificationDelivery,
    });
    expect(firstDispatch).toMatchObject({ claimed: 1, retrying: 1, succeeded: 0, staleSettlements: 0 });
    expect(decrypted).toEqual([]);
    expect(sent).toEqual([]);

    const released = await pool.query(
      "SELECT status, attempt_count, claim_token, claimed_at, last_error_code, available_at <= now() AS immediately_due FROM workspace_notification_deliveries WHERE id=$1",
      [Number(inserted.rows[0].id)],
    );
    expect(released.rows[0]).toMatchObject({
      status: "retrying", attempt_count: 0, claim_token: null, claimed_at: null,
      last_error_code: "destination_credentials_rotated", immediately_due: true,
    });
    const firstAttempt = await pool.query(
      "SELECT attempt_number, budget_attempt_number, status, error_code FROM workspace_notification_delivery_attempts WHERE delivery_id=$1",
      [Number(inserted.rows[0].id)],
    );
    expect(firstAttempt.rows).toEqual([expect.objectContaining({
      attempt_number: 1, budget_attempt_number: 1, status: "abandoned",
      error_code: "destination_credentials_rotated",
    })]);

    const replacementClaim = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(replacementClaim.rows).toHaveLength(1);
    expect(replacementClaim.rows[0]).toMatchObject({ attempt_count: 1, key_version: "integration-v2" });
    const replacementDispatch = await dispatchClaimedIncidentNotificationDeliveries(replacementClaim.rows, {
      authorize: authorizeIncidentNotificationDelivery,
      decrypt: (secret) => {
        expect(secret).toEqual(Buffer.from("rotated-encrypted-secret"));
        return { url: "https://receiver.example.test/incident" };
      },
      send: async () => {
        sent.push("send");
        return { ok: true, statusCode: 204, errorCode: null, responseExcerpt: "" };
      },
      settle: settleIncidentNotificationDelivery,
    });
    expect(replacementDispatch).toMatchObject({ claimed: 1, succeeded: 1, retrying: 0, staleSettlements: 0 });
    expect(sent).toEqual(["send"]);
    const history = await pool.query(
      "SELECT attempt_number, budget_attempt_number, status, error_code FROM workspace_notification_delivery_attempts WHERE delivery_id=$1 ORDER BY attempt_number",
      [Number(inserted.rows[0].id)],
    );
    expect(history.rows).toEqual([
      expect.objectContaining({ attempt_number: 1, budget_attempt_number: 1, status: "abandoned", error_code: "destination_credentials_rotated" }),
      expect.objectContaining({ attempt_number: 2, budget_attempt_number: 1, status: "succeeded", error_code: null }),
    ]);
  });

  it("allows an already-authorized request to finish when disablement commits during transport", async () => {
    const fixture = await createFixture("pre-send-authorized");
    fixtures.push(fixture);
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `pre-send-authorized:${randomUUID()}`],
    );
    const claimed = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(claimed.rows).toHaveLength(1);

    let markSendStarted!: () => void;
    let releaseSend!: () => void;
    const sendStarted = new Promise<void>((resolve) => { markSendStarted = resolve; });
    const sendRelease = new Promise<void>((resolve) => { releaseSend = resolve; });
    let requests = 0;
    const dispatch = dispatchClaimedIncidentNotificationDeliveries(claimed.rows, {
      authorize: authorizeIncidentNotificationDelivery,
      decrypt: () => ({ url: "https://receiver.example.test/incident" }),
      send: async () => {
        requests++;
        markSendStarted();
        await sendRelease;
        return { ok: true, statusCode: 204, errorCode: null, responseExcerpt: "" };
      },
      settle: settleIncidentNotificationDelivery,
    });

    await sendStarted;
    const disabled = await drizzle(pool).transaction((tx) => updateIncidentNotificationDestination(tx, {
      workspaceId: fixture.workspaceId,
      actorUserId: fixture.userId,
      destinationId: fixture.destinationId,
      enabled: false,
    }));
    expect(disabled).toEqual({ kind: "updated", cancelledPendingDeliveries: 0 });
    releaseSend();

    const outcome = await dispatch;
    expect(outcome).toMatchObject({ claimed: 1, succeeded: 1, cancelled: 0, staleSettlements: 0 });
    expect(requests).toBe(1);
    const delivery = await pool.query(
      "SELECT status, claim_token, claimed_at FROM workspace_notification_deliveries WHERE id=$1",
      [Number(inserted.rows[0].id)],
    );
    expect(delivery.rows[0]).toMatchObject({ status: "succeeded", claim_token: null, claimed_at: null });
    const attempt = await pool.query(
      "SELECT status, error_code FROM workspace_notification_delivery_attempts WHERE delivery_id=$1",
      [Number(inserted.rows[0].id)],
    );
    expect(attempt.rows).toEqual([expect.objectContaining({ status: "succeeded", error_code: null })]);
  });

  it("cancels a claimed delivery at the pre-send gate when its destination was disabled", async () => {
    const fixture = await createFixture("pre-send-disabled");
    fixtures.push(fixture);
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `pre-send-disabled:${randomUUID()}`],
    );
    const claimed = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(claimed.rows).toHaveLength(1);
    const claim = claimed.rows[0];
    await pool.query(
      "UPDATE workspace_notification_destinations SET enabled=false WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, fixture.destinationId],
    );

    const sent: string[] = [];
    const decrypted: string[] = [];
    const outcome = await dispatchClaimedIncidentNotificationDeliveries(claimed.rows, {
      authorize: authorizeIncidentNotificationDelivery,
      decrypt: () => { decrypted.push("decrypt"); return { url: "https://receiver.example.test/incident" }; },
      send: async () => {
        sent.push("send");
        return { ok: true, statusCode: 204, errorCode: null, responseExcerpt: "" };
      },
      settle: settleIncidentNotificationDelivery,
    });
    expect(outcome).toMatchObject({ claimed: 1, cancelled: 1, succeeded: 0, staleSettlements: 0 });
    expect(decrypted).toEqual([]);
    expect(sent).toEqual([]);

    const delivery = await pool.query(
      "SELECT status, claim_token, claimed_at, attempt_count, last_error_code FROM workspace_notification_deliveries WHERE id=$1",
      [Number(inserted.rows[0].id)],
    );
    expect(delivery.rows[0]).toMatchObject({
      status: "cancelled", claim_token: null, claimed_at: null,
      attempt_count: 1, last_error_code: "destination_disabled",
    });
    const attempts = await pool.query(
      "SELECT status, error_code, completed_at, duration_ms FROM workspace_notification_delivery_attempts WHERE delivery_id=$1",
      [Number(inserted.rows[0].id)],
    );
    expect(attempts.rows).toHaveLength(1);
    expect(attempts.rows[0]).toMatchObject({ status: "abandoned", error_code: "destination_disabled" });
    expect(attempts.rows[0].completed_at).toBeTruthy();
    expect(attempts.rows[0].duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("skips a locked oldest delivery and claims the next eligible row without blocking", async () => {
    const fixture = await createFixture("skip-locked");
    fixtures.push(fixture);
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES
        ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', 0, 8),
        ($1, $2, 'monitor.incident.opened', $4, '{}'::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, `locked-first-${randomUUID()}`, `unlocked-second-${randomUUID()}`],
    );
    const firstId = Number(inserted.rows[0].id);
    const secondId = Number(inserted.rows[1].id);
    const locker = await pool.connect();
    try {
      await locker.query("BEGIN");
      await locker.query(
        "SELECT id FROM workspace_notification_deliveries WHERE id = $1 FOR UPDATE",
        [firstId],
      );
      const claimed = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
      expect(claimed.rows).toHaveLength(1);
      expect(Number(claimed.rows[0].id)).toBe(secondId);
      await locker.query("COMMIT");
    } catch (error) {
      await locker.query("ROLLBACK");
      throw error;
    } finally {
      locker.release();
    }

    const remaining = await pool.query(
      "SELECT id, status FROM workspace_notification_deliveries WHERE id = $1",
      [firstId],
    );
    expect(Number(remaining.rows[0].id)).toBe(firstId);
    expect(remaining.rows[0].status).toBe("queued");
  });

  it("recovers a claim after the worker process is killed and a replacement process resumes it", async () => {
    const fixture = await createFixture("process-crash-restart");
    fixtures.push(fixture);
    const idempotencyKey = `process-crash:${randomUUID()}`;
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, attempt_count, max_attempts)
       VALUES ($1, $2, 'monitor.incident.opened', $3, $4::jsonb, 'queued', 0, 8)
       RETURNING id`,
      [fixture.workspaceId, fixture.destinationId, idempotencyKey, JSON.stringify({ title: "Worker restart drill" })],
    );
    const deliveryId = Number(inserted.rows[0].id);
    const workerPath = fileURLToPath(new URL("./incident-notification-crash-worker.ts", import.meta.url));
    const worker = spawn(
      process.execPath,
      ["--import", "tsx", workerPath, String(fixture.workspaceId), "--hold"],
      { env: process.env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    worker.stderr.setEncoding("utf8");
    worker.stderr.on("data", (chunk: string) => { stderr += chunk; });
    const workerExit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      worker.once("exit", (code, signal) => resolve({ code, signal }));
    });

    let firstClaim: { deliveryId: number; attemptId: number; claimToken: string };
    try {
      firstClaim = await new Promise<{ deliveryId: number; attemptId: number; claimToken: string }>((resolve, reject) => {
        let output = "";
        const timeout = setTimeout(() => {
          reject(new Error(`notification_crash_worker_claim_timeout:${stderr.slice(0, 500)}`));
        }, 15_000);
        worker.stdout.setEncoding("utf8");
        worker.stdout.on("data", (chunk: string) => {
          output += chunk;
          const newline = output.indexOf("\n");
          if (newline < 0) return;
          clearTimeout(timeout);
          try {
            resolve(JSON.parse(output.slice(0, newline)));
          } catch (error) {
            reject(error);
          }
        });
        worker.once("error", (error) => {
          clearTimeout(timeout);
          reject(error);
        });
        worker.once("exit", (code, signal) => {
          clearTimeout(timeout);
          reject(new Error(`notification_crash_worker_exited_before_claim:${code}:${signal}:${stderr.slice(0, 500)}`));
        });
      });
      expect(firstClaim).toMatchObject({ deliveryId, attemptId: expect.any(Number), claimToken: expect.any(String) });
      expect(worker.exitCode).toBeNull();
      expect(worker.kill("SIGKILL")).toBe(true);
      const killed = await workerExit;
      expect(killed).toMatchObject({ code: null, signal: "SIGKILL" });
    } finally {
      if (worker.exitCode === null && worker.signalCode === null) {
        worker.kill("SIGKILL");
        await workerExit;
      }
    }

    const interrupted = await pool.query(
      `SELECT delivery.status, delivery.claim_token, delivery.attempt_count,
              attempt.status AS attempt_status, attempt.claim_token AS attempt_claim_token
       FROM workspace_notification_deliveries delivery
       JOIN workspace_notification_delivery_attempts attempt
         ON attempt.workspace_id = delivery.workspace_id AND attempt.delivery_id = delivery.id
       WHERE delivery.id = $1 AND attempt.id = $2`,
      [deliveryId, firstClaim.attemptId],
    );
    expect(interrupted.rows[0]).toMatchObject({
      status: "claimed",
      claim_token: firstClaim.claimToken,
      attempt_count: 1,
      attempt_status: "started",
      attempt_claim_token: firstClaim.claimToken,
    });

    // Deterministically advance the persisted lease beyond the production
    // five-minute expiry instead of sleeping during the integration suite.
    await pool.query(
      `UPDATE workspace_notification_deliveries
       SET claimed_at = now() - interval '10 minutes'
       WHERE id = $1 AND status = 'claimed' AND claim_token = $2::uuid`,
      [deliveryId, firstClaim.claimToken],
    );

    // This test process is the replacement worker. It executes the same
    // production claim SQL after the original worker has died.
    const replacementClaim = await claimIncidentNotificationDeliveries(1, fixture.workspaceId);
    expect(replacementClaim.rows).toHaveLength(1);
    const replacement = replacementClaim.rows[0];
    const replacementToken = String(replacement.claim_token);
    expect(replacementToken).not.toBe(firstClaim.claimToken);
    expect(Number(replacement.attempt_id)).not.toBe(firstClaim.attemptId);
    expect(replacement).toMatchObject({ previous_status: "claimed", attempt_count: 2 });

    await expect(settleIncidentNotificationDelivery({
      id: deliveryId,
      claimToken: firstClaim.claimToken,
      status: "succeeded",
      availableAt: null,
      statusCode: 204,
      errorCode: null,
      responseExcerpt: "stale process must not settle",
    })).resolves.toBe(false);

    const sentKeys: string[] = [];
    let receiverSideEffects = 0;
    const dispatchResult = await dispatchClaimedIncidentNotificationDeliveries(
      replacementClaim.rows,
      dispatchDependencies(async (input) => {
        const key = input.headers["x-ox-idempotency-key"];
        expect(key).toMatch(/^[a-f0-9]{64}$/);
        sentKeys.push(key);
        receiverSideEffects++;
        return { ok: true, statusCode: 204, errorCode: null, responseExcerpt: "" };
      }),
    );
    expect(dispatchResult).toMatchObject({ claimed: 1, reclaimed: 1, succeeded: 1, staleSettlements: 0 });
    expect(receiverSideEffects).toBe(1);
    expect(sentKeys).toHaveLength(1);

    const finalDelivery = await pool.query(
      "SELECT status, attempt_count, idempotency_key, claim_token, claimed_at FROM workspace_notification_deliveries WHERE id = $1",
      [deliveryId],
    );
    expect(finalDelivery.rows[0]).toMatchObject({
      status: "succeeded",
      attempt_count: 2,
      idempotency_key: idempotencyKey,
      claim_token: null,
      claimed_at: null,
    });
    const history = await pool.query(
      "SELECT attempt_number, budget_attempt_number, claim_token, status, error_code, status_code FROM workspace_notification_delivery_attempts WHERE delivery_id = $1 ORDER BY attempt_number",
      [deliveryId],
    );
    expect(history.rows).toHaveLength(2);
    expect(history.rows.map((attempt) => [attempt.attempt_number, attempt.budget_attempt_number, attempt.status])).toEqual([
      [1, 1, "abandoned"],
      [2, 2, "succeeded"],
    ]);
    expect(history.rows[0]).toMatchObject({
      claim_token: firstClaim.claimToken,
      error_code: "worker_lease_expired",
      status_code: null,
    });
    expect(history.rows[1]).toMatchObject({
      claim_token: replacementToken,
      error_code: null,
      status_code: 204,
    });
  });


});

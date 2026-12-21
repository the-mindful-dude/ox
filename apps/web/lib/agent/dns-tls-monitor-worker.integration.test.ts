import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

vi.mock("server-only", () => ({}));
vi.mock("./dns-tls-monitor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./dns-tls-monitor")>();
  return {
    ...actual,
    inspectDnsRecords: vi.fn(),
    inspectTlsCertificate: vi.fn(),
  };
});

import { inspectDnsRecords, inspectTlsCertificate } from "./dns-tls-monitor";
import { processDnsTlsMonitors } from "./dns-tls-monitor-worker";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type Fixture = { userId: string; workspaceId: number; automationId: string };

async function createFixture(monitorType: "dns_records" | "tls_certificate"): Promise<Fixture> {
  const userId = `dns_tls_worker_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)', [
    userId, "DNS TLS Worker Integration", `${userId}@example.test`,
  ]);
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    ["DNS TLS Worker Integration", `dns-tls-worker-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const config = monitorType === "dns_records"
    ? { monitorType, hostname: "example.com", recordTypes: ["A"], intervalMinutes: 5, failureThreshold: 1, recoveryThreshold: 1 }
    : { monitorType, hostname: "example.com", warningDays: 30, intervalMinutes: 5, failureThreshold: 1, recoveryThreshold: 1 };
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, status, trigger_type, trigger_config, autonomy, current_version)
     VALUES ($1, $2, $3, 'active', 'monitor_condition', $4::jsonb, 'observe', 1)
     RETURNING id`,
    [workspaceId, userId, `DNS TLS ${monitorType}`, JSON.stringify(config)],
  );
  const automationId = String(automation.rows[0].id);
  const snapshot = {
    id: automationId, workspaceId, version: 1, name: `DNS TLS ${monitorType}`,
    trigger: { type: "monitor_condition", config }, autonomy: "observe",
    workflow: { version: 1, steps: [] },
  };
  await pool.query(
    `INSERT INTO workspace_automation_versions (workspace_id, automation_id, version, snapshot, created_by)
     VALUES ($1, $2, 1, $3::jsonb, $4)`,
    [workspaceId, automationId, JSON.stringify(snapshot), userId],
  );
  return { userId, workspaceId, automationId };
}

async function forceDue(fixture: Fixture) {
  await pool.query(
    `UPDATE workspace_http_monitor_states
     SET last_checked_at = now() - interval '10 minutes'
     WHERE workspace_id = $1 AND automation_id = $2`,
    [fixture.workspaceId, fixture.automationId],
  );
}

async function destroyFixture(fixture: Fixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("DNS/TLS monitor worker PostgreSQL integration", () => {
  const fixtures: Fixture[] = [];

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 8 });
  });

  afterEach(async () => {
    vi.clearAllMocks();
    while (fixtures.length) {
      const fixture = fixtures.pop();
      if (fixture) await destroyFixture(fixture);
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  it("preserves the last DNS baseline through a failed probe and emits both change and recovery events", async () => {
    const fixture = await createFixture("dns_records");
    fixtures.push(fixture);
    const inspectDns = vi.mocked(inspectDnsRecords);
    inspectDns
      .mockResolvedValueOnce({ hostname: "example.com", records: { A: ["203.0.113.10"] }, fingerprint: "dns-fingerprint-a" })
      .mockRejectedValueOnce(new Error("dns_lookup_failed"))
      .mockResolvedValueOnce({ hostname: "example.com", records: { A: ["203.0.113.11"] }, fingerprint: "dns-fingerprint-b" });

    const baseline = await processDnsTlsMonitors(5, fixture.workspaceId);
    expect(baseline).toMatchObject({ checked: 1, enqueued: 0, skipped: 0 });
    let state = await pool.query(
      `SELECT last_condition_met, last_content_hash, consecutive_failure_count, consecutive_recovery_count
       FROM workspace_http_monitor_states WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(state.rows[0]).toMatchObject({ last_condition_met: false, last_content_hash: "dns-fingerprint-a" });

    await forceDue(fixture);
    const failed = await processDnsTlsMonitors(5, fixture.workspaceId);
    expect(failed).toMatchObject({ checked: 1, enqueued: 1, skipped: 0 });
    state = await pool.query(
      `SELECT last_condition_met, last_content_hash, consecutive_failure_count
       FROM workspace_http_monitor_states WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(state.rows[0]).toMatchObject({
      last_condition_met: true,
      last_content_hash: "dns-fingerprint-a",
      consecutive_failure_count: 1,
    });

    await forceDue(fixture);
    const recovered = await processDnsTlsMonitors(5, fixture.workspaceId);
    expect(recovered).toMatchObject({ checked: 1, enqueued: 2, skipped: 0 });

    const signals = await pool.query(
      `SELECT event_type, payload FROM workspace_automation_signals
       WHERE workspace_id = $1 AND automation_id = $2 ORDER BY received_at, event_type`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(signals.rows.map((row) => row.event_type).sort()).toEqual([
      "monitor.condition_cleared", "monitor.condition_met", "monitor.dns_changed",
    ]);
    expect(signals.rows.find((row) => row.event_type === "monitor.dns_changed")?.payload)
      .toMatchObject({ recordFingerprint: "dns-fingerprint-b", conditionMet: false });
    const dispatches = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_automation_dispatches WHERE workspace_id = $1 AND automation_id = $2",
      [fixture.workspaceId, fixture.automationId],
    );
    expect(dispatches.rows[0].count).toBe(3);

    const history = await pool.query(
      `SELECT condition_met FROM workspace_http_monitor_history
       WHERE workspace_id = $1 AND automation_id = $2 ORDER BY checked_at`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(history.rows.map((row) => row.condition_met)).toEqual([false, true, false]);
    const incident = await pool.query(
      `SELECT status, occurrence_count FROM workspace_monitor_incidents
       WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(incident.rows).toHaveLength(1);
    expect(incident.rows[0]).toMatchObject({ status: "resolved", occurrence_count: 1 });
  });

  it("opens and resolves a TLS certificate incident across persisted hysteresis checks", async () => {
    const fixture = await createFixture("tls_certificate");
    fixtures.push(fixture);
    const inspectTls = vi.mocked(inspectTlsCertificate);
    inspectTls
      .mockResolvedValueOnce({
        hostname: "example.com", validFrom: "2026-01-01", validTo: "2026-12-25",
        daysRemaining: 4, expired: false, warning: true, fingerprint: "tls-fingerprint-a",
      })
      .mockResolvedValueOnce({
        hostname: "example.com", validFrom: "2026-01-01", validTo: "2027-06-01",
        daysRemaining: 162, expired: false, warning: false, fingerprint: "tls-fingerprint-b",
      });

    const opened = await processDnsTlsMonitors(5, fixture.workspaceId);
    expect(opened).toMatchObject({ checked: 1, enqueued: 1, skipped: 0 });
    let incident = await pool.query(
      `SELECT status, severity, occurrence_count FROM workspace_monitor_incidents
       WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(incident.rows).toHaveLength(1);
    expect(incident.rows[0]).toMatchObject({ status: "open", severity: "warning", occurrence_count: 1 });

    await forceDue(fixture);
    const recovered = await processDnsTlsMonitors(5, fixture.workspaceId);
    expect(recovered).toMatchObject({ checked: 1, enqueued: 1, skipped: 0 });
    incident = await pool.query(
      `SELECT status, resolved_at FROM workspace_monitor_incidents
       WHERE workspace_id = $1 AND automation_id = $2`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(incident.rows[0].status).toBe("resolved");
    expect(incident.rows[0].resolved_at).not.toBeNull();
    const history = await pool.query(
      `SELECT condition_met FROM workspace_http_monitor_history
       WHERE workspace_id = $1 AND automation_id = $2 ORDER BY checked_at`,
      [fixture.workspaceId, fixture.automationId],
    );
    expect(history.rows.map((row) => row.condition_met)).toEqual([true, false]);
  });

  it("rejects invalid workspace scopes instead of silently running a global scan", async () => {
    await expect(processDnsTlsMonitors(5, 0)).rejects.toThrow("dns_tls_monitor_workspace_id_invalid");
    await expect(processDnsTlsMonitors(5, Number.NaN)).rejects.toThrow("dns_tls_monitor_workspace_id_invalid");
  });
});

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/node-postgres";
import { createAlertSuppression, createMaintenanceWindow, updateMaintenanceRule } from "./incident-maintenance-persistence";
import { createIncidentRunbook, updateIncidentRunbook } from "./incident-runbook-persistence";
import { disableIncidentOnCallRotation } from "./incident-rotation-persistence";
import { setIncidentSloEnabled, updateIncidentSloConfiguration } from "./incident-slo-persistence";
import { buildIncidentServiceMetricsQuery } from "./incident-analytics-read-model";
import { buildMonitorServiceCatalogQuery } from "./monitor-service-catalog-read-model";
import { settleIncidentNotificationDelivery } from "./incident-notification-settlement";
import { claimIncidentNotificationDeliveries } from "./incident-notification-claims";
import { getAutomationWorkerHealthSnapshot } from "./automation-worker-health-read-model";
import { workspaceMonitorOnCallRotations, workspaceMonitorSlos } from "@/lib/db/schema";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type IncidentFixture = {
  userId: string;
  workspaceId: number;
  automationId: string;
  incidentId: string;
  runbookId: string;
};

async function createFixture(label: string): Promise<IncidentFixture> {
  const userId = `incident_tenant_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, `Incident Tenant ${label}`, `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Incident Tenant ${label}`, `incident-tenant-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );
  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, autonomy, current_version)
     VALUES ($1, $2, $3, 'Incident tenant fixture', 'active', 'monitor_condition', 'observe', 1)
     RETURNING id`,
    [workspaceId, userId, `Incident monitor ${label}`],
  );
  const automationId = String(automation.rows[0].id);
  await pool.query(
    "UPDATE workspace_automations SET trigger_config=jsonb_build_object('monitorType','http_endpoint') WHERE workspace_id=$1 AND id=$2",
    [workspaceId, automationId],
  );
  const runbook = await pool.query(
    `INSERT INTO workspace_monitor_runbooks
      (workspace_id, automation_id, title, body_markdown, created_by)
     VALUES ($1, $2, $3, 'Check the monitored service and restore availability.', $4)
     RETURNING id`,
    [workspaceId, automationId, `Runbook ${label}`, userId],
  );
  const incident = await pool.query(
    `INSERT INTO workspace_monitor_incidents
      (workspace_id, automation_id, fingerprint, title, correlation_key, runbook_id, runbook_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
     RETURNING id`,
    [workspaceId, automationId, `fingerprint:${randomUUID()}`, `Incident ${label}`,
      `title:incident-${randomUUID()}`, runbook.rows[0].id,
      JSON.stringify({ title: `Runbook ${label}`, body: "Pinned snapshot" })],
  );
  return {
    userId,
    workspaceId,
    automationId,
    incidentId: String(incident.rows[0].id),
    runbookId: String(runbook.rows[0].id),
  };
}

async function destroyFixture(fixture: IncidentFixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("incident operations tenant-boundary PostgreSQL integration", () => {
  const fixtures: IncidentFixture[] = [];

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

  it("keeps incident and probe analytics joined to the same workspace and automation", async () => {
    const owner = await createFixture("analytics-owner");
    const other = await createFixture("analytics-other");
    fixtures.push(owner, other);

    await pool.query(
      `INSERT INTO workspace_http_monitor_history
        (workspace_id, automation_id, condition_met, status_code, latency_ms)
       VALUES ($1, $2, true, 200, 125), ($3, $4, false, 503, 900)`,
      [owner.workspaceId, owner.automationId, other.workspaceId, other.automationId],
    );

    const query = new PgDialect().sqlToQuery(
      buildIncidentServiceMetricsQuery(owner.workspaceId, 30),
    );
    const result = await pool.query(query.sql, query.params);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({
      automationId: owner.automationId,
      total: 1,
      active: 1,
      checks: 1,
      available_checks: 1,
      server_error_checks: 0,
    });
  });
  it("commits maintenance records with audit events and rejects cross-workspace mutations", async () => {
    const owner = await createFixture("maintenance-owner");
    const other = await createFixture("maintenance-other");
    fixtures.push(owner, other);
    const database = drizzle(pool);
    const startsAt = new Date(Date.now() + 60_000);
    const endsAt = new Date(Date.now() + 120_000);
    const created = await database.transaction((tx) => createMaintenanceWindow(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, automationId: other.automationId,
      name: "Other workspace maintenance", reason: "Tenant boundary integration test",
      startsAt, endsAt, suppressNotifications: true, suppressEscalations: true,
    }));
    expect(created).toMatchObject({ name: "Other workspace maintenance", enabled: true });
    const suppression = await database.transaction((tx) => createAlertSuppression(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, automationId: other.automationId,
      severity: "warning", reason: "Tenant boundary integration test", startsAt, endsAt,
    }));
    expect(suppression).toMatchObject({ reason: "Tenant boundary integration test", severity: "warning", enabled: true });
    const crossWorkspaceUpdate = await database.transaction((tx) => updateMaintenanceRule(tx, {
      workspaceId: owner.workspaceId, actorUserId: owner.userId, kind: "window",
      id: String(created?.id), enabled: false, operation: "updated",
    }));
    expect(crossWorkspaceUpdate).toBeNull();
    const sameWorkspaceUpdate = await database.transaction((tx) => updateMaintenanceRule(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, kind: "window",
      id: String(created?.id), enabled: false, operation: "updated",
    }));
    expect(sameWorkspaceUpdate).toMatchObject({ enabled: false });
    const disabledSuppression = await database.transaction((tx) => updateMaintenanceRule(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, kind: "suppression",
      id: String(suppression?.id), enabled: false, operation: "disabled",
    }));
    expect(disabledSuppression).toMatchObject({ enabled: false });
    const persisted = await pool.query(
      "SELECT enabled FROM workspace_monitor_maintenance_windows WHERE workspace_id=$1 AND id=$2::uuid",
      [other.workspaceId, created?.id],
    );
    expect(persisted.rows[0]).toMatchObject({ enabled: false });
    const audit = await pool.query(
      "SELECT entity_type, entity_id FROM activity_events WHERE workspace_id=$1 AND entity_type IN ('monitor_maintenance_window','monitor_alert_suppression','window','suppression') ORDER BY id",
      [other.workspaceId],
    );
    expect(audit.rows).toHaveLength(4);
    expect(audit.rows.every((event: { entity_id: string | null }) => Boolean(event.entity_id))).toBe(true);
    expect(audit.rows.map((event: { entity_id: string }) => event.entity_id)).toEqual(expect.arrayContaining([String(created?.id), String(suppression?.id)]));
  });

  it("commits runbook lifecycle changes with entity-linked audit events and enforces workspace scope", async () => {
    const owner = await createFixture("runbook-owner");
    const other = await createFixture("runbook-other");
    fixtures.push(owner, other);
    const database = drizzle(pool);
    const created = await database.transaction((tx) => createIncidentRunbook(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, automationId: other.automationId,
      title: "Transactional runbook", markdown: "Inspect the service and restore it.", severity: "warning",
    }));
    expect(created).toMatchObject({ title: "Transactional runbook", severity: "warning", enabled: true });
    const crossWorkspace = await database.transaction((tx) => updateIncidentRunbook(tx, {
      workspaceId: owner.workspaceId, actorUserId: owner.userId, id: String(created?.id), enabled: false,
    }));
    expect(crossWorkspace).toBeNull();
    const updated = await database.transaction((tx) => updateIncidentRunbook(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, id: String(created?.id),
      title: "Updated runbook", markdown: "Inspect logs, mitigate, and verify recovery.", severity: "critical",
    }));
    expect(updated).toMatchObject({ title: "Updated runbook", severity: "critical" });
    const disabled = await database.transaction((tx) => updateIncidentRunbook(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, id: String(created?.id), enabled: false,
    }));
    expect(disabled).toMatchObject({ enabled: false });
    const audit = await pool.query(
      "SELECT event_type, entity_id FROM activity_events WHERE workspace_id=$1 AND entity_type='monitor_runbook' ORDER BY id",
      [other.workspaceId],
    );
    expect(audit.rows).toHaveLength(3);
    expect(audit.rows.every((event: { entity_id: string | null }) => event.entity_id === String(created?.id))).toBe(true);
    expect(audit.rows.map((event: { event_type: string }) => event.event_type)).toEqual([
      "monitor.runbook.created", "monitor.runbook.updated", "monitor.runbook.disabled",
    ]);
  });

  it("disables on-call rotations with an atomic, workspace-scoped audit event", async () => {
    const owner = await createFixture("rotation-owner");
    const other = await createFixture("rotation-other");
    fixtures.push(owner, other);
    const database = drizzle(pool);
    const [rotation] = await database.insert(workspaceMonitorOnCallRotations).values({
      workspaceId: other.workspaceId, name: "Primary on-call", rotationIntervalMinutes: 480,
      createdBy: other.userId,
    }).returning({ id: workspaceMonitorOnCallRotations.id });
    expect(rotation).toBeDefined();
    const crossWorkspace = await database.transaction((tx) => disableIncidentOnCallRotation(tx, {
      workspaceId: owner.workspaceId, actorUserId: owner.userId, rotationId: rotation!.id,
    }));
    expect(crossWorkspace).toBeNull();
    const disabled = await database.transaction((tx) => disableIncidentOnCallRotation(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, rotationId: rotation!.id,
    }));
    expect(disabled?.id).toBe(rotation!.id);
    const persisted = await pool.query(
      "SELECT enabled FROM workspace_monitor_on_call_rotations WHERE workspace_id=$1 AND id=$2",
      [other.workspaceId, rotation!.id],
    );
    expect(persisted.rows[0]).toMatchObject({ enabled: false });
    const audit = await pool.query(
      "SELECT event_type, entity_id FROM activity_events WHERE workspace_id=$1 AND entity_type='on_call_rotation' ORDER BY id",
      [other.workspaceId],
    );
    expect(audit.rows).toEqual([{
      event_type: "monitor.on_call_rotation.disabled", entity_id: rotation!.id,
    }]);
  });

  it("enables and disables SLOs with workspace-scoped atomic audit events", async () => {
    const owner = await createFixture("slo-toggle-owner");
    const other = await createFixture("slo-toggle-other");
    fixtures.push(owner, other);
    const database = drizzle(pool);
    const [slo] = await database.insert(workspaceMonitorSlos).values({
      workspaceId: other.workspaceId, automationId: other.automationId, name: "Availability objective",
      sliType: "availability", objectiveBasisPoints: 9990, rollingWindowDays: 30,
      createdBy: other.userId,
    }).returning({ id: workspaceMonitorSlos.id });
    expect(slo).toBeDefined();
    const crossWorkspace = await database.transaction((tx) => setIncidentSloEnabled(tx, {
      workspaceId: owner.workspaceId, actorUserId: owner.userId, sloId: slo!.id, enabled: false,
    }));
    expect(crossWorkspace).toBeNull();
    const disabled = await database.transaction((tx) => setIncidentSloEnabled(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, sloId: slo!.id, enabled: false,
    }));
    expect(disabled).toMatchObject({ id: slo!.id, enabled: false });
    const enabled = await database.transaction((tx) => setIncidentSloEnabled(tx, {
      workspaceId: other.workspaceId, actorUserId: other.userId, sloId: slo!.id, enabled: true,
    }));
    expect(enabled).toMatchObject({ id: slo!.id, enabled: true });
    const audit = await pool.query(
      "SELECT event_type, entity_id, metadata FROM activity_events WHERE workspace_id=$1 AND entity_type='monitor_slo' ORDER BY id",
      [other.workspaceId],
    );
    expect(audit.rows).toHaveLength(2);
    expect(audit.rows.map((event: { metadata: { enabled: boolean } }) => event.metadata.enabled)).toEqual([false, true]);
    expect(audit.rows.every((event: { entity_id: string }) => event.entity_id === slo!.id)).toBe(true);
    const leakedAudit = await pool.query(
      "SELECT id FROM activity_events WHERE workspace_id=$1 AND entity_id=$2",
      [owner.workspaceId, slo!.id],
    );
    expect(leakedAudit.rows).toHaveLength(0);
  });
  
  it("updates SLO configuration under monitor eligibility locks and records before/after audit snapshots", async () => {
    const owner=await createFixture("slo-config-owner");
    const other=await createFixture("slo-config-other");
    fixtures.push(owner,other);
    const database=drizzle(pool);
    const [slo]=await database.insert(workspaceMonitorSlos).values({
      workspaceId:owner.workspaceId,automationId:owner.automationId,name:"Availability objective",
      sliType:"availability",objectiveBasisPoints:9990,rollingWindowDays:30,createdBy:owner.userId,
    }).returning({id:workspaceMonitorSlos.id});
    expect(slo).toBeDefined();
    const configuration={
      workspaceId:owner.workspaceId,actorUserId:owner.userId,sloId:slo!.id,automationId:owner.automationId,
      name:"Availability objective v2",sliType:"availability" as const,objectiveBasisPoints:9995,
      rollingWindowDays:90,latencyThresholdMs:null,warningBudgetPercent:40,criticalBudgetPercent:75,
      fastBurnRateThresholdMilli:15000,slowBurnRateThresholdMilli:7000,
      fastBurnMinimumSamples:8,slowBurnMinimumSamples:25,excludeMaintenance:true,
    };
    const crossWorkspace=await database.transaction(tx=>updateIncidentSloConfiguration(tx,{...configuration,workspaceId:other.workspaceId}));
    expect(crossWorkspace).toEqual({kind:"not_found"});
    const updated=await database.transaction(tx=>updateIncidentSloConfiguration(tx,configuration));
    expect(updated).toEqual({kind:"updated",id:slo!.id});
    const audit=await pool.query("SELECT metadata FROM activity_events WHERE workspace_id=$1 AND entity_type='monitor_slo' AND entity_id=$2",[owner.workspaceId,slo!.id]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].metadata).toMatchObject({
      previous:{automationId:owner.automationId,objectiveBasisPoints:9990,rollingWindowDays:30},
      current:{automationId:owner.automationId,objectiveBasisPoints:9995,rollingWindowDays:90},stateReset:true,
    });
    const persisted=await pool.query("SELECT name,objective_basis_points,rolling_window_days FROM workspace_monitor_slos WHERE workspace_id=$1 AND id=$2",[owner.workspaceId,slo!.id]);
    expect(persisted.rows[0]).toEqual({name:"Availability objective v2",objective_basis_points:9995,rolling_window_days:90});
  });

  it("keeps service catalog incident aggregates inside the requested workspace", async () => {
    const owner = await createFixture("service-catalog-owner");
    const other = await createFixture("service-catalog-other");
    fixtures.push(owner, other);
    for (const [fixture, name, slug] of [[owner, "Owner service", "owner"], [other, "Other service", "other"]] as const) {
      const serviceId = randomUUID();
      await pool.query(
        "INSERT INTO workspace_monitor_services (id, workspace_id, name, slug, tier, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
        [serviceId, fixture.workspaceId, name, slug + "-" + serviceId.slice(0, 8), "standard", fixture.userId],
      );
      await pool.query(
        "INSERT INTO workspace_monitor_service_monitors (workspace_id, service_id, automation_id, relationship) VALUES ($1, $2, $3, $4)",
        [fixture.workspaceId, serviceId, fixture.automationId, "primary"],
      );
    }

    const query = new PgDialect().sqlToQuery(buildMonitorServiceCatalogQuery(owner.workspaceId));
    const result = await pool.query(query.sql, query.params);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ name: "Owner service", monitorCount: 1, activeIncidents: 1, resolvedIncidents: 0 });
  });
  it("rejects an incident that combines one workspace with another workspace's automation", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_incidents
        (workspace_id, automation_id, fingerprint, title)
       VALUES ($1, $2, $3, 'Cross-workspace incident')`,
      [first.workspaceId, second.automationId, `cross:${randomUUID()}`],
    )).rejects.toMatchObject({ code: "23503" });

    const incidents = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_incidents WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(incidents.rows[0].count).toBe(1);
  });

  it("rejects an incident timeline event whose workspace does not own the incident", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_incident_events
        (workspace_id, incident_id, event_type, summary)
       VALUES ($1, $2, 'acknowledged', 'Forged cross-workspace timeline event')`,
      [first.workspaceId, second.incidentId],
    )).rejects.toMatchObject({ code: "23503" });

    const events = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_incident_events WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(events.rows[0].count).toBe(0);
  });

  it("rejects replacing an incident runbook with a runbook from another workspace", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      "UPDATE workspace_monitor_incidents SET runbook_id = $1 WHERE workspace_id = $2 AND id = $3",
      [second.runbookId, first.workspaceId, first.incidentId],
    )).rejects.toMatchObject({ code: "23503" });

    const incident = await pool.query(
      "SELECT runbook_id FROM workspace_monitor_incidents WHERE workspace_id = $1 AND id = $2",
      [first.workspaceId, first.incidentId],
    );
    expect(incident.rows[0].runbook_id).toBe(first.runbookId);
  });

  it("rejects a maintenance window tied to another workspace's automation", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_maintenance_windows
        (workspace_id, automation_id, name, starts_at, ends_at, created_by)
       VALUES ($1, $2, 'Foreign maintenance window', now(), now() + interval '1 hour', $3)`,
      [first.workspaceId, second.automationId, first.userId],
    )).rejects.toMatchObject({ code: "23503" });

    const windows = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_maintenance_windows WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(windows.rows[0].count).toBe(0);
  });

  it("rejects an on-call rotation member who is not a member of the rotation workspace", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);
    const rotation = await pool.query(
      `INSERT INTO workspace_monitor_on_call_rotations
        (workspace_id, name, rotation_interval_minutes, created_by)
       VALUES ($1, 'Primary rotation', 60, $2) RETURNING id`,
      [first.workspaceId, first.userId],
    );

    await expect(pool.query(
      `INSERT INTO workspace_monitor_on_call_rotation_members
        (workspace_id, rotation_id, user_id, position)
       VALUES ($1, $2, $3, 1)`,
      [first.workspaceId, rotation.rows[0].id, second.userId],
    )).rejects.toMatchObject({ code: "23503" });

    const members = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_on_call_rotation_members WHERE workspace_id = $1 AND rotation_id = $2",
      [first.workspaceId, rotation.rows[0].id],
    );
    expect(members.rows[0].count).toBe(0);
  });
  it("rejects escalation steps that name a member from another workspace", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_escalation_steps
        (workspace_id, step_order, after_minutes, minimum_severity, recipient_type, recipient_user_id)
       VALUES ($1, 1, 60, 'warning', 'member', $2)`,
      [first.workspaceId, second.userId],
    )).rejects.toMatchObject({ code: "23503" });

    const steps = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_escalation_steps WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(steps.rows[0].count).toBe(0);
  });

  it("rejects escalation-run recipients from another workspace", async () => {
    const first = await createFixture("first");
    const second = await createFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_incident_escalation_runs
        (workspace_id, incident_id, step_id, recipient_type, recipient_user_id, recipient_user_ids)
       VALUES ($1, $2, $3, 'member', $4, ARRAY[$4]::text[])`,
      [first.workspaceId, first.incidentId, randomUUID(), second.userId],
    )).rejects.toMatchObject({ code: "23503" });

    const runs = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_incident_escalation_runs WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(runs.rows[0].count).toBe(0);
  });

  it("removes a configured member escalation step and clears historical direct recipient IDs when membership is removed", async () => {
    const fixture = await createFixture("membership-removal");
    fixtures.push(fixture);
    const step = await pool.query(
      `INSERT INTO workspace_monitor_escalation_steps
        (workspace_id, step_order, after_minutes, minimum_severity, recipient_type, recipient_user_id)
       VALUES ($1, 1, 60, 'warning', 'member', $2)
       RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    await pool.query(
      `INSERT INTO workspace_monitor_incident_escalation_runs
        (workspace_id, incident_id, step_id, recipient_type, recipient_user_id, recipient_user_ids)
       VALUES ($1, $2, $3, 'member', $4, ARRAY[$4]::text[])`,
      [fixture.workspaceId, fixture.incidentId, step.rows[0].id, fixture.userId],
    );

    await pool.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [fixture.workspaceId, fixture.userId],
    );

    const steps = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_escalation_steps WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, step.rows[0].id],
    );
    expect(steps.rows[0].count).toBe(0);

    const run = await pool.query(
      "SELECT recipient_user_id, recipient_user_ids FROM workspace_monitor_incident_escalation_runs WHERE workspace_id = $1 AND incident_id = $2",
      [fixture.workspaceId, fixture.incidentId],
    );
    expect(run.rows[0].recipient_user_id).toBeNull();
    expect(run.rows[0].recipient_user_ids).toEqual([fixture.userId]);
  });


  it("rejects alert suppressions that reference another workspace's automation", async () => {
    const first = await createFixture("suppression-owner");
    const second = await createFixture("suppression-foreign");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_alert_suppressions
        (workspace_id, automation_id, severity, reason, starts_at, ends_at, created_by)
       VALUES ($1, $2, 'warning', 'Cross-workspace suppression', now(), now() + interval '1 hour', $3)`,
      [first.workspaceId, second.automationId, first.userId],
    )).rejects.toMatchObject({ code: "23503" });

    const suppressions = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_alert_suppressions WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(suppressions.rows[0].count).toBe(0);
  });

  it("atomically disables a destination, cancels pending deliveries and leaves in-flight settlement fenced", async () => {
    const fixture = await createFixture("destination-disable-atomicity");
    fixtures.push(fixture);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id, name, provider, endpoint_url, encrypted_secret, key_version)
       VALUES ($1, 'Disable atomically', 'webhook', 'https://example.test/disable', $2, 'test-v1')
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const destinationId = destination.rows[0].id;
    const deliveries = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, claim_token, claimed_at)
       VALUES
        ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', NULL, NULL),
        ($1, $2, 'monitor.incident.opened', $4, '{}'::jsonb, 'retrying', NULL, NULL),
        ($1, $2, 'monitor.incident.opened', $5, '{}'::jsonb, 'claimed', gen_random_uuid(), now()),
        ($1, $2, 'monitor.incident.opened', $6, '{}'::jsonb, 'succeeded', NULL, NULL)
       RETURNING id, status`,
      [fixture.workspaceId, destinationId, `queued:${randomUUID()}`, `retrying:${randomUUID()}`, `claimed:${randomUUID()}`, `succeeded:${randomUUID()}`],
    );

    const disableClient = await pool.connect();
    const claimClient = await pool.connect();
    try {
      await disableClient.query("BEGIN");
      await disableClient.query(
        "UPDATE workspace_notification_destinations SET enabled = false, updated_at = now() WHERE workspace_id = $1 AND id = $2",
        [fixture.workspaceId, destinationId],
      );
      await disableClient.query(
        `UPDATE workspace_notification_deliveries
         SET status = 'cancelled', claim_token = NULL, claimed_at = NULL, updated_at = now()
         WHERE workspace_id = $1 AND destination_id = $2 AND status IN ('queued', 'retrying')`,
        [fixture.workspaceId, destinationId],
      );
      await disableClient.query(
        `INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
         VALUES ($1, $2, 'monitor.notification_destination.disabled', 'notification_destination', $3,
           'Incident notification destination disabled', $4::jsonb)`,
        [fixture.workspaceId, fixture.userId, destinationId, JSON.stringify({ cancelledPendingDeliveries: 2 })],
      );

      // The worker cannot claim from a destination while its disable transaction
      // holds the destination row lock, even though the old row version is visible.
      const concurrentClaim = await claimClient.query(
        `SELECT delivery.id
         FROM workspace_notification_deliveries delivery
         JOIN workspace_notification_destinations destination
           ON destination.workspace_id = delivery.workspace_id AND destination.id = delivery.destination_id
         WHERE delivery.workspace_id = $1 AND delivery.destination_id = $2
           AND delivery.status IN ('queued', 'retrying') AND destination.enabled = true
         FOR UPDATE SKIP LOCKED`,
        [fixture.workspaceId, destinationId],
      );
      expect(concurrentClaim.rows).toHaveLength(0);
      await disableClient.query("COMMIT");
    } catch (error) {
      await disableClient.query("ROLLBACK");
      throw error;
    } finally {
      disableClient.release();
      claimClient.release();
    }

    const persisted = await pool.query(
      `SELECT status, claim_token, claimed_at
       FROM workspace_notification_deliveries
       WHERE workspace_id = $1 AND destination_id = $2
       ORDER BY id`,
      [fixture.workspaceId, destinationId],
    );
    expect(persisted.rows.map((row) => row.status)).toEqual(["cancelled", "cancelled", "claimed", "succeeded"]);
    expect(persisted.rows[0].claim_token).toBeNull();
    expect(persisted.rows[1].claimed_at).toBeNull();
    expect(persisted.rows[2].claim_token).not.toBeNull();

    const audit = await pool.query(
      `SELECT metadata FROM activity_events
       WHERE workspace_id = $1 AND entity_type = 'notification_destination' AND entity_id = $2
         AND event_type = 'monitor.notification_destination.disabled'`,
      [fixture.workspaceId, destinationId],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].metadata).toEqual({ cancelledPendingDeliveries: 2 });
  });

  it("cancels pending deliveries when a destination is disabled through PATCH and does not revive them on re-enable", async () => {
    const fixture = await createFixture("destination-patch-disable");
    fixtures.push(fixture);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id, name, provider, endpoint_url, encrypted_secret, key_version, enabled)
       VALUES ($1, 'Patch disable', 'webhook', 'https://example.test/patch-disable', $2, 'test-v1', true)
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const destinationId = destination.rows[0].id;
    await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload, status, claim_token, claimed_at)
       VALUES
        ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb, 'queued', NULL, NULL),
        ($1, $2, 'monitor.incident.opened', $4, '{}'::jsonb, 'retrying', NULL, NULL),
        ($1, $2, 'monitor.incident.opened', $5, '{}'::jsonb, 'claimed', gen_random_uuid(), now())`,
      [fixture.workspaceId, destinationId, `patch-queued:${randomUUID()}`, `patch-retrying:${randomUUID()}`, `patch-claimed:${randomUUID()}`],
    );

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "UPDATE workspace_notification_destinations SET enabled=false,updated_at=now() WHERE workspace_id=$1 AND id=$2",
        [fixture.workspaceId, destinationId],
      );
      const cancelled = await client.query(
        `UPDATE workspace_notification_deliveries
         SET status='cancelled',claim_token=NULL,claimed_at=NULL,updated_at=now()
         WHERE workspace_id=$1 AND destination_id=$2 AND status IN ('queued','retrying')
         RETURNING id`,
        [fixture.workspaceId, destinationId],
      );
      expect(cancelled.rows).toHaveLength(2);
      await client.query(
        `INSERT INTO activity_events (workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
         VALUES ($1,$2,'monitor.notification_destination.disabled','notification_destination',$3,
           'Incident notification destination disabled',$4::jsonb)`,
        [fixture.workspaceId, fixture.userId, destinationId, JSON.stringify({ enabled: false, cancelledPendingDeliveries: 2 })],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    await pool.query(
      "UPDATE workspace_notification_destinations SET enabled=true,updated_at=now() WHERE workspace_id=$1 AND id=$2",
      [fixture.workspaceId, destinationId],
    );
    const states = await pool.query(
      "SELECT status FROM workspace_notification_deliveries WHERE workspace_id=$1 AND destination_id=$2 ORDER BY id",
      [fixture.workspaceId, destinationId],
    );
    expect(states.rows.map((row) => row.status)).toEqual(["cancelled", "cancelled", "claimed"]);
    const audit = await pool.query(
      `SELECT event_type,metadata FROM activity_events
       WHERE workspace_id=$1 AND entity_type='notification_destination' AND entity_id=$2
       ORDER BY id DESC LIMIT 1`,
      [fixture.workspaceId, destinationId],
    );
    expect(audit.rows[0]).toEqual({
      event_type: "monitor.notification_destination.disabled",
      metadata: { enabled: false, cancelledPendingDeliveries: 2 },
    });
  });

  it("aggregates notification delivery health within the owning workspace", async () => {
    const fixture = await createFixture("delivery-health-summary");
    fixtures.push(fixture);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version,enabled)
       VALUES ($1,'Health summary','webhook','https://example.test/health',$2,'test-v1',true)
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const destinationId = destination.rows[0].id;
    await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,available_at,claimed_at,claim_token)
       VALUES
        ($1,$2,'monitor.incident.opened',$3,'{}','queued',now()-interval '2 minutes',NULL,NULL),
        ($1,$2,'monitor.incident.opened',$4,'{}','retrying',now()+interval '10 minutes',NULL,NULL),
        ($1,$2,'monitor.incident.opened',$5,'{}','claimed',now(),now()-interval '6 minutes',gen_random_uuid()),
        ($1,$2,'monitor.incident.opened',$6,'{}','dead_lettered',now(),NULL,NULL)`,
      [fixture.workspaceId,destinationId,...["queued","retrying","claimed","dead"].map((label)=>`${label}:${randomUUID()}`)],
    );
    const summary = await pool.query(
      `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='queued')::int AS queued,
        count(*) FILTER (WHERE status='retrying')::int AS retrying,
        count(*) FILTER (WHERE status='claimed')::int AS claimed,
        count(*) FILTER (WHERE status='dead_lettered')::int AS dead_lettered,
        count(*) FILTER (WHERE status IN ('queued','retrying') AND available_at<=now())::int AS due,
        count(*) FILTER (WHERE status='claimed' AND claimed_at<now()-interval '5 minutes')::int AS expired_claims
       FROM workspace_notification_deliveries WHERE workspace_id=$1`,
      [fixture.workspaceId],
    );
    expect(summary.rows[0]).toMatchObject({
      total: 4, queued: 1, retrying: 1, claimed: 1, dead_lettered: 1, due: 1, expired_claims: 1,
    });
    const isolated = await pool.query(
      "SELECT count(*)::int AS total FROM workspace_notification_deliveries WHERE workspace_id=$1",
      [fixture.workspaceId + 999999],
    );
    expect(isolated.rows[0].total).toBe(0);
  });

  it("rejects notification deliveries that reference another workspace's destination", async () => {
    const first = await createFixture("delivery-owner");
    const second = await createFixture("delivery-foreign-destination");
    fixtures.push(first, second);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id, name, provider, endpoint_url, encrypted_secret, key_version)
       VALUES ($1, 'Foreign webhook', 'webhook', 'https://example.test/hook', $2, 'test-v1')
       RETURNING id`,
      [second.workspaceId, Buffer.from("test-encrypted-secret")],
    );

    await expect(pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, idempotency_key, payload)
       VALUES ($1, $2, 'monitor.incident.opened', $3, '{}'::jsonb)`,
      [first.workspaceId, destination.rows[0].id, `cross-destination:${randomUUID()}`],
    )).rejects.toMatchObject({ code: "23503" });

    const deliveries = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_notification_deliveries WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(deliveries.rows[0].count).toBe(0);
  });

  it("rejects notification deliveries that combine one workspace with another workspace's incident", async () => {
    const first = await createFixture("delivery-incident-owner");
    const second = await createFixture("delivery-foreign-incident");
    fixtures.push(first, second);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id, name, provider, endpoint_url, encrypted_secret, key_version)
       VALUES ($1, 'Local webhook', 'webhook', 'https://example.test/local-hook', $2, 'test-v1')
       RETURNING id`,
      [first.workspaceId, Buffer.from("test-encrypted-secret")],
    );

    await expect(pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id, destination_id, event_type, incident_id, idempotency_key, payload)
       VALUES ($1, $2, 'monitor.incident.opened', $3, $4, '{}'::jsonb)`,
      [first.workspaceId, destination.rows[0].id, second.incidentId, `cross-incident:${randomUUID()}`],
    )).rejects.toMatchObject({ code: "23503" });

    const deliveries = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_notification_deliveries WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(deliveries.rows[0].count).toBe(0);
  });


  it("rejects escalation steps that name a rotation from another workspace", async () => {
    const first = await createFixture("rotation-step-owner");
    const second = await createFixture("rotation-step-foreign");
    fixtures.push(first, second);
    const rotation = await pool.query(
      `INSERT INTO workspace_monitor_on_call_rotations
        (workspace_id, name, rotation_interval_minutes, created_by)
       VALUES ($1, 'Foreign rotation', 60, $2)
       RETURNING id`,
      [second.workspaceId, second.userId],
    );

    await expect(pool.query(
      `INSERT INTO workspace_monitor_escalation_steps
        (workspace_id, step_order, after_minutes, minimum_severity, recipient_type, recipient_rotation_id)
       VALUES ($1, 1, 60, 'warning', 'on_call_rotation', $2)`,
      [first.workspaceId, rotation.rows[0].id],
    )).rejects.toMatchObject({ code: "23503" });

    const steps = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_escalation_steps WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(steps.rows[0].count).toBe(0);
  });

  it("rejects escalation-run records that reference another workspace's rotation", async () => {
    const first = await createFixture("rotation-run-owner");
    const second = await createFixture("rotation-run-foreign");
    fixtures.push(first, second);
    const rotation = await pool.query(
      `INSERT INTO workspace_monitor_on_call_rotations
        (workspace_id, name, rotation_interval_minutes, created_by)
       VALUES ($1, 'Foreign run rotation', 60, $2)
       RETURNING id`,
      [second.workspaceId, second.userId],
    );

    await expect(pool.query(
      `INSERT INTO workspace_monitor_incident_escalation_runs
        (workspace_id, incident_id, step_id, recipient_type, recipient_rotation_id, recipient_user_ids)
       VALUES ($1, $2, $3, 'on_call_rotation', $4, ARRAY[$5]::text[])`,
      [first.workspaceId, first.incidentId, randomUUID(), rotation.rows[0].id, first.userId],
    )).rejects.toMatchObject({ code: "23503" });

    const runs = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_incident_escalation_runs WHERE workspace_id = $1 AND incident_id = $2",
      [first.workspaceId, first.incidentId],
    );
    expect(runs.rows[0].count).toBe(0);
  });

  it("clears a deleted rotation reference from an escalation run while preserving its resolved recipient snapshot", async () => {
    const fixture = await createFixture("rotation-run-deletion");
    fixtures.push(fixture);
    const rotation = await pool.query(
      `INSERT INTO workspace_monitor_on_call_rotations
        (workspace_id, name, rotation_interval_minutes, created_by)
       VALUES ($1, 'Historical rotation', 60, $2)
       RETURNING id`,
      [fixture.workspaceId, fixture.userId],
    );
    await pool.query(
      `INSERT INTO workspace_monitor_incident_escalation_runs
        (workspace_id, incident_id, step_id, recipient_type, recipient_rotation_id, recipient_user_ids)
       VALUES ($1, $2, $3, 'on_call_rotation', $4, ARRAY[$5]::text[])`,
      [fixture.workspaceId, fixture.incidentId, randomUUID(), rotation.rows[0].id, fixture.userId],
    );

    await pool.query(
      "DELETE FROM workspace_monitor_on_call_rotations WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, rotation.rows[0].id],
    );

    const run = await pool.query(
      "SELECT recipient_rotation_id, recipient_user_ids FROM workspace_monitor_incident_escalation_runs WHERE workspace_id = $1 AND incident_id = $2",
      [fixture.workspaceId, fixture.incidentId],
    );
    expect(run.rows[0].recipient_rotation_id).toBeNull();
    expect(run.rows[0].recipient_user_ids).toEqual([fixture.userId]);
  });

  it("rejects incident actor identities from another workspace and clears actor attribution when membership is removed", async () => {
    const first = await createFixture("actor-owner");
    const second = await createFixture("actor-foreign");
    fixtures.push(first, second);

    await expect(pool.query(
      `UPDATE workspace_monitor_incidents
       SET acknowledged_by = $1, assigned_to = $1, resolved_by = $1
       WHERE workspace_id = $2 AND id = $3`,
      [second.userId, first.workspaceId, first.incidentId],
    )).rejects.toMatchObject({ code: "23503" });

    const localMemberId = `incident_actor_member_${randomUUID().replaceAll("-", "")}`;
    await pool.query(
      'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
      [localMemberId, "Incident actor member", `${localMemberId}@example.test`],
    );
    await pool.query(
      "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [first.workspaceId, localMemberId],
    );
    await pool.query(
      `UPDATE workspace_monitor_incidents
       SET acknowledged_by = $1, assigned_to = $1, resolved_by = $1
       WHERE workspace_id = $2 AND id = $3`,
      [localMemberId, first.workspaceId, first.incidentId],
    );

    await pool.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [first.workspaceId, localMemberId],
    );

    const incident = await pool.query(
      `SELECT acknowledged_by, assigned_to, resolved_by
       FROM workspace_monitor_incidents WHERE workspace_id = $1 AND id = $2`,
      [first.workspaceId, first.incidentId],
    );
    expect(incident.rows[0]).toEqual({
      acknowledged_by: null,
      assigned_to: null,
      resolved_by: null,
    });
    await pool.query('DELETE FROM "user" WHERE id = $1', [localMemberId]);
  });

  it("rejects workspace policy updates attributed to a user outside that workspace", async () => {
    const first = await createFixture("policy-owner");
    const second = await createFixture("policy-foreign");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_policies (workspace_id, updated_by)
       VALUES ($1, $2)`,
      [first.workspaceId, second.userId],
    )).rejects.toMatchObject({ code: "23503" });
  });

  it("rejects cross-workspace actor attribution across monitoring resources", async () => {
    const first = await createFixture("actor-resource-owner");
    const second = await createFixture("actor-resource-foreign");
    fixtures.push(first, second);
    const starts = new Date(Date.now() + 60_000);
    const ends = new Date(Date.now() + 3_600_000);
    const attempts = [
      pool.query(`INSERT INTO workspace_monitor_runbooks (workspace_id,title,body_markdown,created_by,updated_by) VALUES ($1,'Foreign runbook','Runbook',$2,$2)`, [first.workspaceId, second.userId]),
      pool.query(`INSERT INTO workspace_monitor_maintenance_windows (workspace_id,name,starts_at,ends_at,created_by) VALUES ($1,'Foreign window',$3,$4,$2)`, [first.workspaceId, second.userId, starts, ends]),
      pool.query(`INSERT INTO workspace_monitor_maintenance_schedules (workspace_id,name,timezone,recurrence,local_start_time,duration_minutes,starts_on,created_by) VALUES ($1,'Foreign schedule','UTC','daily','03:00',60,CURRENT_DATE,$2)`, [first.workspaceId, second.userId]),
      pool.query(`INSERT INTO workspace_monitor_alert_suppressions (workspace_id,reason,starts_at,ends_at,created_by) VALUES ($1,'Foreign suppression',$3,$4,$2)`, [first.workspaceId, second.userId, starts, ends]),
      pool.query(`INSERT INTO workspace_notification_destinations (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version,created_by) VALUES ($1,'Foreign destination','webhook','https://example.test/hook',$3,'test-v1',$2)`, [first.workspaceId, second.userId, Buffer.from("test-secret")]),
      pool.query(`INSERT INTO workspace_monitor_on_call_rotations (workspace_id,name,rotation_interval_minutes,created_by) VALUES ($1,'Foreign rotation',60,$2)`, [first.workspaceId, second.userId]),
      pool.query(`INSERT INTO workspace_monitor_incident_events (workspace_id,incident_id,event_type,actor_user_id,summary) VALUES ($1,$2,'acknowledged',$3,'Foreign event')`, [first.workspaceId, first.incidentId, second.userId]),
      pool.query(`INSERT INTO workspace_monitor_incident_escalation_runs (workspace_id,incident_id,step_id,recipient_type,recipient_user_id) VALUES ($1,$2,$3,'member',$4)`, [first.workspaceId, first.incidentId, randomUUID(), second.userId]),
    ];
    const results = await Promise.allSettled(attempts);
    expect(results.every((result) => result.status === "rejected" && (result.reason as { code?: string }).code === "23503")).toBe(true);
  });

  it("lets concurrent notification workers claim distinct deliveries without waiting on each other", async () => {
    const fixture = await createFixture("delivery-parallel-claims");
    fixtures.push(fixture);
    const destinations = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version)
       VALUES
        ($1,'Parallel destination one','webhook','https://example.test/one',$2,'test-v1'),
        ($1,'Parallel destination two','webhook','https://example.test/two',$2,'test-v1')
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status)
       VALUES
        ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'queued'),
        ($1,$4,'monitor.incident.opened',$5,'{}'::jsonb,'queued')`,
      [fixture.workspaceId,destinations.rows[0].id,randomUUID(),destinations.rows[1].id,randomUUID()],
    );

    const firstWorker = await pool.connect();
    const secondWorker = await pool.connect();
    const claimSql = `WITH candidates AS (
      SELECT q.id
      FROM workspace_notification_deliveries q
      JOIN workspace_notification_destinations destination
        ON destination.workspace_id=q.workspace_id AND destination.id=q.destination_id
      WHERE q.workspace_id=$1 AND q.status IN ('queued','retrying') AND q.available_at <= now() AND destination.enabled=true
      ORDER BY q.available_at ASC,q.id ASC
      LIMIT 1
      FOR UPDATE OF q,destination SKIP LOCKED
    ), updated AS (
      UPDATE workspace_notification_deliveries d
      SET status='claimed',claimed_at=now(),claim_token=gen_random_uuid(),
          attempt_count=d.attempt_count+1,updated_at=now()
      FROM candidates c WHERE d.id=c.id
      RETURNING d.id,d.claim_token
    )
    SELECT * FROM updated`;
    try {
      await firstWorker.query("BEGIN");
      await secondWorker.query("BEGIN");
      const firstClaim = await firstWorker.query(claimSql, [fixture.workspaceId]);
      const secondClaim = await secondWorker.query(claimSql, [fixture.workspaceId]);
      expect(firstClaim.rows).toHaveLength(1);
      expect(secondClaim.rows).toHaveLength(1);
      expect(secondClaim.rows[0].id).not.toBe(firstClaim.rows[0].id);
      expect(secondClaim.rows[0].claim_token).not.toBe(firstClaim.rows[0].claim_token);
      await firstWorker.query("COMMIT");
      await secondWorker.query("COMMIT");
    } catch (error) {
      await firstWorker.query("ROLLBACK");
      await secondWorker.query("ROLLBACK");
      throw error;
    } finally {
      firstWorker.release();
      secondWorker.release();
    }

    const claimed = await pool.query(
      `SELECT status,claim_token FROM workspace_notification_deliveries
       WHERE workspace_id=$1 ORDER BY id`,
      [fixture.workspaceId],
    );
    expect(claimed.rows).toHaveLength(2);
    expect(claimed.rows.every((row) => row.status === "claimed" && row.claim_token)).toBe(true);
  });

  it("reclaims an expired notification lease with a new fencing token and rejects the abandoned worker", async () => {
    const fixture = await createFixture("delivery-lease-recovery");
    fixtures.push(fixture);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version)
       VALUES ($1,'Lease recovery destination','webhook','https://example.test/hook',$2,'test-v1')
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const abandonedToken = randomUUID();
    const delivery = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,attempt_count,claim_token,claimed_at)
       VALUES ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'claimed',1,$4,now() - interval '10 minutes')
       RETURNING id,idempotency_key`,
      [fixture.workspaceId,destination.rows[0].id,randomUUID(),abandonedToken],
    );
    const deliveryId = Number(delivery.rows[0].id);
    const stableIdempotencyKey = String(delivery.rows[0].idempotency_key);

    const reclaimed = await pool.query(
      `WITH candidates AS (
         SELECT q.id, q.status AS previous_status
         FROM workspace_notification_deliveries q
         JOIN workspace_notification_destinations destination
           ON destination.workspace_id=q.workspace_id AND destination.id=q.destination_id
         WHERE (
           (q.status IN ('queued','retrying') AND q.available_at <= now() AND destination.enabled=true)
           OR (q.status='claimed' AND q.claimed_at < now() - interval '5 minutes')
         )
           AND q.id=$1
         ORDER BY q.available_at ASC,q.id ASC
         LIMIT 4
         FOR UPDATE OF q,destination SKIP LOCKED
       ), updated AS (
         UPDATE workspace_notification_deliveries d
         SET status='claimed',claimed_at=now(),claim_token=gen_random_uuid(),
             attempt_count=d.attempt_count+1,updated_at=now()
         FROM candidates c WHERE d.id=c.id
         RETURNING d.*,c.previous_status
       )
       SELECT * FROM updated WHERE id=$1`,
      [deliveryId],
    );
    expect(reclaimed.rows).toHaveLength(1);
    expect(reclaimed.rows[0].previous_status).toBe("claimed");
    expect(reclaimed.rows[0].claim_token).not.toBe(abandonedToken);
    expect(reclaimed.rows[0].attempt_count).toBe(2);
    expect(reclaimed.rows[0].idempotency_key).toBe(stableIdempotencyKey);
    const currentToken = String(reclaimed.rows[0].claim_token);
    await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status)
       VALUES ($1, $2, 2, 2, $3::uuid, 'started')`,
      [fixture.workspaceId, deliveryId, currentToken],
    );

    const abandonedSettlement = await settleIncidentNotificationDelivery({
      id: deliveryId, claimToken: abandonedToken, status: "succeeded",
      availableAt: null, statusCode: 204, errorCode: null, responseExcerpt: "late response from abandoned worker",
    });
    expect(abandonedSettlement).toBe(false);

    const currentSettlement = await settleIncidentNotificationDelivery({
      id: deliveryId, claimToken: currentToken, status: "succeeded",
      availableAt: null, statusCode: 204, errorCode: null, responseExcerpt: "accepted after recovery",
    });
    expect(currentSettlement).toBe(true);

    const finalState = await pool.query(
      `SELECT status,claim_token,claimed_at,attempt_count,response_excerpt
       FROM workspace_notification_deliveries WHERE id=$1`,
      [deliveryId],
    );
    expect(finalState.rows[0]).toEqual({
      status: "succeeded", claim_token: null, claimed_at: null,
      attempt_count: 2, response_excerpt: "accepted after recovery",
    });
  });

  it("prevents stale delivery workers from overwriting the current attempt's destination status", async () => {
    const fixture = await createFixture("delivery-claim-fencing");
    fixtures.push(fixture);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version)
       VALUES ($1,'Fenced destination','webhook','https://example.test/hook',$2,'test-v1')
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const oldClaim = randomUUID();
    const currentClaim = randomUUID();
    const delivery = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,attempt_count,claim_token,claimed_at)
       VALUES ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'claimed',2,$4,now())
       RETURNING id`,
      [fixture.workspaceId,destination.rows[0].id,randomUUID(),currentClaim],
    );
    const deliveryId = Number(delivery.rows[0].id);
    await pool.query(
      `INSERT INTO workspace_notification_delivery_attempts
        (workspace_id, delivery_id, attempt_number, budget_attempt_number, claim_token, status)
       VALUES ($1, $2, 2, 2, $3::uuid, 'started')`,
      [fixture.workspaceId, deliveryId, currentClaim],
    );

    const staleSettlement = await settleIncidentNotificationDelivery({
      id: deliveryId, claimToken: oldClaim, status: "dead_lettered",
      availableAt: null, statusCode: 403, errorCode: "remote_rejected", responseExcerpt: "stale worker",
    });
    expect(staleSettlement).toBe(false);

    const afterStale = await pool.query(
      `SELECT d.status,d.claim_token,n.last_delivery_status
       FROM workspace_notification_deliveries d
       JOIN workspace_notification_destinations n
         ON n.workspace_id=d.workspace_id AND n.id=d.destination_id
       WHERE d.id=$1`,
      [deliveryId],
    );
    expect(afterStale.rows[0]).toEqual({
      status: "claimed", claim_token: currentClaim, last_delivery_status: null,
    });

    const currentSettlement = await settleIncidentNotificationDelivery({
      id: deliveryId, claimToken: currentClaim, status: "succeeded",
      availableAt: null, statusCode: 204, errorCode: null, responseExcerpt: "accepted",
    });
    expect(currentSettlement).toBe(true);

    const staleAfterSuccess = await settleIncidentNotificationDelivery({
      id: deliveryId, claimToken: oldClaim, status: "dead_lettered",
      availableAt: null, statusCode: 403, errorCode: "remote_rejected", responseExcerpt: "late stale worker",
    });
    expect(staleAfterSuccess).toBe(false);

    const finalState = await pool.query(
      `SELECT d.status,d.claim_token,d.claimed_at,d.last_status_code,d.response_excerpt,
              n.last_delivery_status
       FROM workspace_notification_deliveries d
       JOIN workspace_notification_destinations n
         ON n.workspace_id=d.workspace_id AND n.id=d.destination_id
       WHERE d.id=$1`,
      [deliveryId],
    );
    expect(finalState.rows[0]).toEqual({
      status: "succeeded", claim_token: null, claimed_at: null,
      last_status_code: 204, response_excerpt: "accepted", last_delivery_status: "succeeded",
    });
  });

  it("preserves operational records and recipient snapshots when an attributed member leaves", async () => {
    const fixture = await createFixture("actor-removal");
    fixtures.push(fixture);
    const memberId = `monitor_actor_member_${randomUUID().replaceAll("-", "")}`;
    await pool.query('INSERT INTO "user" (id,name,email) VALUES ($1,$2,$3)', [memberId, "Monitoring actor", `${memberId}@example.test`]);
    await pool.query("INSERT INTO workspace_members (workspace_id,user_id,role) VALUES ($1,$2,'member')", [fixture.workspaceId, memberId]);
    const starts = new Date(Date.now() + 60_000), ends = new Date(Date.now() + 3_600_000);
    const ids = await Promise.all([
      pool.query(`INSERT INTO workspace_monitor_runbooks (workspace_id,title,body_markdown,created_by,updated_by) VALUES ($1,'Member runbook','Body',$2,$2) RETURNING id`, [fixture.workspaceId, memberId]),
      pool.query(`INSERT INTO workspace_monitor_maintenance_windows (workspace_id,name,starts_at,ends_at,created_by) VALUES ($1,'Member window',$3,$4,$2) RETURNING id`, [fixture.workspaceId, memberId, starts, ends]),
      pool.query(`INSERT INTO workspace_monitor_maintenance_schedules (workspace_id,name,timezone,recurrence,local_start_time,duration_minutes,starts_on,created_by) VALUES ($1,'Member schedule','UTC','daily','03:00',60,CURRENT_DATE,$2) RETURNING id`, [fixture.workspaceId, memberId]),
      pool.query(`INSERT INTO workspace_monitor_alert_suppressions (workspace_id,reason,starts_at,ends_at,created_by) VALUES ($1,'Member suppression',$3,$4,$2) RETURNING id`, [fixture.workspaceId, memberId, starts, ends]),
      pool.query(`INSERT INTO workspace_notification_destinations (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version,created_by) VALUES ($1,'Member destination','webhook','https://example.test/hook',$3,'test-v1',$2) RETURNING id`, [fixture.workspaceId, memberId, Buffer.from("test-secret")]),
      pool.query(`INSERT INTO workspace_monitor_on_call_rotations (workspace_id,name,rotation_interval_minutes,created_by) VALUES ($1,'Member rotation',60,$2) RETURNING id`, [fixture.workspaceId, memberId]),
      pool.query(`INSERT INTO workspace_monitor_incident_events (workspace_id,incident_id,event_type,actor_user_id,summary) VALUES ($1,$2,'acknowledged',$3,'Member event') RETURNING id`, [fixture.workspaceId, fixture.incidentId, memberId]),
      pool.query(`INSERT INTO workspace_monitor_incident_escalation_runs (workspace_id,incident_id,step_id,recipient_type,recipient_user_id,recipient_user_ids) VALUES ($1,$2,$3,'member',$4,ARRAY[$4]::text[]) RETURNING id`, [fixture.workspaceId, fixture.incidentId, randomUUID(), memberId]),
    ]);
    await pool.query("DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", [fixture.workspaceId, memberId]);
    const checks = await Promise.all([
      pool.query("SELECT created_by,updated_by FROM workspace_monitor_runbooks WHERE id=$1", [ids[0].rows[0].id]),
      pool.query("SELECT created_by FROM workspace_monitor_maintenance_windows WHERE id=$1", [ids[1].rows[0].id]),
      pool.query("SELECT created_by FROM workspace_monitor_maintenance_schedules WHERE id=$1", [ids[2].rows[0].id]),
      pool.query("SELECT created_by FROM workspace_monitor_alert_suppressions WHERE id=$1", [ids[3].rows[0].id]),
      pool.query("SELECT created_by FROM workspace_notification_destinations WHERE id=$1", [ids[4].rows[0].id]),
      pool.query("SELECT created_by FROM workspace_monitor_on_call_rotations WHERE id=$1", [ids[5].rows[0].id]),
      pool.query("SELECT actor_user_id FROM workspace_monitor_incident_events WHERE id=$1", [ids[6].rows[0].id]),
      pool.query("SELECT recipient_user_id,recipient_user_ids FROM workspace_monitor_incident_escalation_runs WHERE id=$1", [ids[7].rows[0].id]),
    ]);
    expect(checks.map((result) => result.rows[0])).toEqual([
      { created_by: null, updated_by: null }, { created_by: null }, { created_by: null },
      { created_by: null }, { created_by: null }, { created_by: null },
      { actor_user_id: null }, { recipient_user_id: null, recipient_user_ids: [memberId] },
    ]);
    await pool.query('DELETE FROM "user" WHERE id=$1', [memberId]);
  });

  it("clears stale lease metadata when cancelling pending deliveries without touching in-flight claims", async () => {
    const fixture = await createFixture("delivery-cancel-lease-cleanup");
    fixtures.push(fixture);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version)
       VALUES ($1,'Cancellation destination','webhook','https://example.test/cancel',$2,'test-v1')
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const queuedToken = randomUUID();
    const claimedToken = randomUUID();
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,claim_token,claimed_at)
       VALUES
        ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'queued',$4,now()),
        ($1,$2,'monitor.incident.opened',$5,'{}'::jsonb,'claimed',$6,now())
       RETURNING id,status`,
      [fixture.workspaceId,destination.rows[0].id,randomUUID(),queuedToken,randomUUID(),claimedToken],
    );
    const queuedId = Number(inserted.rows.find((row) => row.status === "queued")!.id);
    const claimedId = Number(inserted.rows.find((row) => row.status === "claimed")!.id);

    await pool.query(
      `UPDATE workspace_notification_deliveries
       SET status='cancelled',claim_token=NULL,claimed_at=NULL,updated_at=now()
       WHERE workspace_id=$1 AND destination_id=$2 AND status IN ('queued','retrying')`,
      [fixture.workspaceId,destination.rows[0].id],
    );

    const states = await pool.query(
      `SELECT id,status,claim_token,claimed_at
       FROM workspace_notification_deliveries WHERE id = ANY($1::bigint[])
       ORDER BY id`,
      [[queuedId,claimedId]],
    );
    const byId = new Map(states.rows.map((row) => [Number(row.id), row]));
    expect(byId.get(queuedId)).toMatchObject({ status: "cancelled", claim_token: null, claimed_at: null });
    expect(byId.get(claimedId)).toMatchObject({ status: "claimed", claim_token: claimedToken });
    expect(byId.get(claimedId)?.claimed_at).not.toBeNull();
  });

  it("expedites an eligible retry without resetting its attempt budget or idempotency key", async () => {
    const fixture = await createFixture("delivery-retry-now");
    fixtures.push(fixture);
    const destination = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version)
       VALUES ($1,'Retry-now destination','webhook','https://example.test/retry-now',$2,'test-v1')
       RETURNING id`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const stableKey = `delivery-retry-now:${randomUUID()}`;
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,attempt_count,
         available_at,last_status_code,last_error_code,response_excerpt)
       VALUES ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'retrying',3,
         now() + interval '2 hours',503,'remote_server_error','temporary provider outage')
       RETURNING id`,
      [fixture.workspaceId,destination.rows[0].id,stableKey],
    );
    const deliveryId = Number(inserted.rows[0].id);

    const eligible = await pool.query(
      `SELECT destination.enabled,delivery.status
       FROM workspace_notification_deliveries delivery
       JOIN workspace_notification_destinations destination
         ON destination.workspace_id=delivery.workspace_id AND destination.id=delivery.destination_id
       WHERE delivery.id=$1 AND delivery.workspace_id=$2
       FOR UPDATE OF delivery,destination`,
      [deliveryId,fixture.workspaceId],
    );
    expect(eligible.rows[0]).toEqual({ enabled: true, status: "retrying" });

    await pool.query(
      `UPDATE workspace_notification_deliveries
       SET status='queued',available_at=now(),claimed_at=NULL,claim_token=NULL,updated_at=now()
       WHERE id=$1 AND workspace_id=$2 AND status='retrying'`,
      [deliveryId,fixture.workspaceId],
    );
    const state = await pool.query(
      `SELECT status,attempt_count,idempotency_key,available_at,last_status_code,last_error_code,response_excerpt
       FROM workspace_notification_deliveries WHERE id=$1`,
      [deliveryId],
    );
    expect(state.rows[0]).toMatchObject({
      status: "queued", attempt_count: 3, idempotency_key: stableKey,
      last_status_code: 503, last_error_code: "remote_server_error",
      response_excerpt: "temporary provider outage",
    });
    expect(new Date(state.rows[0].available_at).getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("terminalizes exhausted worker leases and cancels expired claims for disabled destinations", async () => {
    const fixture = await createFixture("delivery-lease-recovery-bounds");
    fixtures.push(fixture);
    const destinations = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version,enabled)
       VALUES
        ($1,'Enabled recovery destination','webhook','https://example.test/recovery',$2,'test-v1',true),
        ($1,'Disabled recovery destination','webhook','https://example.test/disabled',$2,'test-v1',false)
       RETURNING id,name,enabled`,
      [fixture.workspaceId, Buffer.from("test-encrypted-secret")],
    );
    const enabledId = destinations.rows.find((row) => row.enabled)!.id;
    const disabledDestinationId = destinations.rows.find((row) => !row.enabled)!.id;
    const exhaustedToken = randomUUID();
    const recoverableToken = randomUUID();
    const disabledToken = randomUUID();
    const inserted = await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,attempt_count,max_attempts,
         available_at,claimed_at,claim_token)
       VALUES
        ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'claimed',8,8,now() - interval '10 minutes',now() - interval '10 minutes',$4),
        ($1,$2,'monitor.incident.opened',$5,'{}'::jsonb,'claimed',7,8,now() - interval '9 minutes',now() - interval '9 minutes',$6),
        ($1,$7,'monitor.incident.opened',$8,'{}'::jsonb,'claimed',2,8,now() - interval '8 minutes',now() - interval '8 minutes',$9)
       RETURNING id,claim_token`,
      [fixture.workspaceId,enabledId,randomUUID(),exhaustedToken,randomUUID(),recoverableToken,disabledDestinationId,randomUUID(),disabledToken],
    );
    const idByToken = new Map(inserted.rows.map((row) => [row.claim_token, Number(row.id)]));
    const exhaustedId = idByToken.get(exhaustedToken)!;
    const recoverableId = idByToken.get(recoverableToken)!;
    const disabledId = idByToken.get(disabledToken)!;
    const ids = [exhaustedId,recoverableId,disabledId];

    const recovered = await claimIncidentNotificationDeliveries(10, fixture.workspaceId);
    expect(recovered.rows).toHaveLength(3);

    const states = await pool.query(
      `SELECT id,status,attempt_count,claim_token,claimed_at,last_error_code
       FROM workspace_notification_deliveries WHERE id=ANY($1::bigint[])`,
      [ids],
    );
    const byId = new Map(states.rows.map((row) => [Number(row.id),row]));
    const staleSettlement = (id: number, claimToken: string) => settleIncidentNotificationDelivery({
      id, claimToken, status: "succeeded", availableAt: null,
      statusCode: 200, errorCode: null, responseExcerpt: "late worker completion",
    });
    await expect(staleSettlement(exhaustedId, exhaustedToken)).resolves.toBe(false);
    await expect(staleSettlement(recoverableId, recoverableToken)).resolves.toBe(false);
    await expect(staleSettlement(disabledId, disabledToken)).resolves.toBe(false);
    expect(byId.get(exhaustedId)).toMatchObject({
      status:"dead_lettered",attempt_count:8,claim_token:null,claimed_at:null,
      last_error_code:"worker_lease_expired_attempts_exhausted",
    });
    expect(byId.get(recoverableId)).toMatchObject({ status:"claimed",attempt_count:8 });
    expect(byId.get(recoverableId)?.claim_token).not.toBe(recoverableToken);
    expect(byId.get(recoverableId)?.claimed_at).not.toBeNull();
    expect(byId.get(disabledId)).toMatchObject({
      status:"cancelled",attempt_count:2,claim_token:null,claimed_at:null,last_error_code:"destination_disabled",
    });
  });

  it("reports notification queue lifecycle metrics without leaking another workspace's deliveries", async () => {
    const fixture = await createFixture("notification-health-owner");
    const other = await createFixture("notification-health-other");
    fixtures.push(fixture, other);
    const destinationRows = await pool.query(
      `INSERT INTO workspace_notification_destinations
        (workspace_id,name,provider,endpoint_url,encrypted_secret,key_version,enabled)
       VALUES
        ($1,'Health destination','webhook','https://example.test/health',$3,'test-v1',true),
        ($2,'Other workspace destination','webhook','https://example.test/other',$3,'test-v1',true)
       RETURNING id,workspace_id`,
      [fixture.workspaceId,other.workspaceId,Buffer.from("test-encrypted-secret")],
    );
    const destinationId = destinationRows.rows.find((row) => Number(row.workspace_id) === fixture.workspaceId)!.id;
    const otherDestinationId = destinationRows.rows.find((row) => Number(row.workspace_id) === other.workspaceId)!.id;
    await pool.query(
      `INSERT INTO workspace_notification_deliveries
        (workspace_id,destination_id,event_type,idempotency_key,payload,status,attempt_count,max_attempts,
         available_at,claimed_at,claim_token,last_error_code,delivered_at,created_at,updated_at)
       VALUES
        ($1,$2,'monitor.incident.opened',$3,'{}'::jsonb,'queued',0,8,now()-interval '3 minutes',NULL,NULL,NULL,NULL,now()-interval '2 hours',now()-interval '2 hours'),
        ($1,$2,'monitor.incident.opened',$4,'{}'::jsonb,'retrying',2,8,now()+interval '10 minutes',NULL,NULL,'remote_server_error',NULL,now()-interval '90 minutes',now()-interval '90 minutes'),
        ($1,$2,'monitor.incident.opened',$5,'{}'::jsonb,'claimed',3,8,now()-interval '20 minutes',now()-interval '20 minutes',gen_random_uuid(),NULL,NULL,now()-interval '30 minutes',now()-interval '20 minutes'),
        ($1,$2,'monitor.incident.opened',$6,'{}'::jsonb,'succeeded',1,8,now()-interval '1 hour',NULL,NULL,NULL,now()-interval '1 hour',now()-interval '1 hour',now()-interval '1 hour'),
        ($1,$2,'monitor.incident.opened',$7,'{}'::jsonb,'dead_lettered',8,8,now()-interval '50 minutes',NULL,NULL,'worker_lease_expired_attempts_exhausted',NULL,now()-interval '50 minutes',now()-interval '50 minutes'),
        ($1,$2,'monitor.incident.opened',$8,'{}'::jsonb,'cancelled',0,8,now()-interval '40 minutes',NULL,NULL,'destination_disabled',NULL,now()-interval '40 minutes',now()-interval '40 minutes'),
        ($9,$10,'monitor.incident.opened',$11,'{}'::jsonb,'queued',0,8,now()-interval '5 minutes',NULL,NULL,NULL,NULL,now()-interval '5 minutes',now()-interval '5 minutes')`,
      [fixture.workspaceId,destinationId,randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID(),randomUUID(),
        other.workspaceId,otherDestinationId,randomUUID()],
    );

    const snapshot = await getAutomationWorkerHealthSnapshot(fixture.workspaceId);
    expect(snapshot.queues.notifications).toMatchObject({
      total:6,queued:1,due:1,retrying:1,retry_due:0,claimed:1,expired_claims:1,
      succeeded:1,dead_lettered:1,exhausted_worker_leases:1,cancelled:1,
    });
    expect(Number(snapshot.queues.notifications.oldest_waiting_age_seconds)).toBeGreaterThanOrEqual(7_000);
    expect(Number(snapshot.queues.notifications.oldest_due_age_seconds)).toBeGreaterThanOrEqual(170);
    expect(Number(snapshot.queues.notifications.oldest_claim_age_seconds)).toBeGreaterThanOrEqual(1_100);
    expect(snapshot.queues.notifications.next_or_overdue_at).not.toBeNull();
    expect(snapshot.queues.notifications.oldest_claimed_at).not.toBeNull();
    expect(snapshot.queues.notifications.last_succeeded_at).not.toBeNull();
    expect(snapshot.queues.notifications.last_dead_lettered_at).not.toBeNull();
  });

});

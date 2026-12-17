import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const integration = describe.skipIf(!databaseUrl);
let pool: Pool;

type WorkspaceFixture = {
  userId: string;
  workspaceId: number;
  serviceId: string;
  automationId: string;
};

async function createWorkspaceFixture(label: string): Promise<WorkspaceFixture> {
  const userId = `service_catalog_it_${randomUUID().replaceAll("-", "")}`;
  await pool.query(
    'INSERT INTO "user" (id, name, email) VALUES ($1, $2, $3)',
    [userId, `Service Catalog ${label}`, `${userId}@example.test`],
  );
  const workspace = await pool.query(
    "INSERT INTO workspaces (name, slug, owner_user_id) VALUES ($1, $2, $3) RETURNING id",
    [`Service Catalog ${label}`, `service-catalog-${randomUUID()}`, userId],
  );
  const workspaceId = Number(workspace.rows[0].id);
  await pool.query(
    "INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')",
    [workspaceId, userId],
  );

  const automation = await pool.query(
    `INSERT INTO workspace_automations
      (workspace_id, created_by, name, description, status, trigger_type, autonomy, current_version)
     VALUES ($1, $2, $3, 'Tenant boundary fixture', 'active', 'monitor_condition', 'observe', 1)
     RETURNING id`,
    [workspaceId, userId, `Service monitor ${label}`],
  );
  const automationId = String(automation.rows[0].id);
  const service = await pool.query(
    `INSERT INTO workspace_monitor_services
      (workspace_id, name, slug, description, tier, owner_user_id, created_by)
     VALUES ($1, $2, $3, '', 'standard', $4, $4)
     RETURNING id`,
    [workspaceId, `Service ${label}`, `service-${randomUUID()}`, userId],
  );

  return { userId, workspaceId, serviceId: String(service.rows[0].id), automationId };
}

async function destroyFixture(fixture: WorkspaceFixture) {
  await pool.query("DELETE FROM workspaces WHERE id = $1", [fixture.workspaceId]);
  await pool.query('DELETE FROM "user" WHERE id = $1', [fixture.userId]);
}

integration("service catalog tenant-boundary PostgreSQL integration", () => {
  const fixtures: WorkspaceFixture[] = [];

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

  it("rejects monitor links that substitute an automation from another workspace", async () => {
    const first = await createWorkspaceFixture("first");
    const second = await createWorkspaceFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_service_monitors
        (workspace_id, service_id, automation_id, relationship)
       VALUES ($1, $2, $3, 'primary')`,
      [first.workspaceId, first.serviceId, second.automationId],
    )).rejects.toMatchObject({ code: "23503" });

    const links = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_service_monitors WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(links.rows[0].count).toBe(0);
  });

  it("rejects dependencies that substitute a service from another workspace", async () => {
    const first = await createWorkspaceFixture("first");
    const second = await createWorkspaceFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      `INSERT INTO workspace_monitor_service_dependencies
        (workspace_id, service_id, depends_on_service_id, relationship)
       VALUES ($1, $2, $3, 'depends_on')`,
      [first.workspaceId, first.serviceId, second.serviceId],
    )).rejects.toMatchObject({ code: "23503" });

    const dependencies = await pool.query(
      "SELECT count(*)::int AS count FROM workspace_monitor_service_dependencies WHERE workspace_id = $1",
      [first.workspaceId],
    );
    expect(dependencies.rows[0].count).toBe(0);
  });

  it("rejects assigning a service owner who is not a member of that workspace", async () => {
    const first = await createWorkspaceFixture("first");
    const second = await createWorkspaceFixture("second");
    fixtures.push(first, second);

    await expect(pool.query(
      "UPDATE workspace_monitor_services SET owner_user_id = $1 WHERE workspace_id = $2 AND id = $3",
      [second.userId, first.workspaceId, first.serviceId],
    )).rejects.toMatchObject({ code: "23514" });

    const owner = await pool.query(
      "SELECT owner_user_id FROM workspace_monitor_services WHERE workspace_id = $1 AND id = $2",
      [first.workspaceId, first.serviceId],
    );
    expect(owner.rows[0].owner_user_id).toBe(first.userId);
  });

  it("clears service ownership when the owning workspace membership is removed", async () => {
    const fixture = await createWorkspaceFixture("membership-removal");
    fixtures.push(fixture);

    await pool.query(
      "DELETE FROM workspace_members WHERE workspace_id = $1 AND user_id = $2",
      [fixture.workspaceId, fixture.userId],
    );

    const service = await pool.query(
      "SELECT owner_user_id FROM workspace_monitor_services WHERE workspace_id = $1 AND id = $2",
      [fixture.workspaceId, fixture.serviceId],
    );
    expect(service.rows[0].owner_user_id).toBeNull();
  });

  it("does not update a service when its ID is addressed through another workspace scope", async () => {
    const first = await createWorkspaceFixture("first");
    const second = await createWorkspaceFixture("second");
    fixtures.push(first, second);

    const result = await pool.query(
      `UPDATE workspace_monitor_services
       SET name = 'Cross-workspace overwrite'
       WHERE workspace_id = $1 AND id = $2
       RETURNING id`,
      [first.workspaceId, second.serviceId],
    );
    expect(result.rowCount).toBe(0);

    const unchanged = await pool.query(
      "SELECT name FROM workspace_monitor_services WHERE workspace_id = $1 AND id = $2",
      [second.workspaceId, second.serviceId],
    );
    expect(unchanged.rows[0].name).toBe("Service second");
  });
});

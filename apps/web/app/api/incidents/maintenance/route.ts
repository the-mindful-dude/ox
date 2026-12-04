import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { validateMaintenanceWindow } from "@/lib/agent/incident-operations-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canManage = (role: string) => role === "owner" || role === "admin";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const [windows, suppressions] = await Promise.all([
    db.execute(sql`SELECT id, automation_id AS "automationId", name, reason, starts_at AS "startsAt", ends_at AS "endsAt",
      suppress_notifications AS "suppressNotifications", suppress_escalations AS "suppressEscalations", enabled
      FROM workspace_monitor_maintenance_windows WHERE workspace_id=${workspace.id}
      ORDER BY starts_at DESC LIMIT 100`),
    db.execute(sql`SELECT id, automation_id AS "automationId", severity, reason, starts_at AS "startsAt", ends_at AS "endsAt", enabled
      FROM workspace_monitor_alert_suppressions WHERE workspace_id=${workspace.id}
      ORDER BY starts_at DESC LIMIT 100`),
  ]);
  return NextResponse.json({
    windows: (windows as unknown as { rows?: unknown[] }).rows ?? [],
    suppressions: (suppressions as unknown as { rows?: unknown[] }).rows ?? [],
  }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can manage maintenance and suppression rules." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "A maintenance action is required." }, { status: 400 });
  const input = body as Record<string, unknown>;
  const kind = input.kind;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : "";
  const startsAt = typeof input.startsAt === "string" ? new Date(input.startsAt) : new Date(NaN);
  const endsAt = typeof input.endsAt === "string" ? new Date(input.endsAt) : new Date(NaN);
  const automationId = input.automationId === null || input.automationId === undefined || input.automationId === "" ? null : typeof input.automationId === "string" && UUID.test(input.automationId) ? input.automationId : undefined;
  const invalid = validateMaintenanceWindow({ name, reason, startsAt, endsAt });
  if (invalid || automationId === undefined) return NextResponse.json({ error: "Provide a valid name, optional automation, and a window no longer than 30 days." }, { status: 400 });
  if (automationId) {
    const scoped = await getDb().execute(sql`SELECT id FROM workspace_automations WHERE workspace_id=${workspace.id} AND id=${automationId}::uuid LIMIT 1`);
    if (!(scoped as unknown as { rows?: unknown[] }).rows?.length) return NextResponse.json({ error: "The selected automation is not in this workspace." }, { status: 400 });
  }
  if (kind === "window") {
    const suppressNotifications = input.suppressNotifications !== false;
    const suppressEscalations = input.suppressEscalations !== false;
    const result = await getDb().execute(sql`INSERT INTO workspace_monitor_maintenance_windows
      (workspace_id, automation_id, name, reason, starts_at, ends_at, suppress_notifications, suppress_escalations, created_by)
      VALUES (${workspace.id}, ${automationId}::uuid, ${name}, ${reason}, ${startsAt.toISOString()}::timestamptz,
        ${endsAt.toISOString()}::timestamptz, ${suppressNotifications}, ${suppressEscalations}, ${session.user.id})
      RETURNING id, name, starts_at AS "startsAt", ends_at AS "endsAt", enabled`);
    const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
    await getDb().execute(sql`INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, summary, metadata)
      VALUES (${workspace.id}, ${session.user.id}, 'monitor.maintenance.created', 'monitor_maintenance_window', ${"Maintenance window created: " + name},
        ${JSON.stringify({ automationId, suppressNotifications, suppressEscalations })}::jsonb)`);
    return NextResponse.json({ window: row }, { status: 201 });
  }
  if (kind === "suppression") {
    const severity = input.severity === null || input.severity === undefined || input.severity === "" ? null : input.severity;
    if (severity !== null && !["info","warning","critical"].includes(String(severity))) return NextResponse.json({ error: "Invalid suppression severity." }, { status: 400 });
    if (reason.length < 2) return NextResponse.json({ error: "A suppression reason is required." }, { status: 400 });
    const result = await getDb().execute(sql`INSERT INTO workspace_monitor_alert_suppressions
      (workspace_id, automation_id, severity, reason, starts_at, ends_at, created_by)
      VALUES (${workspace.id}, ${automationId}::uuid, ${severity}, ${reason}, ${startsAt.toISOString()}::timestamptz,
        ${endsAt.toISOString()}::timestamptz, ${session.user.id})
      RETURNING id, reason, severity, starts_at AS "startsAt", ends_at AS "endsAt", enabled`);
    await getDb().execute(sql`INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, summary, metadata)
      VALUES (${workspace.id}, ${session.user.id}, 'monitor.alert_suppression.created', 'monitor_alert_suppression', ${"Alert suppression created: " + reason},
        ${JSON.stringify({ automationId, severity, startsAt: startsAt.toISOString(), endsAt: endsAt.toISOString() })}::jsonb)`);
    return NextResponse.json({ suppression: (result as unknown as { rows?: unknown[] }).rows?.[0] }, { status: 201 });
  }
  return NextResponse.json({ error: "Kind must be window or suppression." }, { status: 400 });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can change maintenance rules." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "A rule action is required." }, { status: 400 });
  const input = body as Record<string, unknown>;
  if (!UUID.test(String(input.id)) || typeof input.enabled !== "boolean" || !["window","suppression"].includes(String(input.kind))) return NextResponse.json({ error: "Invalid maintenance rule update." }, { status: 400 });
  const table = input.kind === "window" ? "workspace_monitor_maintenance_windows" : "workspace_monitor_alert_suppressions";
  const result = await getDb().execute(sql`UPDATE ${sql.raw(table)} SET enabled=${input.enabled}, updated_at=now()
    WHERE workspace_id=${workspace.id} AND id=${String(input.id)}::uuid RETURNING id, enabled`);
  const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
  return row ? NextResponse.json({ rule: row }) : NextResponse.json({ error: "Rule not found." }, { status: 404 });
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can remove maintenance rules." }, { status: 403 });
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind");
  const id = url.searchParams.get("id");
  if (!id || !UUID.test(id) || !["window","suppression"].includes(String(kind))) return NextResponse.json({ error: "Invalid maintenance rule identifier." }, { status: 400 });
  const table = kind === "window" ? "workspace_monitor_maintenance_windows" : "workspace_monitor_alert_suppressions";
  const result = await getDb().execute(sql`UPDATE ${sql.raw(table)} SET enabled=false, updated_at=now()
    WHERE workspace_id=${workspace.id} AND id=${id}::uuid RETURNING id`);
  const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
  return row ? NextResponse.json({ deleted: true }) : NextResponse.json({ error: "Rule not found." }, { status: 404 });
}

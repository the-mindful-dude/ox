import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { validateMaintenanceWindow } from "@/lib/agent/incident-operations-policy";
import { validateMaintenanceRecurrence } from "@/lib/agent/maintenance-recurrence";
import { materializeRecurringMaintenanceOccurrences } from "@/lib/agent/maintenance-recurrence-worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canManage = (role: string) => role === "owner" || role === "admin";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();
  const [windows, suppressions, schedules] = await Promise.all([
    db.execute(sql`SELECT id, automation_id AS "automationId", name, reason, starts_at AS "startsAt", ends_at AS "endsAt",
      suppress_notifications AS "suppressNotifications", suppress_escalations AS "suppressEscalations", enabled
      FROM workspace_monitor_maintenance_windows WHERE workspace_id=${workspace.id}
      ORDER BY starts_at DESC LIMIT 100`),
    db.execute(sql`SELECT id, automation_id AS "automationId", severity, reason, starts_at AS "startsAt", ends_at AS "endsAt", enabled
      FROM workspace_monitor_alert_suppressions WHERE workspace_id=${workspace.id}
      ORDER BY starts_at DESC LIMIT 100`),
    db.execute(sql`SELECT id, automation_id AS "automationId", name, reason, timezone, recurrence,
      monthly_mode AS "monthlyMode", day_of_month AS "dayOfMonth", month_end_policy AS "monthEndPolicy",
      weekday, week_ordinal AS "weekOrdinal", month_interval AS "monthInterval",
      days_of_week AS "daysOfWeek", local_start_time AS "localStartTime", duration_minutes AS "durationMinutes",
      starts_on AS "startsOn", ends_on AS "endsOn", suppress_notifications AS "suppressNotifications",
      suppress_escalations AS "suppressEscalations", enabled
      FROM workspace_monitor_maintenance_schedules WHERE workspace_id=${workspace.id}
      ORDER BY created_at DESC LIMIT 100`),
  ]);
  return NextResponse.json({
    windows: (windows as unknown as { rows?: unknown[] }).rows ?? [],
    suppressions: (suppressions as unknown as { rows?: unknown[] }).rows ?? [],
    schedules: (schedules as unknown as { rows?: unknown[] }).rows ?? [],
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
  const invalid = kind === "schedule" ? null : validateMaintenanceWindow({ name, reason, startsAt, endsAt });
  if (invalid || automationId === undefined) return NextResponse.json({ error: "Provide a valid name, optional automation, and a window no longer than 30 days." }, { status: 400 });
  if (automationId) {
    const scoped = await getDb().execute(sql`SELECT id FROM workspace_automations WHERE workspace_id=${workspace.id} AND id=${automationId}::uuid LIMIT 1`);
    if (!(scoped as unknown as { rows?: unknown[] }).rows?.length) return NextResponse.json({ error: "The selected automation is not in this workspace." }, { status: 400 });
  }
  if (kind === "schedule") {
    const recurrence = input.recurrence;
    const daysOfWeek = Array.isArray(input.daysOfWeek) ? input.daysOfWeek as number[] : [];
    const schedule = {
      timezone: typeof input.timezone === "string" ? input.timezone : "",
      recurrence: recurrence as "daily" | "weekly" | "monthly",
      daysOfWeek,
      monthlyMode: (input.monthlyMode === "last_day" || input.monthlyMode === "nth_weekday" ? input.monthlyMode : "day_of_month") as "day_of_month" | "last_day" | "nth_weekday",
      dayOfMonth: input.dayOfMonth === null || input.dayOfMonth === undefined ? null : Number(input.dayOfMonth),
      monthEndPolicy: input.monthEndPolicy === "last_day" ? "last_day" as const : "skip" as const,
      weekday: input.weekday === null || input.weekday === undefined ? null : Number(input.weekday),
      weekOrdinal: input.weekOrdinal === null || input.weekOrdinal === undefined ? null : Number(input.weekOrdinal),
      monthInterval: input.monthInterval === undefined ? 1 : Number(input.monthInterval),
      localStartTime: typeof input.localStartTime === "string" ? input.localStartTime : "",
      durationMinutes: Number(input.durationMinutes),
      startsOn: typeof input.startsOn === "string" ? input.startsOn : "",
      endsOn: typeof input.endsOn === "string" && input.endsOn ? input.endsOn : null,
    };
    if (name.length < 2 || name.length > 120) return NextResponse.json({ error: "Schedule name must be between 2 and 120 characters." }, { status: 400 });
    const recurrenceError = validateMaintenanceRecurrence(schedule);
    if (recurrenceError) return NextResponse.json({ error: "Invalid recurring maintenance schedule: " + recurrenceError + "." }, { status: 400 });
    const db = getDb();
    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"maintenance-schedules:" + workspace.id}, 0))`);
      const existingSchedules = await tx.execute(sql`SELECT COUNT(*)::int AS count FROM workspace_monitor_maintenance_schedules WHERE workspace_id=${workspace.id}`);
      const scheduleCount = Number((existingSchedules as unknown as { rows?: Array<{ count: number }> }).rows?.[0]?.count ?? 0);
      if (scheduleCount >= 100) return null;
      const result = await tx.execute(sql`INSERT INTO workspace_monitor_maintenance_schedules
        (workspace_id, automation_id, name, reason, timezone, recurrence, monthly_mode, day_of_month,
          month_end_policy, weekday, week_ordinal, month_interval, days_of_week, local_start_time,
          duration_minutes, starts_on, ends_on, suppress_notifications, suppress_escalations, created_by)
        VALUES (${workspace.id}, ${automationId}::uuid, ${name}, ${reason}, ${schedule.timezone}, ${schedule.recurrence},
          ${schedule.monthlyMode}, ${schedule.dayOfMonth}, ${schedule.monthEndPolicy}, ${schedule.weekday},
          ${schedule.weekOrdinal}, ${schedule.monthInterval}, ${schedule.daysOfWeek}::integer[],
          ${schedule.localStartTime}, ${schedule.durationMinutes}, ${schedule.startsOn}::date, ${schedule.endsOn}::date,
          ${input.suppressNotifications !== false}, ${input.suppressEscalations !== false}, ${session.user.id})
        RETURNING id, name, timezone, recurrence, monthly_mode AS "monthlyMode", day_of_month AS "dayOfMonth",
          month_end_policy AS "monthEndPolicy", weekday, week_ordinal AS "weekOrdinal",
          month_interval AS "monthInterval", days_of_week AS "daysOfWeek",
          local_start_time AS "localStartTime", duration_minutes AS "durationMinutes",
          starts_on AS "startsOn", ends_on AS "endsOn", enabled`);
      const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
      await tx.execute(sql`INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, summary, metadata)
        VALUES (${workspace.id}, ${session.user.id}, 'monitor.maintenance_schedule.created', 'monitor_maintenance_schedule',
          ${"Recurring maintenance schedule created: " + name},
          ${JSON.stringify({ automationId, timezone: schedule.timezone, recurrence: schedule.recurrence, daysOfWeek: schedule.daysOfWeek, monthlyMode: schedule.monthlyMode, dayOfMonth: schedule.dayOfMonth, monthEndPolicy: schedule.monthEndPolicy, weekday: schedule.weekday, weekOrdinal: schedule.weekOrdinal, monthInterval: schedule.monthInterval, localStartTime: schedule.localStartTime, durationMinutes: schedule.durationMinutes, suppressNotifications: input.suppressNotifications !== false, suppressEscalations: input.suppressEscalations !== false })}::jsonb)`);
      return row as { id: string } | undefined;
    });
    if (!created) return NextResponse.json({ error: "A workspace can have at most 100 recurring maintenance schedules." }, { status: 409 });
    let materializationPending = false;
    try { await materializeRecurringMaintenanceOccurrences({ scheduleId: created.id, limit: 1 }); }
    catch { materializationPending = true; }
    return NextResponse.json({ schedule: created, materializationPending }, { status: 201 });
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
  if (!UUID.test(String(input.id)) || typeof input.enabled !== "boolean" || !["window","suppression","schedule"].includes(String(input.kind))) return NextResponse.json({ error: "Invalid maintenance rule update." }, { status: 400 });
  const table = input.kind === "window" ? "workspace_monitor_maintenance_windows" : input.kind === "suppression" ? "workspace_monitor_alert_suppressions" : "workspace_monitor_maintenance_schedules";
  const result = await getDb().execute(sql`UPDATE ${sql.raw(table)} SET enabled=${input.enabled}, updated_at=now()
    WHERE workspace_id=${workspace.id} AND id=${String(input.id)}::uuid RETURNING id, enabled`);
  const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
  if (!row) return NextResponse.json({ error: "Rule not found." }, { status: 404 });
  await getDb().execute(sql`INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
    VALUES (${workspace.id}, ${session.user.id}, 'monitor.maintenance_rule.updated', ${String(input.kind)}, ${String(input.id)},
      ${"Maintenance rule " + (input.enabled ? "enabled" : "disabled")}, ${JSON.stringify({ enabled: input.enabled, kind: input.kind })}::jsonb)`);
  if (input.kind === "schedule" && input.enabled) await materializeRecurringMaintenanceOccurrences({ scheduleId: String(input.id), limit: 1 });
  return NextResponse.json({ rule: row });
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
  if (!id || !UUID.test(id) || !["window","suppression","schedule"].includes(String(kind))) return NextResponse.json({ error: "Invalid maintenance rule identifier." }, { status: 400 });
  const table = kind === "window" ? "workspace_monitor_maintenance_windows" : kind === "suppression" ? "workspace_monitor_alert_suppressions" : "workspace_monitor_maintenance_schedules";
  const result = await getDb().execute(sql`UPDATE ${sql.raw(table)} SET enabled=false, updated_at=now()
    WHERE workspace_id=${workspace.id} AND id=${id}::uuid RETURNING id`);
  const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
  if (!row) return NextResponse.json({ error: "Rule not found." }, { status: 404 });
  await getDb().execute(sql`INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, entity_id, summary, metadata)
    VALUES (${workspace.id}, ${session.user.id}, 'monitor.maintenance_rule.disabled', ${String(kind)}, ${id},
      'Maintenance rule disabled', ${JSON.stringify({ kind })}::jsonb)`);
  return NextResponse.json({ deleted: true });
}

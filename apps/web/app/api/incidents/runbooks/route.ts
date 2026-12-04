import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { sanitizeRunbookMarkdown } from "@/lib/agent/incident-operations-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const canManage = (role: string) => role === "owner" || role === "admin";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const result = await getDb().execute(sql`
    SELECT id, automation_id AS "automationId", title, body_markdown AS "bodyMarkdown",
      severity, enabled, created_at AS "createdAt", updated_at AS "updatedAt"
    FROM workspace_monitor_runbooks WHERE workspace_id = ${workspace.id}
    ORDER BY enabled DESC, updated_at DESC LIMIT 100
  `);
  return NextResponse.json({ runbooks: (result as unknown as { rows?: unknown[] }).rows ?? [] }, { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can manage runbooks." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "A runbook is required." }, { status: 400 });
  const input = body as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const markdown = typeof input.bodyMarkdown === "string" ? sanitizeRunbookMarkdown(input.bodyMarkdown) : "";
  const severity = input.severity;
  const automationId = input.automationId === null || input.automationId === undefined || input.automationId === "" ? null : typeof input.automationId === "string" && UUID.test(input.automationId) ? input.automationId : undefined;
  if (title.length < 2 || title.length > 120 || !markdown || !["info","warning","critical"].includes(String(severity)) || automationId === undefined) return NextResponse.json({ error: "Provide a title, runbook markdown, severity and a valid optional automation ID." }, { status: 400 });
  if (automationId) {
    const scoped = await getDb().execute(sql`SELECT id FROM workspace_automations WHERE workspace_id=${workspace.id} AND id=${automationId}::uuid LIMIT 1`);
    if (!(scoped as unknown as { rows?: unknown[] }).rows?.length) return NextResponse.json({ error: "The selected automation is not in this workspace." }, { status: 400 });
  }
  const result = await getDb().execute(sql`
    INSERT INTO workspace_monitor_runbooks (workspace_id, automation_id, title, body_markdown, severity, created_by, updated_by)
    VALUES (${workspace.id}, ${automationId}::uuid, ${title}, ${markdown}, ${severity}, ${session.user.id}, ${session.user.id})
    RETURNING id, title, severity, enabled
  `);
  const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
  await getDb().execute(sql`INSERT INTO activity_events (workspace_id, actor_user_id, event_type, entity_type, summary, metadata)
    VALUES (${workspace.id}, ${session.user.id}, 'monitor.runbook.created', 'monitor_runbook', ${"Runbook created: " + title}, ${JSON.stringify({ severity, automationId })}::jsonb)`);
  return NextResponse.json({ runbook: row }, { status: 201 });
}

export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can manage runbooks." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "A runbook action is required." }, { status: 400 });
  const input = body as Record<string, unknown>;
  if (typeof input.id !== "string" || !UUID.test(input.id)) return NextResponse.json({ error: "A valid runbook ID is required." }, { status: 400 });
  if (typeof input.enabled === "boolean" && Object.keys(input).every((key) => ["id","enabled"].includes(key))) {
    const result = await getDb().execute(sql`UPDATE workspace_monitor_runbooks SET enabled=${input.enabled}, updated_by=${session.user.id}, updated_at=now()
      WHERE workspace_id=${workspace.id} AND id=${input.id}::uuid RETURNING id, enabled`);
    const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
    return row ? NextResponse.json({ runbook: row }) : NextResponse.json({ error: "Runbook not found." }, { status: 404 });
  }
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const markdown = typeof input.bodyMarkdown === "string" ? sanitizeRunbookMarkdown(input.bodyMarkdown) : "";
  if (title.length < 2 || title.length > 120 || !markdown || !["info","warning","critical"].includes(String(input.severity))) return NextResponse.json({ error: "Provide a title, body and valid severity." }, { status: 400 });
  const result = await getDb().execute(sql`UPDATE workspace_monitor_runbooks SET title=${title}, body_markdown=${markdown},
    severity=${input.severity}, updated_by=${session.user.id}, updated_at=now()
    WHERE workspace_id=${workspace.id} AND id=${input.id}::uuid RETURNING id, title, severity, enabled`);
  const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
  return row ? NextResponse.json({ runbook: row }) : NextResponse.json({ error: "Runbook not found." }, { status: 404 });
}

export async function DELETE(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManage(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can manage runbooks." }, { status: 403 });
  const id = new URL(request.url).searchParams.get("id");
  if (!id || !UUID.test(id)) return NextResponse.json({ error: "A valid runbook ID is required." }, { status: 400 });
  const result = await getDb().execute(sql`UPDATE workspace_monitor_runbooks SET enabled=false, updated_by=${session.user.id}, updated_at=now()
    WHERE workspace_id=${workspace.id} AND id=${id}::uuid RETURNING id`);
  const row = (result as unknown as { rows?: unknown[] }).rows?.[0];
  return row ? NextResponse.json({ deleted: true }) : NextResponse.json({ error: "Runbook not found." }, { status: 404 });
}

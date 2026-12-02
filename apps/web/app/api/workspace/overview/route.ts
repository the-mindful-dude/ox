import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const db = getDb();

  const metricsResult = await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM social_accounts
        WHERE workspace_id = ${workspace.id} AND status = 'connected') AS connected_accounts,
      (SELECT count(*)::int FROM research_items
        WHERE workspace_id = ${workspace.id} AND fetched_at >= now() - interval '7 days') AS research_signals,
      (SELECT count(*)::int FROM content_drafts
        WHERE workspace_id = ${workspace.id} AND status IN ('needs_review', 'revision_requested')) AS drafts_to_review,
      (SELECT count(*)::int FROM published_posts
        WHERE workspace_id = ${workspace.id}
          AND published_at >= date_trunc('month', now() AT TIME ZONE ${workspace.timezone}) AT TIME ZONE ${workspace.timezone}) AS published_this_month,
      (SELECT count(*)::int FROM workspace_agent_runs
        WHERE workspace_id = ${workspace.id} AND status IN ('queued', 'running')) AS active_agent_runs
  `);
  const activityResult = await db.execute(sql`
    SELECT to_char(days.day, 'Dy') AS label,
      to_char(days.day, 'YYYY-MM-DD') AS date,
      count(events.id)::int AS count
    FROM generate_series(
      date_trunc('day', now() AT TIME ZONE ${workspace.timezone}) - interval '6 days',
      date_trunc('day', now() AT TIME ZONE ${workspace.timezone}),
      interval '1 day'
    ) AS days(day)
    LEFT JOIN activity_events AS events
      ON events.workspace_id = ${workspace.id}
      AND date_trunc('day', events.created_at AT TIME ZONE ${workspace.timezone}) = days.day
    GROUP BY days.day
    ORDER BY days.day
  `);
  const row = metricsResult.rows[0] as {
    connected_accounts: number;
    research_signals: number;
    drafts_to_review: number;
    published_this_month: number;
    active_agent_runs: number;
  } | undefined;

  return NextResponse.json({
    metrics: {
      connectedAccounts: Number(row?.connected_accounts ?? 0),
      researchSignals: Number(row?.research_signals ?? 0),
      draftsToReview: Number(row?.drafts_to_review ?? 0),
      publishedThisMonth: Number(row?.published_this_month ?? 0),
      activeAgentRuns: Number(row?.active_agent_runs ?? 0),
    },
    activityByDay: activityResult.rows as Array<{ label: string; date: string; count: number }>,
    timezone: workspace.timezone,
    generatedAt: new Date().toISOString(),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

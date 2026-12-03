import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || supplied.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(secret));
}

/**
 * Internal dispatch queue health endpoint. Claim/dispatch is implemented as
 * a separate worker module; this route remains fail-closed until that worker
 * is wired, so a cron call cannot accidentally acknowledge work.
 */
export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const result = await getDb().execute(
    // Aggregate only operational metadata; payloads and snapshots never leave the server.
    (await import("drizzle-orm")).sql`select status, count(*)::int as count
      from workspace_automation_dispatches
      group by status`,
  );
  const rows = "rows" in result ? result.rows : [];
  return NextResponse.json({
    queue: Object.fromEntries(rows.map((row: Record<string, unknown>) => [String(row.status), Number(row.count)])),
    worker: { enabled: false, reason: "Dispatch worker handoff is not enabled yet." },
  }, { headers: { "Cache-Control": "no-store" } });
}

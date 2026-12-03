import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processAutomationDispatchQueue } from "@/lib/agent/automation-dispatch-worker";
import { processDueScheduleTriggers } from "@/lib/agent/automation-schedule-worker";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!secret || supplied.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(secret));
}

export async function GET(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const schedules = await processDueScheduleTriggers();
    const dispatch = await processAutomationDispatchQueue();
    return NextResponse.json({ worker: "automation-dispatch", schedules, dispatch }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Automation dispatch worker failed." }, { status: 500 });
  }
}

import { timingSafeEqual } from "node:crypto";
import { and, asc, inArray, isNotNull, lt } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceNotifications } from "@/lib/db/schema";
import {
  NOTIFICATION_CLEANUP_BATCH_SIZE,
  getNotificationReadRetentionCutoff,
} from "@/lib/notifications/retention-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function hasValidCronSecret(request: Request) {
  const configured = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\\s+/i, "");
  if (!configured || !supplied) return false;
  const expected = Buffer.from(configured);
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function GET(request: Request) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "Notification cleanup is not configured." }, { status: 503 });
  }
  if (!hasValidCronSecret(request)) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const now = new Date();
  const cutoff = getNotificationReadRetentionCutoff(now);
  const db = getDb();
  const staleIds = db.select({ id: workspaceNotifications.id })
    .from(workspaceNotifications)
    .where(and(
      isNotNull(workspaceNotifications.readAt),
      lt(workspaceNotifications.readAt, cutoff),
    ))
    .orderBy(asc(workspaceNotifications.readAt), asc(workspaceNotifications.id))
    .limit(NOTIFICATION_CLEANUP_BATCH_SIZE);

  const deleted = await db.delete(workspaceNotifications)
    .where(inArray(workspaceNotifications.id, staleIds))
    .returning({ id: workspaceNotifications.id });

  return NextResponse.json({
    checkedAt: now.toISOString(),
    cutoff: cutoff.toISOString(),
    deletedInboxEntries: deleted.length,
    batchLimitReached: deleted.length === NOTIFICATION_CLEANUP_BATCH_SIZE,
    auditEventsPreserved: true,
  }, { headers: { "Cache-Control": "no-store" } });
}

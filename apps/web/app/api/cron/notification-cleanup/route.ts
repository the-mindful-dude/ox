import { timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentModelAttempts, workspaceNotifications } from "@/lib/db/schema";
import {
  MODEL_ATTEMPT_CLEANUP_BATCH_SIZE,
  getModelAttemptRetentionCutoff,
} from "@/lib/agent/model-attempt-retention";
import {
  NOTIFICATION_CLEANUP_BATCH_SIZE,
  getNotificationReadRetentionCutoff,
} from "@/lib/notifications/retention-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function hasValidCronSecret(request: Request) {
  const configured = process.env.CRON_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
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

  const abandonedBefore = new Date(now.getTime() - 15 * 60 * 1000);
  const abandonedAttempts = await db.update(workspaceAgentModelAttempts).set({
    status: "abandoned",
    completedAt: now,
    durationMs: sql`greatest(0, floor(extract(epoch from (${now}::timestamptz - ${workspaceAgentModelAttempts.startedAt})) * 1000))::bigint`,
    errorCode: "worker_interrupted",
  }).where(and(
    eq(workspaceAgentModelAttempts.status, "running"),
    isNull(workspaceAgentModelAttempts.completedAt),
    lt(workspaceAgentModelAttempts.startedAt, abandonedBefore),
  )).returning({ id: workspaceAgentModelAttempts.id });

  const modelAttemptCutoff = getModelAttemptRetentionCutoff(now);
  const staleAttemptIds = db.select({ id: workspaceAgentModelAttempts.id })
    .from(workspaceAgentModelAttempts)
    .where(and(
      inArray(workspaceAgentModelAttempts.status, ["succeeded", "failed", "abandoned"]),
      lt(workspaceAgentModelAttempts.startedAt, modelAttemptCutoff),
    ))
    .orderBy(asc(workspaceAgentModelAttempts.startedAt), asc(workspaceAgentModelAttempts.id))
    .limit(MODEL_ATTEMPT_CLEANUP_BATCH_SIZE);
  const deletedAttempts = await db.delete(workspaceAgentModelAttempts)
    .where(inArray(workspaceAgentModelAttempts.id, staleAttemptIds))
    .returning({ id: workspaceAgentModelAttempts.id });

  const traceSpanCutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const traceSpanCleanup = await db.execute(sql`
    DELETE FROM workspace_agent_trace_spans
    WHERE span_id IN (
      SELECT span_id
      FROM workspace_agent_trace_spans
      WHERE status <> 'running' AND started_at < ${traceSpanCutoff}
      ORDER BY started_at ASC, span_id ASC
      LIMIT 2000
    )
    RETURNING span_id
  `);

  const webhookDeliveryCutoff = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const webhookDeliveryCleanup = await db.execute(sql`
    DELETE FROM automation_webhook_deliveries
    WHERE id IN (
      SELECT id FROM automation_webhook_deliveries
      WHERE received_at < ${webhookDeliveryCutoff}
      ORDER BY received_at ASC, id ASC
      LIMIT 2000
    )
    RETURNING id
  `);

  const monitorHistoryCutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const monitorHistoryCleanup = await db.execute(sql`
    DELETE FROM workspace_http_monitor_history
    WHERE id IN (
      SELECT id FROM workspace_http_monitor_history
      WHERE checked_at < ${monitorHistoryCutoff}
      ORDER BY checked_at ASC, id ASC
      LIMIT 2000
    )
    RETURNING id
  `);
  const deliveryRetentionCutoff = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const deadLetterRetentionCutoff = new Date(now.getTime() - 180 * 24 * 60 * 60 * 1000);
  const outboundDeliveryCleanup = await db.execute(sql`
    DELETE FROM workspace_notification_deliveries
    WHERE id IN (
      SELECT id FROM workspace_notification_deliveries
      WHERE (status IN ('succeeded','cancelled') AND created_at < ${deliveryRetentionCutoff})
         OR (status = 'dead_lettered' AND created_at < ${deadLetterRetentionCutoff})
      ORDER BY created_at ASC, id ASC
      LIMIT 2000
    )
    RETURNING id
  `);

  const rateLimitCleanup = await db.execute(sql`
    DELETE FROM agent_api_rate_limits
    WHERE (bucket_hash, window_start) IN (
      SELECT bucket_hash, window_start
      FROM agent_api_rate_limits
      WHERE window_start < ${new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000)}
      ORDER BY window_start ASC
      LIMIT 2000
    )
    RETURNING bucket_hash
  `);

  return NextResponse.json({
    checkedAt: now.toISOString(),
    cutoff: cutoff.toISOString(),
    deletedInboxEntries: deleted.length,
    batchLimitReached: deleted.length === NOTIFICATION_CLEANUP_BATCH_SIZE
      || deletedAttempts.length === MODEL_ATTEMPT_CLEANUP_BATCH_SIZE
      || rateLimitCleanup.rows.length === 2000
      || traceSpanCleanup.rows.length === 2000
      || webhookDeliveryCleanup.rows.length === 2000
      || monitorHistoryCleanup.rows.length === 2000
      || outboundDeliveryCleanup.rows.length === 2000,
    abandonedModelAttempts: abandonedAttempts.length,
    deletedModelAttempts: deletedAttempts.length,
    deletedRateLimitBuckets: rateLimitCleanup.rows.length,
    rateLimitRetentionDays: 2,
    deletedTraceSpans: traceSpanCleanup.rows.length,
    deletedWebhookDeliveries: webhookDeliveryCleanup.rows.length,
    deletedMonitorHistoryEntries: monitorHistoryCleanup.rows.length,
    deletedOutboundNotificationDeliveries: outboundDeliveryCleanup.rows.length,
    outboundDeliveryRetentionDays: 90,
    deadLetterRetentionDays: 180,
    monitorHistoryRetentionDays: 90,
    webhookDeliveryRetentionDays: 30,
    traceSpanRetentionDays: 90,
    modelAttemptCutoff: modelAttemptCutoff.toISOString(),
    modelAttemptBatchLimit: MODEL_ATTEMPT_CLEANUP_BATCH_SIZE,
    auditEventsPreserved: true,
  }, { headers: { "Cache-Control": "no-store" } });
}

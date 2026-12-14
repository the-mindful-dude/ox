import { and, asc, desc, eq, gt } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAgentRunEvents, workspaceAutomations, workspaceAutomationRuns } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { encodeAutomationRunStreamEvent, parseAutomationRunEventCursor } from "@/lib/agent/automation-run-stream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 25;

const POLL_INTERVAL_MS = 2_000;
const HEARTBEAT_INTERVAL_MS = 8_000;
const STREAM_LIFETIME_MS = 20_000;
const EVENT_BATCH_SIZE = 100;

type RouteContext = { params: Promise<{ automationId: string }> };

function waitForNextPoll(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => { clearTimeout(timer); signal.removeEventListener("abort", finish); resolve(); };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function GET(request: Request, context: RouteContext) {
  const session = await getCurrentSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { automationId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(automationId)) {
    return Response.json({ error: "Invalid automation ID." }, { status: 400 });
  }
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [automation] = await getDb().select({ id: workspaceAutomations.id }).from(workspaceAutomations).where(and(
    eq(workspaceAutomations.id, automationId), eq(workspaceAutomations.workspaceId, workspace.id),
  )).limit(1);
  if (!automation) return Response.json({ error: "Automation not found." }, { status: 404 });

  const url = new URL(request.url);
  const parsedCursor = parseAutomationRunEventCursor(request.headers.get("last-event-id"), url.searchParams.get("after"));
  if (!parsedCursor.valid) return Response.json({ error: "Invalid event cursor." }, { status: 400 });
  let cursor = parsedCursor.cursor;
  if (cursor === null) {
    const [latest] = await getDb().select({ id: workspaceAgentRunEvents.id })
      .from(workspaceAgentRunEvents)
      .innerJoin(workspaceAutomationRuns, eq(workspaceAutomationRuns.agentRunId, workspaceAgentRunEvents.runId))
      .where(and(
        eq(workspaceAgentRunEvents.workspaceId, workspace.id),
        eq(workspaceAutomationRuns.workspaceId, workspace.id),
        eq(workspaceAutomationRuns.automationId, automation.id),
      )).orderBy(desc(workspaceAgentRunEvents.id)).limit(1);
    cursor = latest?.id ?? 0;
  }

  const encoder = new TextEncoder();
  let stopped = false;
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        if (!stopped && !request.signal.aborted) controller.enqueue(encoder.encode(chunk));
      };
      const close = () => {
        if (stopped) return;
        stopped = true;
        try { controller.close(); } catch { /* Client disconnected. */ }
      };
      send(encodeAutomationRunStreamEvent({ id: cursor!, event: "ready", data: { cursor: cursor!, automationId } }));
      const deadline = Date.now() + STREAM_LIFETIME_MS;
      let lastHeartbeatAt = Date.now();
      try {
        while (!stopped && !request.signal.aborted && Date.now() < deadline) {
          const rows = await getDb().select({
            id: workspaceAgentRunEvents.id, runId: workspaceAgentRunEvents.runId,
            sequence: workspaceAgentRunEvents.sequence, eventType: workspaceAgentRunEvents.eventType,
            createdAt: workspaceAgentRunEvents.createdAt,
          }).from(workspaceAgentRunEvents)
            .innerJoin(workspaceAutomationRuns, eq(workspaceAutomationRuns.agentRunId, workspaceAgentRunEvents.runId))
            .where(and(
              gt(workspaceAgentRunEvents.id, cursor!),
              eq(workspaceAgentRunEvents.workspaceId, workspace.id),
              eq(workspaceAutomationRuns.workspaceId, workspace.id),
              eq(workspaceAutomationRuns.automationId, automation.id),
            )).orderBy(asc(workspaceAgentRunEvents.id)).limit(EVENT_BATCH_SIZE);
          for (const row of rows) {
            cursor = row.id;
            send(encodeAutomationRunStreamEvent({
              id: row.id, event: "run_event",
              data: { runId: row.runId, sequence: row.sequence, eventType: row.eventType, createdAt: row.createdAt.toISOString() },
            }));
          }
          const now = Date.now();
          if (rows.length === 0 && now - lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS) {
            send(": keepalive\n\n");
            lastHeartbeatAt = now;
          }
          if (rows.length < EVENT_BATCH_SIZE) await waitForNextPoll(POLL_INTERVAL_MS, request.signal);
        }
      } catch {
        // Close cleanly; EventSource reconnects using the last delivered event ID.
      } finally {
        close();
      }
    },
    cancel() { stopped = true; },
  });
  return new Response(body, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  } });
}

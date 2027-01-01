import { and, asc, eq } from "drizzle-orm";
import { getDb } from "../db";
import { workspaceAgentTraceSpans } from "../db/schema";

export type AgentTraceSpanKind = "run" | "model" | "tool" | "database" | "workflow";
export type AgentTraceSpanStatus = "succeeded" | "failed" | "cancelled" | "waiting_for_approval";

const SAFE_ATTRIBUTE_KEY = /^[a-z][a-z0-9_.-]{0,63}$/;

export function sanitizeAgentTraceAttributes(input: Record<string, unknown> = {}) {
  const output: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(input).slice(0, 24)) {
    if (!SAFE_ATTRIBUTE_KEY.test(key) || /token|secret|password|prompt|content|argument|credential|response|body|email|user/i.test(key)) continue;
    if (typeof value === "string") output[key] = value.slice(0, 160);
    else if (typeof value === "number" && Number.isFinite(value)) output[key] = value;
    else if (typeof value === "boolean" || value === null) output[key] = value;
  }
  return output;
}

export async function startAgentTraceSpan(input: {
  traceId: string;
  workspaceId: number;
  runId?: number | null;
  publishingJobId?: number | null;
  parentSpanId?: string | null;
  name: string;
  kind: AgentTraceSpanKind;
  attributes?: Record<string, unknown>;
}): Promise<{ spanId: string; startedAtMs: number }> {
  const startedAtMs = Date.now();
  const [span] = await getDb().insert(workspaceAgentTraceSpans).values({
    traceId: input.traceId,
    workspaceId: input.workspaceId,
    runId: input.runId ?? null,
    publishingJobId: input.publishingJobId ?? null,
    parentSpanId: input.parentSpanId ?? null,
    spanName: input.name.slice(0, 120),
    spanKind: input.kind,
    attributes: sanitizeAgentTraceAttributes(input.attributes),
  }).returning({ spanId: workspaceAgentTraceSpans.spanId });
  if (!span) throw new Error("agent_trace_span_insert_failed");
  return { spanId: span.spanId, startedAtMs };
}

export async function finishAgentTraceSpan(input: {
  spanId: string;
  startedAtMs: number;
  status: AgentTraceSpanStatus;
  attributes?: Record<string, unknown>;
}): Promise<void> {
  await getDb().update(workspaceAgentTraceSpans).set({
    status: input.status,
    finishedAt: new Date(),
    durationMs: Math.max(0, Date.now() - input.startedAtMs),
    ...(input.attributes ? { attributes: sanitizeAgentTraceAttributes(input.attributes) } : {}),
  }).where(and(eq(workspaceAgentTraceSpans.spanId, input.spanId), eq(workspaceAgentTraceSpans.status, "running")));
}

export async function listAgentTraceSpans(input: { workspaceId: number; runId: number }) {
  return getDb().select({
    spanId: workspaceAgentTraceSpans.spanId,
    traceId: workspaceAgentTraceSpans.traceId,
    parentSpanId: workspaceAgentTraceSpans.parentSpanId,
    name: workspaceAgentTraceSpans.spanName,
    kind: workspaceAgentTraceSpans.spanKind,
    status: workspaceAgentTraceSpans.status,
    startedAt: workspaceAgentTraceSpans.startedAt,
    finishedAt: workspaceAgentTraceSpans.finishedAt,
    durationMs: workspaceAgentTraceSpans.durationMs,
    attributes: workspaceAgentTraceSpans.attributes,
  }).from(workspaceAgentTraceSpans).where(and(
    eq(workspaceAgentTraceSpans.workspaceId, input.workspaceId),
    eq(workspaceAgentTraceSpans.runId, input.runId),
  )).orderBy(asc(workspaceAgentTraceSpans.startedAt), asc(workspaceAgentTraceSpans.spanId));
}

 
export async function withAgentTraceSpan<T>(input: {
  traceId: string;
  workspaceId: number;
  runId?: number | null;
  publishingJobId?: number | null;
  parentSpanId?: string | null;
  name: string;
  kind: AgentTraceSpanKind;
  attributes?: Record<string, unknown>;
}, operation: () => Promise<T>): Promise<T> {
  let span: { spanId: string; startedAtMs: number } | null = null;
  try { span = await startAgentTraceSpan(input); } catch { /* tracing is best-effort */ }
  try {
    const result = await operation();
    if (span) {
      try { await finishAgentTraceSpan({ ...span, status: "succeeded" }); } catch { /* best-effort */ }
    }
    return result;
  } catch (error) {
    if (span) {
      try { await finishAgentTraceSpan({ ...span, status: "failed", attributes: { operation_error: true } }); } catch { /* best-effort */ }
    }
    throw error;
  }
}

export async function listPublishingTraceSpans(input: { workspaceId: number; publishingJobId: number }) {
  return getDb().select({
    spanId: workspaceAgentTraceSpans.spanId,
    traceId: workspaceAgentTraceSpans.traceId,
    parentSpanId: workspaceAgentTraceSpans.parentSpanId,
    name: workspaceAgentTraceSpans.spanName,
    kind: workspaceAgentTraceSpans.spanKind,
    status: workspaceAgentTraceSpans.status,
    startedAt: workspaceAgentTraceSpans.startedAt,
    finishedAt: workspaceAgentTraceSpans.finishedAt,
    durationMs: workspaceAgentTraceSpans.durationMs,
    attributes: workspaceAgentTraceSpans.attributes,
  }).from(workspaceAgentTraceSpans).where(and(
    eq(workspaceAgentTraceSpans.workspaceId, input.workspaceId),
    eq(workspaceAgentTraceSpans.publishingJobId, input.publishingJobId),
  )).orderBy(asc(workspaceAgentTraceSpans.startedAt), asc(workspaceAgentTraceSpans.spanId));
}

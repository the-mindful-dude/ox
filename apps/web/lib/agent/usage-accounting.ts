import { getDb } from "@/lib/db";
import { workspaceAgentUsage } from "@/lib/db/schema";

function nonNegativeInteger(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function normalizeModelUsage(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReported: false };
  }
  const usage = value as Record<string, unknown>;
  const inputTokens = nonNegativeInteger(usage.prompt_tokens ?? usage.input_tokens);
  const outputTokens = nonNegativeInteger(usage.completion_tokens ?? usage.output_tokens);
  const reportedTotal = nonNegativeInteger(usage.total_tokens);
  const totalTokens = reportedTotal || inputTokens + outputTokens;
  const usageReported = inputTokens > 0 || outputTokens > 0 || reportedTotal > 0;
  return { inputTokens, outputTokens, totalTokens, usageReported };
}

export async function recordAgentModelUsage(input: {
  workspaceId: number;
  runId: number;
  modelRound: number;
  gatewayId: string;
  providerId: string;
  modelId: string;
  usage: unknown;
}) {
  const normalized = normalizeModelUsage(input.usage);
  await getDb().insert(workspaceAgentUsage).values({
    workspaceId: input.workspaceId,
    runId: input.runId,
    modelRound: input.modelRound,
    gatewayId: input.gatewayId,
    providerId: input.providerId,
    modelId: input.modelId,
    ...normalized,
  }).onConflictDoNothing({
    target: [workspaceAgentUsage.runId, workspaceAgentUsage.modelRound],
  });
  return normalized;
}

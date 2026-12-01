import { getDb } from "@/lib/db";
import { workspaceAgentUsage } from "@/lib/db/schema";
import { normalizeModelUsage } from "./model-usage-normalization";

export { normalizeModelUsage } from "./model-usage-normalization";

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

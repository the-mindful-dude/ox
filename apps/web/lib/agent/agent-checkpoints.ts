import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
import { workspaceAgentCheckpoints } from "../db/schema";
import { validateCheckpoint, type AgentCheckpoint } from "./agent-checkpoint-validation";

export { hashCheckpointInput, validateCheckpoint } from "./agent-checkpoint-validation";
export type { AgentCheckpoint, AgentCheckpointType } from "./agent-checkpoint-validation";

export async function readAgentCheckpoint(input: {
  workspaceId: number;
  runId: number;
  checkpointKey: string;
}) {
  const [checkpoint] = await getDb().select({
    checkpointKey: workspaceAgentCheckpoints.checkpointKey,
    checkpointType: workspaceAgentCheckpoints.checkpointType,
    requestHash: workspaceAgentCheckpoints.requestHash,
    payload: workspaceAgentCheckpoints.payload,
  }).from(workspaceAgentCheckpoints).where(and(
    eq(workspaceAgentCheckpoints.workspaceId, input.workspaceId),
    eq(workspaceAgentCheckpoints.runId, input.runId),
    eq(workspaceAgentCheckpoints.checkpointKey, input.checkpointKey),
  )).limit(1);
  return checkpoint ?? null;
}

/**
 * Inserts an immutable checkpoint. Replays with the same key and input hash
 * return the original payload; a different input under the same key is rejected.
 */
export async function writeAgentCheckpoint(input: {
  workspaceId: number;
  runId: number;
} & AgentCheckpoint) {
  if (!Number.isSafeInteger(input.workspaceId) || input.workspaceId <= 0
    || !Number.isSafeInteger(input.runId) || input.runId <= 0) {
    throw new Error("invalid_checkpoint_scope");
  }
  validateCheckpoint(input);

  return getDb().transaction(async (tx) => {
    await tx.insert(workspaceAgentCheckpoints).values({
      workspaceId: input.workspaceId,
      runId: input.runId,
      checkpointKey: input.checkpointKey,
      checkpointType: input.checkpointType,
      requestHash: input.requestHash,
      payload: input.payload,
    }).onConflictDoNothing({
      target: [workspaceAgentCheckpoints.runId, workspaceAgentCheckpoints.checkpointKey],
    });

    const [stored] = await tx.select({
      checkpointKey: workspaceAgentCheckpoints.checkpointKey,
      checkpointType: workspaceAgentCheckpoints.checkpointType,
      requestHash: workspaceAgentCheckpoints.requestHash,
      payload: workspaceAgentCheckpoints.payload,
    }).from(workspaceAgentCheckpoints).where(and(
      eq(workspaceAgentCheckpoints.workspaceId, input.workspaceId),
      eq(workspaceAgentCheckpoints.runId, input.runId),
      eq(workspaceAgentCheckpoints.checkpointKey, input.checkpointKey),
    )).limit(1);

    if (!stored) throw new Error("checkpoint_persist_failed");
    if (stored.checkpointType !== input.checkpointType || stored.requestHash !== input.requestHash) {
      throw new Error("checkpoint_idempotency_conflict");
    }
    return stored;
  });
}

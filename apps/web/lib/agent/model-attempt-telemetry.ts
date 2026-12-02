import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAgentModelAttempts } from "@/lib/db/schema";
import { classifyModelAttemptError } from "./model-attempt-classification";

export { classifyModelAttemptError } from "./model-attempt-classification";

export async function startAgentModelAttempt(input: {
  workspaceId: number;
  runId: number;
  modelRound: number;
  gatewayId: string;
  providerId: string;
  modelId: string;
}): Promise<number> {
  const [attempt] = await getDb().insert(workspaceAgentModelAttempts).values({
    ...input,
    status: "running",
  }).returning({ id: workspaceAgentModelAttempts.id });
  if (!attempt) throw new Error("model_attempt_insert_failed");
  return attempt.id;
}

export async function finishAgentModelAttempt(input: {
  attemptId: number;
  startedAtMs: number;
  outcome: "succeeded" | "failed";
  errorCode?: string;
}): Promise<void> {
  const durationMs = Math.max(0, Math.floor(Date.now() - input.startedAtMs));
  await getDb().update(workspaceAgentModelAttempts).set({
    status: input.outcome,
    completedAt: new Date(),
    durationMs,
    errorCode: input.outcome === "failed"
      ? classifyModelAttemptError({ code: input.errorCode })
      : null,
  }).where(eq(workspaceAgentModelAttempts.id, input.attemptId));
}

import { getDb } from "@/lib/db";
import { workspaceAgentModelAttempts } from "@/lib/db/schema";

export function classifyModelAttemptError(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^[a-zA-Z0-9_.:-]{1,100}$/.test(code)) return code;
  }
  return "provider_request_failed";
}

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
      ? (input.errorCode && /^[a-zA-Z0-9_.:-]{1,100}$/.test(input.errorCode) ? input.errorCode : "provider_request_failed")
      : null,
  }).where((await import("drizzle-orm")).eq(workspaceAgentModelAttempts.id, input.attemptId));
}

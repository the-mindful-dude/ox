import { and, eq, lte, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { automationWorkerRuns } from "@/lib/db/schema";
import type { AutomationWorkerPipelineReport } from "./automation-worker-pipeline";

export async function startAutomationWorkerRun(invokedBy: "vercel_cron" | "external_scheduler") {
  const [run] = await getDb().transaction(async (tx) => {
    await tx.update(automationWorkerRuns).set({
      status: "failed",
      completedAt: new Date(),
      durationMs: sql`GREATEST(0, floor(extract(epoch FROM (now() - ${automationWorkerRuns.startedAt})) * 1000)::int)`,
      failedStages: ["worker_interrupted"],
    }).where(and(
      eq(automationWorkerRuns.status, "running"),
      lte(automationWorkerRuns.startedAt, sql`now() - interval '3 minutes'`),
    ));
    return tx.insert(automationWorkerRuns).values({
      invokedBy, status: "running", stageResults: [], failedStages: [],
    }).returning({ id: automationWorkerRuns.id, startedAt: automationWorkerRuns.startedAt });
  });
  if (!run) throw new Error("automation_worker_run_start_failed");
  return run;
}

export async function finishAutomationWorkerRun(id: string, report: AutomationWorkerPipelineReport) {
  const status = report.failedStages.length === 0 ? "succeeded" : "partial_failure";
  const stageResults = report.stages.map(({ name, status: stageStatus, durationMs, errorCode }) => ({
    name, status: stageStatus, durationMs, ...(errorCode ? { errorCode } : {}),
  }));
  const [updated] = await getDb().update(automationWorkerRuns).set({
    status, completedAt: new Date(), durationMs: report.durationMs,
    stageResults, failedStages: report.failedStages,
  }).where(and(eq(automationWorkerRuns.id, id), eq(automationWorkerRuns.status, "running"))).returning({ id: automationWorkerRuns.id });
  if (!updated) throw new Error("automation_worker_run_finish_missing");
  return status;
}

export async function failAutomationWorkerRun(id: string) {
  await getDb().update(automationWorkerRuns).set({
    status: "failed", completedAt: new Date(), durationMs: 0,
    failedStages: ["worker_pipeline_failed"],
  }).where(and(eq(automationWorkerRuns.id, id), eq(automationWorkerRuns.status, "running")));
}

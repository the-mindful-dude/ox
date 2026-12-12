export interface AutomationWorkerStage<T = unknown> {
  name: string;
  run: () => Promise<T>;
}

export interface AutomationWorkerStageReport<T = unknown> {
  name: string;
  status: "succeeded" | "failed";
  durationMs: number;
  result?: T;
  errorCode?: "stage_failed";
}

export interface AutomationWorkerPipelineReport {
  durationMs: number;
  stages: AutomationWorkerStageReport[];
  failedStages: string[];
}

/**
 * Runs independent worker responsibilities in a stable order. A failed stage
 * is recorded without suppressing later stages, so one monitor failure cannot
 * starve dispatch, step execution, or notification delivery for the whole tick.
 * Error details are deliberately not serialized into the scheduler response.
 */
export async function runAutomationWorkerPipeline(
  stages: AutomationWorkerStage[],
  now: () => number = Date.now,
): Promise<AutomationWorkerPipelineReport> {
  const startedAt = now();
  const reports: AutomationWorkerStageReport[] = [];
  const seen = new Set<string>();

  for (const stage of stages) {
    if (!stage.name.trim() || seen.has(stage.name)) {
      throw new Error("automation_worker_stage_name_invalid");
    }
    seen.add(stage.name);

    const stageStartedAt = now();
    try {
      const result = await stage.run();
      reports.push({
        name: stage.name,
        status: "succeeded",
        durationMs: Math.max(0, Math.round(now() - stageStartedAt)),
        result,
      });
    } catch {
      reports.push({
        name: stage.name,
        status: "failed",
        durationMs: Math.max(0, Math.round(now() - stageStartedAt)),
        errorCode: "stage_failed",
      });
    }
  }

  return {
    durationMs: Math.max(0, Math.round(now() - startedAt)),
    stages: reports,
    failedStages: reports.filter((stage) => stage.status === "failed").map((stage) => stage.name),
  };
}

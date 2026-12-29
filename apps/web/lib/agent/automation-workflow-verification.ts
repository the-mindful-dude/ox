import { getRun } from "workflow/api";

export type WorkflowProviderRunStatus =
  | "running"
  | "completed"
  | "failed"
  | "not_found"
  | "expired"
  | "unavailable"
  | "unknown";

export type WorkflowRunStatusLookup = (runId: string) => Promise<unknown>;
export type WorkflowRunInspection = { status: WorkflowProviderRunStatus; returnValue?: unknown };
export type WorkflowRunInspectionLookup = (runId: string) => Promise<{ status: unknown; returnValue?: unknown }>;

function mapProviderStatus(status: unknown): WorkflowProviderRunStatus {
  return status === "running" || status === "completed" || status === "failed" ? status : "unknown";
}

/**
 * Inspect a completed workflow's return value as well as its provider state.
 * A completed orchestration can legitimately return without completing the
 * agent run (for example, when another valid execution lease is still active).
 */
export async function inspectWorkflowRun(
  runId: string,
  lookup: WorkflowRunInspectionLookup = async (id) => {
    const run = getRun(id);
    const status = await run.status;
    return {
      status,
      ...(status === "completed" ? { returnValue: await run.returnValue } : {}),
    };
  },
): Promise<WorkflowRunInspection> {
  try {
    const observation = await lookup(runId);
    return {
      status: mapProviderStatus(observation.status),
      ...(observation.returnValue !== undefined ? { returnValue: observation.returnValue } : {}),
    };
  } catch (error) {
    return { status: classifyLookupError(error) };
  }
}

function classifyLookupError(error: unknown): WorkflowProviderRunStatus {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : "";
  if (/RunExpiredError|run.?expired/i.test(name) || /run data.*expired/i.test(message)) return "expired";
  if (/WorkflowRunNotFoundError|run.?not.?found/i.test(name) || /workflow run.*not found/i.test(message)) return "not_found";
  return "unavailable";
}

/**
 * Read the authoritative status from the Workflow provider.
 * Provider errors are represented as bounded states so an unavailable provider
 * never gets misreported as a failed workflow execution.
 */
export async function inspectWorkflowRunStatus(
  runId: string,
  lookup: WorkflowRunStatusLookup = async (id) => getRun(id).status,
): Promise<WorkflowProviderRunStatus> {
  try {
    const status = await lookup(runId);
    return mapProviderStatus(status);
  } catch (error) {
    return classifyLookupError(error);
  }
}

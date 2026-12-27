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
    if (status === "running" || status === "completed" || status === "failed") return status;
    return "unknown";
  } catch (error) {
    return classifyLookupError(error);
  }
}

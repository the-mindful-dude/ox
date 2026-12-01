import {
  fetchResearchEntries,
  loadResearchRunSource,
  markResearchRunFailed,
  persistResearchEntries,
} from "./research-ingestion-steps";

export async function researchIngestionWorkflow(runId: number) {
  "use workflow";
  try {
    const source = await loadResearchRunSource(runId);
    const entries = await fetchResearchEntries(source);
    return await persistResearchEntries(source, entries);
  } catch (error) {
    const code = error instanceof Error && /^[a-z0-9_]+$/.test(error.message)
      ? error.message
      : "research_workflow_failed";
    await markResearchRunFailed(runId, code);
    throw error;
  }
}

import {
  executeAgentRunStep,
  failAgentRunStep,
  type AgentWorkflowInput,
} from "./agent-workflow-steps";

export async function agentRunWorkflow(input: AgentWorkflowInput) {
  "use workflow";
  try {
    return await executeAgentRunStep(input);
  } catch (error) {
    const code = error instanceof Error && /^[a-z0-9_]+$/.test(error.message)
      ? error.message
      : "agent_workflow_failed";
    await failAgentRunStep({
      runId: input.runId,
      workspaceId: input.workspaceId,
      errorCode: code,
    });
    throw error;
  }
}

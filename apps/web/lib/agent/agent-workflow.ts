import { sleep } from "workflow";
import {
  executeAgentRunStep,
  failAgentRunStep,
  type AgentWorkflowInput,
} from "./agent-workflow-steps";

export async function agentRunWorkflow(input: AgentWorkflowInput) {
  "use workflow";
  while (true) {
    try {
      const result = await executeAgentRunStep(input);
      if (result.status !== "waiting_for_approval") return result;
      await sleep("15s");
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
}

export type AgentRunKind =
  | "automation"
  | "monitoring"
  | "research"
  | "source_monitoring"
  | "content_generation"
  | "analytics_sync"
  | "publishing"
  | "incident_response"
  | "reporting"
  | "customer_operations"
  | "knowledge_operations"
  | "task_coordination";

export type AgentRunStatus =
  | "queued"
  | "running"
  | "waiting_for_approval"
  | "succeeded"
  | "failed"
  | "cancelled";

export interface AgentRun {
  id: string;
  workspaceId: string;
  requestedBy: string;
  kind: AgentRunKind;
  status: AgentRunStatus;
  inputSnapshot: Record<string, unknown>;
  resultSummary: string | null;
  errorCode: string | null;
  attemptCount: number;
  scheduledFor: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  idempotencyKey: string;
  traceId: string;
}

export interface AgentRunEvent {
  id: string;
  runId: string;
  sequence: number;
  type: "progress" | "tool_started" | "tool_completed" | "approval_required" | "warning" | "error";
  message: string;
  data: Record<string, unknown>;
  createdAt: string;
}

const allowedTransitions: Record<AgentRunStatus, AgentRunStatus[]> = {
  queued: ["running", "cancelled"],
  running: ["waiting_for_approval", "succeeded", "failed", "cancelled"],
  waiting_for_approval: ["running", "cancelled"],
  succeeded: [],
  failed: ["queued"],
  cancelled: [],
};

export function transitionAgentRun(run: AgentRun, next: AgentRunStatus): AgentRun {
  if (!allowedTransitions[run.status].includes(next)) {
    throw new Error(`Invalid agent run transition: ${run.status} -> ${next}`);
  }
  return {
    ...run,
    status: next,
    startedAt: next === "running" && run.startedAt === null ? new Date().toISOString() : run.startedAt,
    finishedAt: ["succeeded", "failed", "cancelled"].includes(next) ? new Date().toISOString() : null,
  };
}

export {
  validateAutomationSignalEnvelope,
  type AutomationActionClass,
  type AutomationAutonomyMode,
  type AutomationDefinitionSnapshot,
  type AutomationSignalEnvelope,
  type AutomationSignalValidation,
  type AutomationStatus,
  type AutomationStepSnapshot,
  type AutomationTrigger,
} from "./automation";

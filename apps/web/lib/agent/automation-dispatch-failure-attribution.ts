export type DispatchFailurePhase =
  | "capacity"
  | "workflow_handoff"
  | "automation_configuration"
  | "persistence"
  | "worker_lease"
  | "agent_execution"
  | "unknown";

export type DispatchFailureAttribution = {
  phase: DispatchFailurePhase;
  summary: string;
  operatorAction: string;
};

const ATTRIBUTIONS: Record<string, Omit<DispatchFailureAttribution, "phase"> & { phase: DispatchFailurePhase }> = {
  workspace_daily_run_budget_exhausted: {
    phase: "capacity",
    summary: "Workspace daily execution budget was exhausted.",
    operatorAction: "Wait for the workspace budget window to reset, then replay the dispatch if it remains queued.",
  },
  workspace_concurrency_budget_exhausted: {
    phase: "capacity",
    summary: "Workspace concurrency capacity was exhausted.",
    operatorAction: "Allow active runs to finish, then replay the dispatch if it remains queued.",
  },
  workflow_enqueue_failed: {
    phase: "workflow_handoff",
    summary: "The agent workflow could not be enqueued.",
    operatorAction: "Inspect workflow service availability and the linked agent run before replaying.",
  },
  workflow_enqueue_conflict_missing_run_id: {
    phase: "workflow_handoff",
    summary: "Workflow idempotency conflict did not return its original run ID.",
    operatorAction: "Inspect the workflow idempotency token and provider run history before replaying.",
  },
  workflow_run_id_conflict: {
    phase: "workflow_handoff",
    summary: "The persisted agent run is already associated with a different workflow run.",
    operatorAction: "Reconcile the agent run and workflow provider records before replaying.",
  },
  dispatch_automation_inactive: {
    phase: "automation_configuration",
    summary: "The automation was not active when the dispatch was processed.",
    operatorAction: "Activate the automation and explicitly replay the dispatch if it is still required.",
  },
  dispatch_version_missing: {
    phase: "automation_configuration",
    summary: "The dispatch references an unavailable automation version.",
    operatorAction: "Restore or reconcile the referenced automation version before replaying.",
  },
  dispatch_signal_missing: {
    phase: "automation_configuration",
    summary: "The source signal for this dispatch could not be found.",
    operatorAction: "Inspect signal retention and dispatch references; do not replay until the source is reconciled.",
  },
  dispatch_workspace_missing: {
    phase: "persistence",
    summary: "The dispatch workspace could not be loaded.",
    operatorAction: "Inspect workspace ownership and dispatch foreign-key integrity.",
  },
  dispatch_conversation_create_failed: {
    phase: "persistence",
    summary: "The agent conversation could not be created.",
    operatorAction: "Inspect conversation persistence constraints and the associated workspace records.",
  },
  dispatch_message_create_failed: {
    phase: "persistence",
    summary: "The initial agent message could not be persisted.",
    operatorAction: "Inspect message persistence constraints and the associated conversation.",
  },
  dispatch_agent_run_create_failed: {
    phase: "persistence",
    summary: "The agent execution record could not be created.",
    operatorAction: "Inspect agent-run persistence constraints and idempotency-key conflicts.",
  },
  dispatch_automation_run_create_failed: {
    phase: "persistence",
    summary: "The automation execution record could not be created.",
    operatorAction: "Inspect automation-run persistence constraints and signal idempotency.",
  },
  agent_run_not_found: {
    phase: "agent_execution",
    summary: "The workflow could not locate its persisted agent run.",
    operatorAction: "Check workspace/run correlation and the agent-run retention or deletion history.",
  },
  agent_run_not_active: {
    phase: "agent_execution",
    summary: "The workflow started for an agent run that was no longer active.",
    operatorAction: "Inspect the agent run lifecycle and workflow retry history before replaying.",
  },
  agent_lease_lost: {
    phase: "agent_execution",
    summary: "The agent worker lost its fenced execution lease.",
    operatorAction: "Inspect lease renewal, worker concurrency and stale execution recovery.",
  },
  provider_request_failed: {
    phase: "agent_execution",
    summary: "The model provider request failed.",
    operatorAction: "Inspect provider availability, response status and request correlation before retrying.",
  },
  agent_provider_failed: {
    phase: "agent_execution",
    summary: "The agent provider failed to complete the execution.",
    operatorAction: "Inspect provider logs and the agent run's persisted lifecycle events.",
  },
  tool_execution_failed: {
    phase: "agent_execution",
    summary: "A tool invocation failed during agent execution.",
    operatorAction: "Inspect the failed tool event and its input/output validation details.",
  },
  automation_action_not_allowed: {
    phase: "agent_execution",
    summary: "The agent attempted an action not permitted by the automation policy.",
    operatorAction: "Review the automation's allowed actions and the execution snapshot; do not broaden permissions without review.",
  },
  checkpoint_idempotency_conflict: {
    phase: "agent_execution",
    summary: "An agent checkpoint conflicted with an existing idempotency record.",
    operatorAction: "Inspect checkpoint identity and persisted event sequence before replaying.",
  },
  checkpoint_payload_invalid: {
    phase: "agent_execution",
    summary: "An agent checkpoint payload failed validation.",
    operatorAction: "Inspect the checkpoint payload schema and the event that produced it.",
  },
  dispatch_claim_lease_expired: {
    phase: "worker_lease",
    summary: "The previous worker claim expired before its attempt completed.",
    operatorAction: "Inspect worker latency and lease duration; confirm no stale worker is still acting.",
  },
};

export function attributeDispatchFailure(errorCode: string | null | undefined): DispatchFailureAttribution | null {
  if (!errorCode) return null;
  return ATTRIBUTIONS[errorCode] ?? {
    phase: "unknown",
    summary: "The dispatch failed with an unclassified error code.",
    operatorAction: "Inspect the correlated attempt, agent run and workflow logs before replaying.",
  };
}

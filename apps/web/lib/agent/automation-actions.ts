export type AutomationActionClass = "read" | "workspace_write" | "external_write" | "restricted";
export type AutomationAutonomy = "observe" | "prepare";

export interface AutomationActionDefinition {
  id: string;
  version: number;
  title: string;
  description: string;
  actionClass: AutomationActionClass;
  allowedAutonomy: readonly AutomationAutonomy[];
  approvalRequired: boolean;
  timeoutMs: number;
  runtimeTool: string | null;
  runtimeReady: boolean;
  status: "available" | "reserved";
  inputSchema: Record<string, unknown>;
}

const ACTIONS: readonly AutomationActionDefinition[] = [
  {
    id: "research.search_saved_evidence", version: 1, title: "Search saved research",
    description: "Search evidence already stored in this workspace. Does not browse the public web.",
    actionClass: "read", allowedAutonomy: ["observe", "prepare"], approvalRequired: false,
    timeoutMs: 10_000, runtimeTool: "research_search_saved_evidence", runtimeReady: false, status: "available",
    inputSchema: { type: "object", additionalProperties: false, required: ["query"], properties: {
      query: { type: "string", minLength: 2, maxLength: 200 },
      limit: { type: "integer", minimum: 1, maximum: 4 },
    } },
  },
  {
    id: "research.create_brief", version: 1, title: "Create research brief",
    description: "Create an internal research brief for review. Never publishes or sends it.",
    actionClass: "workspace_write", allowedAutonomy: ["prepare"], approvalRequired: false,
    timeoutMs: 15_000, runtimeTool: "research_create_brief", runtimeReady: false, status: "available",
    inputSchema: { type: "object", additionalProperties: false, required: ["title", "researchQuestion"], properties: {
      title: { type: "string", minLength: 2, maxLength: 160 },
      researchQuestion: { type: "string", minLength: 5, maxLength: 2000 },
      summary: { type: "string", maxLength: 12000 },
      evidenceItemIds: { type: "array", maxItems: 10, uniqueItems: true, items: { type: "integer", minimum: 1 } },
    } },
  },
  {
    id: "content.create_draft", version: 1, title: "Create content draft",
    description: "Create a content draft in needs-review state. Does not approve, schedule or publish.",
    actionClass: "workspace_write", allowedAutonomy: ["prepare"], approvalRequired: false,
    timeoutMs: 15_000, runtimeTool: "content_create_draft", runtimeReady: false, status: "available",
    inputSchema: { type: "object", additionalProperties: false, required: ["platform", "body"], properties: {
      platform: { type: "string", enum: ["x", "linkedin", "facebook_page", "daily_dev"] },
      body: { type: "string", minLength: 1, maxLength: 20000 },
      evidenceItemIds: { type: "array", maxItems: 10, uniqueItems: true, items: { type: "integer", minimum: 1 } },
    } },
  },
  {
    id: "publishing.publish_content", version: 1, title: "Publish approved content",
    description: "Reserved. External publishing is not enabled in automation workflows.",
    actionClass: "external_write", allowedAutonomy: [], approvalRequired: true,
    timeoutMs: 30_000, runtimeTool: null, runtimeReady: false, status: "reserved",
    inputSchema: { type: "object", additionalProperties: false, required: ["contentId"], properties: {
      contentId: { type: "string", minLength: 1, maxLength: 128 },
    } },
  },
] as const;

export interface AutomationWorkflowStep {
  id: string;
  actionId: string;
  actionVersion: number;
  actionClass: AutomationActionClass;
  input: Record<string, unknown>;
  approvalRequired: boolean;
  timeoutMs: number;
}

export interface AutomationWorkflow {
  version: 1;
  steps: AutomationWorkflowStep[];
}

export type WorkflowValidation =
  | { valid: true; value: AutomationWorkflow; allowedActionIds: string[] }
  | { valid: false; reason: string; stepId?: string };

export function listAutomationActions() {
  return ACTIONS.map((action) => ({ ...action, allowedAutonomy: [...action.allowedAutonomy] }));
}

export function getAutomationAction(id: string) {
  return ACTIONS.find((action) => action.id === id) ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateActionInput(actionId: string, input: Record<string, unknown>): string | null {
  const keys = Object.keys(input);
  if (actionId === "research.search_saved_evidence") {
    if (keys.some((key) => !["query", "limit"].includes(key))) return "unsupported_input";
    if (typeof input.query !== "string" || input.query.trim().length < 2 || input.query.length > 200) return "invalid_query";
    if (input.limit !== undefined && (!Number.isInteger(input.limit) || Number(input.limit) < 1 || Number(input.limit) > 4)) return "invalid_limit";
    return null;
  }
  if (actionId === "research.create_brief") {
    if (keys.some((key) => !["title", "researchQuestion", "summary", "evidenceItemIds"].includes(key))) return "unsupported_input";
    if (typeof input.title !== "string" || input.title.trim().length < 2 || input.title.length > 160) return "invalid_title";
    if (typeof input.researchQuestion !== "string" || input.researchQuestion.trim().length < 5 || input.researchQuestion.length > 2000) return "invalid_research_question";
    if (input.summary !== undefined && (typeof input.summary !== "string" || input.summary.length > 12000)) return "invalid_summary";
    if (input.evidenceItemIds !== undefined && (!validEvidenceIds(input.evidenceItemIds))) return "invalid_evidence_ids";
    return null;
  }
  if (actionId === "content.create_draft") {
    if (keys.some((key) => !["platform", "body", "evidenceItemIds"].includes(key))) return "unsupported_input";
    if (!["x", "linkedin", "facebook_page", "daily_dev"].includes(String(input.platform))) return "invalid_platform";
    if (typeof input.body !== "string" || input.body.trim().length < 1 || input.body.length > 20000) return "invalid_body";
    if (input.evidenceItemIds !== undefined && (!validEvidenceIds(input.evidenceItemIds))) return "invalid_evidence_ids";
    return null;
  }
  return "action_not_available";
}

function validEvidenceIds(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= 10
    && value.every((id) => typeof id === "number" && Number.isSafeInteger(id) && id > 0)
    && new Set(value).size === value.length;
}

/**
 * Validate a persisted workflow definition. This is a definition-time contract,
 * not an execution authorization. Runtime dispatch remains independently gated.
 */
export function validateAutomationWorkflow(input: unknown, autonomy: AutomationAutonomy): WorkflowValidation {
  if (!isRecord(input) || input.version !== 1 || !Array.isArray(input.steps) || input.steps.length > 10) {
    return { valid: false, reason: "invalid_workflow_shape" };
  }
  const ids = new Set<string>();
  const steps: AutomationWorkflowStep[] = [];
  for (const raw of input.steps) {
    if (!isRecord(raw)) return { valid: false, reason: "invalid_step_shape" };
    if (Object.keys(raw).some((key) => !["id", "actionId", "actionVersion", "actionClass", "input", "approvalRequired", "timeoutMs"].includes(key))) return { valid: false, reason: "unsupported_step_property" };
    const stepId = typeof raw.id === "string" ? raw.id : "";
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(stepId) || ids.has(stepId)) return { valid: false, reason: "invalid_step_id", stepId };
    ids.add(stepId);
    const actionId = typeof raw.actionId === "string" ? raw.actionId : "";
    const action = getAutomationAction(actionId);
    if (!action || action.status !== "available") return { valid: false, reason: "action_not_executable", stepId };
    if (!action.allowedAutonomy.includes(autonomy)) return { valid: false, reason: "autonomy_not_allowed", stepId };
    if (raw.actionVersion !== action.version) return { valid: false, reason: "action_version_mismatch", stepId };
    if (raw.actionClass !== action.actionClass || raw.approvalRequired !== action.approvalRequired) return { valid: false, reason: "policy_mismatch", stepId };
    if (raw.timeoutMs !== action.timeoutMs) return { valid: false, reason: "timeout_policy_mismatch", stepId };
    if (!isRecord(raw.input)) return { valid: false, reason: "invalid_action_input", stepId };
    const inputError = validateActionInput(actionId, raw.input);
    if (inputError) return { valid: false, reason: inputError, stepId };
    steps.push({
      id: stepId, actionId, actionVersion: action.version, actionClass: action.actionClass,
      input: raw.input, approvalRequired: action.approvalRequired, timeoutMs: action.timeoutMs,
    });
  }
  return { valid: true, value: { version: 1, steps }, allowedActionIds: [...new Set(steps.map((step) => step.actionId))] };
}

/** Runtime dispatch must call this independently of definition validation. */
export function areAutomationWorkflowActionsExecutable(workflow: AutomationWorkflow): boolean {
  return workflow.steps.every((step) => {
    const action = getAutomationAction(step.actionId);
    return Boolean(action && action.status === "available" && action.runtimeReady);
  });
}

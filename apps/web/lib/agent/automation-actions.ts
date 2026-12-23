export type AutomationActionClass = "read" | "workspace_write" | "external_write" | "restricted";
export type AutomationAutonomy = "observe" | "prepare" | "execute_approved" | "bounded_autonomous" | "restricted";
export type AutomationCapability = "research.read" | "research.write" | "content.read" | "content.write" | "publishing.write";
export type AutomationIdempotencyPolicy = "read_only" | "transactional_workspace_effect" | "external_provider_key";
export type AutomationApprovalPolicy = "none" | "independent_reviewer" | "provider_confirmation";

export interface AutomationActionDefinition {
  id: string;
  version: number;
  title: string;
  description: string;
  actionClass: AutomationActionClass;
  requiredCapabilities: readonly AutomationCapability[];
  allowedAutonomy: readonly AutomationAutonomy[];
  approvalRequired: boolean;
  approvalPolicy: AutomationApprovalPolicy;
  idempotencyPolicy: AutomationIdempotencyPolicy;
  timeoutMs: number;
  runtimeTool: string | null;
  runtimeReady: boolean;
  status: "available" | "reserved";
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
}

const ACTIONS: readonly AutomationActionDefinition[] = [
  {
    id: "research.search_saved_evidence", version: 1, title: "Search saved research",
    description: "Search evidence already stored in this workspace. Does not browse the public web.",
    actionClass: "read", requiredCapabilities: ["research.read"],
    allowedAutonomy: ["observe", "prepare", "execute_approved", "bounded_autonomous"],
    approvalRequired: false, approvalPolicy: "none", idempotencyPolicy: "read_only",
    timeoutMs: 10_000, runtimeTool: "research_search_saved_evidence", runtimeReady: true, status: "available",
    inputSchema: { type: "object", additionalProperties: false, required: ["query"], properties: {
      query: { type: "string", minLength: 2, maxLength: 200 },
      limit: { type: "integer", minimum: 1, maximum: 4 },
    } },
    outputSchema: { type: "object", additionalProperties: false, required: ["query", "count", "items"], properties: {
      query: { type: "string", maxLength: 200 }, count: { type: "integer", minimum: 0, maximum: 4 },
      items: { type: "array", maxItems: 4, items: { type: "object" } },
    } },
  },
  {
    id: "research.create_brief", version: 1, title: "Create research brief",
    description: "Create an internal research brief for review. Never publishes or sends it.",
    actionClass: "workspace_write", requiredCapabilities: ["research.write"],
    allowedAutonomy: ["prepare", "execute_approved"], approvalRequired: true,
    approvalPolicy: "independent_reviewer", idempotencyPolicy: "transactional_workspace_effect",
    timeoutMs: 15_000, runtimeTool: "research_create_brief", runtimeReady: true, status: "available",
    inputSchema: { type: "object", additionalProperties: false, required: ["title", "researchQuestion"], properties: {
      title: { type: "string", minLength: 2, maxLength: 160 },
      researchQuestion: { type: "string", minLength: 5, maxLength: 2000 },
      summary: { type: "string", maxLength: 12000 },
      evidenceItemIds: { type: "array", maxItems: 10, uniqueItems: true, items: { type: "integer", minimum: 1 } },
    } },
    outputSchema: { type: "object", additionalProperties: false, required: ["briefId", "title", "status", "linkedEvidenceCount"], properties: {
      briefId: { type: "integer", minimum: 1 }, title: { type: "string", maxLength: 160 },
      status: { type: "string", enum: ["draft"] }, linkedEvidenceCount: { type: "integer", minimum: 0, maximum: 10 },
    } },
  },
  {
    id: "content.create_draft", version: 1, title: "Create content draft",
    description: "Create a content draft in needs-review state. Does not approve, schedule or publish.",
    actionClass: "workspace_write", requiredCapabilities: ["content.write"],
    allowedAutonomy: ["prepare", "execute_approved"], approvalRequired: true,
    approvalPolicy: "independent_reviewer", idempotencyPolicy: "transactional_workspace_effect",
    timeoutMs: 15_000, runtimeTool: "content_create_draft", runtimeReady: true, status: "available",
    inputSchema: { type: "object", additionalProperties: false, required: ["platform", "body"], properties: {
      platform: { type: "string", enum: ["x", "linkedin", "facebook_page", "daily_dev"] },
      body: { type: "string", minLength: 1, maxLength: 20000 },
    } },
    outputSchema: { type: "object", additionalProperties: false, required: ["draftId", "platform", "status", "revision", "characterCount"], properties: {
      draftId: { type: "integer", minimum: 1 }, platform: { type: "string", enum: ["x", "linkedin", "facebook_page", "daily_dev"] },
      status: { type: "string", enum: ["needs_review"] }, revision: { type: "integer", minimum: 1 },
      characterCount: { type: "integer", minimum: 0, maximum: 20000 },
    } },
  },
  {
    id: "publishing.publish_content", version: 1, title: "Publish approved content",
    description: "Reserved. External publishing is not enabled in automation workflows.",
    actionClass: "external_write", requiredCapabilities: ["publishing.write"],
    allowedAutonomy: [], approvalRequired: true,
    approvalPolicy: "provider_confirmation", idempotencyPolicy: "external_provider_key",
    timeoutMs: 30_000, runtimeTool: null, runtimeReady: false, status: "reserved",
    inputSchema: { type: "object", additionalProperties: false, required: ["contentId"], properties: {
      contentId: { type: "string", minLength: 1, maxLength: 128 },
    } },
    outputSchema: { type: "object", additionalProperties: false, required: ["providerPostId"], properties: {
      providerPostId: { type: "string", minLength: 1, maxLength: 256 },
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
  return ACTIONS.map((action) => ({
    ...action,
    requiredCapabilities: [...action.requiredCapabilities],
    allowedAutonomy: [...action.allowedAutonomy],
    inputSchema: structuredClone(action.inputSchema),
    outputSchema: structuredClone(action.outputSchema),
  }));
}

export function getAutomationAction(id: string) {
  return ACTIONS.find((action) => action.id === id) ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validEvidenceIds(value: unknown): value is number[] {
  return Array.isArray(value) && value.length <= 10
    && value.every((id) => typeof id === "number" && Number.isSafeInteger(id) && id > 0)
    && new Set(value).size === value.length;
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
    if (input.evidenceItemIds !== undefined && !validEvidenceIds(input.evidenceItemIds)) return "invalid_evidence_ids";
    return null;
  }
  if (actionId === "content.create_draft") {
    if (keys.some((key) => !["platform", "body"].includes(key))) return "unsupported_input";
    if (!["x", "linkedin", "facebook_page", "daily_dev"].includes(String(input.platform))) return "invalid_platform";
    if (typeof input.body !== "string" || input.body.trim().length < 1 || input.body.length > 20000) return "invalid_body";
    return null;
  }
  return "action_not_available";
}

/** Validate the adapter result against the action's versioned output contract. */
export function validateAutomationActionOutput(actionId: string, value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const action = getAutomationAction(actionId);
  if (!action) return false;
  const keys = Object.keys(value);
  if (actionId === "research.search_saved_evidence") {
    return keys.every((key) => ["query", "count", "items"].includes(key))
      && typeof value.query === "string" && value.query.length <= 200
      && Number.isSafeInteger(value.count) && Number(value.count) >= 0 && Number(value.count) <= 4
      && Array.isArray(value.items) && value.items.length <= 4
      && value.items.length === value.count && value.items.every(isRecord);
  }
  if (actionId === "research.create_brief") {
    return keys.length === 4 && keys.every((key) => ["briefId", "title", "status", "linkedEvidenceCount"].includes(key))
      && Number.isSafeInteger(value.briefId) && Number(value.briefId) > 0
      && typeof value.title === "string" && value.title.length <= 160
      && value.status === "draft"
      && Number.isSafeInteger(value.linkedEvidenceCount) && Number(value.linkedEvidenceCount) >= 0 && Number(value.linkedEvidenceCount) <= 10;
  }
  if (actionId === "content.create_draft") {
    return keys.length === 5 && keys.every((key) => ["draftId", "platform", "status", "revision", "characterCount"].includes(key))
      && Number.isSafeInteger(value.draftId) && Number(value.draftId) > 0
      && ["x", "linkedin", "facebook_page", "daily_dev"].includes(String(value.platform))
      && value.status === "needs_review"
      && Number.isSafeInteger(value.revision) && Number(value.revision) >= 1
      && Number.isSafeInteger(value.characterCount) && Number(value.characterCount) >= 0 && Number(value.characterCount) <= 20_000;
  }
  return false;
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
    if (!action || action.status !== "available" || !action.runtimeReady) return { valid: false, reason: "action_not_executable", stepId };
    if (!action.allowedAutonomy.includes(autonomy)) return { valid: false, reason: "autonomy_not_allowed", stepId };
    if (raw.actionVersion !== action.version) return { valid: false, reason: "action_version_mismatch", stepId };
    if (raw.actionClass !== action.actionClass || raw.approvalRequired !== action.approvalRequired) return { valid: false, reason: "policy_mismatch", stepId };
    if (raw.timeoutMs !== action.timeoutMs) return { valid: false, reason: "timeout_policy_mismatch", stepId };
    if (!isRecord(raw.input)) return { valid: false, reason: "invalid_action_input", stepId };
    const inputError = validateActionInput(actionId, raw.input);
    if (inputError) return { valid: false, reason: inputError, stepId };
    steps.push({
      id: stepId, actionId, actionVersion: action.version, actionClass: action.actionClass,
      input: structuredClone(raw.input), approvalRequired: action.approvalRequired, timeoutMs: action.timeoutMs,
    });
  }
  return { valid: true, value: { version: 1, steps }, allowedActionIds: [...new Set(steps.map((step) => step.actionId))] };
}

/** Runtime dispatch must call this independently of definition validation. */
export function areAutomationWorkflowActionsExecutable(workflow: AutomationWorkflow): boolean {
  return workflow.steps.every((step) => {
    const action = getAutomationAction(step.actionId);
    return Boolean(action && action.status === "available" && action.runtimeReady && action.version === step.actionVersion);
  });
}

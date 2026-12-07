export type AutomationStatus = "draft" | "active" | "paused" | "archived";

export type AutomationTrigger =
  | { type: "manual" }
  | { type: "schedule"; scheduleId: string; timezone: string }
  | { type: "webhook"; endpointId: string; signatureScheme: "hmac_sha256" }
  | { type: "integration_event"; connectorId: string; eventTypes: string[] }
  | { type: "monitor_condition"; monitorId: string; conditionId: string }
  | { type: "internal_event"; eventTypes: string[]; maxDepth: number };

export type AutomationAutonomyMode =
  | "observe"
  | "prepare"
  | "execute_approved"
  | "bounded_autonomous"
  | "restricted";

export type AutomationActionClass =
  | "read"
  | "workspace_write"
  | "external_write"
  | "restricted";

export interface AutomationStepSnapshot {
  id: string;
  actionId: string;
  actionVersion: number;
  actionClass: AutomationActionClass;
  input: Record<string, unknown>;
  approvalRequired: boolean;
  timeoutMs: number;
}

export interface AutomationDefinitionSnapshot {
  id: string;
  workspaceId: number;
  version: number;
  name: string;
  status: Extract<AutomationStatus, "active">;
  trigger: AutomationTrigger;
  autonomy: AutomationAutonomyMode;
  allowedActionIds: string[];
  workflowVersion: number;
  steps: AutomationStepSnapshot[];
  createdAt: string;
}

export interface AutomationSignalEnvelope {
  id: string;
  workspaceId: number;
  automationId: string | null;
  schemaVersion: number;
  provenance: "trusted_adapter" | "verified_webhook" | "internal";
  triggerId: string;
  triggerType: AutomationTrigger["type"];
  eventType: string;
  sourceId: string;
  occurredAt: string;
  receivedAt: string;
  deduplicationKey: string;
  correlationId: string;
  causationId: string | null;
  depth: number;
  payload: Record<string, unknown>;
}

export type AutomationSignalValidation =
  | { valid: true; value: AutomationSignalEnvelope }
  | { valid: false; reason: "not_object" | "invalid_identity" | "invalid_trigger" | "invalid_timestamp" | "invalid_depth" | "invalid_payload" | "payload_too_large" | "invalid_provenance" };

const triggerTypes = new Set<AutomationTrigger["type"]>([
  "manual", "schedule", "webhook", "integration_event", "monitor_condition", "internal_event",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, maxLength = 200): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength;
}

/**
 * Validate an untrusted signal before it can enter the automation resolver.
 * expectedWorkspaceId must come from the authenticated or verified trigger adapter,
 * never from the untrusted signal itself. This is not an authentication boundary.
 */
export function validateAutomationSignalEnvelope(
  input: unknown,
  expectedWorkspaceId: number,
  maxPayloadBytes = 16 * 1024,
): AutomationSignalValidation {
  if (!Number.isSafeInteger(expectedWorkspaceId) || expectedWorkspaceId <= 0) {
    return { valid: false, reason: "invalid_identity" };
  }
  if (!isRecord(input)) return { valid: false, reason: "not_object" };
  if (
    !isBoundedString(input.id, 128)
    || !Number.isSafeInteger(input.workspaceId)
    || Number(input.workspaceId) !== expectedWorkspaceId
    || !(input.automationId === null || isBoundedString(input.automationId, 128))
    || !isBoundedString(input.triggerId, 128)
    || !isBoundedString(input.eventType, 160)
    || !isBoundedString(input.sourceId, 160)
    || !isBoundedString(input.deduplicationKey, 256)
    || !isBoundedString(input.correlationId, 128)
    || !(input.causationId === null || isBoundedString(input.causationId, 128))
  ) return { valid: false, reason: "invalid_identity" };

  if (!Number.isSafeInteger(input.schemaVersion) || Number(input.schemaVersion) < 1) {
    return { valid: false, reason: "invalid_identity" };
  }
  if (!["trusted_adapter", "verified_webhook", "internal"].includes(String(input.provenance))) {
    return { valid: false, reason: "invalid_provenance" };
  }
  if (typeof input.triggerType !== "string" || !triggerTypes.has(input.triggerType as AutomationTrigger["type"])) {
    return { valid: false, reason: "invalid_trigger" };
  }
  if (
    typeof input.occurredAt !== "string" || !Number.isFinite(Date.parse(input.occurredAt))
    || typeof input.receivedAt !== "string" || !Number.isFinite(Date.parse(input.receivedAt))
  ) return { valid: false, reason: "invalid_timestamp" };
  if (!Number.isSafeInteger(input.depth) || Number(input.depth) < 0 || Number(input.depth) > 16) {
    return { valid: false, reason: "invalid_depth" };
  }
  if (!isRecord(input.payload)) return { valid: false, reason: "invalid_payload" };

  let payloadBytes: number;
  try {
    payloadBytes = new TextEncoder().encode(JSON.stringify(input.payload)).byteLength;
  } catch {
    return { valid: false, reason: "invalid_payload" };
  }
  if (payloadBytes > maxPayloadBytes) return { valid: false, reason: "payload_too_large" };

  return {
    valid: true,
    value: {
      id: input.id,
      workspaceId: expectedWorkspaceId,
      automationId: input.automationId as string | null,
      schemaVersion: Number(input.schemaVersion),
      provenance: input.provenance as AutomationSignalEnvelope["provenance"],
      triggerId: input.triggerId,
      triggerType: input.triggerType as AutomationTrigger["type"],
      eventType: input.eventType,
      sourceId: input.sourceId,
      occurredAt: input.occurredAt,
      receivedAt: input.receivedAt,
      deduplicationKey: input.deduplicationKey,
      correlationId: input.correlationId,
      causationId: input.causationId as string | null,
      depth: Number(input.depth),
      payload: input.payload,
    },
  };
}


/**
 * Existing interactive agent runs retain their current tool policy. Automation
 * runs fail closed: only the explicit prepare mode receives workspace tools.
 */
const automationToolNames = new Set([
  "research_search_saved_evidence",
  "research_create_brief",
  "content_create_draft",
]);

export function getAutomationAllowedToolNames(inputSnapshot: Record<string, unknown>): string[] {
  if (!("automationExecution" in inputSnapshot)) return [];
  const execution = inputSnapshot.automationExecution;
  if (!execution || typeof execution !== "object" || Array.isArray(execution)) return [];
  const policy = execution as Record<string, unknown>;
  if (policy.autonomy !== "prepare" || policy.runtimeToolsEnabled !== true || !Array.isArray(policy.allowedToolNames)) return [];
  return [...new Set(policy.allowedToolNames.filter((name): name is string =>
    typeof name === "string" && automationToolNames.has(name)))];
}

/**
 * Interactive agent runs retain the normal tool registry. Automation runs fail
 * closed unless a trusted server-side runtime explicitly supplies a non-empty
 * allowlist. Client/model-provided action names never grant capabilities.
 */
export function isAutomationToolExecutionAllowed(inputSnapshot: Record<string, unknown>): boolean {
  if (!("automationExecution" in inputSnapshot)) return true;
  return getAutomationAllowedToolNames(inputSnapshot).length > 0;
}

export function isAutomationToolAllowed(inputSnapshot: Record<string, unknown>, toolName: string): boolean {
  if (!("automationExecution" in inputSnapshot)) return true;
  return getAutomationAllowedToolNames(inputSnapshot).includes(toolName);
}

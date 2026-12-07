import { createHash } from "node:crypto";
import {
  validateAutomationWorkflow,
  type AutomationAutonomy,
} from "./automation-actions";

export interface AutomationDispatchSnapshotIdentity {
  automationId: string;
  workspaceId: number;
  version: number;
}

/** Stable JSON encoding for persisted JSONB values and dispatch fingerprints. */
export function canonicalizeAutomationSnapshot(value: unknown): string | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value) ?? null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? JSON.stringify(value) ?? null : null;
  }
  if (Array.isArray(value)) {
    const entries = value.map(canonicalizeAutomationSnapshot);
    return entries.some((entry) => entry === null) ? null : `[${entries.join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries = keys.map((key) => {
      const encoded = canonicalizeAutomationSnapshot(record[key]);
      return encoded === null ? null : `${JSON.stringify(key)}:${encoded}`;
    });
    return entries.some((entry) => entry === null) ? null : `{${entries.join(",")}}`;
  }
  return null;
}

export type AutomationDispatchSnapshotValidation =
  | { valid: true; snapshot: Record<string, unknown>; digest: string }
  | { valid: false; reason: string };

/**
 * A dispatch is authorized by the immutable version row, never by its copied
 * queue payload. The copied payload must match exactly so corruption or
 * tampering fails closed rather than silently changing the run definition.
 */
export function validateAutomationDispatchSnapshot(input: {
  persistedSnapshot: unknown;
  queuedSnapshot: unknown;
  identity: AutomationDispatchSnapshotIdentity;
}): AutomationDispatchSnapshotValidation {
  const { persistedSnapshot, queuedSnapshot, identity } = input;
  if (!Number.isSafeInteger(identity.workspaceId) || identity.workspaceId <= 0
    || !Number.isSafeInteger(identity.version) || identity.version < 1
    || !identity.automationId) {
    return { valid: false, reason: "dispatch_snapshot_identity_invalid" };
  }
  const persisted = canonicalizeAutomationSnapshot(persistedSnapshot);
  const queued = canonicalizeAutomationSnapshot(queuedSnapshot);
  if (!persisted || !queued || persisted !== queued) {
    return { valid: false, reason: "dispatch_snapshot_mismatch" };
  }
  if (!persistedSnapshot || typeof persistedSnapshot !== "object" || Array.isArray(persistedSnapshot)) {
    return { valid: false, reason: "dispatch_snapshot_invalid" };
  }
  const snapshot = persistedSnapshot as Record<string, unknown>;
  if (snapshot.id !== identity.automationId
    || snapshot.workspaceId !== identity.workspaceId
    || snapshot.version !== identity.version
    || typeof snapshot.name !== "string"
    || typeof snapshot.description !== "string"
    || !snapshot.trigger || typeof snapshot.trigger !== "object" || Array.isArray(snapshot.trigger)) {
    return { valid: false, reason: "dispatch_snapshot_identity_mismatch" };
  }
  const trigger = snapshot.trigger as Record<string, unknown>;
  if (!["manual", "internal_event", "webhook", "schedule", "integration_event", "monitor_condition"].includes(String(trigger.type))) {
    return { valid: false, reason: "dispatch_snapshot_trigger_invalid" };
  }
  if (snapshot.autonomy !== "observe" && snapshot.autonomy !== "prepare") {
    return { valid: false, reason: "dispatch_snapshot_autonomy_invalid" };
  }
  const workflow = validateAutomationWorkflow(snapshot.workflow, snapshot.autonomy as AutomationAutonomy);
  if (!workflow.valid) return { valid: false, reason: "dispatch_snapshot_workflow_invalid" };
  if (!Array.isArray(snapshot.allowedActionIds)
    || canonicalizeAutomationSnapshot(snapshot.allowedActionIds) !== canonicalizeAutomationSnapshot(workflow.allowedActionIds)) {
    return { valid: false, reason: "dispatch_snapshot_action_allowlist_mismatch" };
  }
  const digest = createHash("sha256").update(persisted).digest("hex");
  return { valid: true, snapshot, digest };
}

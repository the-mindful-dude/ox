import type { AutomationActionDefinition } from "./automation-actions";

export interface AutomationStepAdapterContext {
  workspaceId: number;
  actorUserId: string;
  actorRole: "owner" | "admin" | "editor" | "reviewer" | "member";
  automationRunId: number;
  automationId: string;
  automationVersion: number;
  definitionDigest: string;
  stepId: string;
  actionId: string;
  actionVersion: number;
  inputHash: string;
  idempotencyKey: string;
  input: Record<string, unknown>;
  signal: AbortSignal;
}

export interface AutomationStepAdapter {
  actionId: string;
  actionVersion: number;
  execute(context: AutomationStepAdapterContext): Promise<Record<string, unknown>>;
}

/**
 * Runtime adapters are intentionally empty. An adapter may only be added
 * alongside reviewed workspace authorization, bounded I/O, cancellation and
 * idempotency tests. The workflow editor is not an execution capability.
 */
const ADAPTERS: readonly AutomationStepAdapter[] = [];

export function getAutomationStepAdapter(
  action: AutomationActionDefinition,
): AutomationStepAdapter | null {
  return ADAPTERS.find((adapter) =>
    adapter.actionId === action.id && adapter.actionVersion === action.version,
  ) ?? null;
}

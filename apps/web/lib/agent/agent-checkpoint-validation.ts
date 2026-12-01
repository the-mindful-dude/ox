import { createHash } from "node:crypto";

export type AgentCheckpointType = "model_round" | "tool_result";

export type AgentCheckpoint = {
  checkpointKey: string;
  checkpointType: AgentCheckpointType;
  requestHash: string;
  payload: Record<string, unknown>;
};

const MAX_CHECKPOINT_BYTES = 48 * 1024;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, nested]) => [key, canonicalize(nested)]));
  }
  return value;
}

export function hashCheckpointInput(value: unknown) {
  return createHash("sha256").update(JSON.stringify(canonicalize(value))).digest("hex");
}

export function validateCheckpoint(input: AgentCheckpoint) {
  if (!/^[a-zA-Z0-9:_-]{1,160}$/.test(input.checkpointKey)) {
    throw new Error("invalid_checkpoint_key");
  }
  if (input.checkpointType !== "model_round" && input.checkpointType !== "tool_result") {
    throw new Error("invalid_checkpoint_type");
  }
  if (!/^[a-f0-9]{64}$/.test(input.requestHash)) {
    throw new Error("invalid_checkpoint_hash");
  }
  if (!input.payload || typeof input.payload !== "object" || Array.isArray(input.payload)) {
    throw new Error("invalid_checkpoint_payload");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(input.payload);
  } catch {
    throw new Error("invalid_checkpoint_payload");
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_CHECKPOINT_BYTES) {
    throw new Error("checkpoint_payload_too_large");
  }
}

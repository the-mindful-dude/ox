export type AutomationRunEventCursor =
  | { valid: true; cursor: number | null }
  | { valid: false };

export function parseAutomationRunEventCursor(lastEventId: string | null, after: string | null): AutomationRunEventCursor {
  const raw = lastEventId?.trim() || after?.trim() || "";
  if (!raw) return { valid: true, cursor: null };
  if (!/^(0|[1-9][0-9]{0,15})$/.test(raw)) return { valid: false };
  const cursor = Number(raw);
  if (!Number.isSafeInteger(cursor) || cursor < 0) return { valid: false };
  return { valid: true, cursor };
}

export function encodeAutomationRunStreamEvent(input: {
  id: number;
  event: "ready" | "run_event";
  data: Record<string, unknown>;
}): string {
  if (!Number.isSafeInteger(input.id) || input.id < 0) throw new Error("automation_run_stream_event_id_invalid");
  return `id: ${input.id}\nevent: ${input.event}\ndata: ${JSON.stringify(input.data)}\n\n`;
}

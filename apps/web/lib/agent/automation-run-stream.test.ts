import { describe, expect, it } from "vitest";
import { encodeAutomationRunStreamEvent, parseAutomationRunEventCursor } from "./automation-run-stream";

describe("parseAutomationRunEventCursor", () => {
  it("returns no cursor for a first connection", () => {
    expect(parseAutomationRunEventCursor(null, null)).toEqual({ valid: true, cursor: null });
  });
  it("uses the initial query cursor when no reconnect header exists", () => {
    expect(parseAutomationRunEventCursor(null, "42")).toEqual({ valid: true, cursor: 42 });
  });
  it("prefers the EventSource reconnect cursor over the query cursor", () => {
    expect(parseAutomationRunEventCursor("51", "42")).toEqual({ valid: true, cursor: 51 });
  });
  it.each(["-1", "1.5", "1e3", "01", "9007199254740992", "not-a-cursor"])("rejects malformed or unsafe cursor %s", (cursor) => {
    expect(parseAutomationRunEventCursor(cursor, null)).toEqual({ valid: false });
  });
});

describe("encodeAutomationRunStreamEvent", () => {
  it("encodes an id-bearing SSE frame with JSON data", () => {
    expect(encodeAutomationRunStreamEvent({
      id: 9, event: "run_event", data: { runId: 4, sequence: 3, eventType: "agent.run.started" },
    })).toBe('id: 9\nevent: run_event\ndata: {"runId":4,"sequence":3,"eventType":"agent.run.started"}\n\n');
  });
  it("JSON-escapes embedded newlines instead of allowing frame injection", () => {
    expect(encodeAutomationRunStreamEvent({
      id: 10, event: "ready", data: { label: "line one\nline two" },
    })).toContain('"label":"line one\\nline two"');
  });
  it("rejects an invalid event cursor", () => {
    expect(() => encodeAutomationRunStreamEvent({
      id: Number.MAX_SAFE_INTEGER + 1, event: "ready", data: {},
    })).toThrow("automation_run_stream_event_id_invalid");
  });
});

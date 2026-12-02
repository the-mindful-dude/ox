import { describe, expect, it } from "vitest";
import { sanitizeAgentTraceAttributes } from "./agent-tracing";

describe("agent trace attribute privacy", () => {
  it("keeps bounded scalar diagnostics and drops sensitive keys and complex values", () => {
    expect(sanitizeAgentTraceAttributes({
      provider: "vercel",
      round: 2,
      error_code: "provider_timeout",
      access_token: "never-store-this",
      prompt_text: "private prompt",
      request_body: "private body",
      arbitrary: { nested: "value" },
      "bad key": "ignored",
    })).toEqual({
      provider: "vercel",
      round: 2,
      error_code: "provider_timeout",
    });
  });

  it("bounds key count and string size", () => {
    const attributes = sanitizeAgentTraceAttributes({
      name: "x".repeat(300),
      ...Object.fromEntries(Array.from({ length: 30 }, (_, index) => [`field_${index}`, index])),
    });
    expect(attributes.name).toBe("x".repeat(160));
    expect(Object.keys(attributes).length).toBe(24);
  });
});

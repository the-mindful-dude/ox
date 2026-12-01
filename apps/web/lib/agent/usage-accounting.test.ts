import { describe, expect, it } from "vitest";
import { normalizeModelUsage } from "./model-usage-normalization";

describe("agent model usage accounting", () => {
  it("normalizes OpenAI-compatible token usage", () => {
    expect(normalizeModelUsage({ prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 }))
      .toEqual({ inputTokens: 120, outputTokens: 30, totalTokens: 150, usageReported: true });
  });

  it("supports input/output token field names", () => {
    expect(normalizeModelUsage({ input_tokens: 9, output_tokens: 4 }))
      .toEqual({ inputTokens: 9, outputTokens: 4, totalTokens: 13, usageReported: true });
  });

  it("does not fabricate usage when a gateway omits token data", () => {
    expect(normalizeModelUsage(null))
      .toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReported: false });
  });

  it("rejects negative, fractional and unsafe token counts", () => {
    expect(normalizeModelUsage({ prompt_tokens: -1, completion_tokens: 1.5, total_tokens: Number.MAX_SAFE_INTEGER + 1 }))
      .toEqual({ inputTokens: 0, outputTokens: 0, totalTokens: 0, usageReported: false });
  });
});

import { describe, expect, it } from "vitest";
import { recordTrustedInternalEvent } from "./trusted-internal-events";

describe("trusted internal event contract", () => {
  it("exports a transaction-bound intake function", () => {
    expect(recordTrustedInternalEvent).toBeTypeOf("function");
  });
});

import { describe, expect, it } from "vitest";
import { isSameOriginRequest } from "./http-security";

describe("isSameOriginRequest", () => {
  it("accepts requests from the same origin", () => {
    const request = new Request("https://ox.example/api/sources", {
      method: "POST",
      headers: { origin: "https://ox.example" },
    });
    expect(isSameOriginRequest(request)).toBe(true);
  });

  it("rejects requests from a different origin", () => {
    const request = new Request("https://ox.example/api/sources", {
      method: "POST",
      headers: { origin: "https://attacker.example" },
    });
    expect(isSameOriginRequest(request)).toBe(false);
  });

  it("rejects mutation requests without an Origin header", () => {
    const request = new Request("https://ox.example/api/sources", { method: "POST" });
    expect(isSameOriginRequest(request)).toBe(false);
  });

  it("rejects malformed origins", () => {
    const request = new Request("https://ox.example/api/sources", {
      method: "POST",
      headers: { origin: "not-a-url" },
    });
    expect(isSameOriginRequest(request)).toBe(false);
  });
});

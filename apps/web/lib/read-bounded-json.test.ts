import { describe, expect, it } from "vitest";
import { readBoundedJson } from "./read-bounded-json";

describe("readBoundedJson", () => {
  it("parses bounded UTF-8 JSON bodies", async () => {
    const request = new Request("https://ox.test/api", { method: "POST", body: JSON.stringify({ email: "member@example.test" }) });
    await expect(readBoundedJson(request, 512)).resolves.toEqual({ ok: true, value: { email: "member@example.test" } });
  });

  it("rejects declared and streamed oversized bodies", async () => {
    const declared = new Request("https://ox.test/api", { method: "POST", headers: { "content-length": "1024" }, body: "{}" });
    await expect(readBoundedJson(declared, 32)).resolves.toEqual({ ok: false, reason: "too_large" });
    const streamed = new Request("https://ox.test/api", { method: "POST", body: "x".repeat(100) });
    await expect(readBoundedJson(streamed, 32)).resolves.toEqual({ ok: false, reason: "too_large" });
  });

  it("rejects malformed JSON and invalid UTF-8", async () => {
    const malformed = new Request("https://ox.test/api", { method: "POST", body: "{" });
    await expect(readBoundedJson(malformed, 32)).resolves.toEqual({ ok: false, reason: "invalid_json" });
    const invalidUtf8 = new Request("https://ox.test/api", { method: "POST", body: new Uint8Array([0xff, 0xfe]) });
    await expect(readBoundedJson(invalidUtf8, 32)).resolves.toEqual({ ok: false, reason: "invalid_json" });
  });
});

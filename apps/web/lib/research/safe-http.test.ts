import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
vi.mock("node:https", () => ({ request: vi.fn() }));

import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { fetchPublicHttps, isPublicInternetAddress } from "./safe-http";

describe("pinned research HTTPS transport", () => {
  beforeEach(() => vi.resetAllMocks());

  it("accepts globally routable IPv4 and IPv6 addresses", () => {
    expect(isPublicInternetAddress("93.184.216.34")).toBe(true);
    expect(isPublicInternetAddress("2606:4700:4700::1111")).toBe(true);
    expect(isPublicInternetAddress("2001:4860:4860::8888")).toBe(true);
  });

  it("rejects private, loopback, link-local, documentation and mapped addresses", () => {
    for (const address of [
      "10.0.0.1", "127.0.0.1", "169.254.1.1", "172.20.0.1",
      "192.168.1.1", "192.0.2.10", "198.51.100.2", "203.0.113.2",
      "::1", "fc00::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1",
      "2001:db8::1", "2001:0:1::1",
    ]) expect(isPublicInternetAddress(address), address).toBe(false);
  });

  it("rejects private IP literals before opening a socket", async () => {
    await expect(fetchPublicHttps("https://127.0.0.1/feed.xml", {
      maxBytes: 1000, timeoutMs: 1000, acceptContentType: /xml/,
    })).rejects.toThrow("unsafe_research_host");
    expect(request).not.toHaveBeenCalled();
    expect(lookup).not.toHaveBeenCalled();
  });

  it("rejects a hostname when any DNS answer is non-public", async () => {
    vi.mocked(lookup).mockResolvedValue([
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.8", family: 4 },
    ] as never);
    await expect(fetchPublicHttps("https://mixed.example/feed.xml", {
      maxBytes: 1000, timeoutMs: 1000, acceptContentType: /xml/,
    })).rejects.toThrow("unsafe_research_host");
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects non-HTTPS schemes and non-standard ports", async () => {
    for (const url of ["http://example.com/feed", "https://example.com:8443/feed"]) {
      await expect(fetchPublicHttps(url, {
        maxBytes: 1000, timeoutMs: 1000, acceptContentType: /xml/,
      })).rejects.toThrow("unsafe_research_url");
    }
    expect(request).not.toHaveBeenCalled();
  });
});

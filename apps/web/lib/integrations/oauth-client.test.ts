import { describe, expect, it } from "vitest";
import { createPkceChallenge, hasPublishScope, normalizeScopes } from "./oauth-client";
import { isSocialProvider } from "./provider-registry";

describe("social OAuth policy", () => {
  it("generates the RFC 7636 S256 challenge", () => {
    expect(createPkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
      .toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("normalizes provider scopes and derives publish capability from explicit permission", () => {
    expect(normalizeScopes("tweet.read tweet.write tweet.write", [])).toEqual(["tweet.read", "tweet.write"]);
    expect(hasPublishScope("x", ["tweet.read"])).toBe(false);
    expect(hasPublishScope("x", ["tweet.write"])).toBe(true);
    expect(hasPublishScope("linkedin", ["openid", "w_member_social"])).toBe(true);
    expect(hasPublishScope("linkedin", ["openid"])).toBe(false);
  });
  it("accepts only implemented social provider identifiers", () => {
    expect(isSocialProvider("x")).toBe(true);
    expect(isSocialProvider("linkedin")).toBe(true);
    expect(isSocialProvider("facebook_page")).toBe(false);
    expect(isSocialProvider("daily_dev")).toBe(false);
  });
});

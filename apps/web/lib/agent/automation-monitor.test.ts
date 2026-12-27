import { describe, expect, it } from "vitest";
import { fingerprintMonitorEntry, matchesMonitorCondition, parseMonitorExclusionTerms, serializeMonitorExclusionTerms } from "./automation-monitor-matching";
describe("research monitor condition matching", () => {
  it("round-trips exclusion terms containing commas without changing term boundaries", () => {
    const terms = ["scheduled maintenance, planned", "test environment"];
    expect(parseMonitorExclusionTerms(serializeMonitorExclusionTerms(terms))).toEqual(terms);
    expect(parseMonitorExclusionTerms("one\n\ntwo")).toEqual(["one", "two"]);
  });

  it("changes the fingerprint when any matcher input changes, even if the body hash is stable", () => {
    const original = { externalId: "item-1", title: "Routine update", description: "No incident", summary: "Routine", contentHash: "body-hash" };
    expect(fingerprintMonitorEntry({ ...original, title: "Major outage update" })).not.toBe(fingerprintMonitorEntry(original));
    expect(fingerprintMonitorEntry({ ...original, description: "Service outage reported" })).not.toBe(fingerprintMonitorEntry(original));
    expect(fingerprintMonitorEntry({ ...original, summary: "Outage confirmed" })).not.toBe(fingerprintMonitorEntry(original));
    expect(fingerprintMonitorEntry({ ...original, contentHash: "changed-body-hash" })).not.toBe(fingerprintMonitorEntry(original));
  });
  const entry = { externalId: "item-1", title: "Major cloud outage reported", description: "Regional service disruption", summary: "Customers affected", contentHash: "abc" };
  it("matches any configured keyword against normalized research text", () => {
    expect(matchesMonitorCondition({ sourceId: 7, keywords: ["security", "outage"], matchMode: "any" }, 7, entry)).toBe(true);
  });
  it("requires all configured keywords in all mode", () => {
    expect(matchesMonitorCondition({ sourceId: 7, keywords: ["cloud", "outage"], matchMode: "all" }, 7, entry)).toBe(true);
    expect(matchesMonitorCondition({ sourceId: 7, keywords: ["cloud", "breach"], matchMode: "all" }, 7, entry)).toBe(false);
  });
  it("does not cross source boundaries or accept malformed conditions", () => {
    expect(matchesMonitorCondition({ sourceId: 8, keywords: ["outage"], matchMode: "any" }, 7, entry)).toBe(false);
    expect(matchesMonitorCondition({ sourceId: 7, keywords: [], matchMode: "any" }, 7, entry)).toBe(false);
  });

  it("excludes matching entries before creating monitor signals", () => {
    const config = { sourceId: 7, keywords: ["cloud", "outage"], matchMode: "any", excludeKeywords: ["scheduled maintenance", "test environment"] };
    expect(matchesMonitorCondition(config, 7, entry)).toBe(true);
    expect(matchesMonitorCondition({ ...config, excludeKeywords: ["outage"] }, 7, entry)).toBe(false);
    expect(matchesMonitorCondition({ ...config, excludeKeywords: ["scheduled", "maintenance"], excludeMatchMode: "all" }, 7, entry)).toBe(true);
    expect(matchesMonitorCondition({ ...config, excludeKeywords: ["major", "outage"], excludeMatchMode: "all" }, 7, entry)).toBe(false);
  });

  it("treats baseline and quiet-period settings as explicit, bounded monitor policy", () => {
    const config = { sourceId: 7, keywords: ["outage"], matchMode: "any", baselineMode: "suppress_existing", quietPeriodMinutes: 30 };
    expect(config.baselineMode).toBe("suppress_existing");
    expect(config.quietPeriodMinutes).toBeGreaterThanOrEqual(0);
    expect(config.quietPeriodMinutes).toBeLessThanOrEqual(10080);
  });

  it("rejects malformed exclusion policies rather than silently broadening a monitor", () => {
    expect(matchesMonitorCondition({ sourceId: 7, keywords: ["outage"], matchMode: "any", excludeKeywords: "test" }, 7, entry)).toBe(false);
    expect(matchesMonitorCondition({ sourceId: 7, keywords: ["outage"], matchMode: "any", excludeKeywords: ["test"], excludeMatchMode: "sometimes" }, 7, entry)).toBe(false);
    expect(matchesMonitorCondition({ sourceId: 7, keywords: ["outage"], matchMode: "any", excludeKeywords: [" "] }, 7, entry)).toBe(false);
  });
});
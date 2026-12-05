import { describe, expect, it } from "vitest";
import { AUTOMATION_TEMPLATES, getAutomationTemplate } from "./automation-templates";
describe("automation template catalogue", () => {
  it("has unique stable identifiers and titles", () => {
    expect(new Set(AUTOMATION_TEMPLATES.map((template) => template.id)).size).toBe(AUTOMATION_TEMPLATES.length);
    expect(new Set(AUTOMATION_TEMPLATES.map((template) => template.title)).size).toBe(AUTOMATION_TEMPLATES.length);
  });
  it("keeps every template within supported trigger and autonomy contracts", () => {
    for (const template of AUTOMATION_TEMPLATES) {
      expect(["manual", "schedule", "webhook", "integration_event", "monitor_condition", "internal_event"]).toContain(template.triggerType);
      expect(["observe", "prepare"]).toContain(template.autonomy);
    }
  });
  it("does not ship environment-specific targets or elevated execution permissions", () => {
    for (const template of AUTOMATION_TEMPLATES) {
      expect(template.autonomy).not.toBe("bounded_autonomous");
      expect(template.autonomy).not.toBe("execute_approved");
      expect(template.target ?? "").toBe("");
    }
  });
  it("uses only producer event names for the content review starter", () => {
    const contentReview = getAutomationTemplate("content-approval-watch");
    expect(contentReview?.eventTypes?.split(",")).toEqual(["content.created", "content.revision_requested"]);
  });
  it("returns known templates and ignores unknown identifiers", () => {
    expect(getAutomationTemplate("http-service-health")?.triggerType).toBe("monitor_condition");
    expect(getAutomationTemplate("unknown-template")).toBeUndefined();
  });
});

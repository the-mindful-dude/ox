import { describe, expect, it } from "vitest";
import { getTransitiveServiceImpact, wouldCreateServiceDependencyCycle } from "./service-catalog-policy";

describe("service dependency graph", () => {
  const edges = [
    { serviceId: "checkout", dependsOnServiceId: "payments" },
    { serviceId: "checkout", dependsOnServiceId: "identity" },
    { serviceId: "payments", dependsOnServiceId: "ledger" },
    { serviceId: "reporting", dependsOnServiceId: "ledger" },
  ];
  it("detects direct, transitive and self cycles", () => {
    expect(wouldCreateServiceDependencyCycle(edges, "ledger", "checkout")).toBe(true);
    expect(wouldCreateServiceDependencyCycle(edges, "checkout", "checkout")).toBe(true);
    expect(wouldCreateServiceDependencyCycle(edges, "identity", "ledger")).toBe(false);
  });
  it("returns all transitive dependents in stable order", () => {
    expect(getTransitiveServiceImpact(edges, "ledger")).toEqual(["checkout", "payments", "reporting"]);
  });
  it("does not mutate graph inputs", () => {
    const snapshot = structuredClone(edges);
    getTransitiveServiceImpact(edges, "ledger");
    wouldCreateServiceDependencyCycle(edges, "ledger", "checkout");
    expect(edges).toEqual(snapshot);
  });
});

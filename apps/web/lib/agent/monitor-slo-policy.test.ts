import { describe, expect, it } from "vitest";
import { evaluateSlo, isSloGoodObservation, sloStateTransitionEvents } from "./monitor-slo-policy";

const defaults = {
  objectiveBasisPoints: 9_900, warningBudgetPercent: 50, criticalBudgetPercent: 80,
  fastWindow: { totalChecks: 0, goodChecks: 0 }, slowWindow: { totalChecks: 0, goodChecks: 0 },
  fastBurnRateThresholdMilli: 14_000, slowBurnRateThresholdMilli: 6_000,
  fastBurnMinimumSamples: 5, slowBurnMinimumSamples: 20,
};

describe("monitor SLO evaluation", () => {
  it("measures latency SLI independently from unrelated content or custom monitor conditions", () => {
    expect(isSloGoodObservation({ sliType: "latency", conditionMet: true, statusCode: 200, latencyMs: 180, latencyThresholdMs: 250 })).toBe(true);
    expect(isSloGoodObservation({ sliType: "latency", conditionMet: false, statusCode: 503, latencyMs: 80, latencyThresholdMs: 250 })).toBe(false);
    expect(isSloGoodObservation({ sliType: "latency", conditionMet: false, statusCode: 200, latencyMs: 400, latencyThresholdMs: 250 })).toBe(false);
    expect(isSloGoodObservation({ sliType: "availability", conditionMet: true, statusCode: 200, latencyMs: 80, latencyThresholdMs: 250 })).toBe(false);
    expect(isSloGoodObservation({ sliType: "availability", conditionMet: false, statusCode: 503, latencyMs: 80, latencyThresholdMs: 250 })).toBe(true);
    expect(isSloGoodObservation({ sliType: "availability", conditionMet: false, statusCode: null, latencyMs: null })).toBe(false);
  });
  it("returns no_data without manufacturing an uptime percentage", () => {
    expect(evaluateSlo({ ...defaults, totalChecks: 0, goodChecks: 0 })?.state).toBe("no_data");
    expect(evaluateSlo({ ...defaults, totalChecks: 0, goodChecks: 0 })?.actualSliBasisPoints).toBeNull();
  });
  it("withholds budget classification until the minimum sample count is reached", () => {
    const result = evaluateSlo({ ...defaults, totalChecks: 4, goodChecks: 2 });
    expect(result?.state).toBe("no_data");
    expect(result?.actualSliBasisPoints).toBeNull();
    expect(result?.totalChecks).toBe(4);
  });
  it("computes an event-based SLI and available error budget", () => {
    const result = evaluateSlo({ ...defaults, totalChecks: 1_000, goodChecks: 999 });
    expect(result?.actualSliBasisPoints).toBe(9_990);
    expect(result?.budgetConsumedBasisPoints).toBe(1_000);
    expect(result?.budgetRemainingBasisPoints).toBe(9_000);
    expect(result?.state).toBe("healthy");
  });
  it("classifies budget warning and critical thresholds", () => {
    expect(evaluateSlo({ ...defaults, totalChecks: 1_000, goodChecks: 995 })?.state).toBe("warning");
    expect(evaluateSlo({ ...defaults, totalChecks: 1_000, goodChecks: 992 })?.state).toBe("critical");
  });
  it("calculates short-window burn rates and applies minimum sample guards", () => {
    const result = evaluateSlo({
      ...defaults, totalChecks: 100_000, goodChecks: 99_999,
      fastWindow: { totalChecks: 10, goodChecks: 0 },
      slowWindow: { totalChecks: 25, goodChecks: 0 },
    });
    expect(result?.fastBurnRateMilli).toBe(100_000);
    expect(result?.fastBurnActive).toBe(true);
    expect(result?.slowBurnActive).toBe(true);
    const insufficient = evaluateSlo({ ...defaults, totalChecks: 100, goodChecks: 100, fastWindow: { totalChecks: 4, goodChecks: 0 } });
    expect(insufficient?.fastBurnActive).toBe(false);
    expect(insufficient?.fastBurnEvaluated).toBe(false);
    const stillUncertain = evaluateSlo({
      ...defaults, totalChecks: 100, goodChecks: 100,
      fastWindow: { totalChecks: 4, goodChecks: 0 },
    })!;
    expect(sloStateTransitionEvents({ state: "healthy", fastBurnActive: true, slowBurnActive: false }, stillUncertain))
      .not.toContain("monitor.slo.fast_burn_recovered");
  });
  it("rejects inconsistent counts and invalid targets", () => {
    expect(evaluateSlo({ ...defaults, totalChecks: 10, goodChecks: 11 })).toBeNull();
    expect(evaluateSlo({ ...defaults, objectiveBasisPoints: 10_000, totalChecks: 10, goodChecks: 10 })).toBeNull();
    expect(evaluateSlo({ ...defaults, warningBudgetPercent: 90, criticalBudgetPercent: 80, totalChecks: 10, goodChecks: 10 })).toBeNull();
  });
  it("emits notifications only when a budget or burn state changes", () => {
    const healthy = evaluateSlo({ ...defaults, totalChecks: 100, goodChecks: 100 })!;
    expect(sloStateTransitionEvents(null, healthy)).toEqual([]);
    const warning = evaluateSlo({ ...defaults, totalChecks: 1_000, goodChecks: 995 })!;
    expect(sloStateTransitionEvents({ state: "healthy", fastBurnActive: false, slowBurnActive: false }, warning)).toContain("monitor.slo.budget_warning");
    expect(sloStateTransitionEvents({ state: "warning", fastBurnActive: false, slowBurnActive: false }, healthy)).toContain("monitor.slo.budget_recovered");
  });
});

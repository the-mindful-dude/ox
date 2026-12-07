export type SloBudgetState = "no_data" | "healthy" | "warning" | "critical" | "exhausted";
export const MINIMUM_SLO_SAMPLE_COUNT = 5;

export type SloEvaluationInput = {
  totalChecks: number;
  goodChecks: number;
  objectiveBasisPoints: number;
  warningBudgetPercent: number;
  criticalBudgetPercent: number;
  fastWindow: { totalChecks: number; goodChecks: number };
  slowWindow: { totalChecks: number; goodChecks: number };
  fastBurnRateThresholdMilli: number;
  slowBurnRateThresholdMilli: number;
  fastBurnMinimumSamples: number;
  slowBurnMinimumSamples: number;
};
export type SloEvaluation = {
  state: SloBudgetState;
  totalChecks: number;
  goodChecks: number;
  badChecks: number;
  actualSliBasisPoints: number | null;
  budgetConsumedBasisPoints: number | null;
  budgetRemainingBasisPoints: number | null;
  fastBurnRateMilli: number | null;
  slowBurnRateMilli: number | null;
  fastBurnActive: boolean;
  slowBurnActive: boolean;
  fastBurnEvaluated: boolean;
  slowBurnEvaluated: boolean;
};

export function isSloGoodObservation(input: {
  sliType: "availability" | "latency";
  statusCode: number | null;
  latencyMs: number | null;
  latencyThresholdMs?: number | null;
}) {
  if (input.statusCode === null || input.statusCode < 100) return false;
  if (input.sliType === "availability") return input.statusCode < 500;
  return input.statusCode >= 200 && input.statusCode < 400
    && input.latencyMs !== null && input.latencyThresholdMs !== null && input.latencyThresholdMs !== undefined
    && input.latencyMs <= input.latencyThresholdMs;
}

function validCounts(total: number, good: number) {
  return Number.isSafeInteger(total) && total >= 0
    && Number.isSafeInteger(good) && good >= 0 && good <= total;
}

function burnRateMilli(total: number, good: number, allowedErrorRateBasisPoints: number) {
  if (total === 0) return null;
  const errorRate = (total - good) / total;
  const allowedErrorRate = allowedErrorRateBasisPoints / 10_000;
  return Math.round((errorRate / allowedErrorRate) * 1_000);
}

/** Event-based SLI accounting. 10,000 budget basis points represent 100% of the
 * allowed bad-event budget; a burn rate of 1,000 milli-units represents 1x. */
export function evaluateSlo(input: SloEvaluationInput): SloEvaluation | null {
  if (!validCounts(input.totalChecks, input.goodChecks)
    || !validCounts(input.fastWindow.totalChecks, input.fastWindow.goodChecks)
    || !validCounts(input.slowWindow.totalChecks, input.slowWindow.goodChecks)
    || !Number.isInteger(input.objectiveBasisPoints) || input.objectiveBasisPoints < 9_000 || input.objectiveBasisPoints > 9_999
    || !Number.isInteger(input.warningBudgetPercent) || input.warningBudgetPercent < 1 || input.warningBudgetPercent > 99
    || !Number.isInteger(input.criticalBudgetPercent) || input.criticalBudgetPercent <= input.warningBudgetPercent || input.criticalBudgetPercent > 99
    || !Number.isInteger(input.fastBurnRateThresholdMilli) || input.fastBurnRateThresholdMilli < 1_000 || input.fastBurnRateThresholdMilli > 100_000
    || !Number.isInteger(input.slowBurnRateThresholdMilli) || input.slowBurnRateThresholdMilli < 1_000 || input.slowBurnRateThresholdMilli > 100_000
    || !Number.isInteger(input.fastBurnMinimumSamples) || input.fastBurnMinimumSamples < 1 || input.fastBurnMinimumSamples > 10_000
    || !Number.isInteger(input.slowBurnMinimumSamples) || input.slowBurnMinimumSamples < input.fastBurnMinimumSamples || input.slowBurnMinimumSamples > 100_000) return null;

  const allowedErrorRate = 10_000 - input.objectiveBasisPoints;
  if (input.totalChecks < MINIMUM_SLO_SAMPLE_COUNT) return {
    state: "no_data", totalChecks: input.totalChecks, goodChecks: input.goodChecks,
    badChecks: input.totalChecks - input.goodChecks,
    actualSliBasisPoints: null, budgetConsumedBasisPoints: null, budgetRemainingBasisPoints: null,
    fastBurnRateMilli: null, slowBurnRateMilli: null, fastBurnActive: false, slowBurnActive: false,
    fastBurnEvaluated: false, slowBurnEvaluated: false,
  };
  const badChecks = input.totalChecks - input.goodChecks;
  const actualSliBasisPoints = Math.round(input.goodChecks / input.totalChecks * 10_000);
  const allowedBadChecks = input.totalChecks * allowedErrorRate / 10_000;
  const budgetConsumedBasisPoints = allowedBadChecks > 0
    ? Math.round(badChecks / allowedBadChecks * 10_000)
    : 0;
  const fastBurnEvaluated = input.fastWindow.totalChecks >= input.fastBurnMinimumSamples;
  const slowBurnEvaluated = input.slowWindow.totalChecks >= input.slowBurnMinimumSamples;
  const fastBurnRateMilli = fastBurnEvaluated
    ? burnRateMilli(input.fastWindow.totalChecks, input.fastWindow.goodChecks, allowedErrorRate) : null;
  const slowBurnRateMilli = slowBurnEvaluated
    ? burnRateMilli(input.slowWindow.totalChecks, input.slowWindow.goodChecks, allowedErrorRate) : null;
  const state: SloBudgetState = budgetConsumedBasisPoints >= 10_000 ? "exhausted"
    : budgetConsumedBasisPoints >= input.criticalBudgetPercent * 100 ? "critical"
    : budgetConsumedBasisPoints >= input.warningBudgetPercent * 100 ? "warning" : "healthy";
  return {
    state, totalChecks: input.totalChecks, goodChecks: input.goodChecks, badChecks,
    actualSliBasisPoints, budgetConsumedBasisPoints,
    budgetRemainingBasisPoints: Math.max(0, 10_000 - budgetConsumedBasisPoints),
    fastBurnRateMilli, slowBurnRateMilli,
    fastBurnActive: fastBurnEvaluated && fastBurnRateMilli !== null && fastBurnRateMilli >= input.fastBurnRateThresholdMilli,
    slowBurnActive: slowBurnEvaluated && slowBurnRateMilli !== null && slowBurnRateMilli >= input.slowBurnRateThresholdMilli,
    fastBurnEvaluated, slowBurnEvaluated,
  };
}

export function sloStateTransitionEvents(previous: {
  state: SloBudgetState; fastBurnActive: boolean; slowBurnActive: boolean;
} | null, next: SloEvaluation) {
  const events: Array<"monitor.slo.budget_warning" | "monitor.slo.budget_critical" | "monitor.slo.budget_exhausted" | "monitor.slo.budget_recovered" | "monitor.slo.fast_burn_started" | "monitor.slo.fast_burn_recovered" | "monitor.slo.slow_burn_started" | "monitor.slo.slow_burn_recovered"> = [];
  if (previous?.state !== next.state && next.state !== "no_data") {
    if (next.state === "warning") events.push("monitor.slo.budget_warning");
    else if (next.state === "critical") events.push("monitor.slo.budget_critical");
    else if (next.state === "exhausted") events.push("monitor.slo.budget_exhausted");
    else if (previous && previous.state !== "no_data") events.push("monitor.slo.budget_recovered");
  }
  if (next.fastBurnEvaluated && previous?.fastBurnActive !== next.fastBurnActive) {
    if (next.fastBurnActive) events.push("monitor.slo.fast_burn_started");
    else if (previous) events.push("monitor.slo.fast_burn_recovered");
  }
  if (next.slowBurnEvaluated && previous?.slowBurnActive !== next.slowBurnActive) {
    if (next.slowBurnActive) events.push("monitor.slo.slow_burn_started");
    else if (previous) events.push("monitor.slo.slow_burn_recovered");
  }
  return events;
}

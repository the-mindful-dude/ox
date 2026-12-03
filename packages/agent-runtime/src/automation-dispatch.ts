export const AUTOMATION_DISPATCH_MAX_ATTEMPTS = 8;
export const AUTOMATION_DISPATCH_BASE_DELAY_MS = 1_000;
export const AUTOMATION_DISPATCH_MAX_DELAY_MS = 15 * 60 * 1_000;

export type AutomationDispatchFailure =
  | { retryable: true; code: string }
  | { retryable: false; code: string };

export interface AutomationDispatchRetry {
  status: "queued" | "dead_lettered";
  availableAt: Date | null;
  attemptCount: number;
  errorCode: string;
}

/**
 * Compute bounded retry state for a claimed dispatch.
 * The caller must persist this result with a claim-token compare-and-set.
 * Non-retryable failures and exhausted attempts are dead-lettered.
 */
export function planAutomationDispatchRetry(input: {
  attemptCount: number;
  maxAttempts?: number;
  failure: AutomationDispatchFailure;
  now: Date;
}): AutomationDispatchRetry {
  const maxAttempts = input.maxAttempts ?? AUTOMATION_DISPATCH_MAX_ATTEMPTS;
  if (
    !Number.isSafeInteger(input.attemptCount)
    || input.attemptCount < 1
    || !Number.isSafeInteger(maxAttempts)
    || maxAttempts < 1
    || maxAttempts > 20
    || !Number.isFinite(input.now.getTime())
    || !/^[a-z0-9_]{1,80}$/.test(input.failure.code)
  ) {
    throw new Error("invalid_automation_dispatch_retry");
  }

  if (!input.failure.retryable || input.attemptCount >= maxAttempts) {
    return {
      status: "dead_lettered",
      availableAt: null,
      attemptCount: input.attemptCount,
      errorCode: input.failure.code,
    };
  }

  const exponent = Math.min(input.attemptCount - 1, 20);
  const delay = Math.min(
    AUTOMATION_DISPATCH_BASE_DELAY_MS * (2 ** exponent),
    AUTOMATION_DISPATCH_MAX_DELAY_MS,
  );
  return {
    status: "queued",
    availableAt: new Date(input.now.getTime() + delay),
    attemptCount: input.attemptCount,
    errorCode: input.failure.code,
  };
}

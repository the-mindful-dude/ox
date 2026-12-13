import { timingSafeEqual } from "node:crypto";

export type AutomationWorkerAuthPurpose = "execute" | "health";

type AutomationWorkerAuthEnvironment = {
  AUTOMATION_WORKER_SECRET?: string;
  AUTOMATION_WORKER_HEALTH_SECRET?: string;
  CRON_SECRET?: string;
};

/**
 * Validates worker bearer credentials without leaking secret comparisons.
 * A configured health secret is exclusive to the read-only probe, so uptime
 * monitoring does not need the credential that can execute the worker.
 */
export function isAuthorizedAutomationWorkerRequest(
  request: Request,
  purpose: AutomationWorkerAuthPurpose = "execute",
  env: AutomationWorkerAuthEnvironment = process.env,
) {
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authorization);
  const supplied = match?.[1]?.trim();
  if (!supplied) return false;

  const dedicatedHealthSecret = env.AUTOMATION_WORKER_HEALTH_SECRET?.trim();
  const acceptedSecrets = purpose === "health" && dedicatedHealthSecret
    ? [dedicatedHealthSecret]
    : [env.AUTOMATION_WORKER_SECRET, env.CRON_SECRET];

  const suppliedBytes = Buffer.from(supplied, "utf8");
  return acceptedSecrets.some((secret) => {
    if (!secret) return false;
    const expectedBytes = Buffer.from(secret, "utf8");
    return suppliedBytes.byteLength === expectedBytes.byteLength
      && timingSafeEqual(suppliedBytes, expectedBytes);
  });
}

import { claimIncidentNotificationDeliveries } from "./incident-notification-claims";

async function main() {
  const workspaceId = Number(process.argv[2]);
  if (!Number.isSafeInteger(workspaceId) || workspaceId <= 0) {
    throw new Error("notification_crash_worker_workspace_invalid");
  }

  const claimed = await claimIncidentNotificationDeliveries(1, workspaceId);
  if (claimed.rows.length !== 1) {
    throw new Error("notification_crash_worker_expected_one_claim");
  }

  const row = claimed.rows[0];
  if (!row) throw new Error("notification_crash_worker_claim_row_missing");
  process.stdout.write(JSON.stringify({
    deliveryId: Number(row.id),
    attemptId: Number(row.attempt_id),
    claimToken: String(row.claim_token),
  }) + "\n");

  if (process.argv[3] === "--hold") {
    // Keep the worker process alive after the durable claim. The integration
    // test kills this process to model an abrupt runtime loss before settlement.
    setInterval(() => undefined, 60_000);
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exitCode = 1;
});

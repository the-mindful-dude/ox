import { expect, test, type Page } from "@playwright/test";

type RunStatus = "running" | "waiting_for_approval" | "cancelled";

async function installChatApi(page: Page, initialStatus: RunStatus, deferCancellation = false) {
  let status: RunStatus = initialStatus;
  let cancelRequested = false;
  const cancelRequests: number[] = [];
  let releaseCancellation: (() => void) | null = null;
  const cancellationGate = new Promise<void>((resolve) => { releaseCancellation = resolve; });

  await page.route("**/api/agent/conversations?limit=30", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ conversations: [], nextCursor: null, hasMore: false }),
    });
  });
  await page.route("**/api/agent/conversations/72/messages", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        conversation: { id: 72, title: "Cancellation test conversation" },
        messages: [{
          id: 1,
          role: "user",
          content: "Run the cancellation scenario.",
          createdAt: new Date().toISOString(),
        }],
      }),
    });
  });
  await page.route("**/api/agent/runs", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        runs: [{ id: 481, conversationId: 72, status }],
      }),
    });
  });
  await page.route("**/api/agent/runs/481", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        run: {
          id: 481,
          conversationId: 72,
          status,
          cancelRequestedAt: cancelRequested ? new Date().toISOString() : null,
        },
        pendingApproval: null,
      }),
    });
  });
  await page.route("**/api/agent/runs/481/cancel", async (route) => {
    cancelRequests.push(481);
    if (deferCancellation) await cancellationGate;
    if (initialStatus === "running") {
      cancelRequested = true;
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ runId: 481, status: "cancellation_requested" }),
      });
      return;
    }
    status = "cancelled";
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ runId: 481, status: "cancelled" }),
    });
  });

  await page.goto("/e2e-fixtures/run-cancellation");
  await expect(page.getByRole("button", { name: "Stop current run" })).toBeVisible();
  return {
    cancelRequests,
    completeCancellation() { status = "cancelled"; },
    releaseCancellation() { releaseCancellation?.(); },
  };
}

test("running chat exposes cancellation request and reflects the worker's terminal cancellation", async ({ page }) => {
  const mock = await installChatApi(page, "running");

  await page.getByRole("button", { name: "Stop current run" }).click();
  await expect(page.getByText("Cancellation requested. OX will stop at the next safe execution boundary.")).toBeVisible();
  await expect(page.getByText("Cancellation requested", { exact: true })).toBeVisible();
  expect(mock.cancelRequests).toEqual([481]);

  mock.completeCancellation();
  await expect(page.getByText("The run was cancelled.", { exact: true })).toBeVisible({ timeout: 5_000 });
  await expect(page.getByRole("button", { name: "Stop current run" })).toHaveCount(0);
});

test("approval-waiting chat cancels immediately and clears the active run", async ({ page }) => {
  const mock = await installChatApi(page, "waiting_for_approval");

  await page.getByRole("button", { name: "Stop current run" }).click();
  await expect(page.getByText("The run was cancelled.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop current run" })).toHaveCount(0);
  expect(mock.cancelRequests).toEqual([481]);
});

test("stop control prevents duplicate cancellation requests while the request is pending", async ({ page }) => {
  const mock = await installChatApi(page, "running", true);

  const stop = page.getByRole("button", { name: "Stop current run" });
  await stop.click();
  await expect(stop).toBeDisabled();
  await stop.click({ force: true });
  expect(mock.cancelRequests).toEqual([481]);

  mock.releaseCancellation();
  await expect(page.getByText("Cancellation requested. OX will stop at the next safe execution boundary.")).toBeVisible();
  await expect(stop).toBeEnabled();
});

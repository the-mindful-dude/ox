import { expect, test } from "@playwright/test";

test("first conversation offers editable starting points", async ({ page }) => {
  await page.route("**/api/agent/conversations?limit=30", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ conversations: [], nextCursor: null, hasMore: false }),
    });
  });
  await page.goto("/e2e-fixtures/chat");

  await expect(page.getByRole("heading", { name: "What should we work on?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare options" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Build a plan" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review a process" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Prepare a briefing" })).toBeVisible();

  await page.getByRole("button", { name: "Build a plan" }).click();
  const composer = page.getByRole("textbox", { name: "Message OX" });
  await expect(composer).toHaveValue("Turn this goal into a practical plan with milestones, dependencies and next actions: ");
  await expect(composer).toBeFocused();
  await expect(page.getByRole("button", { name: "Compare options" })).toHaveCount(0);
});

test("first prompt creates a conversation, navigates to it and restores messages after reload", async ({ page }) => {
  const submittedPrompt = "Turn this goal into a practical plan with milestones, dependencies and next actions: Launch the new service.";
  const messages = [{
    id: 901,
    role: "user",
    content: submittedPrompt,
    createdAt: "2027-01-02T10:00:00.000Z",
  }];

  await page.route("**/api/agent/conversations?limit=30", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        conversations: [{ id: 73, title: "Launch plan", status: "active" }],
        nextCursor: null,
        hasMore: false,
      }),
    });
  });
  await page.route("**/api/agent/conversations", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({ conversation: { id: 73, title: "Launch plan" } }),
    });
  });
  await page.route("**/api/agent/conversations/73/messages", async (route) => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON() as { content: string };
      expect(body.content).toBe(submittedPrompt);
      await route.fulfill({
        status: 202,
        contentType: "application/json",
        body: JSON.stringify({ run: { id: 481, conversationId: 73, status: "queued" } }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        conversation: { id: 73, title: "Launch plan" },
        messages,
      }),
    });
  });
  await page.route("**/api/agent/runs", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ runs: [] }),
    });
  });

  await page.goto("/e2e-fixtures/chat");
  await page.getByRole("button", { name: "Build a plan" }).click();
  const composer = page.getByRole("textbox", { name: "Message OX" });
  await composer.fill("First line");
  await composer.press("Shift+Enter");
  await composer.type("Second line");
  await expect(composer).toHaveValue("First line\nSecond line");
  await composer.fill(submittedPrompt);
  await composer.press("Enter");

  await expect(page).toHaveURL(/\/e2e-fixtures\/chat\/73$/);
  await expect(page.getByText(submittedPrompt, { exact: true })).toBeVisible();
  await expect(page.getByText("Launch plan", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText(submittedPrompt, { exact: true })).toBeVisible();
  await expect(page.getByText("Launch plan", { exact: true })).toBeVisible();
});

test("first-prompt layout remains usable at a narrow mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/agent/conversations?limit=30", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ conversations: [], nextCursor: null, hasMore: false }),
    });
  });
  await page.goto("/e2e-fixtures/chat");

  await expect(page.getByRole("textbox", { name: "Message OX" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare options" })).toBeVisible();
  const fitsViewport = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(fitsViewport).toBe(true);
});

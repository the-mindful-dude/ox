import { expect, test } from "@playwright/test";

const currentPreference = {
  modelGateway: "demo",
  modelProvider: "ox",
  modelId: "ox-deterministic-demo-v1",
  autonomyMode: "observe",
  operatingInstructions: "Prefer concise, evidence-linked reports.",
};

test("workspace operating settings persist autonomy and instructions independently of model selection", async ({ page }) => {
  let savedPayload: Record<string, unknown> | null = null;
  await page.route("**/api/agent/preferences", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preference: currentPreference,
          canManagePreferences: true,
          gateways: [{ id: "demo", label: "OX Demo", configured: true }],
        }),
      });
      return;
    }

    if (route.request().method() === "PATCH") {
      savedPayload = route.request().postDataJSON() as Record<string, unknown>;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          preference: { ...currentPreference, ...savedPayload },
        }),
      });
      return;
    }

    await route.fulfill({ status: 405, body: "Method not allowed" });
  });

  await page.goto("/e2e-fixtures/operating-settings");
  const card = page.getByRole("heading", { name: "Agent operating policy" }).locator("..").locator("..").locator("..");
  await expect(card.getByText("Read-only", { exact: true })).toBeVisible();

  await card.getByRole("combobox", { name: "Autonomy mode" }).click();
  await page.getByRole("option", { name: "Prepare — propose permitted workspace changes" }).click();
  await card.getByLabel("Operating instructions").fill("Return a concise report and identify conflicting evidence.");
  await card.getByRole("button", { name: "Save operating policy" }).click();

  await expect(card.getByRole("status")).toHaveText("Operating preferences saved for this workspace.");
  expect(savedPayload).toEqual({
    autonomyMode: "prepare",
    operatingInstructions: "Return a concise report and identify conflicting evidence.",
  });
});

test("members without preference-management authority can inspect but cannot change operating policy", async ({ page }) => {
  await page.route("**/api/agent/preferences", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        preference: currentPreference,
        canManagePreferences: false,
        gateways: [{ id: "demo", label: "OX Demo", configured: true }],
      }),
    });
  });

  await page.goto("/e2e-fixtures/operating-settings");
  const card = page.getByRole("heading", { name: "Agent operating policy" }).locator("..").locator("..").locator("..");
  await expect(card.getByText("Only workspace owners, admins and editors can change agent preferences.")).toBeVisible();
  await expect(card.getByRole("combobox", { name: "Autonomy mode" })).toBeDisabled();
  await expect(card.getByLabel("Operating instructions")).toBeDisabled();
  await expect(card.getByRole("button", { name: "Save operating policy" })).toBeDisabled();
});

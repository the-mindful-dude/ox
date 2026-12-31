import { expect, test } from "@playwright/test";

const accountPayload = {
  accounts: [
    {
      id: 41,
      platform: "linkedin",
      handle: "ox-workspace",
      displayName: "OX Workspace",
      status: "connected",
      capabilities: { read: true, publish: false },
      connectedAt: "2026-12-01T10:00:00.000Z",
      lastSyncedAt: null,
      credential: {
        status: "expiring_soon",
        scopes: ["openid", "profile", "w_member_social"],
        expiresAt: "2027-01-03T10:00:00.000Z",
        updatedAt: "2026-12-30T10:00:00.000Z",
      },
    },
    {
      id: 42,
      platform: "x",
      handle: "ox-readonly",
      displayName: "OX Read Only",
      status: "connected",
      capabilities: { read: true, publish: false },
      connectedAt: "2026-12-01T10:00:00.000Z",
      lastSyncedAt: null,
      credential: {
        status: "expired",
        scopes: ["users.read"],
        expiresAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-19T10:00:00.000Z",
      },
    },
    {
      id: 43,
      platform: "linkedin",
      handle: "ox-reauthorize",
      displayName: "OX Reauthorization",
      status: "reauthorization_required",
      capabilities: { read: false, publish: false },
      connectedAt: "2026-12-01T10:00:00.000Z",
      lastSyncedAt: null,
      credential: {
        status: "expired",
        scopes: ["openid"],
        expiresAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-19T10:00:00.000Z",
        lastRefreshAttemptAt: "2026-12-31T10:00:00.000Z",
        refreshErrorCode: "oauth_provider_rejected",
      },
    },
  ],
  providers: [
    { id: "x", configured: false },
    { id: "linkedin", configured: true },
  ],
  canManageAccounts: true,
};

test("connected-account settings show credential lifecycle and granted scopes", async ({ page }) => {
  let refreshRequests = 0;
  await page.route("**/api/integrations/accounts/41/refresh", async (route) => {
    refreshRequests += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ refreshed: true, accountId: 41 }),
    });
  });
  await page.route("**/api/integrations/accounts", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(accountPayload),
    });
  });

  await page.route("**/api/agent/preferences", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        preference: {
          modelGateway: "demo",
          modelProvider: "ox",
          modelId: "ox-deterministic-demo-v1",
          autonomyMode: "observe",
          operatingInstructions: "",
        },
        canManagePreferences: true,
        gateways: [{ id: "demo", label: "OX Demo", configured: true }],
      }),
    });
  });

  await page.goto("/e2e-fixtures/operating-settings");
  const section = page.getByRole("region", { name: "Workspace accounts" });
  const providers = page.getByRole("region", { name: "Available providers" });
  await expect(section.getByText("Credential expires within 7 days")).toBeVisible();
  await expect(section.getByText("Credential expired")).toBeVisible();
  await expect(section.getByText("openid, profile, w_member_social")).toBeVisible();
  await expect(section.getByText("users.read")).toBeVisible();
  await expect(section.getByText(/Credential expiry:/).first()).toBeVisible();
  await expect(section.getByRole("button", { name: "Disconnect" })).toHaveCount(3);
  await expect(section.getByText("Reconnect required")).toBeVisible();
  await expect(section.getByRole("button", { name: "Refresh credential" })).toHaveCount(2);
  await section.getByRole("button", { name: "Refresh credential" }).first().click();
  await expect.poll(() => refreshRequests).toBe(1);
  await expect(page.getByRole("status")).toHaveText("Credentials refreshed for OX Workspace.");
  await expect(providers.getByRole("button", { name: "Connect" })).toBeEnabled();
  await expect(providers.getByRole("button", { name: "Not configured" })).toBeDisabled();
});

test("connected-account settings remain inspectable but immutable for ordinary members", async ({ page }) => {
  await page.route("**/api/integrations/accounts", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ...accountPayload, canManageAccounts: false }),
    });
  });

  await page.route("**/api/agent/preferences", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        preference: {
          modelGateway: "demo",
          modelProvider: "ox",
          modelId: "ox-deterministic-demo-v1",
          autonomyMode: "observe",
          operatingInstructions: "",
        },
        canManagePreferences: true,
        gateways: [{ id: "demo", label: "OX Demo", configured: true }],
      }),
    });
  });

  await page.goto("/e2e-fixtures/operating-settings");
  const section = page.getByRole("region", { name: "Workspace accounts" });
  const providers = page.getByRole("region", { name: "Available providers" });
  await expect(section.getByText("OX Workspace")).toBeVisible();
  await expect(page.getByText("Only workspace owners and admins can connect or disconnect accounts.")).toBeVisible();
  await expect(section.getByRole("button", { name: "Disconnect" }).first()).toBeDisabled();
  await expect(section.getByRole("button", { name: "Refresh credential" })).toHaveCount(2);
  await expect(section.getByRole("button", { name: "Refresh credential" }).first()).toBeDisabled();
  await expect(providers.getByRole("button", { name: "Owner/admin only" })).toHaveCount(2);
  await expect(providers.getByRole("button", { name: "Owner/admin only" }).first()).toBeDisabled();
});

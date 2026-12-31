import { expect, test } from "@playwright/test";

const readCapability = {
  id: "research_search_saved_evidence",
  name: "research search saved evidence",
  description: "Search evidence saved in this workspace.",
  category: "research",
  action: "read",
  availability: "available",
  available: true,
  approvalRequired: false,
  approvalPolicy: "none",
  reason: null,
  parameters: { properties: { query: { type: "string" } }, required: ["query"] },
};

const briefCapability = {
  id: "research_create_brief",
  name: "research create brief",
  description: "Create a research brief.",
  category: "research",
  action: "workspace_write",
  availability: "approval_required",
  available: false,
  approvalRequired: true,
  approvalPolicy: "independent_reviewer",
  reason: "OX can propose this workspace change, but a designated independent reviewer must approve the exact proposed input before execution.",
  parameters: { properties: { title: { type: "string" } }, required: ["title"] },
};

const draftCapability = {
  id: "content_create_draft",
  name: "content create draft",
  description: "Create a content draft.",
  category: "content",
  action: "workspace_write",
  availability: "restricted",
  available: false,
  approvalRequired: false,
  approvalPolicy: "none",
  reason: "The workspace role lacks the required capability: content.write.",
  parameters: { properties: {}, required: [] },
};

async function openCapabilityDialog(page: Parameters<typeof test>[0] extends never ? never : import("@playwright/test").Page) {
  await page.goto("/e2e-fixtures/capability-discovery");
  await page.getByRole("button", { name: "Open workspace menu" }).click();
  await page.getByRole("menuitem", { name: "Available capabilities" }).click();
  return page.getByRole("dialog", { name: "Available capabilities" });
}

test("capability catalog distinguishes approval-gated proposals from role-restricted actions", async ({ page }) => {
  await page.route("**/api/agent/capabilities", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        workspaceRole: "editor",
        autonomyMode: "prepare",
        capabilities: [readCapability, briefCapability, draftCapability],
      }),
    });
  });

  const dialog = await openCapabilityDialog(page);
  await expect(dialog.getByText("Prepare", { exact: true })).toBeVisible();
  await expect(dialog.getByText("research search saved evidence")).toBeVisible();
  await expect(dialog.getByText("Available", { exact: true })).toBeVisible();
  await expect(dialog.getByText("research create brief")).toBeVisible();
  await expect(dialog.getByText("Approval required", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/must approve the exact proposed input/)).toBeVisible();
  await expect(dialog.getByText("content create draft")).toBeVisible();
  await expect(dialog.getByText("Restricted", { exact: true })).toBeVisible();
});

test("capability catalog explains that observe mode removes workspace writes", async ({ page }) => {
  await page.route("**/api/agent/capabilities", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        workspaceRole: "editor",
        autonomyMode: "observe",
        capabilities: [
          { ...readCapability },
          {
            ...briefCapability,
            availability: "autonomy_restricted",
            reason: "Observe mode permits read operations only. Workspace changes are disabled.",
          },
          {
            ...draftCapability,
            availability: "autonomy_restricted",
            reason: "Observe mode permits read operations only. Workspace changes are disabled.",
          },
        ],
      }),
    });
  });

  const dialog = await openCapabilityDialog(page);
  await expect(dialog.getByText("Observe", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Available", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Disabled in Observe mode", { exact: true })).toHaveCount(2);
  await expect(dialog.getByText(/Observe mode permits read operations only/)).toHaveCount(2);
  await expect(dialog.getByText("Approval required", { exact: true })).toHaveCount(0);
});

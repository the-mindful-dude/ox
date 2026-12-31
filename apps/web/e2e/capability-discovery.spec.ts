import { expect, test } from "@playwright/test";

test("capability catalog distinguishes approval-gated proposals from restricted actions", async ({ page }) => {
  await page.route("**/api/agent/capabilities", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        workspaceRole: "editor",
        capabilities: [
          {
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
          },
          {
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
          },
          {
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
          },
        ],
      }),
    });
  });

  await page.goto("/e2e-fixtures/capability-discovery");
  await page.getByRole("button", { name: "Open workspace menu" }).click();
  await page.getByRole("menuitem", { name: "Available capabilities" }).click();

  const dialog = page.getByRole("dialog", { name: "Available capabilities" });
  await expect(dialog.getByText("research search saved evidence")).toBeVisible();
  await expect(dialog.getByText("Available", { exact: true })).toBeVisible();
  await expect(dialog.getByText("research create brief")).toBeVisible();
  await expect(dialog.getByText("Approval required", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/must approve the exact proposed input/)).toBeVisible();
  await expect(dialog.getByText("content create draft")).toBeVisible();
  await expect(dialog.getByText("Restricted", { exact: true })).toBeVisible();
});

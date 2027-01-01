import { expect, test, type Page } from "@playwright/test";

const approvalId = "9b3c2a10-6d3e-4e51-9b2c-7a8d1e4f6c20";

type MockApproval = {
  approvalId: string;
  runId: number;
  conversationId: number;
  toolName: string;
  actionId: string;
  actionVersion: number;
  actionTitle: string;
  inputSnapshot: Record<string, unknown>;
  requestedByUserId: string;
  status: "pending" | "approved" | "rejected" | "expired";
  decisionComment: string;
  expiresAt: string;
  decidedAt: string | null;
  createdAt: string;
  expired: boolean;
  canDecide: boolean;
};

async function installApprovalApiMock(page: Page, canDecide = true) {
  const decisionRequests: Array<{ decision: string; comment?: string }> = [];
  let status: MockApproval["status"] = "pending";
  let decisionComment = "";
  const approval: MockApproval = {
    approvalId,
    runId: 481,
    conversationId: 72,
    toolName: "research_create_brief",
    actionId: "research.create_brief",
    actionVersion: 1,
    actionTitle: "Create research brief",
    inputSnapshot: {
      title: "Market structure review",
      researchQuestion: "Which structural changes matter?",
    },
    requestedByUserId: "requester-user",
    status,
    decisionComment,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    decidedAt: null,
    createdAt: new Date().toISOString(),
    expired: false,
    canDecide,
  };

  await page.route("**/api/agent/approvals**", async (route) => {
    if (route.request().method() === "GET") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          approvals: [{ ...approval, status, decisionComment, canDecide }],
          workspaceRole: canDecide ? "reviewer" : "member",
        }),
      });
      return;
    }

    const body = route.request().postDataJSON() as { decision: string; comment?: string };
    decisionRequests.push(body);
    status = body.decision as MockApproval["status"];
    decisionComment = body.comment ?? "";
    approval.decidedAt = new Date().toISOString();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        approval: { approvalId, status, decisionComment, decidedAt: approval.decidedAt },
      }),
    });
  });

  return decisionRequests;
}

async function openApprovalQueue(page: Page) {
  await page.goto("/e2e-fixtures/approval-review");
  await page.getByRole("button", { name: "Open workspace menu" }).click();
  await page.getByRole("menuitem", { name: /Approval requests/ }).click();
  return page.getByRole("dialog", { name: "Approval requests" });
}

test("reviewer inspects the exact proposal and approves with an auditable note", async ({ page }) => {
  const decisions = await installApprovalApiMock(page);
  const dialog = await openApprovalQueue(page);

  await expect(dialog.getByText("Create research brief")).toBeVisible();
  await dialog.getByText("Inspect exact proposed input").click();
  await expect(dialog.locator("pre")).toContainText("Which structural changes matter?");

  await dialog.getByLabel("Review note (optional)").fill("Scope and evidence requirements reviewed.");
  await dialog.getByRole("button", { name: "Approve" }).click();

  await expect(dialog.getByText("Approved", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Review note: Scope and evidence requirements reviewed.")).toBeVisible();
  expect(decisions).toEqual([{
    decision: "approved",
    comment: "Scope and evidence requirements reviewed.",
  }]);
});

test("reviewer can reject a proposal and retain the decision rationale", async ({ page }) => {
  const decisions = await installApprovalApiMock(page);
  const dialog = await openApprovalQueue(page);

  await dialog.getByLabel("Review note (optional)").fill("The proposed scope is not sufficiently bounded.");
  await dialog.getByRole("button", { name: "Reject" }).click();

  await expect(dialog.getByText("Rejected", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Review note: The proposed scope is not sufficiently bounded.")).toBeVisible();
  expect(decisions).toEqual([{
    decision: "rejected",
    comment: "The proposed scope is not sufficiently bounded.",
  }]);
});

test("ordinary members can inspect their visible request but cannot submit a decision", async ({ page }) => {
  await installApprovalApiMock(page, false);
  const dialog = await openApprovalQueue(page);

  await expect(dialog.getByText("Only an independent owner, admin or designated reviewer can decide this request. The requester cannot approve it.")).toBeVisible();
  await expect(dialog.getByLabel("Review note (optional)")).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Approve" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Reject" })).toHaveCount(0);
});

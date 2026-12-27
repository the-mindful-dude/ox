import { describe, expect, it, vi } from "vitest";
import { inspectWorkflowRun, inspectWorkflowRunStatus } from "./automation-workflow-verification";

describe("inspectWorkflowRun", () => {
  it("preserves the workflow result only after provider completion", async () => {
    const lookup = vi.fn(async () => ({
      status: "completed",
      returnValue: { processed: true, status: "succeeded" },
    }));
    await expect(inspectWorkflowRun("wrun_result", lookup)).resolves.toEqual({
      status: "completed",
      returnValue: { processed: true, status: "succeeded" },
    });
    expect(lookup).toHaveBeenCalledOnce();
  });

  it("does not require a return value for an active workflow", async () => {
    await expect(inspectWorkflowRun("wrun_running", async () => ({
      status: "running",
    }))).resolves.toEqual({ status: "running" });
  });

  it("classifies a failed result lookup as unavailable instead of a workflow failure", async () => {
    await expect(inspectWorkflowRun("wrun_result_unavailable", async () => {
      throw new Error("provider result storage unavailable");
    })).resolves.toEqual({ status: "unavailable" });
  });
});

describe("inspectWorkflowRunStatus", () => {
  it.each(["running", "completed", "failed"] as const)("preserves provider status %s", async (status) => {
    await expect(inspectWorkflowRunStatus("wrun_test", async () => status)).resolves.toBe(status);
  });

  it("does not interpret an unfamiliar provider status as success or failure", async () => {
    await expect(inspectWorkflowRunStatus("wrun_test", async () => "paused")).resolves.toBe("unknown");
  });

  it("distinguishes expired run data from a missing provider run", async () => {
    await expect(inspectWorkflowRunStatus("wrun_expired", async () => {
      const error = new Error("Run data expired");
      error.name = "RunExpiredError";
      throw error;
    })).resolves.toBe("expired");
    await expect(inspectWorkflowRunStatus("wrun_missing", async () => {
      const error = new Error("Workflow run not found");
      error.name = "WorkflowRunNotFoundError";
      throw error;
    })).resolves.toBe("not_found");
  });

  it("reports provider outages separately from workflow failures", async () => {
    await expect(inspectWorkflowRunStatus("wrun_unavailable", async () => {
      throw new Error("provider gateway timeout");
    })).resolves.toBe("unavailable");
  });

  it("uses the SDK run status getter for the default lookup", async () => {
    const getRun = vi.fn().mockReturnValue({ status: Promise.resolve("completed") });
    await expect(inspectWorkflowRunStatus("wrun_default", async (id) => {
      expect(id).toBe("wrun_default");
      return getRun(id).status;
    })).resolves.toBe("completed");
    expect(getRun).toHaveBeenCalledOnce();
  });
});

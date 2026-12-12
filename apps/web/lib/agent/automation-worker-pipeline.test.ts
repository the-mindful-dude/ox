import { describe, expect, it } from "vitest";
import { runAutomationWorkerPipeline } from "./automation-worker-pipeline";

describe("automation worker pipeline", () => {
  it("runs every independent stage in order and records its result", async () => {
    const order: string[] = [];
    const report = await runAutomationWorkerPipeline([
      { name: "schedules", run: async () => { order.push("schedules"); return { created: 2 }; } },
      { name: "dispatch", run: async () => { order.push("dispatch"); return { claimed: 1 }; } },
    ]);

    expect(order).toEqual(["schedules", "dispatch"]);
    expect(report.failedStages).toEqual([]);
    expect(report.stages).toMatchObject([
      { name: "schedules", status: "succeeded", result: { created: 2 } },
      { name: "dispatch", status: "succeeded", result: { claimed: 1 } },
    ]);
  });

  it("continues later stages after a failure and does not expose exception details", async () => {
    const order: string[] = [];
    const report = await runAutomationWorkerPipeline([
      { name: "monitors", run: async () => { order.push("monitors"); throw new Error("secret-bearing provider response"); } },
      { name: "dispatch", run: async () => { order.push("dispatch"); return { claimed: 3 }; } },
    ]);

    expect(order).toEqual(["monitors", "dispatch"]);
    expect(report.failedStages).toEqual(["monitors"]);
    expect(report.stages[0]).toMatchObject({ name: "monitors", status: "failed", errorCode: "stage_failed" });
    expect(JSON.stringify(report)).not.toContain("secret-bearing");
    expect(report.stages[1]).toMatchObject({ status: "succeeded", result: { claimed: 3 } });
  });

  it("rejects duplicate stage names before executing the duplicate", async () => {
    let executions = 0;
    await expect(runAutomationWorkerPipeline([
      { name: "dispatch", run: async () => { executions += 1; } },
      { name: "dispatch", run: async () => { executions += 1; } },
    ])).rejects.toThrow("automation_worker_stage_name_invalid");
    expect(executions).toBe(1);
  });

  it("reports non-negative stage and total durations", async () => {
    let time = 100;
    const report = await runAutomationWorkerPipeline([
      { name: "dispatch", run: async () => { time += 12; return true; } },
    ], () => time);

    expect(report.durationMs).toBe(12);
    expect(report.stages[0].durationMs).toBe(12);
  });
});

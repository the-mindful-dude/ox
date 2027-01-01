import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAgentPreferences } from "@/lib/db/schema";
import type { AgentAutonomyMode } from "./agent-operating-policy";

export type SaveAgentOperatingPreferencesInput = {
  workspaceId: number;
  actorUserId: string;
  autonomyMode: AgentAutonomyMode;
  operatingInstructions: string;
};

export async function saveAgentOperatingPreferences(
  input: SaveAgentOperatingPreferencesInput,
  db: ReturnType<typeof getDb> = getDb(),
) {
  return db.transaction(async (tx) => {
    const [existing] = await tx.select({
      modelGateway: workspaceAgentPreferences.modelGateway,
      modelProvider: workspaceAgentPreferences.modelProvider,
      modelId: workspaceAgentPreferences.modelId,
    }).from(workspaceAgentPreferences)
      .where(eq(workspaceAgentPreferences.workspaceId, input.workspaceId))
      .limit(1);

    const [preference] = await tx.insert(workspaceAgentPreferences)
      .values({
        workspaceId: input.workspaceId,
        modelGateway: existing?.modelGateway ?? "demo",
        modelProvider: existing?.modelProvider ?? "ox",
        modelId: existing?.modelId ?? "ox-deterministic-demo-v1",
        operatingInstructions: input.operatingInstructions,
        autonomyMode: input.autonomyMode,
        updatedBy: input.actorUserId,
      })
      .onConflictDoUpdate({
        target: workspaceAgentPreferences.workspaceId,
        set: {
          operatingInstructions: input.operatingInstructions,
          autonomyMode: input.autonomyMode,
          updatedBy: input.actorUserId,
          updatedAt: new Date(),
        },
      })
      .returning({
        modelGateway: workspaceAgentPreferences.modelGateway,
        modelProvider: workspaceAgentPreferences.modelProvider,
        modelId: workspaceAgentPreferences.modelId,
        operatingInstructions: workspaceAgentPreferences.operatingInstructions,
        autonomyMode: workspaceAgentPreferences.autonomyMode,
        updatedAt: workspaceAgentPreferences.updatedAt,
      });

    if (!preference) throw new Error("The operating preferences were not saved.");
    await tx.insert(activityEvents).values({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      eventType: "agent.operating_preferences.updated",
      entityType: "workspace_agent_preferences",
      entityId: String(input.workspaceId),
      summary: "Agent operating preferences updated",
      metadata: {
        autonomyMode: input.autonomyMode,
        operatingInstructionsLength: input.operatingInstructions.length,
      },
    });
    return preference;
  });
}

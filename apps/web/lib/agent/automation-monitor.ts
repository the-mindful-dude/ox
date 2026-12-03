import "server-only";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { getDb } from "@/lib/db";
import { workspaceAutomationDispatches, workspaceAutomationSignals, workspaceAutomationVersions, workspaceAutomations } from "@/lib/db/schema";
type Database = ReturnType<typeof getDb>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type MonitorEntry = { externalId: string; title: string; description: string; summary: string; contentHash?: string | null };
export function matchesMonitorCondition(config: unknown, sourceId: number, entry: MonitorEntry): boolean {
  if (!config || typeof config !== "object" || Array.isArray(config)) return false;
  const value = config as Record<string, unknown>;
  if (value.sourceId !== sourceId || !Array.isArray(value.keywords) || value.keywords.length < 1 || value.keywords.length > 20) return false;
  if (!value.keywords.every((word) => typeof word === "string" && word.trim().length > 0 && word.length <= 120)) return false;
  const haystack = [entry.title, entry.description, entry.summary].join("\n").toLocaleLowerCase();
  const words = value.keywords.map((word) => (word as string).trim().toLocaleLowerCase());
  return value.matchMode === "all" ? words.every((word) => haystack.includes(word)) : words.some((word) => haystack.includes(word));
}
export async function enqueueMonitorConditionMatches(tx: Transaction, input: { workspaceId: number; sourceId: number; runId: number; entries: MonitorEntry[] }) {
  const automations = await tx.select({ id: workspaceAutomations.id, currentVersion: workspaceAutomations.currentVersion, triggerConfig: workspaceAutomations.triggerConfig }).from(workspaceAutomations).where(and(eq(workspaceAutomations.workspaceId, input.workspaceId), eq(workspaceAutomations.status, "active"), eq(workspaceAutomations.triggerType, "monitor_condition")));
  let enqueued = 0;
  for (const automation of automations) {
    const matches = input.entries.filter((entry) => matchesMonitorCondition(automation.triggerConfig, input.sourceId, entry)).slice(0, 20);
    if (!matches.length) continue;
    const [version] = await tx.select({ snapshot: workspaceAutomationVersions.snapshot }).from(workspaceAutomationVersions).where(and(eq(workspaceAutomationVersions.workspaceId, input.workspaceId), eq(workspaceAutomationVersions.automationId, automation.id), eq(workspaceAutomationVersions.version, automation.currentVersion))).limit(1);
    if (!version || !version.snapshot || typeof version.snapshot !== "object" || Array.isArray(version.snapshot)) continue;
    for (const entry of matches) {
      const fingerprint = entry.contentHash || createHash("sha256").update([entry.title, entry.description, entry.summary].join("\n")).digest("hex");
      const deduplicationKey = "monitor:" + createHash("sha256").update(automation.id + ":" + input.sourceId + ":" + entry.externalId + ":" + fingerprint).digest("hex");
      const [signal] = await tx.insert(workspaceAutomationSignals).values({ workspaceId: input.workspaceId, automationId: automation.id, triggerId: automation.id, triggerType: "monitor_condition", schemaVersion: 1, eventType: "monitor.condition_matched", sourceId: "research-item:" + entry.externalId.slice(0, 120), occurredAt: new Date(), deduplicationKey, provenance: "trusted_monitor", payload: { sourceId: input.sourceId, runId: input.runId, externalId: entry.externalId, title: entry.title.slice(0, 500), contentHash: fingerprint }, status: "matched" }).onConflictDoNothing().returning({ id: workspaceAutomationSignals.id });
      if (!signal) continue;
      const [dispatch] = await tx.insert(workspaceAutomationDispatches).values({ workspaceId: input.workspaceId, signalId: signal.id, automationId: automation.id, automationVersion: automation.currentVersion, idempotencyKey: deduplicationKey, definitionSnapshot: version.snapshot }).onConflictDoNothing().returning({ id: workspaceAutomationDispatches.id });
      if (dispatch) enqueued += 1;
    }
  }
  return { enqueued };
}
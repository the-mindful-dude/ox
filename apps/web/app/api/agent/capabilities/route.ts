import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getAgentCapabilityCatalog } from "@/lib/agent/capability-catalog";
import { readAgentOperatingPreferences } from "@/lib/agent/agent-operating-policy";
import { getDb } from "@/lib/db";
import { workspaceAgentPreferences } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [preference] = await getDb().select({
    autonomyMode: workspaceAgentPreferences.autonomyMode,
  }).from(workspaceAgentPreferences).where(eq(workspaceAgentPreferences.workspaceId, workspace.id)).limit(1);
  const operatingPreferences = readAgentOperatingPreferences(
    preference ? { autonomyMode: preference.autonomyMode } : undefined,
  );

  return NextResponse.json({
    capabilities: getAgentCapabilityCatalog(workspace.role, operatingPreferences.autonomyMode),
    workspaceRole: workspace.role,
    autonomyMode: operatingPreferences.autonomyMode,
    policy: "Capability visibility reflects the workspace role and persisted autonomy mode. Visibility does not grant invocation authority; the agent runtime rechecks current membership, run lease and action constraints at execution time.",
  }, { headers: { "Cache-Control": "private, no-store" } });
}

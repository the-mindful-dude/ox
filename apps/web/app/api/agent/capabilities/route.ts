import { NextResponse } from "next/server";
import { getAgentCapabilityCatalog } from "@/lib/agent/capability-catalog";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  return NextResponse.json({
    capabilities: getAgentCapabilityCatalog(workspace.role),
    workspaceRole: workspace.role,
    policy: "Capability visibility does not grant invocation authority. The agent runtime rechecks workspace role, run lease and action constraints at execution time.",
  }, { headers: { "Cache-Control": "private, no-store" } });
}

import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { AGENT_TOOL_DEFINITIONS } from "@/lib/agent/tool-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const writeRoles = new Set(["owner", "admin", "editor"]);

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const canWrite = writeRoles.has(workspace.role);

  const capabilities = AGENT_TOOL_DEFINITIONS.map(({ function: definition }) => {
    const action = definition.name === "research_search_saved_evidence" ? "read" as const : "workspace_write" as const;
    const available = action === "read" || canWrite;
    return {
      id: definition.name,
      name: definition.name.replaceAll("_", " "),
      description: definition.description,
      category: definition.name.startsWith("research_") ? "research" as const : "content" as const,
      action,
      available,
      reason: available ? null : "Your workspace role can inspect agent capabilities but cannot create or modify workspace records.",
      parameters: definition.parameters,
    };
  });

  return NextResponse.json({
    capabilities,
    workspaceRole: workspace.role,
    policy: "Capability visibility does not grant invocation authority. The agent runtime rechecks workspace role, run lease and action constraints at execution time.",
  }, { headers: { "Cache-Control": "private, no-store" } });
}

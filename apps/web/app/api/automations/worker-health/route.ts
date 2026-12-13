import { NextResponse } from "next/server";
import { getAutomationWorkerHealthSnapshot } from "@/lib/agent/automation-worker-health-read-model";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can inspect worker health." }, { status: 403 });
  const snapshot = await getAutomationWorkerHealthSnapshot(workspace.id);
  return NextResponse.json(snapshot, { headers: { "Cache-Control": "private, no-store" } });
}

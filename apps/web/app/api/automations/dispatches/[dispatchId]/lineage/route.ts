import { NextResponse } from "next/server";
import { getAutomationDispatchLineage } from "@/lib/agent/automation-dispatch-lineage";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ dispatchId: string }> }) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { dispatchId: rawId } = await context.params;
  if (!/^[1-9]\d{0,14}$/.test(rawId)) {
    return NextResponse.json({ error: "Invalid dispatch ID." }, { status: 400 });
  }
  const dispatchId = Number(rawId);
  if (!Number.isSafeInteger(dispatchId)) {
    return NextResponse.json({ error: "Invalid dispatch ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const cursor = new URL(request.url).searchParams.get("cursor") ?? undefined;
  const result = await getAutomationDispatchLineage({
    workspaceId: workspace.id,
    dispatchId,
    cursor,
  });
  if ("error" in result) {
    const status = result.error === "not_found" ? 404 : 400;
    return NextResponse.json({
      error: result.error === "not_found" ? "Dispatch not found in this workspace." : "Invalid lineage cursor or dispatch ID.",
      code: result.error,
    }, { status });
  }
  return NextResponse.json(result, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

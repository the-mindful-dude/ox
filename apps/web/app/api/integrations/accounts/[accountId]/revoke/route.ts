import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { revokeDisconnectedCredential } from "@/lib/integrations/credential-revocation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { accountId: raw } = await context.params;
  const accountId = Number(raw);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    return NextResponse.json({ error: "Invalid account ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can retry provider revocation." }, { status: 403 });
  }

  const result = await revokeDisconnectedCredential({
    workspaceId: workspace.id,
    accountId,
    actorUserId: session.user.id,
  });
  if (result.status === "not_found") {
    return NextResponse.json({ error: "A disconnected provider credential was not found." }, { status: 404 });
  }
  if (result.status === "busy") {
    return NextResponse.json({ error: "Provider revocation is already in progress." }, { status: 409 });
  }
  if (result.status === "failed") {
    return NextResponse.json({
      error: "The provider did not confirm token revocation.",
      code: result.errorCode,
      retryable: result.retryable,
    }, { status: result.retryable ? 503 : 409 });
  }
  return NextResponse.json({
    accountId,
    providerRevocation: result.status,
  }, { headers: { "Cache-Control": "private, no-store" } });
}

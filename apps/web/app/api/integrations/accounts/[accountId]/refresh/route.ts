import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { refreshSocialAccountCredential } from "@/lib/integrations/credential-refresh";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { accountId: rawAccountId } = await context.params;
  const accountId = Number(rawAccountId);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    return NextResponse.json({ error: "Invalid account ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can refresh credentials." }, { status: 403 });
  }

  const result = await refreshSocialAccountCredential({
    workspaceId: workspace.id,
    accountId,
    actorUserId: session.user.id,
  });

  if (result.status === "refreshed") {
    return NextResponse.json({
      refreshed: true,
      accountId: result.accountId,
      credential: {
        status: "active",
        scopes: result.scopes,
        expiresAt: result.expiresAt,
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  }
  if (result.status === "not_found") {
    return NextResponse.json({ error: "Active credentials were not found for this account." }, { status: 404 });
  }
  if (result.status === "busy") {
    return NextResponse.json({ error: "A credential refresh is already in progress." }, { status: 409 });
  }
  if (result.status === "revoked") {
    return NextResponse.json({ error: "This account credential has been revoked. Reconnect the provider." }, { status: 409 });
  }
  if (result.status === "unsupported") {
    return NextResponse.json({ error: "This provider does not support credential refresh." }, { status: 422 });
  }
  if (result.status === "lease_lost") {
    return NextResponse.json({
      error: "The refresh lease expired before credentials could be committed. Reconnect the account if the provider rotated its refresh token.",
      code: "credential_refresh_lease_lost",
    }, { status: 409 });
  }
  if (result.status === "reauthorization_required") {
    return NextResponse.json({
      error: "The provider credential is no longer usable. Reconnect this account.",
      code: result.errorCode,
    }, { status: 409 });
  }
  if (result.status !== "failed") {
    return NextResponse.json({ error: "The credential refresh could not be completed." }, { status: 409 });
  }
  return NextResponse.json({
    error: result.retryable
      ? "The provider could not refresh this credential. Try again later."
      : "The credential could not be refreshed. Reconnect the account or contact a workspace administrator.",
    code: result.errorCode,
  }, { status: result.retryable ? 503 : 409 });
}

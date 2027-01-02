import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { rotateWorkspaceCredentials } from "@/lib/integrations/credential-rotation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can rotate provider credentials." }, { status: 403 });
  }

  try {
    const result = await rotateWorkspaceCredentials({
      workspaceId: workspace.id,
      actorUserId: session.user.id,
    });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : "credential_rotation_failed";
    if (code === "credential_key_version_unsupported") {
      return NextResponse.json({
        error: "A required key version is missing from the configured keyring. Retain all stored versions and ensure the active version is configured before retrying.",
        code,
      }, { status: 409 });
    }
    if (code === "oauth_encryption_key_missing" || code === "oauth_encryption_key_invalid" || code === "oauth_encryption_keyring_invalid") {
      return NextResponse.json({
        error: "The active credential encryption key configuration is missing or invalid.",
        code,
      }, { status: 503 });
    }
    return NextResponse.json({
      error: "Credential rotation could not be completed. No partial rotation was committed.",
      code: ["credential_rotation_write_conflict", "oauth_state_rotation_write_conflict"].includes(code)
        ? code
        : "credential_rotation_failed",
    }, { status: 409 });
  }
}

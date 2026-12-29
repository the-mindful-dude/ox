import { and, eq, isNull } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentFiles } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ fileId: string }> };

async function resolveFileId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

export async function GET(_request: Request, context: RouteContext) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { fileId: rawId } = await context.params;
  const fileId = await resolveFileId(rawId);
  if (!fileId) return NextResponse.json({ error: "File not found." }, { status: 404 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [file] = await getDb().select({
    fileName: workspaceAgentFiles.fileName,
    contentType: workspaceAgentFiles.contentType,
    byteSize: workspaceAgentFiles.byteSize,
    content: workspaceAgentFiles.content,
  }).from(workspaceAgentFiles).where(and(
    eq(workspaceAgentFiles.id, fileId),
    eq(workspaceAgentFiles.workspaceId, workspace.id),
  )).limit(1);

  if (!file) return NextResponse.json({ error: "File not found." }, { status: 404 });

  return new Response(new Uint8Array(file.content), {
    status: 200,
    headers: {
      "Content-Type": file.contentType,
      "Content-Length": String(file.byteSize),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "sandbox",
    },
  });
}

export async function DELETE(request: Request, context: RouteContext) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { fileId: rawId } = await context.params;
  const fileId = await resolveFileId(rawId);
  if (!fileId) return NextResponse.json({ error: "File not found." }, { status: 404 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [deleted] = await getDb().delete(workspaceAgentFiles).where(and(
    eq(workspaceAgentFiles.id, fileId),
    eq(workspaceAgentFiles.workspaceId, workspace.id),
    eq(workspaceAgentFiles.uploadedBy, session.user.id),
    isNull(workspaceAgentFiles.messageId),
  )).returning({ id: workspaceAgentFiles.id });

  if (!deleted) {
    return NextResponse.json({ error: "File not found or already attached to a message." }, { status: 404 });
  }
  return NextResponse.json({ deleted: true }, { headers: { "Cache-Control": "no-store" } });
}

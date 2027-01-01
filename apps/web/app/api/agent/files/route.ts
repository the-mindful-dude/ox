import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { workspaceAgentFiles } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { consumeAgentMessageRateLimit } from "@/lib/agent/agent-message-rate-limit";
import {
  AGENT_FILE_LIMITS,
  resolveStoredFileType,
  sanitizeStoredFileName,
  validateFileBytes,
  validateUploadBatch,
} from "@/lib/agent/file-storage-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_MULTIPART_BYTES = AGENT_FILE_LIMITS.bytesPerBatch + 256 * 1024;

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const rateLimit = await consumeAgentMessageRateLimit({ userId: session.user.id, request });
  if (!rateLimit.allowed) return NextResponse.json({
    error: "Too many upload requests. Wait for the current rate-limit window to reset.",
    code: rateLimit.scope === "ip" ? "agent_ip_rate_limited" : "agent_user_rate_limited",
  }, { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds), "Cache-Control": "no-store" } });

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MAX_MULTIPART_BYTES) {
    return NextResponse.json({ error: "The upload request exceeds the 20 MB batch limit." }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "The upload body must be valid multipart form data." }, { status: 400 });
  }

  const entries = form.getAll("files");
  if (entries.some((entry) => typeof entry === "string" || !(entry instanceof File))) {
    return NextResponse.json({ error: "Every files field must contain a file." }, { status: 400 });
  }
  const files = entries as File[];
  const policyError = validateUploadBatch(files.map((file) => ({ name: file.name, size: file.size })));
  if (policyError) return NextResponse.json({ error: policyError }, { status: 400 });

  const prepared: Array<{
    fileName: string;
    contentType: string;
    byteSize: number;
    sha256: string;
    content: Buffer;
  }> = [];

  for (const file of files) {
    const fileName = sanitizeStoredFileName(file.name);
    const type = resolveStoredFileType(fileName);
    if (!type) return NextResponse.json({ error: `${fileName} is not a supported file type.` }, { status: 400 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const validationError = validateFileBytes(type, bytes);
    if (validationError) return NextResponse.json({ error: `${fileName}: ${validationError}` }, { status: 400 });
    const content = Buffer.from(bytes);
    prepared.push({
      fileName,
      contentType: type.contentType,
      byteSize: content.byteLength,
      sha256: createHash("sha256").update(content).digest("hex"),
      content,
    });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const stored = await getDb().transaction(async (tx) => {
    // Serialize quota checks per workspace so concurrent uploads cannot overrun it.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${workspace.id}::bigint)`);
    // Abandoned composer uploads are not retained indefinitely; attached files are unaffected.
    await tx.delete(workspaceAgentFiles).where(and(
      eq(workspaceAgentFiles.workspaceId, workspace.id),
      isNull(workspaceAgentFiles.messageId),
      lt(workspaceAgentFiles.createdAt, sql`now() - interval '7 days'`),
    ));
    const [usage] = await tx.select({
      bytes: sql<number>`COALESCE(SUM(${workspaceAgentFiles.byteSize}), 0)::bigint`,
    }).from(workspaceAgentFiles).where(eq(workspaceAgentFiles.workspaceId, workspace.id));
    const currentBytes = Number(usage?.bytes ?? 0);
    const incomingBytes = prepared.reduce((total, file) => total + file.byteSize, 0);
    if (currentBytes + incomingBytes > AGENT_FILE_LIMITS.bytesPerWorkspace) return null;

    const rows = [];
    for (const file of prepared) {
      const [row] = await tx.insert(workspaceAgentFiles).values({
        workspaceId: workspace.id,
        uploadedBy: session.user.id,
        ...file,
      }).returning({
        id: workspaceAgentFiles.id,
        fileName: workspaceAgentFiles.fileName,
        contentType: workspaceAgentFiles.contentType,
        byteSize: workspaceAgentFiles.byteSize,
        sha256: workspaceAgentFiles.sha256,
        createdAt: workspaceAgentFiles.createdAt,
      });
      if (!row) throw new Error("agent_file_insert_returned_no_row");
      rows.push(row);
    }
    return rows;
  });

  if (!stored) return NextResponse.json({
    error: "This workspace has reached its 100 MB attachment storage limit.",
    code: "workspace_file_storage_quota_exceeded",
  }, { status: 413, headers: { "Cache-Control": "no-store" } });

  return NextResponse.json({
    files: stored.map((file) => ({
      id: file.id,
      name: file.fileName,
      type: file.contentType,
      size: file.byteSize,
      sha256: file.sha256,
      createdAt: file.createdAt,
      downloadUrl: `/api/agent/files/${file.id}`,
    })),
  }, { status: 201, headers: { "Cache-Control": "no-store" } });
}

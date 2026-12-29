import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentFiles } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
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

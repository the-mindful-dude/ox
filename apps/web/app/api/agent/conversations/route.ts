import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { createAgentConversation } from "@/lib/agent/conversation-persistence";
import { decodeConversationHistoryCursor, listAgentConversationHistory } from "@/lib/agent/conversation-history";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const rawLimit = params.get("limit");
  const limit = rawLimit === null ? 30 : Number(rawLimit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    return NextResponse.json({ error: "Conversation history limit must be between 1 and 50." }, { status: 400 });
  }
  const rawCursor = params.get("cursor");
  const cursor = rawCursor === null ? null : decodeConversationHistoryCursor(rawCursor);
  if (rawCursor !== null && !cursor) {
    return NextResponse.json({ error: "Conversation history cursor is invalid." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const page = await listAgentConversationHistory({
    workspaceId: workspace.id,
    limit,
    cursor,
  });
  return NextResponse.json(page, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const input = payload && typeof payload === "object"
    ? payload as { title?: unknown }
    : {};
  const title = typeof input.title === "string" && input.title.trim()
    ? input.title.trim()
    : "New conversation";

  if (title.length > 120) {
    return NextResponse.json({ error: "Conversation title must not exceed 120 characters." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim() ?? null;
  if (idempotencyKey !== null && !/^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)) {
    return NextResponse.json({ error: "A valid Idempotency-Key header (8–128 characters) is required." }, { status: 400 });
  }
  const result = await createAgentConversation({
    workspaceId: workspace.id, userId: session.user.id, title, idempotencyKey,
  });
  if (result.kind === "payload_mismatch") {
    return NextResponse.json({ error: "This idempotency key was already used with a different conversation title." }, { status: 409 });
  }
  return NextResponse.json(
    { conversation: result.conversation, duplicate: result.kind === "duplicate" },
    { status: result.kind === "duplicate" ? 200 : 201 },
  );
}

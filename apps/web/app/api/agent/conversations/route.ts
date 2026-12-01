import { desc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { workspaceAgentConversations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const conversations = await getDb()
    .select({
      id: workspaceAgentConversations.id,
      title: workspaceAgentConversations.title,
      status: workspaceAgentConversations.status,
      lastMessageAt: workspaceAgentConversations.lastMessageAt,
      createdAt: workspaceAgentConversations.createdAt,
      updatedAt: workspaceAgentConversations.updatedAt,
    })
    .from(workspaceAgentConversations)
    .where(eq(workspaceAgentConversations.workspaceId, workspace.id))
    .orderBy(desc(workspaceAgentConversations.updatedAt))
    .limit(100);

  return NextResponse.json({ conversations });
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
  const [conversation] = await getDb()
    .insert(workspaceAgentConversations)
    .values({
      workspaceId: workspace.id,
      createdBy: session.user.id,
      title,
    })
    .returning({
      id: workspaceAgentConversations.id,
      title: workspaceAgentConversations.title,
      status: workspaceAgentConversations.status,
      createdAt: workspaceAgentConversations.createdAt,
    });

  return NextResponse.json({ conversation }, { status: 201 });
}

import { notFound, redirect } from "next/navigation";
import { ChatClient } from "@/components/chat/chat-client";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

export default async function ConversationPage({ params }: { params: Promise<{ conversationId: string }> }) {
  const session = await getCurrentSession();
  if (!session) redirect("/sign-in");
  await ensurePersonalWorkspace(session.user.id);
  const { conversationId } = await params;
  const id = Number(conversationId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  return <ChatClient initialConversationId={id} />;
}

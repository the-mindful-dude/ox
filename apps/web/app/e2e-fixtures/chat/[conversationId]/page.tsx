import { notFound } from "next/navigation";
import { ChatClient } from "@/components/chat/chat-client";

export const dynamic = "force-dynamic";

export default async function ConversationRestoreTestPage({
  params,
}: {
  params: Promise<{ conversationId: string }>;
}) {
  if (process.env.OX_E2E_TEST_MODE !== "1") notFound();
  const { conversationId } = await params;
  const id = Number(conversationId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  return <ChatClient initialConversationId={id} />;
}

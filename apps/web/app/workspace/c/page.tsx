import { redirect } from "next/navigation";
import { ChatClient } from "@/components/chat/chat-client";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

export default async function ConversationEntryPage() {
  const session = await getCurrentSession();
  if (!session) redirect("/sign-in");
  await ensurePersonalWorkspace(session.user.id);
  return <ChatClient />;
}

import { notFound } from "next/navigation";
import { ChatClient } from "@/components/chat/chat-client";

export const dynamic = "force-dynamic";

export default function RunCancellationTestPage() {
  if (process.env.OX_E2E_TEST_MODE !== "1") notFound();

  return <ChatClient initialConversationId={72} />;
}

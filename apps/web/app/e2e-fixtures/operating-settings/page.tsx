import { notFound } from "next/navigation";
import { AgentOperatingSettings } from "@/components/agent/operating-settings";
import { ChatConnectedAccountsMenuItem } from "@/components/chat/chat-connected-accounts-dialog";

export const dynamic = "force-dynamic";

export default function OperatingSettingsTestPage() {
  if (process.env.OX_E2E_TEST_MODE !== "1") notFound();
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-8">
      <h1 className="text-2xl font-semibold">Agent settings test</h1>
      <AgentOperatingSettings />\n      <ChatConnectedAccountsMenuItem standalone />
    </main>
  );
}

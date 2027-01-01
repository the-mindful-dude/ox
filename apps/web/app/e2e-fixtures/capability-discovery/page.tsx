import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChatCapabilitiesMenuItem } from "@/components/chat/chat-capabilities-dialog";

export const dynamic = "force-dynamic";

export default function CapabilityDiscoveryTestPage() {
  if (process.env.OX_E2E_TEST_MODE !== "1") notFound();

  return (
    <main style={{ minHeight: "100vh", padding: 32, background: "var(--ox-bg)" }}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button">Open workspace menu</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <ChatCapabilitiesMenuItem />
        </DropdownMenuContent>
      </DropdownMenu>
    </main>
  );
}

import Link from "next/link";
import { redirect } from "next/navigation";
import { AgentModelSettings } from "@/components/agent/model-settings";
import { AgentOperatingSettings } from "@/components/agent/operating-settings";
import { WorkspaceConnectedAccountsSettings } from "@/components/chat/chat-connected-accounts-dialog";
import { CredentialRotationSettings } from "@/components/integrations/credential-rotation-settings";
import { Button } from "@/components/ui/button";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

export default async function WorkspaceSettingsPage({ searchParams }: { searchParams: Promise<{ returnTo?: string }> }) {
  const session = await getCurrentSession();
  if (!session) redirect("/sign-in");
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const { returnTo } = await searchParams;
  const backHref = typeof returnTo === "string" && (returnTo === "/workspace/c" || returnTo.startsWith("/workspace/c/"))
    ? returnTo
    : "/workspace/c";

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-5 py-8 md:px-8 md:py-12">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <p className="text-sm font-medium text-muted-foreground">Workspace settings</p>
          <h1 className="text-3xl font-semibold tracking-tight">Agent configuration</h1>
          <p className="text-sm text-muted-foreground">
            {workspace.name} · {workspace.role}
          </p>
        </div>
        <Button asChild variant="outline">
          <Link href={backHref}>Back to chat</Link>
        </Button>
      </header>

      <section aria-label="Agent model configuration">
        <AgentModelSettings />
      </section>
      <section aria-label="Agent operating policy">
        <AgentOperatingSettings />
      </section>
      <section aria-label="Connected accounts">
        <WorkspaceConnectedAccountsSettings />
      </section>
      {["owner", "admin"].includes(workspace.role) && (
        <section aria-label="Credential encryption rotation">
          <CredentialRotationSettings />
        </section>
      )}
    </main>
  );
}

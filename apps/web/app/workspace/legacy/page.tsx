import { redirect } from "next/navigation";
import { Workspace } from "../../workspace";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";

export const dynamic = "force-dynamic";

export default async function LegacyWorkspacePage() {
  const session = await getCurrentSession();
  if (!session) redirect("/sign-in");
  const workspace = await ensurePersonalWorkspace(session.user.id);
  return <Workspace key={workspace.id} user={{ name: session.user.name, email: session.user.email }} workspace={{ id: workspace.id, slug: workspace.slug, name: workspace.name, role: workspace.role, isPersonal: workspace.isPersonal }} />;
}

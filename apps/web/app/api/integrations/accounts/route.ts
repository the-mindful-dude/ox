import { asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { socialAccounts } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { getOAuthProvider, type SocialProvider } from "@/lib/integrations/provider-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  const accounts = await getDb().select({
    id: socialAccounts.id, platform: socialAccounts.platform, handle: socialAccounts.handle,
    displayName: socialAccounts.displayName, status: socialAccounts.status,
    capabilities: socialAccounts.capabilities, connectedAt: socialAccounts.connectedAt,
    lastSyncedAt: socialAccounts.lastSyncedAt,
  }).from(socialAccounts).where(eq(socialAccounts.workspaceId, workspace.id))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.handle));
  const providers = (["x", "linkedin"] as SocialProvider[]).map((id) => ({ id, configured: Boolean(getOAuthProvider(id)) }));
  return NextResponse.json({ accounts, providers, workspaceTimezone: workspace.timezone });
}

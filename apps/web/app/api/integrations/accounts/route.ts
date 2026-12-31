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
  const encryptionReady = (() => {
    try { const key = process.env.OAUTH_ENCRYPTION_KEY; return Boolean(key && Buffer.from(key, "base64").length === 32); }
    catch { return false; }
  })();
  const providers = (["x", "linkedin"] as SocialProvider[]).map((id) => ({
    id,
    configured: Boolean(getOAuthProvider(id)) && encryptionReady
      && (id !== "linkedin" || /^20\\d{4}$/.test(process.env.LINKEDIN_API_VERSION ?? "")),
  }));
  return NextResponse.json({
    accounts,
    providers,
    workspaceTimezone: workspace.timezone,
    canManageAccounts: ["owner", "admin"].includes(workspace.role),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

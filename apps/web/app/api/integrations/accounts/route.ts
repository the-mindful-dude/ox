import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { integrationCredentials, socialAccounts } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { getOAuthProvider, type SocialProvider } from "@/lib/integrations/provider-registry";
import { getCredentialLifecycleState } from "@/lib/integrations/credential-lifecycle";
import { getCurrentCredentialKeyVersion, hasCredentialKeyVersion } from "@/lib/integrations/credential-vault";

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
  const credentials = accounts.length
    ? await getDb().select({
        id: integrationCredentials.id,
        socialAccountId: integrationCredentials.socialAccountId,
        scopes: integrationCredentials.scopes,
        expiresAt: integrationCredentials.expiresAt,
        revokedAt: integrationCredentials.revokedAt,
        refreshAttemptedAt: integrationCredentials.refreshAttemptedAt,
        refreshErrorCode: integrationCredentials.refreshErrorCode,
        providerRevocationStatus: integrationCredentials.providerRevocationStatus,
        providerRevocationAttemptedAt: integrationCredentials.providerRevocationAttemptedAt,
        providerRevocationErrorCode: integrationCredentials.providerRevocationErrorCode,
        updatedAt: integrationCredentials.updatedAt,
      }).from(integrationCredentials)
        .where(and(
          eq(integrationCredentials.workspaceId, workspace.id),
          inArray(integrationCredentials.socialAccountId, accounts.map((account) => account.id)),
        ))
        .orderBy(desc(integrationCredentials.revokedAt), desc(integrationCredentials.updatedAt), desc(integrationCredentials.id))
    : [];
  const credentialByAccount = new Map<number, (typeof credentials)[number]>();
  for (const credential of credentials) {
    if (credential.socialAccountId !== null && !credentialByAccount.has(credential.socialAccountId)) {
      credentialByAccount.set(credential.socialAccountId, credential);
    }
  }
  const accountsWithCredentialState = accounts.map((account) => {
    const credential = credentialByAccount.get(account.id);
    const expiresAt = credential?.expiresAt ?? null;
    const credentialStatus = getCredentialLifecycleState(credential ?? null);
    return {
      ...account,
      credential: credential ? {
        status: credentialStatus,
        scopes: credential.scopes,
        expiresAt,
        updatedAt: credential.updatedAt,
        lastRefreshAttemptAt: credential.refreshAttemptedAt,
        refreshErrorCode: credential.refreshErrorCode,
        providerRevocationStatus: credential.providerRevocationStatus,
        providerRevocationAttemptedAt: credential.providerRevocationAttemptedAt,
        providerRevocationErrorCode: credential.providerRevocationErrorCode,
      } : { status: credentialStatus, scopes: [], expiresAt: null, updatedAt: null, lastRefreshAttemptAt: null, refreshErrorCode: null, providerRevocationStatus: "not_requested", providerRevocationAttemptedAt: null, providerRevocationErrorCode: null },
    };
  });
  const encryptionReady = hasCredentialKeyVersion(getCurrentCredentialKeyVersion());
  const providers = (["x", "linkedin"] as SocialProvider[]).map((id) => ({
    id,
    configured: Boolean(getOAuthProvider(id)) && encryptionReady
      && (id !== "linkedin" || /^20\\d{4}$/.test(process.env.LINKEDIN_API_VERSION ?? "")),
  }));
  return NextResponse.json({
    accounts: accountsWithCredentialState,
    providers,
    workspaceTimezone: workspace.timezone,
    canManageAccounts: ["owner", "admin"].includes(workspace.role),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

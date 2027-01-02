import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { CREDENTIAL_KEY_VERSION, decryptCredential, encryptCredential, hasCredentialKeyVersion } from "@/lib/integrations/credential-vault";
import { exchangeAuthorizationCode, fetchSocialProfile, hasPublishScope, normalizeScopes } from "@/lib/integrations/oauth-client";
import { getApplicationBaseUrl, getOAuthCallbackUrl, getOAuthProvider, isSocialProvider } from "@/lib/integrations/provider-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function redirect(request: Request, status: string) {
  const url = new URL("/", getApplicationBaseUrl());
  url.searchParams.set("integration", status);
  return NextResponse.redirect(url);
}
export async function GET(request: Request, context: { params: Promise<{ provider: string }> }) {
  const { provider } = await context.params;
  if (!isSocialProvider(provider)) return redirect(request, "unsupported");
  const url = new URL(request.url);
  if (url.searchParams.has("error")) return redirect(request, "cancelled");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state || state.length > 256) return redirect(request, "invalid_callback");
  const session = await getCurrentSession();
  if (!session) return redirect(request, "session_required");
  const stateHash = createHash("sha256").update(state).digest("hex");
  const row = await getDb().transaction(async (tx) => {
    const selected = await tx.execute(sql`
      SELECT id,workspace_id,redirect_uri,encrypted_code_verifier,key_version
      FROM integration_oauth_states
      WHERE state_hash=${stateHash} AND provider=${provider} AND user_id=${session.user.id}
        AND consumed_at IS NULL AND expires_at>now()
      FOR UPDATE
    `);
    const candidate = selected.rows[0] as {
      id: number; workspace_id: number; redirect_uri: string;
      encrypted_code_verifier: Buffer; key_version: string;
    } | undefined;
    if (
      !candidate
      || candidate.redirect_uri !== getOAuthCallbackUrl(provider)
      || !hasCredentialKeyVersion(candidate.key_version)
    ) return null;

    let verifier: string;
    try {
      verifier = decryptCredential<{ verifier: string }>(
        Buffer.from(candidate.encrypted_code_verifier),
        `oauth-state:${stateHash}`,
        undefined,
        candidate.key_version,
      ).verifier;
    } catch {
      return null;
    }
    const consumed = await tx.execute(sql`
      UPDATE integration_oauth_states SET consumed_at=now()
      WHERE id=${candidate.id} AND workspace_id=${candidate.workspace_id}
        AND consumed_at IS NULL AND expires_at>now()
      RETURNING id
    `);
    if (consumed.rows.length !== 1) return null;
    return { workspace_id: candidate.workspace_id, redirect_uri: candidate.redirect_uri, verifier };
  });
  if (!row) return redirect(request, "state_invalid");
  try {
    const config = getOAuthProvider(provider);
    if (!config) return redirect(request, "provider_not_configured");
    const verifier = row.verifier;
    const tokens = await exchangeAuthorizationCode({ config, code, redirectUri: row.redirect_uri, codeVerifier: verifier });
    const profile = await fetchSocialProfile(provider, tokens.access_token);
    const scopes = normalizeScopes(tokens.scope, config.scopes);
    const capabilities = {
      read: provider === "x" ? scopes.includes("users.read") : scopes.includes("openid"),
      publish: hasPublishScope(provider, scopes),
    };
    const metadata = { ...profile.metadata, imageUrl: profile.imageUrl };
    const expiresAt = tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null;
    const accountId = await getDb().transaction(async (tx) => {
      const membership = await tx.execute(sql`
        SELECT role FROM workspace_members
        WHERE workspace_id=${row.workspace_id} AND user_id=${session.user.id}
        FOR SHARE
      `);
      const role = (membership.rows[0] as { role: string } | undefined)?.role;
      if (role !== "owner" && role !== "admin") {
        throw new Error("oauth_workspace_permission_changed");
      }
      const account = await tx.execute(sql`
        INSERT INTO social_accounts (
          workspace_id,platform,provider_account_id,handle,display_name,status,capabilities,
          provider_metadata,connected_at,last_synced_at,updated_at
        ) VALUES (
          ${row.workspace_id},${provider},${profile.id},${profile.handle},${profile.displayName},
          'connected',${JSON.stringify(capabilities)}::jsonb,${JSON.stringify(metadata)}::jsonb,now(),now(),now()
        )
        ON CONFLICT (workspace_id,platform,provider_account_id) DO UPDATE SET
          handle=EXCLUDED.handle,display_name=EXCLUDED.display_name,status='connected',
          capabilities=EXCLUDED.capabilities,provider_metadata=EXCLUDED.provider_metadata,
          connected_at=now(),last_synced_at=now(),updated_at=now()
        RETURNING id
      `);
      const id = Number((account.rows[0] as { id: number }).id);
      const encrypted = encryptCredential({
        accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? null,
        tokenType: tokens.token_type ?? "Bearer", scopes,
      }, `social-credential:${row.workspace_id}:${provider}:${id}`);
      await tx.execute(sql`
        INSERT INTO integration_credentials (
          workspace_id,social_account_id,provider,encrypted_payload,key_version,scopes,expires_at,revoked_at,updated_at
        ) VALUES (
          ${row.workspace_id},${id},${provider},${encrypted},${CREDENTIAL_KEY_VERSION},
          ${JSON.stringify(scopes)}::jsonb,${expiresAt},NULL,now()
        )
        ON CONFLICT (workspace_id,social_account_id,provider)
        WHERE revoked_at IS NULL AND social_account_id IS NOT NULL
        DO UPDATE SET encrypted_payload=EXCLUDED.encrypted_payload,key_version=EXCLUDED.key_version,
          scopes=EXCLUDED.scopes,expires_at=EXCLUDED.expires_at,revoked_at=NULL,
          refresh_lease_token=NULL,refresh_lease_expires_at=NULL,refresh_attempted_at=NULL,
          refresh_error_code=NULL,updated_at=now()
      `);
      await tx.execute(sql`
        INSERT INTO activity_events(workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES(${row.workspace_id},${session.user.id},'social_account.connected','social_account',${String(id)},
          'Social account connected',${JSON.stringify({ provider, capabilities, scopes })}::jsonb)
      `);
      return id;
    });
    return redirect(request, capabilities.publish ? "connected" : "connected_read_only");
  } catch {
    return redirect(request, "connection_failed");
  }
}

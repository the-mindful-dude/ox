import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { CREDENTIAL_KEY_VERSION, decryptCredential, encryptCredential } from "./credential-vault";
import { getOAuthProvider, type SocialProvider } from "./provider-registry";
import { refreshProviderToken } from "./oauth-client";

type StoredTokens = { accessToken: string; refreshToken: string | null; tokenType: string; scopes: string[] };
function context(workspaceId: number, provider: string, accountId: string) {
  return `social-credential:${workspaceId}:${provider}:${accountId}`;
}
export async function getValidSocialAccessToken(input: {
  workspaceId: number; accountId: number; provider: SocialProvider;
}): Promise<string> {
  return getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${input.accountId}::bigint)`);
    const result = await tx.execute(sql`
      SELECT id,encrypted_payload,key_version,expires_at
      FROM integration_credentials
      WHERE workspace_id=${input.workspaceId} AND social_account_id=${input.accountId}
        AND provider=${input.provider} AND revoked_at IS NULL
      ORDER BY updated_at DESC,id DESC LIMIT 1 FOR UPDATE
    `);
    const row = result.rows[0] as { id: number; encrypted_payload: Buffer; key_version: string; expires_at: Date | string | null } | undefined;
    if (!row) throw new Error("social_credential_missing");
    if (row.key_version !== CREDENTIAL_KEY_VERSION) throw new Error("social_credential_key_version_unsupported");
    const key = context(input.workspaceId, input.provider, String(input.accountId));
    let tokens: StoredTokens;
    try {
      tokens = decryptCredential<StoredTokens>(Buffer.from(row.encrypted_payload), key);
    } catch {
      throw new Error("social_credential_decryption_failed");
    }
    const expiry = row.expires_at ? new Date(row.expires_at).getTime() : null;
    if (expiry === null || expiry > Date.now() + 120_000) return tokens.accessToken;
    if (!tokens.refreshToken) {
      throw new Error("social_credential_expired");
    }
    const config = getOAuthProvider(input.provider);
    if (!config) throw new Error("social_provider_not_configured");
    const refreshed = await refreshProviderToken({ config, refreshToken: tokens.refreshToken });
    const next: StoredTokens = {
      accessToken: refreshed.access_token, refreshToken: refreshed.refresh_token ?? tokens.refreshToken,
      tokenType: refreshed.token_type ?? tokens.tokenType,
      scopes: refreshed.scope ? refreshed.scope.split(/[\s,]+/).filter(Boolean) : tokens.scopes,
    };
    const encrypted = encryptCredential(next, key);
    const nextExpiry = refreshed.expires_in ? new Date(Date.now() + refreshed.expires_in * 1000) : null;
    await tx.execute(sql`
      UPDATE integration_credentials SET encrypted_payload=${encrypted},key_version=${CREDENTIAL_KEY_VERSION},
        scopes=${JSON.stringify(next.scopes)}::jsonb,expires_at=${nextExpiry},updated_at=now()
      WHERE id=${row.id} AND workspace_id=${input.workspaceId}
    `);
    const capabilities = {
      read: input.provider === "x" ? next.scopes.includes("users.read") : next.scopes.includes("openid"),
      publish: input.provider === "x" ? next.scopes.includes("tweet.write") : next.scopes.includes("w_member_social"),
    };
    await tx.execute(sql`
      UPDATE social_accounts SET status='connected',capabilities=${JSON.stringify(capabilities)}::jsonb,updated_at=now()
      WHERE id=${input.accountId} AND workspace_id=${input.workspaceId}
    `);
    return next.accessToken;
  });
}

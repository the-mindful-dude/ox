import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import { decryptCredential, hasCredentialKeyVersion } from "./credential-vault";
import { refreshSocialAccountCredential } from "./credential-refresh";
import type { SocialProvider } from "./provider-registry";

type Database = NodePgDatabase<typeof schema>;
type StoredTokens = { accessToken: string; refreshToken: string | null; tokenType: string; scopes: string[] };

async function readStoredTokens(input: {
  workspaceId: number;
  accountId: number;
  provider: SocialProvider;
}, db: Database): Promise<{ tokens: StoredTokens; expiresAt: Date | null }> {
  const result = await db.execute(sql`
    SELECT encrypted_payload,key_version,expires_at
    FROM integration_credentials
    WHERE workspace_id=${input.workspaceId} AND social_account_id=${input.accountId}
      AND provider=${input.provider} AND revoked_at IS NULL
    ORDER BY updated_at DESC,id DESC
    LIMIT 1
  `);
  const row = result.rows[0] as {
    encrypted_payload: Buffer;
    key_version: string;
    expires_at: Date | string | null;
  } | undefined;
  if (!row) throw new Error("social_credential_missing");
  if (!hasCredentialKeyVersion(row.key_version)) throw new Error("social_credential_key_version_unsupported");
  const key = `social-credential:${input.workspaceId}:${input.provider}:${input.accountId}`;
  let tokens: StoredTokens;
  try {
    tokens = decryptCredential<StoredTokens>(Buffer.from(row.encrypted_payload), key, undefined, row.key_version);
  } catch {
    throw new Error("social_credential_decryption_failed");
  }
  return {
    tokens,
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
  };
}

export async function getValidSocialAccessToken(input: {
  workspaceId: number;
  accountId: number;
  provider: SocialProvider;
  db?: Database;
}): Promise<string> {
  const db = input.db ?? getDb();
  const current = await readStoredTokens(input, db);
  if (!current.expiresAt || current.expiresAt.getTime() > Date.now() + 120_000) {
    return current.tokens.accessToken;
  }

  const refreshed = await refreshSocialAccountCredential({
    workspaceId: input.workspaceId,
    accountId: input.accountId,
    actorUserId: null,
    db,
  });
  if (refreshed.status === "reauthorization_required") {
    throw new Error("social_credential_reauthorization_required");
  }
  if (refreshed.status === "failed") throw new Error(refreshed.errorCode);
  if (refreshed.status === "not_found") throw new Error("social_credential_missing");
  if (refreshed.status === "revoked") throw new Error("social_credential_revoked");
  if (refreshed.status === "unsupported") throw new Error("social_provider_unsupported");

  const latest = await readStoredTokens(input, db);
  if (latest.expiresAt && latest.expiresAt.getTime() <= Date.now() + 30_000) {
    if (refreshed.status === "busy") throw new Error("social_credential_refresh_in_progress");
    throw new Error("social_credential_reauthorization_required");
  }
  return latest.tokens.accessToken;
}

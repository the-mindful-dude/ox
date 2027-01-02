import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import { CREDENTIAL_KEY_VERSION, decryptCredential, encryptCredential, hasCredentialKeyVersion } from "./credential-vault";
import { hasPublishScope, normalizeScopes, refreshProviderToken } from "./oauth-client";
import { getOAuthProvider, isSocialProvider, type SocialProvider } from "./provider-registry";

type Database = NodePgDatabase<typeof schema>;

type StoredSocialCredential = {
  accessToken: string;
  refreshToken: string | null;
  tokenType?: string;
  scopes?: string[];
};

type RefreshClaim = {
  id: number;
  provider: SocialProvider;
  encryptedPayload: Buffer;
  keyVersion: string;
  scopes: string[];
  leaseToken: string;
};

export type CredentialRefreshResult =
  | { status: "refreshed"; accountId: number; scopes: string[]; expiresAt: Date | null }
  | { status: "not_found" | "busy" | "revoked" | "unsupported" | "lease_lost" }
  | { status: "reauthorization_required"; errorCode: string }
  | { status: "failed"; errorCode: string; retryable: boolean };

function safeRefreshError(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  if ([
    "oauth_rate_limited",
    "oauth_provider_unavailable",
    "oauth_provider_rejected",
    "oauth_token_response_invalid",
    "oauth_expiry_invalid",
    "oauth_encryption_key_missing",
    "oauth_encryption_key_invalid",
    "oauth_refresh_token_missing",
    "credential_key_version_unsupported",
  ].includes(code)) return code;
  if (error instanceof Error && error.name === "TimeoutError") return "oauth_provider_timeout";
  return "oauth_refresh_failed";
}

async function releaseFailedClaim(input: {
  db: Database;
  workspaceId: number;
  accountId: number;
  actorUserId: string | null;
  claim: RefreshClaim;
  errorCode: string;
  requiresReauthorization: boolean;
}): Promise<boolean> {
  return input.db.transaction(async (tx) => {
    const account = await tx.execute(sql`
      SELECT id FROM social_accounts
      WHERE id=${input.accountId} AND workspace_id=${input.workspaceId}
      FOR UPDATE
    `);
    if (!account.rows.length) return false;
    const released = await tx.execute(sql`
      UPDATE integration_credentials
      SET refresh_lease_token=NULL,refresh_lease_expires_at=NULL,
          refresh_attempted_at=now(),refresh_error_code=${input.errorCode},updated_at=now()
      WHERE id=${input.claim.id} AND workspace_id=${input.workspaceId}
        AND social_account_id=${input.accountId} AND refresh_lease_token=${input.claim.leaseToken}::uuid
      RETURNING id
    `);
    if (!released.rows.length) return false;
    if (input.requiresReauthorization) {
      await tx.execute(sql`
        UPDATE social_accounts SET status='reauthorization_required',
          capabilities='{"read":false,"publish":false}'::jsonb,updated_at=now()
        WHERE id=${input.accountId} AND workspace_id=${input.workspaceId}
      `);
    }
    await tx.execute(sql`
      INSERT INTO activity_events(workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
      VALUES(${input.workspaceId},${input.actorUserId},'social_account.credential_refresh_failed',
        'social_account',${String(input.accountId)},'Social account credential refresh failed',
        ${JSON.stringify({ provider: input.claim.provider, errorCode: input.errorCode, requiresReauthorization: input.requiresReauthorization, initiatedBy: input.actorUserId ? "workspace_member" : "publishing_worker" })}::jsonb)
    `);
    return true;
  });
}

export async function refreshSocialAccountCredential(input: {
  workspaceId: number;
  accountId: number;
  actorUserId: string | null;
  db?: Database;
}): Promise<CredentialRefreshResult> {
  const db = input.db ?? getDb();
  const leaseToken = randomUUID();
  const claimResult = await db.transaction(async (tx) => {
    const selected = await tx.execute(sql`
      SELECT c.id,c.provider,c.encrypted_payload,c.key_version,c.scopes,c.revoked_at,
        a.status AS account_status,(c.refresh_lease_expires_at > now()) AS refresh_lease_active
      FROM integration_credentials c
      INNER JOIN social_accounts a
        ON a.id=c.social_account_id AND a.workspace_id=c.workspace_id
      WHERE c.workspace_id=${input.workspaceId} AND c.social_account_id=${input.accountId}
        AND c.revoked_at IS NULL
      ORDER BY c.updated_at DESC,c.id DESC
      LIMIT 1
      FOR UPDATE OF c
    `);
    const row = selected.rows[0] as {
      id: number;
      provider: string;
      encrypted_payload: Buffer;
      key_version: string;
      scopes: string[];
      revoked_at: Date | null;
      account_status: string;
      refresh_lease_active: boolean;
    } | undefined;
    if (!row) return { status: "not_found" as const };
    if (row.revoked_at) return { status: "revoked" as const };
    if (row.account_status === "reauthorization_required") {
      return { status: "reauthorization_required" as const, errorCode: "oauth_reauthorization_required" };
    }
    if (row.refresh_lease_active) return { status: "busy" as const };
    if (!isSocialProvider(row.provider)) return { status: "unsupported" as const };
    const updated = await tx.execute(sql`
      UPDATE integration_credentials
      SET refresh_lease_token=${leaseToken}::uuid,
          refresh_lease_expires_at=now()+interval '45 seconds',
          refresh_attempted_at=now(),refresh_error_code=NULL,updated_at=now()
      WHERE id=${row.id} AND workspace_id=${input.workspaceId}
      RETURNING id
    `);
    if (!updated.rows.length) return { status: "busy" as const };
    return {
      status: "claimed" as const,
      claim: {
        id: Number(row.id),
        provider: row.provider,
        encryptedPayload: Buffer.from(row.encrypted_payload),
        keyVersion: row.key_version,
        scopes: row.scopes ?? [],
        leaseToken,
      } satisfies RefreshClaim,
    };
  });

  if (claimResult.status !== "claimed") return claimResult;
  const claim = claimResult.claim;
  let stored: StoredSocialCredential;
  try {
    if (!hasCredentialKeyVersion(claim.keyVersion)) throw new Error("credential_key_version_unsupported");
    stored = decryptCredential<StoredSocialCredential>(
      claim.encryptedPayload,
      `social-credential:${input.workspaceId}:${claim.provider}:${input.accountId}`,
      undefined,
      claim.keyVersion,
    );
    if (!stored.refreshToken) throw new Error("oauth_refresh_token_missing");
  } catch (error) {
    const errorCode = safeRefreshError(error);
    const requiresReauthorization = errorCode === "oauth_refresh_token_missing";
    const released = await releaseFailedClaim({
      db, workspaceId: input.workspaceId, accountId: input.accountId, actorUserId: input.actorUserId,
      claim, errorCode, requiresReauthorization,
    });
    if (!released) return { status: "lease_lost" };
    return requiresReauthorization
      ? { status: "reauthorization_required", errorCode }
      : { status: "failed", errorCode, retryable: false };
  }

  const config = getOAuthProvider(claim.provider);
  if (!config) {
    const released = await releaseFailedClaim({
      db, workspaceId: input.workspaceId, accountId: input.accountId, actorUserId: input.actorUserId,
      claim, errorCode: "oauth_provider_not_configured", requiresReauthorization: false,
    });
    if (!released) return { status: "lease_lost" };
    return { status: "failed", errorCode: "oauth_provider_not_configured", retryable: false };
  }

  let tokens;
  try {
    tokens = await refreshProviderToken({ config, refreshToken: stored.refreshToken });
  } catch (error) {
    const errorCode = safeRefreshError(error);
    // Only definitive credential/provider rejection or an unusable token response
    // requires reconnect. Provider outages and rate limits must not revoke a still
    // usable account; ambiguous timeouts remain non-retryable without rotation recovery.
    const requiresReauthorization = [
      "oauth_provider_rejected",
      "oauth_token_response_invalid",
      "oauth_expiry_invalid",
      "oauth_refresh_token_missing",
      "credential_key_version_unsupported",
    ].includes(errorCode);
    const released = await releaseFailedClaim({
      db, workspaceId: input.workspaceId, accountId: input.accountId, actorUserId: input.actorUserId,
      claim, errorCode, requiresReauthorization,
    });
    if (!released) return { status: "lease_lost" };
    return requiresReauthorization
      ? { status: "reauthorization_required", errorCode }
      : { status: "failed", errorCode, retryable: errorCode === "oauth_rate_limited" };
  }

  const scopes = normalizeScopes(tokens.scope, stored.scopes?.length ? stored.scopes : claim.scopes);
  const refreshToken = tokens.refresh_token ?? stored.refreshToken;
  let encryptedPayload: Buffer;
  try {
    encryptedPayload = encryptCredential({
      accessToken: tokens.access_token,
      refreshToken,
      tokenType: tokens.token_type ?? stored.tokenType ?? "Bearer",
      scopes,
    }, `social-credential:${input.workspaceId}:${claim.provider}:${input.accountId}`);
  } catch (error) {
    const errorCode = safeRefreshError(error);
    const released = await releaseFailedClaim({
      db, workspaceId: input.workspaceId, accountId: input.accountId, actorUserId: input.actorUserId,
      claim, errorCode, requiresReauthorization: true,
    });
    if (!released) return { status: "lease_lost" };
    return { status: "reauthorization_required", errorCode };
  }

  const expiresAt = tokens.expires_in ? new Date(Date.now() + tokens.expires_in * 1000) : null;
  const capabilities = {
    read: claim.provider === "x" ? scopes.includes("users.read") : scopes.includes("openid"),
    publish: hasPublishScope(claim.provider, scopes),
  };

  try {
    const committed = await db.transaction(async (tx) => {
      const account = await tx.execute(sql`
        SELECT id FROM social_accounts
        WHERE id=${input.accountId} AND workspace_id=${input.workspaceId}
        FOR UPDATE
      `);
      if (!account.rows.length) return false;
      const updated = await tx.execute(sql`
        UPDATE integration_credentials
        SET encrypted_payload=${encryptedPayload},key_version=${CREDENTIAL_KEY_VERSION},
          scopes=${JSON.stringify(scopes)}::jsonb,expires_at=${expiresAt},
          refresh_lease_token=NULL,refresh_lease_expires_at=NULL,
          refresh_attempted_at=now(),refresh_error_code=NULL,updated_at=now()
        WHERE id=${claim.id} AND workspace_id=${input.workspaceId}
          AND social_account_id=${input.accountId} AND revoked_at IS NULL
          AND refresh_lease_token=${claim.leaseToken}::uuid
          AND refresh_lease_expires_at>now()
        RETURNING id
      `);
      if (!updated.rows.length) return false;
      await tx.execute(sql`
        UPDATE social_accounts SET status='connected',capabilities=${JSON.stringify(capabilities)}::jsonb,
          last_synced_at=now(),updated_at=now()
        WHERE id=${input.accountId} AND workspace_id=${input.workspaceId}
      `);
      await tx.execute(sql`
        INSERT INTO activity_events(workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES(${input.workspaceId},${input.actorUserId},'social_account.credential_refreshed',
          'social_account',${String(input.accountId)},'Social account credential refreshed',
          ${JSON.stringify({ provider: claim.provider, scopes, expiresAt: expiresAt?.toISOString() ?? null, initiatedBy: input.actorUserId ? "workspace_member" : "publishing_worker" })}::jsonb)
      `);
      return true;
    });
    if (!committed) return { status: "lease_lost" };
    return { status: "refreshed", accountId: input.accountId, scopes, expiresAt };
  } catch {
    const errorCode = "oauth_refresh_persist_failed";
    const released = await releaseFailedClaim({
      db, workspaceId: input.workspaceId, accountId: input.accountId, actorUserId: input.actorUserId,
      claim, errorCode, requiresReauthorization: true,
    });
    if (!released) return { status: "lease_lost" };
    return { status: "reauthorization_required", errorCode };
  }
}

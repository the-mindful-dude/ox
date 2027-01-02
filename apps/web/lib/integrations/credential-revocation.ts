import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import {
  decryptCredential,
  getCurrentCredentialKeyVersion,
  encryptCredential,
  hasCredentialKeyVersion,
} from "./credential-vault";
import { getOAuthProvider, type SocialProvider } from "./provider-registry";
import { revokeProviderToken } from "./oauth-client";

type Database = NodePgDatabase<typeof schema>;
type StoredCredential = {
  accessToken: string;
  refreshToken: string | null;
  tokenType?: string;
  scopes?: string[];
};

type RevocationClaim = {
  id: number;
  provider: SocialProvider;
  encryptedPayload: Buffer;
  keyVersion: string;
  leaseToken: string;
};

export type CredentialRevocationResult =
  | { status: "revoked" | "already_revoked" | "unsupported" | "not_found" | "busy" }
  | { status: "failed"; errorCode: string; retryable: boolean };

function safeRevocationError(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  if ([
    "oauth_rate_limited",
    "oauth_provider_unavailable",
    "oauth_provider_rejected",
    "oauth_encryption_key_missing",
    "oauth_encryption_key_invalid",
    "oauth_encryption_keyring_invalid",
    "credential_key_version_unsupported",
    "oauth_revocation_token_invalid",
    "oauth_revocation_token_missing",
    "oauth_provider_not_configured",
    "oauth_revocation_unsupported",
    "social_credential_decryption_failed",
  ].includes(code)) return code;
  if (error instanceof Error && error.name === "TimeoutError") return "oauth_provider_timeout";
  return "oauth_revocation_failed";
}

async function recordRevocationOutcome(input: {
  db: Database;
  workspaceId: number;
  accountId: number;
  actorUserId: string;
  claim: RevocationClaim;
  status: "succeeded" | "failed";
  errorCode?: string;
  retryable?: boolean;
  encryptedTombstone?: Buffer;
  tokenVersion?: string;
  revokedTokenTypes?: string[];
}): Promise<boolean> {
  return input.db.transaction(async (tx) => {
    const updated = await tx.execute(sql`
      UPDATE integration_credentials
      SET provider_revocation_status=${input.status},
        provider_revocation_attempted_at=now(),
        provider_revocation_error_code=${input.errorCode ?? null},
        provider_revocation_lease_token=NULL,
        provider_revocation_lease_expires_at=NULL,
        encrypted_payload=COALESCE(${input.encryptedTombstone ?? null},encrypted_payload),
        key_version=COALESCE(${input.tokenVersion ?? null},key_version),
        scopes=CASE WHEN ${input.status}='succeeded' THEN '[]'::jsonb ELSE scopes END,
        expires_at=CASE WHEN ${input.status}='succeeded' THEN NULL ELSE expires_at END,
        updated_at=now()
      WHERE id=${input.claim.id} AND workspace_id=${input.workspaceId}
        AND social_account_id=${input.accountId} AND revoked_at IS NOT NULL
        AND provider_revocation_lease_token=${input.claim.leaseToken}::uuid
      RETURNING id
    `);
    if (updated.rows.length !== 1) return false;

    const eventType = input.status === "succeeded"
      ? "social_account.provider_revocation_succeeded"
      : "social_account.provider_revocation_failed";
    await tx.execute(sql`
      INSERT INTO activity_events (
        workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata
      ) VALUES (
        ${input.workspaceId},${input.actorUserId},${eventType},
        'social_account',${String(input.accountId)},
        ${input.status === "succeeded" ? "Provider authorization revoked" : "Provider authorization revocation failed"},
        ${JSON.stringify({
          provider: input.claim.provider,
          errorCode: input.errorCode ?? null,
          retryable: input.retryable ?? false,
          revokedTokenTypes: input.revokedTokenTypes ?? [],
        })}::jsonb
      )
    `);
    return true;
  });
}

export async function revokeDisconnectedCredential(input: {
  workspaceId: number;
  accountId: number;
  actorUserId: string;
  db?: Database;
}): Promise<CredentialRevocationResult> {
  const db = input.db ?? getDb();
  const leaseToken = randomUUID();
  const claimResult = await db.transaction(async (tx) => {
    const selected = await tx.execute(sql`
      SELECT id,provider,encrypted_payload,key_version,provider_revocation_status,
        (provider_revocation_lease_expires_at > now()) AS lease_active
      FROM integration_credentials
      WHERE workspace_id=${input.workspaceId}
        AND social_account_id=${input.accountId}
        AND revoked_at IS NOT NULL
      ORDER BY updated_at DESC,id DESC
      LIMIT 1
      FOR UPDATE
    `);
    const row = selected.rows[0] as {
      id: number;
      provider: string;
      encrypted_payload: Buffer;
      key_version: string;
      provider_revocation_status: string;
      lease_active: boolean;
    } | undefined;
    if (!row) return { status: "not_found" as const };
    if (row.provider_revocation_status === "succeeded") return { status: "already_revoked" as const };
    if (row.provider_revocation_status === "unsupported") return { status: "unsupported" as const };
    if (row.lease_active) return { status: "busy" as const };

    if (row.provider === "linkedin") {
      let tombstone: Buffer | null = null;
      try {
        tombstone = encryptCredential(
          { revoked: true },
          `social-credential:${input.workspaceId}:linkedin:${input.accountId}`,
        );
      } catch {
        // Local disconnect remains effective even if encryption configuration is unavailable.
      }
      const updated = tombstone
        ? await tx.execute(sql`
            UPDATE integration_credentials
            SET provider_revocation_status='unsupported',provider_revocation_attempted_at=now(),
              provider_revocation_error_code=NULL,encrypted_payload=${tombstone},
              key_version=${getCurrentCredentialKeyVersion()},scopes='[]'::jsonb,expires_at=NULL,
              provider_revocation_lease_token=NULL,provider_revocation_lease_expires_at=NULL,updated_at=now()
            WHERE id=${row.id} AND workspace_id=${input.workspaceId}
              AND provider_revocation_status<>'succeeded'
            RETURNING id
          `)
        : await tx.execute(sql`
            UPDATE integration_credentials
            SET provider_revocation_status='unsupported',provider_revocation_attempted_at=now(),
              provider_revocation_error_code=NULL,provider_revocation_lease_token=NULL,
              provider_revocation_lease_expires_at=NULL,updated_at=now()
            WHERE id=${row.id} AND workspace_id=${input.workspaceId}
              AND provider_revocation_status<>'succeeded'
            RETURNING id
          `);
      if (updated.rows.length !== 1) return { status: "busy" as const };
      await tx.execute(sql`
        INSERT INTO activity_events(workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES(${input.workspaceId},${input.actorUserId},'social_account.provider_revocation_unsupported',
          'social_account',${String(input.accountId)},'Provider token revocation is not supported by the configured adapter',
          ${JSON.stringify({ provider: "linkedin", manualRevocationRequired: true })}::jsonb)
      `);
      return { status: "unsupported" as const };
    }

    if (row.provider !== "x") return { status: "unsupported" as const };
    const claimed = await tx.execute(sql`
      UPDATE integration_credentials
      SET provider_revocation_status='pending',
        provider_revocation_lease_token=${leaseToken}::uuid,
        provider_revocation_lease_expires_at=now()+interval '45 seconds',
        provider_revocation_attempted_at=now(),
        provider_revocation_error_code=NULL,updated_at=now()
      WHERE id=${row.id} AND workspace_id=${input.workspaceId}
        AND revoked_at IS NOT NULL
        AND provider_revocation_status IN ('not_requested','pending','failed')
        AND (provider_revocation_lease_expires_at IS NULL OR provider_revocation_lease_expires_at<=now())
      RETURNING id
    `);
    if (claimed.rows.length !== 1) return { status: "busy" as const };
    return {
      status: "claimed" as const,
      claim: {
        id: Number(row.id),
        provider: "x" as const,
        encryptedPayload: Buffer.from(row.encrypted_payload),
        keyVersion: row.key_version,
        leaseToken,
      } satisfies RevocationClaim,
    };
  });

  if (claimResult.status !== "claimed") return claimResult;
  const claim = claimResult.claim;
  const context = `social-credential:${input.workspaceId}:x:${input.accountId}`;

  try {
    if (!hasCredentialKeyVersion(claim.keyVersion)) {
      throw new Error("credential_key_version_unsupported");
    }
    const stored = decryptCredential<StoredCredential>(
      claim.encryptedPayload,
      context,
      undefined,
      claim.keyVersion,
    );
    const tokenEntries = [
      ...(stored.refreshToken ? [{ type: "refresh_token", token: stored.refreshToken }] : []),
      ...(stored.accessToken ? [{ type: "access_token", token: stored.accessToken }] : []),
    ].filter((entry, index, entries) => entries.findIndex((candidate) => candidate.token === entry.token) === index);
    if (!tokenEntries.length) throw new Error("oauth_revocation_token_missing");
    const tombstone = encryptCredential({ revoked: true }, context);
    const config = getOAuthProvider("x");
    if (!config) throw new Error("oauth_provider_not_configured");
    for (const entry of tokenEntries) {
      const providerResult = await revokeProviderToken({ config, token: entry.token });
      if (providerResult === "unsupported") throw new Error("oauth_revocation_unsupported");
    }
    const completed = await recordRevocationOutcome({
      db,
      workspaceId: input.workspaceId,
      accountId: input.accountId,
      actorUserId: input.actorUserId,
      claim,
      status: "succeeded",
      encryptedTombstone: tombstone,
      tokenVersion: getCurrentCredentialKeyVersion(),
      revokedTokenTypes: tokenEntries.map((entry) => entry.type),
    });
    return completed ? { status: "revoked" } : { status: "busy" };
  } catch (error) {
    const errorCode = safeRevocationError(error);
    const retryable = ["oauth_rate_limited", "oauth_provider_unavailable", "oauth_provider_timeout"].includes(errorCode);
    const recorded = await recordRevocationOutcome({
      db,
      workspaceId: input.workspaceId,
      accountId: input.accountId,
      actorUserId: input.actorUserId,
      claim,
      status: "failed",
      errorCode,
      retryable,
    });
    return recorded
      ? { status: "failed", errorCode, retryable }
      : { status: "busy" };
  }
}

import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import * as schema from "@/lib/db/schema";
import { getDb } from "@/lib/db";
import {
  decryptCredential,
  encryptCredential,
  getCurrentCredentialKeyVersion,
  hasCredentialKeyVersion,
} from "./credential-vault";

type Database = NodePgDatabase<typeof schema>;

type CredentialRow = {
  id: number;
  social_account_id: number;
  provider: string;
  encrypted_payload: Buffer;
  key_version: string;
};

type OAuthStateRow = {
  id: number;
  state_hash: string;
  encrypted_code_verifier: Buffer;
  key_version: string;
};

export type CredentialRotationResult = {
  keyVersion: string;
  rotatedCredentials: number;
  rotatedOAuthStates: number;
  hasMore: boolean;
};

export async function rotateWorkspaceCredentials(input: {
  workspaceId: number;
  actorUserId: string;
  batchSize?: number;
  db?: Database;
}): Promise<CredentialRotationResult> {
  const db = input.db ?? getDb();
  const keyVersion = getCurrentCredentialKeyVersion();
  if (!hasCredentialKeyVersion(keyVersion)) {
    throw new Error("oauth_encryption_key_missing");
  }
  const batchSize = Number.isFinite(input.batchSize)
    ? Math.min(100, Math.max(1, Math.floor(input.batchSize!)))
    : 50;

  return db.transaction(async (tx) => {
    const credentialRows = await tx.execute(sql`
      SELECT id,social_account_id,provider,encrypted_payload,key_version
      FROM integration_credentials
      WHERE workspace_id=${input.workspaceId}
        AND social_account_id IS NOT NULL
        AND provider IN ('x','linkedin')
        AND revoked_at IS NULL
        AND refresh_lease_token IS NULL
        AND key_version<>${keyVersion}
      ORDER BY id
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    `);

    for (const raw of credentialRows.rows) {
      const row = raw as CredentialRow;
      if (!hasCredentialKeyVersion(row.key_version)) {
        throw new Error("credential_key_version_unsupported");
      }
      const context = `social-credential:${input.workspaceId}:${row.provider}:${row.social_account_id}`;
      const payload = decryptCredential<unknown>(
        Buffer.from(row.encrypted_payload),
        context,
        undefined,
        row.key_version,
      );
      const encryptedPayload = encryptCredential(payload, context);
      const updated = await tx.execute(sql`
        UPDATE integration_credentials
        SET encrypted_payload=${encryptedPayload},key_version=${keyVersion},updated_at=now()
        WHERE id=${row.id} AND workspace_id=${input.workspaceId}
          AND key_version=${row.key_version} AND revoked_at IS NULL
          AND refresh_lease_token IS NULL
        RETURNING id
      `);
      if (updated.rows.length !== 1) {
        throw new Error("credential_rotation_write_conflict");
      }
    }

    const oauthStateRows = await tx.execute(sql`
      SELECT id,state_hash,encrypted_code_verifier,key_version
      FROM integration_oauth_states
      WHERE workspace_id=${input.workspaceId}
        AND consumed_at IS NULL
        AND expires_at>now()
        AND key_version<>${keyVersion}
      ORDER BY id
      LIMIT ${batchSize}
      FOR UPDATE SKIP LOCKED
    `);

    for (const raw of oauthStateRows.rows) {
      const row = raw as OAuthStateRow;
      if (!hasCredentialKeyVersion(row.key_version)) {
        throw new Error("credential_key_version_unsupported");
      }
      const context = `oauth-state:${row.state_hash}`;
      const verifier = decryptCredential<unknown>(
        Buffer.from(row.encrypted_code_verifier),
        context,
        undefined,
        row.key_version,
      );
      const encryptedVerifier = encryptCredential(verifier, context);
      const updated = await tx.execute(sql`
        UPDATE integration_oauth_states
        SET encrypted_code_verifier=${encryptedVerifier},key_version=${keyVersion}
        WHERE id=${row.id} AND workspace_id=${input.workspaceId}
          AND key_version=${row.key_version} AND consumed_at IS NULL AND expires_at>now()
        RETURNING id
      `);
      if (updated.rows.length !== 1) {
        throw new Error("oauth_state_rotation_write_conflict");
      }
    }

    const pending = await tx.execute(sql`
      SELECT (
        EXISTS (
          SELECT 1 FROM integration_credentials
          WHERE workspace_id=${input.workspaceId}
            AND social_account_id IS NOT NULL
            AND provider IN ('x','linkedin')
            AND revoked_at IS NULL
            AND key_version<>${keyVersion}
        )
        OR EXISTS (
          SELECT 1 FROM integration_oauth_states
          WHERE workspace_id=${input.workspaceId}
            AND consumed_at IS NULL
            AND expires_at>now()
            AND key_version<>${keyVersion}
        )
      ) AS has_more
    `);
    const hasMore = Boolean((pending.rows[0] as { has_more: boolean }).has_more);
    const rotatedCredentials = credentialRows.rows.length;
    const rotatedOAuthStates = oauthStateRows.rows.length;

    if (rotatedCredentials > 0 || rotatedOAuthStates > 0) {
      await tx.execute(sql`
        INSERT INTO activity_events (
          workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata
        ) VALUES (
          ${input.workspaceId},${input.actorUserId},'integration.credentials_rotated',
          'workspace',${String(input.workspaceId)},'Provider credentials encrypted with the active key version',
          ${JSON.stringify({ keyVersion, rotatedCredentials, rotatedOAuthStates, hasMore })}::jsonb
        )
      `);
    }

    return { keyVersion, rotatedCredentials, rotatedOAuthStates, hasMore };
  });
}

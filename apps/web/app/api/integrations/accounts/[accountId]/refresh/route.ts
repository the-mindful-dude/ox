import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { CREDENTIAL_KEY_VERSION, decryptCredential, encryptCredential } from "@/lib/integrations/credential-vault";
import { hasPublishScope, normalizeScopes, refreshProviderToken } from "@/lib/integrations/oauth-client";
import { getOAuthProvider, isSocialProvider, type SocialProvider } from "@/lib/integrations/provider-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
  workspaceId: number;
  accountId: number;
  actorUserId: string;
  claim: RefreshClaim;
  errorCode: string;
  requiresReauthorization: boolean;
}) {
  await getDb().transaction(async (tx) => {
    const released = await tx.execute(sql`
      UPDATE integration_credentials
      SET refresh_lease_token=NULL,refresh_lease_expires_at=NULL,
          refresh_attempted_at=now(),refresh_error_code=${input.errorCode},updated_at=now()
      WHERE id=${input.claim.id} AND workspace_id=${input.workspaceId}
        AND social_account_id=${input.accountId} AND refresh_lease_token=${input.claim.leaseToken}
      RETURNING id
    `);
    if (!released.rows.length) return;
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
        ${JSON.stringify({ provider: input.claim.provider, errorCode: input.errorCode, requiresReauthorization: input.requiresReauthorization })}::jsonb)
    `);
  });
}

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { accountId: rawAccountId } = await context.params;
  const accountId = Number(rawAccountId);
  if (!Number.isSafeInteger(accountId) || accountId <= 0) {
    return NextResponse.json({ error: "Invalid account ID." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) {
    return NextResponse.json({ error: "Only workspace owners and admins can refresh credentials." }, { status: 403 });
  }

  const leaseToken = randomUUID();
  const claimResult = await getDb().transaction(async (tx) => {
    const selected = await tx.execute(sql`
      SELECT c.id,c.provider,c.encrypted_payload,c.key_version,c.scopes,
        c.refresh_lease_expires_at,c.revoked_at
      FROM integration_credentials c
      INNER JOIN social_accounts a
        ON a.id=c.social_account_id AND a.workspace_id=c.workspace_id
      WHERE c.workspace_id=${workspace.id} AND c.social_account_id=${accountId}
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
      refresh_lease_expires_at: Date | null;
      revoked_at: Date | null;
    } | undefined;
    if (!row) return { status: "not_found" as const };
    if (row.revoked_at) return { status: "revoked" as const };
    if (row.refresh_lease_expires_at && row.refresh_lease_expires_at.getTime() > Date.now()) {
      return { status: "busy" as const };
    }
    if (!isSocialProvider(row.provider)) return { status: "unsupported" as const };
    const expiresAt = new Date(Date.now() + 45_000);
    const updated = await tx.execute(sql`
      UPDATE integration_credentials
      SET refresh_lease_token=${leaseToken}::uuid,refresh_lease_expires_at=${expiresAt},
          refresh_attempted_at=now(),refresh_error_code=NULL,updated_at=now()
      WHERE id=${row.id} AND workspace_id=${workspace.id}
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

  if (claimResult.status === "not_found") {
    return NextResponse.json({ error: "Active credentials were not found for this account." }, { status: 404 });
  }
  if (claimResult.status === "revoked") {
    return NextResponse.json({ error: "This account credential has been revoked. Reconnect the provider." }, { status: 409 });
  }
  if (claimResult.status === "busy") {
    return NextResponse.json({ error: "A credential refresh is already in progress." }, { status: 409 });
  }
  if (claimResult.status === "unsupported") {
    return NextResponse.json({ error: "This provider does not support credential refresh." }, { status: 422 });
  }

  const claim = claimResult.claim;
  let stored: StoredSocialCredential;
  try {
    if (claim.keyVersion !== CREDENTIAL_KEY_VERSION) throw new Error("credential_key_version_unsupported");
    stored = decryptCredential<StoredSocialCredential>(
      claim.encryptedPayload,
      `social-credential:${workspace.id}:${claim.provider}:${accountId}`,
    );
    if (!stored.refreshToken) throw new Error("oauth_refresh_token_missing");
  } catch (error) {
    const errorCode = safeRefreshError(error);
    const requiresReauthorization = errorCode === "oauth_refresh_token_missing" || errorCode === "credential_key_version_unsupported";
    await releaseFailedClaim({
      workspaceId: workspace.id, accountId, actorUserId: session.user.id,
      claim, errorCode, requiresReauthorization,
    });
    return NextResponse.json({
      error: requiresReauthorization
        ? "The provider no longer has a usable refresh credential. Reconnect this account."
        : "The stored credential could not be read.",
      code: errorCode,
    }, { status: 409 });
  }

  const config = getOAuthProvider(claim.provider);
  if (!config) {
    await releaseFailedClaim({
      workspaceId: workspace.id, accountId, actorUserId: session.user.id,
      claim, errorCode: "oauth_provider_not_configured", requiresReauthorization: false,
    });
    return NextResponse.json({ error: "Provider OAuth credentials are not configured." }, { status: 503 });
  }

  try {
    const tokens = await refreshProviderToken({ config, refreshToken: stored.refreshToken! });
    const scopes = normalizeScopes(tokens.scope, stored.scopes?.length ? stored.scopes : claim.scopes);
    const refreshToken = tokens.refresh_token ?? stored.refreshToken;
    const encryptedPayload = encryptCredential({
      accessToken: tokens.access_token,
      refreshToken,
      tokenType: tokens.token_type ?? stored.tokenType ?? "Bearer",
      scopes,
    }, `social-credential:${workspace.id}:${claim.provider}:${accountId}`);
    const expiresAt = tokens.expires_in && tokens.expires_in > 0
      ? new Date(Date.now() + tokens.expires_in * 1000)
      : null;
    const capabilities = {
      read: claim.provider === "x" ? scopes.includes("users.read") : scopes.includes("openid"),
      publish: hasPublishScope(claim.provider, scopes),
    };

    const committed = await getDb().transaction(async (tx) => {
      const updated = await tx.execute(sql`
        UPDATE integration_credentials
        SET encrypted_payload=${encryptedPayload},key_version=${CREDENTIAL_KEY_VERSION},
          scopes=${JSON.stringify(scopes)}::jsonb,expires_at=${expiresAt},
          refresh_lease_token=NULL,refresh_lease_expires_at=NULL,
          refresh_attempted_at=now(),refresh_error_code=NULL,updated_at=now()
        WHERE id=${claim.id} AND workspace_id=${workspace.id}
          AND social_account_id=${accountId} AND revoked_at IS NULL
          AND refresh_lease_token=${claim.leaseToken}::uuid
          AND refresh_lease_expires_at>now()
        RETURNING id
      `);
      if (!updated.rows.length) return false;
      await tx.execute(sql`
        UPDATE social_accounts SET status='connected',capabilities=${JSON.stringify(capabilities)}::jsonb,
          last_synced_at=now(),updated_at=now()
        WHERE id=${accountId} AND workspace_id=${workspace.id}
      `);
      await tx.execute(sql`
        INSERT INTO activity_events(workspace_id,actor_user_id,event_type,entity_type,entity_id,summary,metadata)
        VALUES(${workspace.id},${session.user.id},'social_account.credential_refreshed',
          'social_account',${String(accountId)},'Social account credential refreshed',
          ${JSON.stringify({ provider: claim.provider, scopes, expiresAt: expiresAt?.toISOString() ?? null })}::jsonb)
      `);
      return true;
    });

    if (!committed) {
      return NextResponse.json({ error: "The refresh lease expired before credentials could be committed. Reconnect the account if the provider rotated its refresh token.", code: "credential_refresh_lease_lost" }, { status: 409 });
    }
    return NextResponse.json({
      refreshed: true,
      accountId,
      credential: { status: "active", scopes, expiresAt },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const errorCode = safeRefreshError(error);
    const requiresReauthorization = errorCode === "oauth_provider_rejected";
    await releaseFailedClaim({
      workspaceId: workspace.id, accountId, actorUserId: session.user.id,
      claim, errorCode, requiresReauthorization,
    });
    return NextResponse.json({
      error: requiresReauthorization
        ? "The provider rejected the refresh credential. Reconnect this account."
        : "The provider could not refresh this credential. Try again later.",
      code: errorCode,
    }, { status: errorCode === "oauth_provider_unavailable" || errorCode === "oauth_rate_limited" ? 503 : 409 });
  }
}

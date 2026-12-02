import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { CREDENTIAL_KEY_VERSION, encryptCredential } from "@/lib/integrations/credential-vault";
import { createPkceChallenge } from "@/lib/integrations/oauth-client";
import { getOAuthCallbackUrl, getOAuthProvider, isSocialProvider } from "@/lib/integrations/provider-registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ provider: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { provider } = await context.params;
  if (!isSocialProvider(provider)) return NextResponse.json({ error: "Unsupported social provider." }, { status: 404 });
  const config = getOAuthProvider(provider);
  if (!config) return NextResponse.json({ error: "Provider OAuth credentials are not configured." }, { status: 503 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can connect social accounts." }, { status: 403 });

  await getDb().execute(sql`
    DELETE FROM integration_oauth_states
    WHERE expires_at < now() OR consumed_at < now() - interval '1 day'
  `);

  const state = randomBytes(32).toString("base64url");
  const stateHash = createHash("sha256").update(state).digest("hex");
  const verifier = randomBytes(48).toString("base64url");
  const redirectUri = getOAuthCallbackUrl(provider);
  let encryptedVerifier: Buffer;
  try {
    encryptedVerifier = encryptCredential({ verifier }, `oauth-state:${stateHash}`);
  } catch {
    return NextResponse.json({ error: "OAUTH_ENCRYPTION_KEY is missing or invalid." }, { status: 503 });
  }
  const expiresAt = new Date(Date.now() + 10 * 60_000);
  const stateAccepted = await getDb().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${session.user.id}, 0))`);
    const recent = await tx.execute(sql`
      SELECT count(*)::int AS count FROM integration_oauth_states
      WHERE user_id=${session.user.id} AND created_at > now() - interval '10 minutes'
    `);
    if (Number((recent.rows[0] as { count: number }).count) >= 5) return false;
    await tx.execute(sql`
      INSERT INTO integration_oauth_states (
        state_hash,workspace_id,user_id,provider,redirect_uri,encrypted_code_verifier,key_version,expires_at
      ) VALUES (
        ${stateHash},${workspace.id},${session.user.id},${provider},${redirectUri},
        ${encryptedVerifier},${CREDENTIAL_KEY_VERSION},${expiresAt}
      )
    `);
    return true;
  });
  if (!stateAccepted) {
    return NextResponse.json({ error: "Too many connection attempts. Try again in a few minutes." }, {
      status: 429,
      headers: { "Retry-After": "600", "Cache-Control": "no-store" },
    });
  }
  const authorization = new URL(config.authorizationUrl);
  authorization.searchParams.set("response_type", "code");
  authorization.searchParams.set("client_id", config.clientId);
  authorization.searchParams.set("redirect_uri", redirectUri);
  authorization.searchParams.set("scope", config.scopes.join(" "));
  authorization.searchParams.set("state", state);
  if (config.supportsPkce) {
    authorization.searchParams.set("code_challenge", createPkceChallenge(verifier));
    authorization.searchParams.set("code_challenge_method", "S256");
  }
  return NextResponse.json({ authorizationUrl: authorization.toString(), expiresAt: expiresAt.toISOString() });
}

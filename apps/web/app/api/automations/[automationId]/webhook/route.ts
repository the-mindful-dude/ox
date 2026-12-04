import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, automationWebhookEndpoints, workspaceAutomations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { CREDENTIAL_KEY_VERSION, encryptCredential } from "@/lib/integrations/credential-vault";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ automationId: string }> };
function aad(workspaceId: number, automationId: string, endpointId: string) { return `automation-webhook:${workspaceId}:${automationId}:${endpointId}`; }
async function authorize(automationId: string) {
  const session = await getCurrentSession();
  if (!session) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) return { response: NextResponse.json({ error: "Only workspace owners and admins can manage webhook secrets." }, { status: 403 }) } as const;
  const [automation] = await getDb().select({ id: workspaceAutomations.id, status: workspaceAutomations.status, triggerType: workspaceAutomations.triggerType, triggerConfig: workspaceAutomations.triggerConfig }).from(workspaceAutomations).where(and(eq(workspaceAutomations.id, automationId), eq(workspaceAutomations.workspaceId, workspace.id))).limit(1);
  if (!automation) return { response: NextResponse.json({ error: "Automation not found." }, { status: 404 }) } as const;
  const isGitHubIntegration = automation.triggerType === "integration_event" && typeof automation.triggerConfig === "object" && automation.triggerConfig !== null && !Array.isArray(automation.triggerConfig) && (automation.triggerConfig as Record<string, unknown>).connectorId === "github";
  if (automation.triggerType !== "webhook" && !isGitHubIntegration) return { response: NextResponse.json({ error: "Only webhook triggers and GitHub integration-event triggers can manage this endpoint." }, { status: 409 }) } as const;
  return { session, workspace, automation } as const;
}
export async function GET(request: Request, context: Context) {
  const { automationId } = await context.params;
  const auth = await authorize(automationId); if ("response" in auth) return auth.response;
  const [endpoint] = await getDb().select({ endpointId: automationWebhookEndpoints.endpointId, revokedAt: automationWebhookEndpoints.revokedAt, lastReceivedAt: automationWebhookEndpoints.lastReceivedAt, createdAt: automationWebhookEndpoints.createdAt }).from(automationWebhookEndpoints).where(and(eq(automationWebhookEndpoints.workspaceId, auth.workspace.id), eq(automationWebhookEndpoints.automationId, automationId))).limit(1);
  const configuredBaseUrl = process.env.NEXT_PUBLIC_APP_URL ?? new URL(request.url).origin;
  const baseUrl = configuredBaseUrl.endsWith("/") ? configuredBaseUrl.slice(0, -1) : configuredBaseUrl;
  return NextResponse.json({ endpoint: endpoint ? { ...endpoint, url: `${baseUrl}/api/hooks/${endpoint.endpointId}`, secretConfigured: true } : null }, { headers: { "Cache-Control": "no-store" } });
}
export async function POST(request: Request, context: Context) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const { automationId } = await context.params;
  const auth = await authorize(automationId); if ("response" in auth) return auth.response;
  const secret = randomBytes(32).toString("base64url");
  const db = getDb();
  const endpoint = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${auth.workspace.id + ":" + automationId + ":webhook"}, 0))`);
    const [existing] = await tx.select({ endpointId: automationWebhookEndpoints.endpointId }).from(automationWebhookEndpoints).where(and(eq(automationWebhookEndpoints.workspaceId, auth.workspace.id), eq(automationWebhookEndpoints.automationId, automationId))).for("update").limit(1);
    const endpointId = existing?.endpointId ?? randomBytes(32).toString("hex");
    const encryptedSecret = encryptCredential({ secret }, aad(auth.workspace.id, automationId, endpointId));
    if (existing) {
      await tx.update(automationWebhookEndpoints).set({ encryptedSecret, keyVersion: CREDENTIAL_KEY_VERSION, revokedAt: null, updatedAt: new Date() }).where(and(eq(automationWebhookEndpoints.workspaceId, auth.workspace.id), eq(automationWebhookEndpoints.automationId, automationId)));
    } else {
      await tx.insert(automationWebhookEndpoints).values({ endpointId, workspaceId: auth.workspace.id, automationId, encryptedSecret, keyVersion: CREDENTIAL_KEY_VERSION, createdBy: auth.session.user.id });
    }
    await tx.insert(activityEvents).values({ workspaceId: auth.workspace.id, actorUserId: auth.session.user.id, eventType: "automation.webhook_secret_rotated", entityType: "automation", entityId: automationId, summary: "Automation webhook secret rotated", metadata: { endpointId } });
    return { endpointId };
  });
  const configuredBaseUrl = process.env.NEXT_PUBLIC_APP_URL ?? new URL(request.url).origin;
  const baseUrl = configuredBaseUrl.endsWith("/") ? configuredBaseUrl.slice(0, -1) : configuredBaseUrl;
  return NextResponse.json({ endpoint: { id: endpoint.endpointId, url: `${baseUrl}/api/hooks/${endpoint.endpointId}` }, signingSecret: secret, signature: "X-OX-Signature: sha256=<hex HMAC-SHA256 of timestamp + '.' + raw request body>", timestampHeader: "X-OX-Timestamp", deliveryHeader: "X-OX-Delivery" }, { status: 201, headers: { "Cache-Control": "no-store" } });
}
export async function DELETE(request: Request, context: Context) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const { automationId } = await context.params;
  const auth = await authorize(automationId); if ("response" in auth) return auth.response;
  await getDb().update(automationWebhookEndpoints).set({ revokedAt: new Date(), updatedAt: new Date() }).where(and(eq(automationWebhookEndpoints.workspaceId, auth.workspace.id), eq(automationWebhookEndpoints.automationId, automationId)));
  await getDb().insert(activityEvents).values({ workspaceId: auth.workspace.id, actorUserId: auth.session.user.id, eventType: "automation.webhook_revoked", entityType: "automation", entityId: automationId, summary: "Automation webhook endpoint revoked", metadata: {} });
  return NextResponse.json({ revoked: true });
}
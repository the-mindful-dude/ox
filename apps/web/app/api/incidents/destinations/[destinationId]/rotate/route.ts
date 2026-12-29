import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceNotificationDestinations } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { isSameOriginRequest } from "@/lib/http-security";
import { CREDENTIAL_KEY_VERSION, decryptCredential, encryptCredential } from "@/lib/integrations/credential-vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ destinationId: string }> };
type DestinationConfig = { url: string; signingSecret?: string; bearerToken?: string };

export async function POST(request: Request, context: Context) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin"].includes(workspace.role)) return NextResponse.json({ error: "Only workspace owners and admins can rotate destination secrets." }, { status: 403 });
  const { destinationId } = await context.params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(destinationId)) return NextResponse.json({ error: "Invalid destination ID." }, { status: 400 });
  try {
    const outcome = await getDb().transaction(async (tx) => {
      // Lock the destination while credentials are rotated. Disablement and
      // secret rotation must serialize so a disabled destination is not revived.
      const [destination] = await tx.select().from(workspaceNotificationDestinations).where(and(
        eq(workspaceNotificationDestinations.id, destinationId),
        eq(workspaceNotificationDestinations.workspaceId, workspace.id),
      )).for("update").limit(1);
      if (!destination || !destination.enabled) return { kind: "not_found" as const };
      if (destination.provider !== "webhook") return { kind: "unsupported" as const };

      const contextAad = `incident-notification:${workspace.id}:${destination.id}`;
      const config = decryptCredential<DestinationConfig>(destination.encryptedSecret, contextAad);
      const signingSecret = randomBytes(32).toString("base64url");
      const encryptedSecret = encryptCredential({ ...config, signingSecret }, contextAad);
      await tx.update(workspaceNotificationDestinations).set({
        encryptedSecret, keyVersion: CREDENTIAL_KEY_VERSION, updatedAt: new Date(),
      }).where(and(
        eq(workspaceNotificationDestinations.id, destination.id),
        eq(workspaceNotificationDestinations.workspaceId, workspace.id),
      ));
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id, actorUserId: session.user.id,
        eventType: "monitor.notification_destination.secret_rotated",
        entityType: "notification_destination", entityId: destination.id,
        summary: "Incident webhook signing secret rotated", metadata: {},
      });
      return { kind: "rotated" as const, signingSecret };
    });
    if (outcome.kind === "not_found") return NextResponse.json({ error: "Enabled destination not found." }, { status: 404 });
    if (outcome.kind === "unsupported") return NextResponse.json({ error: "Only signed webhook destinations use OX-managed signing secrets. Replace provider credentials at the provider instead." }, { status: 409 });
    return NextResponse.json({ signingSecret: outcome.signingSecret, signature: "X-OX-Signature: sha256=<hex HMAC-SHA256 of timestamp + '.' + raw JSON body>", timestampHeader: "X-OX-Timestamp" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Unable to rotate destination credentials. Check the credential encryption configuration." }, { status: 503 });
  }
}

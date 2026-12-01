import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/session";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import {
  getGatewayOptions,
  listModels,
  ModelGatewayError,
  type ModelGatewayId,
} from "@/lib/agent/model-gateways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const gatewayIds = new Set<ModelGatewayId>(["demo", "vercel", "cloudflare"]);

export async function GET(request: Request) {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensurePersonalWorkspace(session.user.id);

  const gateway = new URL(request.url).searchParams.get("gateway") ?? "demo";
  if (!gatewayIds.has(gateway as ModelGatewayId)) {
    return NextResponse.json({ error: "Unsupported model gateway." }, { status: 400 });
  }

  try {
    const gatewayId = gateway as ModelGatewayId;
    const option = getGatewayOptions().find((item) => item.id === gatewayId);
    if (!option?.configured) {
      return NextResponse.json({
        error: "This model gateway is not configured for the OX deployment.",
        gateway: gatewayId,
      }, { status: 409 });
    }

    const models = await listModels(gatewayId);
    return NextResponse.json({
      gateway: gatewayId,
      models,
    }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    const message = error instanceof ModelGatewayError
      ? error.message
      : "Unable to load the model catalog.";
    const code = error instanceof ModelGatewayError ? error.code : "catalog_unavailable";
    return NextResponse.json({ error: message, code }, { status: 503 });
  }
}

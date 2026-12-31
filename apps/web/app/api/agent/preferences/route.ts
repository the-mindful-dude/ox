import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { activityEvents, workspaceAgentPreferences } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { canManageAgentPreferences, isAgentAutonomyMode, validateAgentOperatingInstructions } from "@/lib/agent/agent-operating-policy";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import {
  getGatewayOptions,
  listModels,
  ModelGatewayError,
  type ModelGatewayId,
} from "@/lib/agent/model-gateways";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_PREFERENCE = {
  modelGateway: "demo" as const,
  modelProvider: "ox",
  modelId: "ox-deterministic-demo-v1",
  operatingInstructions: "",
  autonomyMode: "prepare" as const,
};

const gatewayIds = new Set<ModelGatewayId>(["demo", "vercel", "cloudflare"]);

export async function GET() {
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  const [preference] = await getDb()
    .select({
      modelGateway: workspaceAgentPreferences.modelGateway,
      modelProvider: workspaceAgentPreferences.modelProvider,
      modelId: workspaceAgentPreferences.modelId,
      operatingInstructions: workspaceAgentPreferences.operatingInstructions,
      autonomyMode: workspaceAgentPreferences.autonomyMode,
      updatedAt: workspaceAgentPreferences.updatedAt,
    })
    .from(workspaceAgentPreferences)
    .where(eq(workspaceAgentPreferences.workspaceId, workspace.id))
    .limit(1);

  return NextResponse.json({
    preference: preference ?? DEFAULT_PREFERENCE,
    canManagePreferences: canManageAgentPreferences(workspace.role),
    gateways: getGatewayOptions(),
  }, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManageAgentPreferences(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot change agent preferences." }, { status: 403 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const input = payload && typeof payload === "object"
    ? payload as Record<string, unknown>
    : {};
  const gatewayValue = typeof input.gatewayId === "string" ? input.gatewayId : "";
  const modelId = typeof input.modelId === "string" ? input.modelId.trim() : "";
  const autonomyMode = input.autonomyMode;
  const instructions = validateAgentOperatingInstructions(input.operatingInstructions);

  if (!isAgentAutonomyMode(autonomyMode)) {
    return NextResponse.json({ error: "Autonomy mode must be observe or prepare." }, { status: 400 });
  }
  if (!instructions.valid) {
    return NextResponse.json({ error: instructions.reason === "too_long" ? "Operating instructions must not exceed 4,000 characters." : "Operating instructions must be valid text without null bytes." }, { status: 400 });
  }
  if (!gatewayIds.has(gatewayValue as ModelGatewayId)) {
    return NextResponse.json({ error: "Unsupported model gateway." }, { status: 400 });
  }
  if (!modelId || modelId.length > 240) {
    return NextResponse.json({ error: "A valid model identifier is required." }, { status: 400 });
  }

  const gatewayId = gatewayValue as ModelGatewayId;
  try {
    const option = getGatewayOptions().find((item) => item.id === gatewayId);
    if (!option?.configured) {
      return NextResponse.json({ error: "The selected model gateway is not configured for this OX deployment." }, { status: 409 });
    }

    const catalog = await listModels(gatewayId);
    let selectedModel = catalog.find((model) => model.id === modelId);

    if (!selectedModel && gatewayId === "cloudflare" && /^[a-z0-9][a-z0-9._-]{0,63}\/[A-Za-z0-9][A-Za-z0-9._:/+-]{0,159}$/i.test(modelId)) {
      const providerId = modelId.split("/", 1)[0] ?? "unknown";
      selectedModel = {
        id: modelId,
        providerId,
        providerLabel: providerId.replace(/[-_]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
        name: modelId,
        description: "Third-party model routed through Cloudflare AI Gateway.",
        contextLength: null,
        imageInput: null,
      };
    }

    if (!selectedModel) {
      return NextResponse.json({ error: "The selected model must be listed by the gateway or use a valid third-party provider/model ID." }, { status: 400 });
    }

    const saved = await getDb().transaction(async (tx) => {
      const [preference] = await tx
        .insert(workspaceAgentPreferences)
        .values({
          workspaceId: workspace.id,
          modelGateway: gatewayId,
          modelProvider: selectedModel.providerId,
          modelId: selectedModel.id,
          operatingInstructions: instructions.value,
          autonomyMode,
          updatedBy: session.user.id,
        })
        .onConflictDoUpdate({
          target: workspaceAgentPreferences.workspaceId,
          set: {
            modelGateway: gatewayId,
            modelProvider: selectedModel.providerId,
            modelId: selectedModel.id,
            operatingInstructions: instructions.value,
            autonomyMode,
            updatedBy: session.user.id,
            updatedAt: new Date(),
          },
        })
        .returning({
          modelGateway: workspaceAgentPreferences.modelGateway,
          modelProvider: workspaceAgentPreferences.modelProvider,
          modelId: workspaceAgentPreferences.modelId,
          operatingInstructions: workspaceAgentPreferences.operatingInstructions,
          autonomyMode: workspaceAgentPreferences.autonomyMode,
          updatedAt: workspaceAgentPreferences.updatedAt,
        });

      if (!preference) throw new Error("The model preference was not saved.");

      await tx.insert(activityEvents).values({
        workspaceId: workspace.id,
        actorUserId: session.user.id,
        eventType: "agent.model_preference.updated",
        entityType: "workspace_agent_preferences",
        entityId: String(workspace.id),
        summary: "Agent preferences updated",
        metadata: {
          gateway: gatewayId,
          provider: selectedModel.providerId,
          model: selectedModel.id,
          autonomyMode,
          operatingInstructionsLength: instructions.value.length,
        },
      });

      return preference;
    });

    return NextResponse.json({ preference: saved, model: selectedModel });
  } catch (error) {
    if (error instanceof ModelGatewayError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 503 });
    }
    return NextResponse.json({ error: "Unable to save the model preference." }, { status: 500 });
  }
}


export async function PATCH(request: Request) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  }

  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!canManageAgentPreferences(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot change agent preferences." }, { status: 403 });
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }

  const input = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const autonomyMode = input.autonomyMode;
  const instructions = validateAgentOperatingInstructions(input.operatingInstructions);
  if (!isAgentAutonomyMode(autonomyMode)) {
    return NextResponse.json({ error: "Autonomy mode must be observe or prepare." }, { status: 400 });
  }
  if (!instructions.valid) {
    return NextResponse.json({
      error: instructions.reason === "too_long"
        ? "Operating instructions must not exceed 4,000 characters."
        : "Operating instructions must be valid text without null bytes.",
    }, { status: 400 });
  }

  try {
    const saved = await getDb().transaction(async (tx) => {
      const [existing] = await tx.select({
        modelGateway: workspaceAgentPreferences.modelGateway,
        modelProvider: workspaceAgentPreferences.modelProvider,
        modelId: workspaceAgentPreferences.modelId,
      }).from(workspaceAgentPreferences)
        .where(eq(workspaceAgentPreferences.workspaceId, workspace.id))
        .limit(1);

      const values = {
        workspaceId: workspace.id,
        modelGateway: existing?.modelGateway ?? DEFAULT_PREFERENCE.modelGateway,
        modelProvider: existing?.modelProvider ?? DEFAULT_PREFERENCE.modelProvider,
        modelId: existing?.modelId ?? DEFAULT_PREFERENCE.modelId,
        operatingInstructions: instructions.value,
        autonomyMode,
        updatedBy: session.user.id,
      };
      const [preference] = await tx.insert(workspaceAgentPreferences)
        .values(values)
        .onConflictDoUpdate({
          target: workspaceAgentPreferences.workspaceId,
          set: {
            operatingInstructions: instructions.value,
            autonomyMode,
            updatedBy: session.user.id,
            updatedAt: new Date(),
          },
        })
        .returning({
          modelGateway: workspaceAgentPreferences.modelGateway,
          modelProvider: workspaceAgentPreferences.modelProvider,
          modelId: workspaceAgentPreferences.modelId,
          operatingInstructions: workspaceAgentPreferences.operatingInstructions,
          autonomyMode: workspaceAgentPreferences.autonomyMode,
          updatedAt: workspaceAgentPreferences.updatedAt,
        });

      if (!preference) throw new Error("The operating preferences were not saved.");
      await tx.insert(activityEvents).values({
        workspaceId: workspace.id,
        actorUserId: session.user.id,
        eventType: "agent.operating_preferences.updated",
        entityType: "workspace_agent_preferences",
        entityId: String(workspace.id),
        summary: "Agent operating preferences updated",
        metadata: {
          autonomyMode,
          operatingInstructionsLength: instructions.value.length,
        },
      });
      return preference;
    });

    return NextResponse.json({ preference: saved }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Unable to save the operating preferences." }, { status: 500 });
  }
}

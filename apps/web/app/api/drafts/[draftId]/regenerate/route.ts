import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { contentDrafts, workspaceAgentPreferences } from "@/lib/db/schema";
import { getCurrentSession } from "@/lib/session";
import { isSameOriginRequest } from "@/lib/http-security";
import { ensurePersonalWorkspace } from "@/lib/workspaces";
import { validateDraftContent } from "@/lib/content/platform-constraints";
import { consumeAgentMessageRateLimit } from "@/lib/agent/agent-message-rate-limit";
import { generateChatCompletion, ModelGatewayError, type ModelSelection } from "@/lib/agent/model-gateways";
import {
  buildRegenerationChangeSummary,
  buildRegenerationMessages,
  MAX_REGENERATION_SOURCE_BODY,
  normalizeRegenerationInstructions,
  validateRegenerationCandidate,
} from "@/lib/content/content-regeneration";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ draftId: string }> }) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "Cross-origin request rejected." }, { status: 403 });
  const session = await getCurrentSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { draftId: rawId } = await context.params;
  const draftId = Number(rawId);
  if (!Number.isSafeInteger(draftId) || draftId <= 0) return NextResponse.json({ error: "Invalid draft ID." }, { status: 400 });

  let payload: unknown;
  try { payload = await request.json(); } catch {
    return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400 });
  }
  const input = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const instructions = normalizeRegenerationInstructions(input.instructions);
  if (!instructions) {
    return NextResponse.json({ error: "Regeneration instructions must be between 1 and 2,000 characters." }, { status: 400 });
  }

  const workspace = await ensurePersonalWorkspace(session.user.id);
  if (!["owner", "admin", "editor"].includes(workspace.role)) {
    return NextResponse.json({ error: "Your workspace role cannot regenerate drafts." }, { status: 403 });
  }

  const rateLimit = await consumeAgentMessageRateLimit({ userId: session.user.id, request });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "Regeneration request limit reached. Try again after the current minute window.", code: "rate_limited" },
      { status: 429, headers: { "Retry-After": String(rateLimit.retryAfterSeconds), "Cache-Control": "no-store" } },
    );
  }

  const [draft] = await getDb().select({
    id: contentDrafts.id,
    platform: contentDrafts.platform,
    body: contentDrafts.body,
    revision: contentDrafts.revision,
  }).from(contentDrafts)
    .where(and(eq(contentDrafts.id, draftId), eq(contentDrafts.workspaceId, workspace.id)))
    .limit(1);
  if (!draft) return NextResponse.json({ error: "Draft not found." }, { status: 404 });
  if (draft.body.length > MAX_REGENERATION_SOURCE_BODY) return NextResponse.json({ error: "The current draft is too large to regenerate." }, { status: 400 });

  const [preference] = await getDb().select({
    gatewayId: workspaceAgentPreferences.modelGateway,
    providerId: workspaceAgentPreferences.modelProvider,
    modelId: workspaceAgentPreferences.modelId,
  }).from(workspaceAgentPreferences).where(eq(workspaceAgentPreferences.workspaceId, workspace.id)).limit(1);

  const selection: ModelSelection = {
    gatewayId: preference?.gatewayId ?? "demo",
    providerId: preference?.providerId ?? "ox",
    modelId: preference?.modelId ?? "ox-deterministic-demo-v1",
  };
  if (selection.gatewayId === "demo") {
    return NextResponse.json({ error: "Select and configure a hosted model gateway in Settings before using AI regeneration.", code: "hosted_model_required" }, { status: 409 });
  }


  const sourceValidation = validateDraftContent(draft.platform, draft.body);
  if (!sourceValidation.ok) return NextResponse.json({ error: sourceValidation.error }, { status: 400 });

  try {
    const result = await generateChatCompletion({
      selection,
      messages: buildRegenerationMessages({
        platform: draft.platform,
        revision: draft.revision,
        instructions,
        body: draft.body,
      }),
    });
    const candidateResult = validateRegenerationCandidate(draft.platform, result.text);
    if (!candidateResult.ok) {
      if (!candidateResult.validation) {
        return NextResponse.json({ error: candidateResult.error }, { status: 502 });
      }
      return NextResponse.json({
        error: candidateResult.error,
        code: "generated_content_invalid",
        preflight: { count: candidateResult.validation.count, remaining: candidateResult.validation.remaining },
      }, { status: 422 });
    }
    const candidate = candidateResult.candidate;
    const changeSummary = buildRegenerationChangeSummary({
      gateway: selection.gatewayId,
      provider: selection.providerId,
      model: selection.modelId,
    });

    return NextResponse.json({
      candidate,
      changeSummary,
      baseRevision: draft.revision,
      validation: { count: candidateResult.validation.count, remaining: candidateResult.validation.remaining },
      provenance: {
        gateway: selection.gatewayId,
        provider: selection.providerId,
        model: selection.modelId,
        requestId: result.requestId,
        generatedAt: new Date().toISOString(),
      },
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof ModelGatewayError) {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 503 });
    }
    return NextResponse.json({ error: "Unable to regenerate this draft." }, { status: 500 });
  }
}

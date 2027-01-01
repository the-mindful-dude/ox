export type ModelGatewayId = "demo" | "vercel" | "cloudflare";

export type ModelSelection = {
  gatewayId: ModelGatewayId;
  providerId: string;
  modelId: string;
};

export type ModelCatalogEntry = {
  id: string;
  providerId: string;
  providerLabel: string;
  name: string;
  description: string | null;
  contextLength: number | null;
  /** True/false only when the gateway explicitly reports image input support; null means unknown. */
  imageInput: boolean | null;
};

export type GatewayOption = {
  id: ModelGatewayId;
  label: string;
  configured: boolean;
  description: string;
};

export type ChatMessageContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ChatMessageContentPart[];
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
};

export class ModelGatewayError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ModelGatewayError";
    this.code = code;
  }
}

const DEMO_MODEL: ModelCatalogEntry = {
  id: "ox-deterministic-demo-v1",
  providerId: "ox",
  providerLabel: "OX",
  name: "Local demo runtime",
  description: "Deterministic responses. No language model or external API is used.",
  contextLength: null,
  imageInput: false,
};

function hasVercelCredentials() {
  return Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN);
}

function hasCloudflareCredentials() {
  return Boolean(process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN);
}

export function getGatewayOptions(): GatewayOption[] {
  return [
    {
      id: "demo",
      label: "Local demo",
      configured: true,
      description: "Deterministic local responses; no model provider is contacted.",
    },
    {
      id: "vercel",
      label: "Vercel AI Gateway",
      configured: hasVercelCredentials(),
      description: "Models from multiple upstream providers through Vercel AI Gateway.",
    },
    {
      id: "cloudflare",
      label: "Cloudflare AI Gateway",
      configured: hasCloudflareCredentials(),
      description: "Cloudflare Workers AI models and supported third-party models.",
    },
  ];
}

function requireGateway(gatewayId: ModelGatewayId) {
  const option = getGatewayOptions().find((candidate) => candidate.id === gatewayId);
  if (!option) throw new ModelGatewayError("gateway_unknown", "The selected model gateway is not supported.");
  if (!option.configured) {
    throw new ModelGatewayError(
      "gateway_not_configured",
      gatewayId === "vercel"
        ? "Vercel AI Gateway is not configured for this OX deployment."
        : "Cloudflare AI Gateway is not configured for this OX deployment.",
    );
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asPositiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

/**
 * Reads only explicit upstream capability metadata. Model-name heuristics are
 * intentionally excluded: an unknown capability must never be treated as vision support.
 */
export function readImageInputCapability(value: unknown): boolean | null {
  const root = asRecord(value);
  if (!root) return null;
  const candidates = [
    root,
    asRecord(root.architecture),
    asRecord(root.properties),
    asRecord(root.capabilities),
  ].filter((candidate): candidate is Record<string, unknown> => candidate !== null);
  const booleanKeys = [
    "supports_vision", "supportsVision",
    "supports_image_input", "supportsImageInput",
    "image_input", "imageInput",
  ];
  const modalityKeys = ["input_modalities", "inputModalities", "modalities"];

  for (const candidate of candidates) {
    for (const key of booleanKeys) {
      if (typeof candidate[key] === "boolean") return candidate[key] as boolean;
    }
    const tags = candidate.tags;
    if (Array.isArray(tags) && tags.every((tag) => typeof tag === "string")
      && tags.some((tag) => tag.toLowerCase() === "vision")) return true;
    for (const key of modalityKeys) {
      const modalities = candidate[key];
      if (Array.isArray(modalities) && modalities.every((item) => typeof item === "string")) {
        return modalities.some((item) => item.toLowerCase() === "image");
      }
    }
  }
  return null;
}

function providerLabel(providerId: string) {
  const labels: Record<string, string> = {
    alibaba: "Alibaba",
    anthropic: "Anthropic",
    azure: "Azure",
    bedrock: "Amazon Bedrock",
    cloudflare: "Cloudflare Workers AI",
    google: "Google",
    "google-vertex": "Google Vertex AI",
    meta: "Meta",
    mistral: "Mistral",
    openai: "OpenAI",
    xai: "xAI",
    deepseek: "DeepSeek",
    qwen: "Qwen",
    "zai": "Z.AI",
    "cloudflare-workers-ai": "Cloudflare Workers AI",
  };
  return labels[providerId] ?? providerId.replace(/[-_]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function mapVercelModels(payload: unknown): ModelCatalogEntry[] {
  const record = asRecord(payload);
  const data = Array.isArray(record?.data) ? record.data : [];
  const models: ModelCatalogEntry[] = [];

  for (const item of data) {
    const model = asRecord(item);
    if (!model) continue;
    const id = asString(model.id);
    if (!id || !id.includes("/")) continue;
    const providerId = id.split("/", 1)[0] ?? "unknown";
    const contextLength = asPositiveInteger(model.context_length)
      ?? asPositiveInteger(model.contextWindow);
    models.push({
      id,
      providerId,
      providerLabel: providerLabel(providerId),
      name: asString(model.name) ?? id,
      description: asString(model.description),
      contextLength,
      imageInput: readImageInputCapability(model),
    });
  }

  return models.sort((left, right) =>
    left.providerLabel.localeCompare(right.providerLabel) || left.name.localeCompare(right.name),
  );
}

function mapCloudflareModels(payload: unknown): ModelCatalogEntry[] {
  const record = asRecord(payload);
  const data = Array.isArray(record?.result) ? record.result : [];
  const models: ModelCatalogEntry[] = [];

  for (const item of data) {
    const model = asRecord(item);
    if (!model) continue;
    const id = asString(model.name) ?? asString(model.model);
    if (!id || !id.startsWith("@cf/")) continue;

    const task = asRecord(model.task);
    const taskName = asString(task?.name) ?? asString(model.task);
    if (taskName && !/text generation|chat/i.test(taskName)) continue;

    const providerId = "cloudflare-workers-ai";
    const properties = asRecord(model.properties);
    models.push({
      id,
      providerId,
      providerLabel: providerLabel(providerId),
      name: asString(model.description) ?? id,
      description: taskName,
      contextLength: asPositiveInteger(properties?.context_length),
      imageInput: readImageInputCapability(model),
    });
  }

  return models.sort((left, right) => left.name.localeCompare(right.name));
}

async function readGatewayJson(url: string, headers: Record<string, string>) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ModelGatewayError("gateway_unavailable", "The model catalog could not be reached. Check the gateway configuration.");
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ModelGatewayError("gateway_auth_failed", "The model gateway rejected its credentials or permissions.");
    }
    throw new ModelGatewayError("catalog_request_failed", "The model gateway could not return its model catalog.");
  }

  try {
    return await response.json() as unknown;
  } catch {
    throw new ModelGatewayError("catalog_invalid_response", "The model gateway returned an invalid catalog response.");
  }
}

export async function listModels(gatewayId: ModelGatewayId): Promise<ModelCatalogEntry[]> {
  if (gatewayId === "demo") return [DEMO_MODEL];
  requireGateway(gatewayId);

  if (gatewayId === "vercel") {
    const token = process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN;
    if (!token) throw new ModelGatewayError("gateway_not_configured", "Vercel AI Gateway credentials are missing.");
    const baseUrl = (process.env.VERCEL_AI_GATEWAY_BASE_URL || "https://ai-gateway.vercel.sh").replace(/\/+$/, "");
    const payload = await readGatewayJson(baseUrl + "/v1/models", {
      Authorization: "Bearer " + token,
      Accept: "application/json",
    });
    const models = mapVercelModels(payload);
    if (!models.length) throw new ModelGatewayError("catalog_empty", "Vercel AI Gateway returned no selectable language models.");
    return models;
  }

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) throw new ModelGatewayError("gateway_not_configured", "Cloudflare account credentials are missing.");
  const url = "https://api.cloudflare.com/client/v4/accounts/"
    + encodeURIComponent(accountId)
    + "/ai/models/search?per_page=100&page=1";
  const payload = await readGatewayJson(url, {
    Authorization: "Bearer " + token,
    Accept: "application/json",
  });
  const models = mapCloudflareModels(payload);
  models.push({
    id: "__custom__",
    providerId: "custom",
    providerLabel: "Third-party provider",
    name: "Enter a third-party model ID",
    description: "Use the exact provider/model identifier supported by Cloudflare AI Gateway.",
    contextLength: null,
    imageInput: null,
  });
  return models;
}

export function assertImageInputCapability(model: ModelCatalogEntry | null): void {
  if (model?.imageInput === true) return;
  if (model?.imageInput === false) {
    throw new ModelGatewayError(
      "model_image_input_unsupported",
      "The selected model does not support image input. Choose a model whose catalog entry explicitly supports images, or remove the image attachment.",
    );
  }
  throw new ModelGatewayError(
    "model_image_input_unknown",
    "The selected model's image-input capability is not confirmed by its gateway. OX will not send image data to a model with unknown capabilities.",
  );
}

export async function assertModelSupportsImageInput(selection: ModelSelection): Promise<void> {
  // Vercel AI Gateway has an authoritative per-request vision capability filter.
  // Cloudflare currently has no equivalent filter in this adapter, so it requires
  // explicit model catalog metadata and fails closed when that metadata is absent.
  if (selection.gatewayId === "vercel") return;
  const catalog = await listModels(selection.gatewayId);
  const model = catalog.find((candidate) => candidate.id === selection.modelId) ?? null;
  assertImageInputCapability(model);
}

export function getGatewayRequestCapabilityOptions(
  selection: ModelSelection,
  messages: ChatMessage[],
): Record<string, unknown> {
  const includesImage = messages.some((message) =>
    Array.isArray(message.content) && message.content.some((part) => part.type === "image_url"),
  );
  if (selection.gatewayId === "vercel" && includesImage) {
    return { providerOptions: { gateway: { has: ["vision"] } } };
  }
  return {};
}

function extractText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;
  const parts = value.flatMap((part) => {
    const record = asRecord(part);
    return typeof record?.text === "string" ? [record.text] : [];
  });
  return parts.length ? parts.join("") : null;
}

export async function generateChatCompletion(input: {
  selection: ModelSelection;
  messages: ChatMessage[];
  tools?: Array<Record<string, unknown>>;
}): Promise<{
  text: string;
  requestId: string | null;
  usage: Record<string, unknown> | null;
  toolCalls: Array<{ id: string; name: string; arguments: string }>;
}> {
  const { selection, messages } = input;
  if (selection.gatewayId === "demo") {
    throw new ModelGatewayError("demo_not_remote", "The local demo model must use the demo runtime.");
  }

  requireGateway(selection.gatewayId);

  let url: string;
  let headers: Record<string, string>;

  if (selection.gatewayId === "vercel") {
    const token = process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN;
    if (!token) throw new ModelGatewayError("gateway_not_configured", "Vercel AI Gateway credentials are missing.");
    const baseUrl = (process.env.VERCEL_AI_GATEWAY_BASE_URL || "https://ai-gateway.vercel.sh").replace(/\/+$/, "");
    url = baseUrl + "/v1/chat/completions";
    headers = { Authorization: "Bearer " + token };
  } else {
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.CLOUDFLARE_API_TOKEN;
    if (!accountId || !token) throw new ModelGatewayError("gateway_not_configured", "Cloudflare account credentials are missing.");
    url = "https://api.cloudflare.com/client/v4/accounts/" + encodeURIComponent(accountId) + "/ai/v1/chat/completions";
    headers = {
      Authorization: "Bearer " + token,
      "cf-aig-gateway-id": process.env.CLOUDFLARE_AI_GATEWAY_ID || "default",
    };
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        model: selection.modelId,
        messages,
        ...getGatewayRequestCapabilityOptions(selection, messages),
        max_tokens: 1800,
        temperature: 0.7,
        ...(input.tools?.length ? { tools: input.tools, tool_choice: "auto" } : {}),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new ModelGatewayError("gateway_unavailable", "The selected model gateway could not be reached.");
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ModelGatewayError("gateway_auth_failed", "The model gateway rejected its credentials or permissions.");
    }
    if (response.status === 429) {
      throw new ModelGatewayError("gateway_rate_limited", "The model provider is rate-limiting requests. Try again later.");
    }
    if (response.status >= 500) {
      throw new ModelGatewayError("provider_unavailable", "The selected model provider is temporarily unavailable.");
    }
    throw new ModelGatewayError("generation_rejected", "The selected model rejected this request. Check its capabilities and configuration.");
  }

  let payload: unknown;
  try {
    payload = await response.json() as unknown;
  } catch {
    throw new ModelGatewayError("generation_invalid_response", "The model gateway returned an invalid generation response.");
  }

  const root = asRecord(payload);
  const choices = Array.isArray(root?.choices) ? root.choices : [];
  const firstChoice = asRecord(choices[0]);
  const message = asRecord(firstChoice?.message);
  const text = extractText(message?.content) ?? "";
  const rawToolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls.slice(0, 5) : [];
  const toolCalls = rawToolCalls.flatMap((value) => {
    const call = asRecord(value);
    const fn = asRecord(call?.function);
    const id = asString(call?.id);
    const name = asString(fn?.name);
    const args = typeof fn?.arguments === "string" ? fn.arguments : null;
    return id && name && args !== null ? [{ id, name, arguments: args }] : [];
  });
  if (!text.trim() && !toolCalls.length) {
    throw new ModelGatewayError("generation_empty", "The selected model returned neither a response nor a valid tool call.");
  }

  const usage = asRecord(root?.usage);
  return {
    text: text.trim(),
    requestId: asString(root?.id),
    usage,
    toolCalls,
  };
}

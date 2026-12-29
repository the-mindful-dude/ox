import { describe, expect, it } from "vitest";
import {
  assertImageInputCapability,
  assertModelSupportsImageInput,
  getGatewayRequestCapabilityOptions,
  ModelGatewayError,
  readImageInputCapability,
} from "./model-gateways";

describe("model image-input capabilities", () => {
  it("recognizes explicit image input modalities from gateway catalog metadata", () => {
    expect(readImageInputCapability({ input_modalities: ["text", "image"] })).toBe(true);
    expect(readImageInputCapability({ architecture: { input_modalities: ["text", "image"] } })).toBe(true);
    expect(readImageInputCapability({ properties: { supports_vision: true } })).toBe(true);
    expect(readImageInputCapability({ tags: ["reasoning", "vision"] })).toBe(true);
  });

  it("recognizes an explicit text-only declaration", () => {
    expect(readImageInputCapability({ input_modalities: ["text"] })).toBe(false);
    expect(readImageInputCapability({ supports_vision: false })).toBe(false);
  });

  it("keeps missing or malformed capability metadata unknown", () => {
    expect(readImageInputCapability({ name: "vision-model-by-name-only" })).toBeNull();
    expect(readImageInputCapability({ input_modalities: ["text", 1] })).toBeNull();
    expect(readImageInputCapability(null)).toBeNull();
  });

  it("allows image requests only when the catalog explicitly confirms support", () => {
    expect(() => assertImageInputCapability({
      id: "provider/vision",
      providerId: "provider",
      providerLabel: "Provider",
      name: "Vision model",
      description: null,
      contextLength: null,
      imageInput: true,
    })).not.toThrow();
  });

  it("rejects known text-only models with a stable error code", () => {
    try {
      assertImageInputCapability({
        id: "provider/text",
        providerId: "provider",
        providerLabel: "Provider",
        name: "Text model",
        description: null,
        contextLength: null,
        imageInput: false,
      });
      throw new Error("expected capability rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(ModelGatewayError);
      expect((error as ModelGatewayError).code).toBe("model_image_input_unsupported");
    }
  });

  it("uses Vercel's provider-level vision filter for image requests", () => {
    const selection = { gatewayId: "vercel" as const, providerId: "openai", modelId: "openai/gpt-vision" };
    const messages = [{ role: "user" as const, content: [
      { type: "text" as const, text: "Inspect this." },
      { type: "image_url" as const, image_url: { url: "data:image/png;base64,AA==" } },
    ] }];
    expect(getGatewayRequestCapabilityOptions(selection, messages)).toEqual({
      providerOptions: { gateway: { has: ["vision"] } },
    });
  });

  it("does not add the Vercel vision filter to text-only or non-Vercel requests", () => {
    const messages = [{ role: "user" as const, content: "Hello" }];
    expect(getGatewayRequestCapabilityOptions(
      { gatewayId: "vercel", providerId: "openai", modelId: "openai/gpt" }, messages,
    )).toEqual({});
    expect(getGatewayRequestCapabilityOptions(
      { gatewayId: "cloudflare", providerId: "cloudflare-workers-ai", modelId: "@cf/model" },
      [{ role: "user" as const, content: [{ type: "image_url" as const, image_url: { url: "data:image/png;base64,AA==" } }] }],
    )).toEqual({});
  });

  it("delegates Vercel image capability enforcement to its provider-level filter", async () => {
    await expect(assertModelSupportsImageInput({
      gatewayId: "vercel", providerId: "openai", modelId: "openai/gpt-vision",
    })).resolves.toBeUndefined();
  });

  it("fails closed when the gateway does not report image capability", () => {
    try {
      assertImageInputCapability(null);
      throw new Error("expected unknown capability rejection");
    } catch (error) {
      expect(error).toBeInstanceOf(ModelGatewayError);
      expect((error as ModelGatewayError).code).toBe("model_image_input_unknown");
    }
  });
});

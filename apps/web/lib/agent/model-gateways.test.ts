import { describe, expect, it } from "vitest";
import {
  assertImageInputCapability,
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

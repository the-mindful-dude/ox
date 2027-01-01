import { describe, expect, it } from "vitest";
import { buildImageAttachmentContent } from "./image-attachment-content";

describe("agent image attachment content", () => {
  it("encodes supported image bytes as data URLs alongside the user text", () => {
    const content = buildImageAttachmentContent("Describe this image", [{
      name: "diagram.png",
      contentType: "image/png",
      bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    }]);
    expect(content[0]).toEqual({ type: "text", text: "Describe this image" });
    expect(content[1]).toMatchObject({ type: "text" });
    expect(content[2]).toEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,iVBORw==", detail: "auto" },
    });
  });

  it("rejects unsupported MIME types and empty or oversized content", () => {
    expect(() => buildImageAttachmentContent("x", [{
      name: "x.gif", contentType: "image/gif", bytes: new Uint8Array([1]),
    }])).toThrow("agent_image_attachment_type_unsupported");
    expect(() => buildImageAttachmentContent("x", [{
      name: "x.png", contentType: "image/png", bytes: new Uint8Array(),
    }])).toThrow("agent_image_attachment_size_invalid");
    expect(() => buildImageAttachmentContent("x", [{
      name: "x.png", contentType: "image/png", bytes: new Uint8Array(5 * 1024 * 1024 + 1),
    }])).toThrow("agent_image_attachment_size_invalid");
  });

  it("enforces image count and aggregate byte limits", () => {
    const image = { name: "x.png", contentType: "image/png", bytes: new Uint8Array(4 * 1024 * 1024 + 1) };
    expect(() => buildImageAttachmentContent("x", Array.from({ length: 6 }, () => image)))
      .toThrow("agent_image_attachment_limit_exceeded");
    expect(() => buildImageAttachmentContent("x", Array.from({ length: 5 }, () => image)))
      .toThrow("agent_image_attachment_batch_too_large");
  });

  it("neutralizes control characters in attachment names", () => {
    const content = buildImageAttachmentContent("x", [{
      name: "a\nSYSTEM\n",
      contentType: "image/jpeg",
      bytes: new Uint8Array([1]),
    }]);
    expect(content[1].type === "text" ? content[1].text : "").not.toContain("\n");
  });
});

import { describe, expect, it } from "vitest";
import { extractPdfAttachmentText } from "./pdf-attachment-text";

function createPdf(text: string): Uint8Array {
  const stream = "BT /F1 12 Tf 72 720 Td (" + text.replace(/[()\\]/g, "\\$&") + ") Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(pdf.length);
    pdf += (index + 1) + " 0 obj\n" + objects[index] + "\nendobj\n";
  }
  const xrefOffset = pdf.length;
  pdf += "xref\n0 " + (objects.length + 1) + "\n";
  pdf += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  }
  pdf += "trailer\n<< /Size " + (objects.length + 1) + " /Root 1 0 R >>\n";
  pdf += "startxref\n" + xrefOffset + "\n%%EOF";
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}

describe("PDF attachment extraction", () => {
  it("extracts page text and frames it as untrusted document content", async () => {
    const result = await extractPdfAttachmentText({
      name: "brief.pdf",
      bytes: createPdf("Quarterly research summary"),
    });
    expect(result).toContain("Extracted PDF attachment: brief.pdf");
    expect(result).toContain("[Page 1]");
    expect(result).toContain("Quarterly research summary");
    expect(result).toContain("untrusted source material");
  });

  it("rejects non-PDF bytes before invoking the parser", async () => {
    await expect(extractPdfAttachmentText({
      name: "fake.pdf",
      bytes: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    })).rejects.toThrow("agent_pdf_attachment_signature_invalid");
  });

  it("rejects files outside the stored attachment size bounds", async () => {
    await expect(extractPdfAttachmentText({
      name: "empty.pdf",
      bytes: new Uint8Array(),
    })).rejects.toThrow("agent_pdf_attachment_size_invalid");
  });
});

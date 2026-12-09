/**
 * Turns an uploaded file into plain text.
 *
 * Supported: PDF (text layer, via unpdf/pdf.js), TXT, Markdown.
 * The file type is decided from magic bytes + extension, never from the
 * client-supplied Content-Type alone. Scanned (image-only) PDFs yield no text
 * and are rejected with a clear message — OCR is out of scope.
 */
import { extractText, getDocumentProxy } from "unpdf";
import { badRequest } from "../../core/errors.js";

export type SupportedType = "pdf" | "txt" | "md";

export const MIME_BY_TYPE: Record<SupportedType, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
};

export function detectType(filename: string, bytes: Buffer): SupportedType {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const isPdfMagic = bytes.subarray(0, 5).toString("latin1") === "%PDF-";
  if (isPdfMagic) {
    if (ext !== "pdf") throw badRequest("File content is a PDF but the extension is not .pdf");
    return "pdf";
  }
  if (ext === "pdf") throw badRequest("File has a .pdf extension but is not a valid PDF");
  if (ext !== "txt" && ext !== "md" && ext !== "markdown") {
    throw badRequest("Unsupported file type. Upload PDF, TXT or Markdown.");
  }
  if (!looksLikeText(bytes)) throw badRequest("File does not look like UTF-8 text");
  return ext === "txt" ? "txt" : "md";
}

/** Reject binary payloads disguised as .txt/.md (NUL bytes or invalid UTF-8). */
function looksLikeText(bytes: Buffer): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

export async function extractPlainText(type: SupportedType, bytes: Buffer): Promise<{ text: string; pages: number }> {
  if (type === "pdf") {
    let result: { totalPages: number; text: string };
    try {
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      result = await extractText(pdf, { mergePages: true });
    } catch {
      throw badRequest("Could not read the PDF (corrupt or encrypted)");
    }
    const text = normalize(result.text);
    if (text.length < 20) throw badRequest("PDF has no extractable text (scanned images are not supported)");
    return { text, pages: result.totalPages };
  }
  const text = normalize(new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, ""));
  if (!text) throw badRequest("File is empty");
  return { text, pages: 1 };
}

function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

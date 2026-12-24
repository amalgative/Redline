import { specManifestFindings, type MultiSheetSpecInput } from "../engine/ai/specCrossCheck";
import { docRegistry } from "../engine/documents/registry";
import {
  formatSpecDocumentAsText,
  formatSpecManifestAsText,
  parseSpecDocument,
  parseSpecManifest,
} from "../engine/interop/amspec";
import {
  formatSubmittalPackageForReview,
  parseSubmittalPackageZip,
} from "../engine/interop/submittalPackage";
import { PdfJsRenderer } from "../engine/render/PdfJsRenderer";
import { useDocumentsStore } from "./documentsStore";
import { resolvePageLabel } from "./pageModelStore";
import { useSceneStore } from "./sceneStore";
import { orderedSetEntries } from "./setsStore";

/**
 * Extract plain text from an attached specification PDF (up to first 25 pages),
 * structured `.amspec` / `SpecManifest` JSON, or UTF-8 text/markdown file.
 * Kept outside `AiPanel.tsx` so `panelWiring.test.ts` stays clean.
 */
export async function extractTextFromSpecFile(
  file: File,
): Promise<{ label: string; text: string; pages: number }> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".zip")) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const pkg = await parseSubmittalPackageZip(buf);
    const review = formatSubmittalPackageForReview(pkg);
    return {
      label: `${file.name} (Draft .zip)`,
      text: review.text,
      pages: review.pages,
    };
  }
  if (lower.endsWith(".amspec") || lower.endsWith(".json")) {
    const rawText = await file.text();
    try {
      const parsed: unknown = JSON.parse(rawText);
      const specDoc = parseSpecDocument(parsed);
      if (specDoc) {
        return {
          label: `${file.name} (.amspec)`,
          text: formatSpecDocumentAsText(specDoc).slice(0, 24000),
          pages: specDoc.items.length,
        };
      }
      const manifest = parseSpecManifest(parsed);
      if (manifest) {
        const findings = specManifestFindings(manifest);
        const summary = findings.length
          ? `\n\nManifest Findings (${findings.length}):\n${findings.map((f) => `- [${f.severity}] ${f.title}: ${f.drawingEvidence}`).join("\n")}`
          : "";
        return {
          label: `${file.name} (SpecManifest)`,
          text: `${formatSpecManifestAsText(manifest)}${summary}`.slice(0, 24000),
          pages: manifest.assigned.length,
        };
      }
    } catch {
      // Fall back to raw text when file isn't valid JSON.
    }
    return { label: file.name, text: rawText.slice(0, 24000), pages: 1 };
  }
  if (!lower.endsWith(".pdf")) {
    const text = await file.text();
    return { label: file.name, text: text.slice(0, 24000), pages: 1 };
  }
  const buf = await file.arrayBuffer();
  const renderer = new PdfJsRenderer();
  try {
    await renderer.load(buf);
    const total = renderer.pageCount();
    const limit = Math.min(total, 25);
    const chunks: string[] = [];
    for (let p = 0; p < limit; p++) {
      const pageText = await renderer.getPageText(p);
      if (pageText.trim()) chunks.push(`[p.${p + 1}] ${pageText}`);
    }
    return { label: file.name, text: chunks.join("\n\n").slice(0, 24000), pages: total };
  } finally {
    renderer.destroy();
  }
}

async function readSheetText(docId: string, page: number): Promise<string> {
  const parts: string[] = [];
  const rt = docRegistry.get(docId);
  if (rt) {
    try {
      const pageText = await rt.renderer.getPageText(page);
      if (pageText.trim()) parts.push(pageText.trim());
    } catch {
      // Fallback to markup text when renderer text extraction is unavailable.
    }
  }
  const markups = useSceneStore.getState().scenes[docId]?.markups ?? [];
  for (const m of markups) {
    if (m.page !== page) continue;
    const txt = "text" in m && typeof m.text === "string" ? m.text : "";
    const line = [m.subject, txt, m.comments].filter((v) => typeof v === "string" && v.trim()).join(" — ");
    if (line) parts.push(line);
  }
  return parts.join("\n").slice(0, 12000);
}

/** Gather sheet text across active sheet, all open documents (up to 12), or the active Set. */
export async function getMultiSheetTextsForCrossCheck(
  scope: "sheet" | "openDocs" | "set",
): Promise<MultiSheetSpecInput[]> {
  const docState = useDocumentsStore.getState();
  const active = docState.getActive();
  if (scope === "sheet") {
    if (!active) return [];
    const label = resolvePageLabel(active.id, active.currentPage, null) ?? `${active.name} p.${active.currentPage + 1}`;
    return [{ docId: active.id, page: active.currentPage, sheetLabel: label, sheetText: await readSheetText(active.id, active.currentPage) }];
  }

  if (scope === "set") {
    const entries = orderedSetEntries();
    if (entries.length > 0) {
      const results: MultiSheetSpecInput[] = [];
      for (const entry of entries.slice(0, 12)) {
        const openDoc = docState.documents.find(
          (d) =>
            (entry.docId && d.id === entry.docId) ||
            d.name.toLowerCase() === entry.fileName.toLowerCase() ||
            (entry.path && d.path === entry.path),
        );
        if (!openDoc) continue;
        const page = entry.pageIndex;
        const label =
          entry.pageLabel ||
          resolvePageLabel(openDoc.id, page, null) ||
          entry.fileName.replace(/\.pdf$/i, "");
        results.push({ docId: openDoc.id, page, sheetLabel: label, sheetText: await readSheetText(openDoc.id, page) });
      }
      if (results.length > 0) return results;
    }
  }

  const results: MultiSheetSpecInput[] = [];
  for (const d of docState.documents.slice(0, 12)) {
    const label = resolvePageLabel(d.id, d.currentPage, null) ?? `${d.name.replace(/\.pdf$/i, "")} p.${d.currentPage + 1}`;
    results.push({ docId: d.id, page: d.currentPage, sheetLabel: label, sheetText: await readSheetText(d.id, d.currentPage) });
  }
  return results;
}

/** Gather up to 40 sheets across the active document, open documents, or active Set for Sheet QA audit. */
export async function getSheetsForQaAudit(
  scope: "sheet" | "openDocs" | "set",
): Promise<MultiSheetSpecInput[]> {
  const MAX_PAGES = 40;
  const docState = useDocumentsStore.getState();
  const active = docState.getActive();
  const results: MultiSheetSpecInput[] = [];

  if (scope === "sheet") {
    if (!active) return [];
    const total = Math.min(Math.max(1, active.pageCount || 1), MAX_PAGES);
    for (let p = 0; p < total; p++) {
      const label = resolvePageLabel(active.id, p, null) ?? `${active.name.replace(/\.pdf$/i, "")} p.${p + 1}`;
      results.push({ docId: active.id, page: p, sheetLabel: label, sheetText: await readSheetText(active.id, p) });
    }
    return results;
  }

  if (scope === "set") {
    const entries = orderedSetEntries();
    if (entries.length > 0) {
      for (const entry of entries.slice(0, MAX_PAGES)) {
        const openDoc = docState.documents.find(
          (d) =>
            (entry.docId && d.id === entry.docId) ||
            d.name.toLowerCase() === entry.fileName.toLowerCase() ||
            (entry.path && d.path === entry.path),
        );
        if (!openDoc) continue;
        const page = entry.pageIndex;
        const label =
          entry.pageLabel ||
          resolvePageLabel(openDoc.id, page, null) ||
          `${entry.fileName.replace(/\.pdf$/i, "")} p.${page + 1}`;
        results.push({ docId: openDoc.id, page, sheetLabel: label, sheetText: await readSheetText(openDoc.id, page) });
      }
      if (results.length > 0) return results;
    }
  }

  for (const d of docState.documents) {
    if (results.length >= MAX_PAGES) break;
    const total = Math.min(Math.max(1, d.pageCount || 1), MAX_PAGES - results.length);
    for (let p = 0; p < total; p++) {
      const label = resolvePageLabel(d.id, p, null) ?? `${d.name.replace(/\.pdf$/i, "")} p.${p + 1}`;
      results.push({ docId: d.id, page: p, sheetLabel: label, sheetText: await readSheetText(d.id, p) });
    }
  }
  return results;
}

/** Export Submittal Compliance Matrix findings as `.xlsx` or `.pdf` via save picker. */
export async function exportComplianceMatrixToDisk(
  format: "xlsx" | "pdf",
  input: import("../engine/ai/complianceMatrixExport").ComplianceMatrixExportInput,
): Promise<string | null> {
  const { buildComplianceMatrixPdf, exportComplianceMatrixXlsx } = await import(
    "../engine/ai/complianceMatrixExport"
  );
  const { pickSaveAnyFile, writeFileBytes } = await import("../ipc/commands");
  const base = (input.title || "compliance-matrix").replace(/[^a-zA-Z0-9._-]+/g, "_");
  const target = await pickSaveAnyFile(`${base}.${format}`);
  if (!target) return null;
  if (format === "xlsx") {
    const bytes = exportComplianceMatrixXlsx(input);
    await writeFileBytes(
      target,
      bytes,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  } else {
    const bytes = await buildComplianceMatrixPdf(input);
    await writeFileBytes(target, bytes, "application/pdf");
  }
  return target;
}

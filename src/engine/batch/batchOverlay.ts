import { PDFDocument } from "pdf-lib";
import { describeWriteFailure } from "../documents/encryption";
import { buildOverlayPdf, type OverlayLayer } from "../pages/overlay";
import type { BatchInput, BatchOutput } from "./batch";

/**
 * Batch Overlay (Feature_list.md §382).
 *
 * *"The Batch Overlay tool creates an overlay comparison for multiple files or a
 * multi-page file."*
 *
 * ⚠ **That sentence describes TWO input shapes, and both are built.** "Multiple
 * files" and "a multi-page file" are not two ways of saying the same thing —
 * they produce different overlays, and reading it as one would silently drop
 * half the feature:
 *
 * - **Several files** → one layer per FILE, overlaid page by page. Output page 1
 *   carries page 1 of every file, page 2 carries page 2, and so on. This is the
 *   drawing-set case: three issues of the same sheet set, stacked.
 * - **One multi-page file** → one layer per PAGE, all onto a single output page.
 *   This is the single-sheet case: a drawing whose revisions were bound into one
 *   file, or a set of trade drawings for the same floor.
 *
 * The mode follows from the input, because there is nothing to choose: one file
 * cannot be overlaid against other files, and several files each have their own
 * pages. Asking would be asking the user to restate what they already picked.
 *
 * ⚠ This is orchestration only. `engine/pages/overlay.ts` does the PDF work and
 * deliberately takes N layers rather than two, precisely so this needed no
 * change to it — see the flush hazard documented there, which is the part that
 * actually bites.
 *
 * ⚠ Batch rules, as everywhere else: never writes over its input, and a file
 * that fails is REPORTED rather than skipped.
 */

export interface BatchOverlayOptions {
  /**
   * Output filename stem. ⚠ A batch overlay produces ONE file from many, unlike
   * every other batch op, so it cannot name its output after "the input".
   */
  name?: string;
}

export interface BatchOverlayResult {
  /** Zero or one file — an overlay is a single document by definition. */
  files: BatchOutput[];
  /** Layer names in order, bottom first. */
  layers: string[];
  /** "files" (a layer per file) or "pages" (a layer per page of one file). */
  mode: "files" | "pages";
  pageCount: number;
  /** Inputs that could not be read at all, with the reason. */
  failed: { input: string; error: string }[];
  /** Layers short of the longest, so an asymmetric set is never silently padded. */
  shortLayers: { layer: string; missingPages: number }[];
}

/** Page count without keeping the document around. */
async function pageCountOf(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPageCount();
}

const stem = (name: string): string => name.replace(/\.pdf$/i, "") || "document";

/**
 * Run a batch overlay over `inputs`.
 *
 * ⚠ **A failed file does not take the run down**, but it does change the answer:
 * an overlay of three issues with one unreadable is an overlay of two, and
 * saying so is the difference between a result and a wrong result. The failures
 * come back beside the output rather than as an exception.
 */
export async function runBatchOverlay(
  inputs: readonly BatchInput[],
  opts: BatchOverlayOptions = {},
  onProgress?: (index: number, total: number, name: string) => void,
  signal?: AbortSignal,
): Promise<BatchOverlayResult> {
  const failed: { input: string; error: string }[] = [];
  const readable: { input: BatchInput; pages: number }[] = [];

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    if (signal?.aborted) {
      failed.push({ input: input.name, error: "cancelled" });
      break;
    }
    onProgress?.(i, inputs.length, input.name);
    try {
      readable.push({ input, pages: await pageCountOf(input.bytes) });
    } catch (e) {
      failed.push({ input: input.name, error: describeWriteFailure(e) });
    }
  }
  if (signal?.aborted) {
    return { files: [], layers: [], mode: "files", pageCount: 0, failed, shortLayers: [] };
  }

  // ⚠ Decided from what could actually be READ, not from what was picked. Two
  // files where one is corrupt is a one-file run, and treating it as the
  // multiple-files case would then fail with "needs at least two sources" —
  // an error about the wrong thing.
  const mode: "files" | "pages" = readable.length >= 2 ? "files" : "pages";

  let layers: OverlayLayer[];
  if (mode === "files") {
    layers = readable.map((r) => ({
      name: r.input.name,
      bytes: r.input.bytes,
      pages: Array.from({ length: r.pages }, (_, i) => i),
    }));
  } else {
    const only = readable[0];
    if (!only) {
      return { files: [], layers: [], mode, pageCount: 0, failed, shortLayers: [] };
    }
    if (only.pages < 2) {
      failed.push({
        input: only.input.name,
        // Said plainly: one single-page file is not an overlay of anything, and
        // an empty output folder with no explanation is the worst answer.
        error: "an overlay needs either two files or one file with two or more pages",
      });
      return { files: [], layers: [], mode, pageCount: 0, failed, shortLayers: [] };
    }
    // ⚠ Each PAGE becomes its own layer, so they must be named per page — the
    // file name alone would give a Layers panel of identical rows.
    layers = Array.from({ length: only.pages }, (_, i) => ({
      name: `${stem(only.input.name)} — page ${i + 1}`,
      bytes: only.input.bytes,
      pages: [i],
    }));
  }

  if (layers.length < 2) {
    if (!failed.length) {
      failed.push({
        input: inputs[0]?.name ?? "(nothing)",
        error: "an overlay needs either two files or one file with two or more pages",
      });
    }
    return { files: [], layers: [], mode, pageCount: 0, failed, shortLayers: [] };
  }

  const res = await buildOverlayPdf(layers);
  const outName = `${opts.name?.trim() || defaultName(readable.map((r) => r.input.name), mode)}.pdf`;

  return {
    files: [{ name: outName, bytes: res.bytes }],
    layers: res.layers,
    mode,
    pageCount: res.pageCount,
    failed,
    shortLayers: res.shortLayers,
  };
}

/**
 * Name the single output.
 *
 * ⚠ Names it after the INPUTS rather than something generic. A folder that
 * accumulates `overlay.pdf`, `overlay (1).pdf` from three runs is unusable a
 * week later, and this is a review artefact people keep.
 */
function defaultName(names: readonly string[], mode: "files" | "pages"): string {
  if (mode === "pages") return `${stem(names[0] ?? "document")} (pages overlay)`;
  const stems = names.map(stem);
  if (stems.length === 2) return `${stems[0]} + ${stems[1]} (overlay)`;
  return `${stems[0]} + ${stems.length - 1} more (overlay)`;
}

/** One line for the results panel. */
export function summarizeOverlay(r: BatchOverlayResult): string {
  if (!r.files.length) {
    return r.failed.length
      ? `No overlay produced — ${r.failed.map((f) => `${f.input}: ${f.error}`).join("; ")}`
      : "No overlay produced.";
  }
  const parts = [
    r.mode === "files"
      ? `${r.layers.length} files overlaid across ${r.pageCount} page${r.pageCount === 1 ? "" : "s"}`
      : `${r.layers.length} pages overlaid onto one`,
  ];
  // ⚠ Never summarised away — a run that skipped an unreadable issue produced a
  // different overlay from the one that was asked for.
  if (r.failed.length) parts.push(`${r.failed.length} unreadable`);
  if (r.shortLayers.length) {
    parts.push(
      `${r.shortLayers.length} layer${r.shortLayers.length === 1 ? "" : "s"} short of ${r.pageCount} pages`,
    );
  }
  return parts.join(" · ");
}

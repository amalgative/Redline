import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts } from "pdf-lib";
import { describeWriteFailure } from "../documents/encryption";
import { EMPTY_DOC_FLAGS } from "../flags/flags";
import { EMPTY_DOC_LINKS } from "../links/links";
import { EMPTY_DOC_SPACES } from "../spaces/spaces";
import { EMPTY_STITCH } from "../pages/stitchDoc";
import { remapCalibration } from "../measure/calibration";
import { captureQuantitySnapshot, computeQuantityDelta, type QuantityDeltaRow } from "../measure/quantityAudit";
import { remapToPageSubset } from "../pages/pageSubset";
import { scaleMarkupsAbout } from "../scene/transform";
import type { Markup, RectangleMarkup } from "../scene/markup";
import { addMarkupAnnotations } from "../export/pdfAnnots";
import { bakePageLabels, drawWatermark, matrixForPage } from "../export/pdf/decorations";
import { attachPayload, EMPTY_CALIBRATION, readMarkupsPayload, type MarkupsPayload } from "../export/pdf/payload";
import { stem } from "./stem";
import type { BatchFileResult, BatchInput, BatchOutput, BatchResult } from "./batch";

export interface SlipDiffPageArgs {
  oldBytes: Uint8Array;
  oldPage: number;
  newBytes: Uint8Array;
  newPage: number;
  outPage: number;
  widthPts: number;
  heightPts: number;
}

export interface BatchSlipOptions {
  /** Match files by stripped filename stem (default) or per-sheet PDF /PageLabels. */
  matchBy?: "filename" | "pageLabel";
  /** Keep replaced original sheets immediately after each new revision, stamped SUPERSEDED. */
  keepSuperseded?: boolean;
  /** Keep existing PDF annotations & editable markup payload on replaced sheets (default true). */
  preserveMarkups?: boolean;
  /** Resize replaced sheet to the replacement's page dimensions and scale preserved markups proportionally. */
  resizeToReplacement?: boolean;
  /** Automatically cloud detected visual differences on replaced pages (requires diffPage). */
  autoCloudDiffs?: boolean;
  /** Flag carried-forward markups overlapping detected diff clouds with status `Review`. */
  flagOverlappingMarkups?: boolean;
  /** Optional host-supplied page diff callback returning clouds in canonical points on `outPage`. */
  diffPage?: (args: SlipDiffPageArgs) => Promise<RectangleMarkup[]>;
}

export interface PageReplacementPlan {
  targetPage: number;
  replacement: BatchInput;
  replacementPage: number;
}

export interface SlipPageResize {
  oldWidth: number;
  oldHeight: number;
  newWidth: number;
  newHeight: number;
}

export interface SlipSheetResult {
  bytes: Uint8Array;
  replaced: number;
  kept: number;
  supersededAdded: number;
  cloudsAdded: number;
  quantityDelta?: QuantityDeltaRow[];
  quantityBaselineLabel?: string;
}

/**
 * Proportionally scale preserved markups on pages whose replacement sheets changed
 * dimensions so markups stay registered cleanly after slip-sheeting.
 */
export function transformMarkupsForPageResize(
  markups: readonly Markup[],
  resizes: ReadonlyMap<number, SlipPageResize>,
): Markup[] {
  if (resizes.size === 0 || markups.length === 0) return [...markups];
  return markups.map((m) => {
    const r = resizes.get(m.page);
    if (!r || r.oldWidth <= 0 || r.oldHeight <= 0) return m;
    const sx = r.newWidth / r.oldWidth;
    const sy = r.newHeight / r.oldHeight;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || (Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4)) {
      return m;
    }
    return scaleMarkupsAbout([m], { x: 0, y: 0 }, sx, sy)[0] ?? m;
  });
}

function decodePdfText(val: unknown): string {
  if (val instanceof PDFString || val instanceof PDFHexString) return val.decodeText();
  if (val instanceof PDFName) return val.decodeText();
  return "";
}

function toRoman(num: number): string {
  if (num <= 0) return String(num);
  const table: [number, string][] = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"],
    [100, "C"], [90, "XC"], [50, "L"], [40, "XL"],
    [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let rem = num;
  let out = "";
  for (const [v, sym] of table) {
    while (rem >= v) {
      out += sym;
      rem -= v;
    }
  }
  return out;
}

function toAlpha(num: number): string {
  if (num <= 0) return "";
  let n = num;
  let out = "";
  while (n > 0) {
    n--;
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26);
  }
  return out;
}

function formatNumberStyle(n: number, style: string | undefined): string {
  switch (style) {
    case "D": return String(n);
    case "R": return toRoman(n);
    case "r": return toRoman(n).toLowerCase();
    case "A": return toAlpha(n);
    case "a": return toAlpha(n).toLowerCase();
    default: return "";
  }
}

/**
 * Parse ISO 32000-1 §12.4.2 `/PageLabels` number tree from a `PDFDocument`.
 * Returns `null` per page when no custom label range covers that index.
 */
export function readPdfPageLabels(doc: PDFDocument): (string | null)[] {
  const count = doc.getPageCount();
  const out: (string | null)[] = new Array(count).fill(null);
  const root = doc.catalog.lookup(PDFName.of("PageLabels"));
  if (!(root instanceof PDFDict)) return out;

  const ranges: { start: number; prefix: string; style?: string; first: number }[] = [];
  const walk = (node: PDFDict): void => {
    const nums = doc.context.lookup(node.get(PDFName.of("Nums")));
    if (nums instanceof PDFArray) {
      for (let i = 0; i + 1 < nums.size(); i += 2) {
        const key = doc.context.lookup(nums.get(i));
        const dict = doc.context.lookup(nums.get(i + 1));
        if (key instanceof PDFNumber && dict instanceof PDFDict) {
          const prefix = decodePdfText(doc.context.lookup(dict.get(PDFName.of("P"))));
          const sObj = doc.context.lookup(dict.get(PDFName.of("S")));
          const style = sObj instanceof PDFName ? sObj.decodeText() : undefined;
          const stObj = doc.context.lookup(dict.get(PDFName.of("St")));
          const first = stObj instanceof PDFNumber ? stObj.asNumber() : 1;
          ranges.push({ start: key.asNumber(), prefix, style, first });
        }
      }
    }
    const kids = doc.context.lookup(node.get(PDFName.of("Kids")));
    if (kids instanceof PDFArray) {
      for (let i = 0; i < kids.size(); i++) {
        const child = doc.context.lookup(kids.get(i));
        if (child instanceof PDFDict) walk(child);
      }
    }
  };
  walk(root);
  if (!ranges.length) return out;
  ranges.sort((a, b) => a.start - b.start);

  for (let p = 0; p < count; p++) {
    let active: (typeof ranges)[number] | undefined;
    for (const r of ranges) {
      if (r.start <= p) active = r;
      else break;
    }
    if (!active) continue;
    const numStr = formatNumberStyle(active.first + (p - active.start), active.style);
    const label = `${active.prefix}${numStr}`.trim();
    out[p] = label || null;
  }
  return out;
}

/**
 * Normalize a replacement PDF buffer so pages without `/Contents` (annotation-only
 * sheets) carry an empty array before `doc.embedPdf` reads them.
 */
async function prepareEmbeddablePages(
  replacementBytes: Uint8Array,
  pageIndices: readonly number[],
): Promise<Uint8Array> {
  const src = await PDFDocument.load(replacementBytes, { updateMetadata: false });
  const srcPages = src.getPages();
  let contentless = 0;
  for (const idx of pageIndices) {
    const p = srcPages[idx];
    if (p && !p.node.get(PDFName.of("Contents"))) {
      p.node.set(PDFName.of("Contents"), PDFArray.withContext(src.context));
      contentless++;
    }
  }
  return contentless ? await src.save() : replacementBytes;
}

/**
 * Apply explicit page replacements to `targetBytes`, supporting `keepSuperseded`,
 * `preserveMarkups`, payload page-index remapping, and optional `autoCloudDiffs`.
 */
export async function slipSheetDocument(
  targetBytes: Uint8Array,
  plan: readonly PageReplacementPlan[],
  opts: BatchSlipOptions = {},
): Promise<SlipSheetResult> {
  const preserveMarkups = opts.preserveMarkups ?? true;
  const keepSuperseded = opts.keepSuperseded ?? false;

  const doc = await PDFDocument.load(targetBytes, { updateMetadata: false });
  const origPageCount = doc.getPageCount();
  if (origPageCount === 0 || plan.length === 0) {
    return { bytes: await doc.save(), replaced: 0, kept: origPageCount, supersededAdded: 0, cloudsAdded: 0 };
  }

  const origLabels = readPdfPageLabels(doc);
  const hadLabels = origLabels.some((l) => l !== null && l.trim().length > 0);
  const existingPayload = await readMarkupsPayload(targetBytes);

  // Dedupe plan by targetPage (first wins) and group embed calls per replacement byte buffer.
  const planByTargetPage = new Map<number, PageReplacementPlan>();
  for (const item of plan) {
    if (item.targetPage >= 0 && item.targetPage < origPageCount && !planByTargetPage.has(item.targetPage)) {
      planByTargetPage.set(item.targetPage, item);
    }
  }
  const orderedPlan = [...planByTargetPage.values()].sort((a, b) => a.targetPage - b.targetPage);
  if (!orderedPlan.length) {
    return { bytes: await doc.save(), replaced: 0, kept: origPageCount, supersededAdded: 0, cloudsAdded: 0 };
  }

  const byBytes = new Map<Uint8Array, number[]>();
  for (const item of orderedPlan) {
    const list = byBytes.get(item.replacement.bytes) ?? [];
    if (!list.includes(item.replacementPage)) list.push(item.replacementPage);
    byBytes.set(item.replacement.bytes, list);
  }

  const embeddedBySource = new Map<Uint8Array, Map<number, Awaited<ReturnType<PDFDocument["embedPdf"]>>[number]>>();
  for (const [repBytes, repIndices] of byBytes) {
    const embedBytes = await prepareEmbeddablePages(repBytes, repIndices);
    const embeddedList = await doc.embedPdf(embedBytes, repIndices);
    const m = new Map<number, (typeof embeddedList)[number]>();
    repIndices.forEach((pi, k) => m.set(pi, embeddedList[k]!));
    embeddedBySource.set(repBytes, m);
  }

  // Replace content on matched target pages (preserving or clearing existing /Annots).
  const pagesBeforeInsert = doc.getPages();
  const pageResizes = new Map<number, SlipPageResize>();
  for (const item of orderedPlan) {
    const page = pagesBeforeInsert[item.targetPage]!;
    const emb = embeddedBySource.get(item.replacement.bytes)?.get(item.replacementPage);
    if (!emb) continue;
    page.node.set(PDFName.of("Contents"), PDFArray.withContext(doc.context));
    if (!preserveMarkups) {
      page.node.delete(PDFName.of("Annots"));
    }
    const box = page.getCropBox();
    if (opts.resizeToReplacement && (Math.abs(emb.width - box.width) > 0.5 || Math.abs(emb.height - box.height) > 0.5)) {
      pageResizes.set(item.targetPage, {
        oldWidth: box.width,
        oldHeight: box.height,
        newWidth: emb.width,
        newHeight: emb.height,
      });
      page.setMediaBox(0, 0, emb.width, emb.height);
      page.setCropBox(0, 0, emb.width, emb.height);
      page.drawPage(emb, { x: 0, y: 0, width: emb.width, height: emb.height });
    } else {
      page.drawPage(emb, { x: box.x, y: box.y, width: box.width, height: box.height });
    }
  }

  // Track where every original page ends up (`subsetIndices[outIdx] = origIdx`, `-1` for superseded archival slot).
  const subsetIndices: number[] = Array.from({ length: origPageCount }, (_, i) => i);
  const outPageLabels: (string | null)[] = origLabels.map((l, i) => l ?? String(i + 1));
  let supersededAdded = 0;

  if (keepSuperseded) {
    const origDoc = await PDFDocument.load(targetBytes, { updateMetadata: false });
    const font = await doc.embedFont(StandardFonts.HelveticaBold);
    const indicesToCopy = orderedPlan.map((p) => p.targetPage);
    const copiedPages = await doc.copyPages(origDoc, indicesToCopy);

    // Insert from back to front so earlier indices stay valid while splicing.
    for (let i = orderedPlan.length - 1; i >= 0; i--) {
      const origPage = orderedPlan[i]!.targetPage;
      const archivalPage = copiedPages[i]!;
      // Strip editable annotations from archival superseded copies so reviewers never see duplicate markups.
      archivalPage.node.delete(PDFName.of("Annots"));
      const insertAt = origPage + 1;
      doc.insertPage(insertAt, archivalPage);
      drawWatermark(
        doc.getPages()[insertAt]!,
        { text: "SUPERSEDED", color: "#dc2626", opacity: 0.35, rotation: 45, fontSize: 64 },
        0,
        font,
      );
      subsetIndices.splice(insertAt, 0, -1);
      const baseLabel = origLabels[origPage]?.trim() || String(origPage + 1);
      outPageLabels.splice(insertAt, 0, `${baseLabel} (Superseded)`);
      supersededAdded++;
    }
    if (hadLabels || supersededAdded > 0) {
      bakePageLabels(doc, outPageLabels);
    }
  }

  // Remap existing editable payload (`amalgative-markups.json`) onto the output page indices.
  const origToOut = new Map<number, number>();
  subsetIndices.forEach((srcIdx, outIdx) => {
    if (srcIdx >= 0 && !origToOut.has(srcIdx)) origToOut.set(srcIdx, outIdx);
  });

  const replacedSet = new Set(orderedPlan.map((p) => p.targetPage));
  let quantityDelta: QuantityDeltaRow[] | undefined;
  let quantityBaselineLabel: string | undefined;
  let nextPayload: MarkupsPayload | null = existingPayload
    ? (() => {
        const filteredMarkups = preserveMarkups
          ? existingPayload.markups
          : existingPayload.markups.filter((m) => !replacedSet.has(m.page));
        const { data } = remapToPageSubset(
          {
            markups: filteredMarkups,
            flags: existingPayload.flags,
            links: existingPayload.links,
            spaces: existingPayload.spaces,
            stitch: existingPayload.stitch,
          },
          subsetIndices,
        );
        const remappedResizes = new Map<number, SlipPageResize>();
        for (const [origIdx, resize] of pageResizes) {
          const outIdx = origToOut.get(origIdx);
          if (outIdx !== undefined) remappedResizes.set(outIdx, resize);
        }
        const transformedMarkups = transformMarkupsForPageResize(data.markups ?? [], remappedResizes);
        const remappedCalibration = remapCalibration(existingPayload.calibration, (old) => origToOut.get(old) ?? null);
        const preSlipSnap =
          existingPayload.markups.length > 0
            ? captureQuantitySnapshot({
                label: `Pre Slip-Sheet (${orderedPlan.length} sheet${orderedPlan.length === 1 ? "" : "s"})`,
                reason: "slip-sheet",
                markups: existingPayload.markups,
                calibration: existingPayload.calibration,
              })
            : null;
        if (preSlipSnap) {
          const postSlipSnap = captureQuantitySnapshot({
            label: `Post Slip-Sheet (${orderedPlan.length} sheet${orderedPlan.length === 1 ? "" : "s"})`,
            reason: "slip-sheet",
            markups: transformedMarkups,
            calibration: remappedCalibration,
          });
          quantityDelta = computeQuantityDelta(preSlipSnap, postSlipSnap).filter((d) => d.status !== "unchanged");
          quantityBaselineLabel = preSlipSnap.label;
        }
        const nextSnapshots = [
          ...(existingPayload.quantitySnapshots ?? []),
          ...(preSlipSnap && preserveMarkups ? [preSlipSnap] : []),
        ];
        return {
          ...existingPayload,
          markups: transformedMarkups,
          flags: data.flags ?? EMPTY_DOC_FLAGS,
          links: data.links ?? EMPTY_DOC_LINKS,
          spaces: data.spaces ?? EMPTY_DOC_SPACES,
          stitch: data.stitch ?? EMPTY_STITCH,
          calibration: remappedCalibration,
          ...(nextSnapshots.length ? { quantitySnapshots: nextSnapshots } : {}),
        };
      })()
    : null;

  // Optional auto-clouding on replaced pages.
  let cloudsAdded = 0;
  if (opts.autoCloudDiffs && opts.diffPage) {
    const finalPages = doc.getPages();
    const addedClouds: RectangleMarkup[] = [];
    for (const item of orderedPlan) {
      const outIdx = origToOut.get(item.targetPage);
      if (outIdx === undefined) continue;
      const outPage = finalPages[outIdx]!;
      const cb = outPage.getCropBox();
      const clouds = await opts.diffPage({
        oldBytes: targetBytes,
        oldPage: item.targetPage,
        newBytes: item.replacement.bytes,
        newPage: item.replacementPage,
        outPage: outIdx,
        widthPts: cb.width,
        heightPts: cb.height,
      });
      if (!clouds.length) continue;
      const normalized = clouds.map((c) => ({ ...c, page: outIdx }));
      await addMarkupAnnotations(doc, outPage, normalized, {
        matrix: matrixForPage(outPage, outPage.getRotation().angle),
      });
      addedClouds.push(...normalized);
      cloudsAdded += normalized.length;
    }
    if (addedClouds.length) {
      if (nextPayload) {
        let baseMarkups = nextPayload.markups;
        if (opts.flagOverlappingMarkups) {
          baseMarkups = baseMarkups.map((m) => {
            if ("x" in m && "width" in m && "y" in m && "height" in m) {
              const mx0 = (m as RectangleMarkup).x;
              const my0 = (m as RectangleMarkup).y;
              const mx1 = mx0 + (m as RectangleMarkup).width;
              const my1 = my0 + (m as RectangleMarkup).height;
              const hits = addedClouds.some(
                (c) =>
                  c.page === m.page &&
                  mx0 < c.x + c.width + 6 &&
                  mx1 > c.x - 6 &&
                  my0 < c.y + c.height + 6 &&
                  my1 > c.y - 6,
              );
              if (hits) {
                const tag = "[Slip-sheet conflict]";
                const prev = m.comments ?? "";
                return {
                  ...m,
                  status: "Review",
                  comments: prev.includes(tag) ? prev : prev ? `${prev}\n${tag}` : tag,
                } as Markup;
              }
            }
            return m;
          });
        }
        nextPayload = { ...nextPayload, markups: [...baseMarkups, ...addedClouds] };
      } else {
        nextPayload = {
          markups: addedClouds,
          layers: [],
          activeLayerId: null,
          calibration: EMPTY_CALIBRATION,
          flags: EMPTY_DOC_FLAGS,
          links: EMPTY_DOC_LINKS,
          spaces: EMPTY_DOC_SPACES,
          stitch: EMPTY_STITCH,
          xfdfVault: [],
        };
      }
    }
  }

  if (nextPayload) {
    await attachPayload(doc, nextPayload);
  }

  const outBytes = await doc.save();
  return {
    bytes: outBytes,
    replaced: orderedPlan.length,
    kept: origPageCount - orderedPlan.length,
    supersededAdded,
    cloudsAdded,
    ...(quantityDelta ? { quantityDelta } : {}),
    ...(quantityBaselineLabel ? { quantityBaselineLabel } : {}),
  };
}

const normSheetKey = (s: string): string => s.trim().toLowerCase();

/**
 * Pair targets & replacements by PDF `/PageLabels` (falling back to revision-stripped
 * filename stem for 1-page files without custom labels) across multi-page or single-sheet sets.
 */
export async function runSlipSheetByPageLabel(
  targets: readonly BatchInput[],
  replacements: readonly BatchInput[],
  baseOf: (name: string) => string,
  opts: BatchSlipOptions,
  onProgress?: (index: number, name: string) => void,
): Promise<BatchResult> {
  type RepEntry = { file: BatchInput; page: number; key: string; used: boolean };
  const repByKey = new Map<string, RepEntry>();
  const allRepEntries: RepEntry[] = [];

  for (const r of replacements) {
    const doc = await PDFDocument.load(r.bytes, { updateMetadata: false });
    const count = doc.getPageCount();
    const labels = readPdfPageLabels(doc);
    for (let p = 0; p < count; p++) {
      const raw = (labels[p] ?? "").trim() || (count === 1 ? baseOf(r.name) : "");
      if (!raw) continue;
      const key = normSheetKey(raw);
      const entry: RepEntry = { file: r, page: p, key, used: false };
      allRepEntries.push(entry);
      if (!repByKey.has(key)) repByKey.set(key, entry);
    }
  }

  const files: BatchOutput[] = [];
  const results: BatchFileResult[] = [];
  const quantityDeltas: QuantityDeltaRow[] = [];

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i]!;
    onProgress?.(i, target.name);
    try {
      const doc = await PDFDocument.load(target.bytes, { updateMetadata: false });
      const count = doc.getPageCount();
      const labels = readPdfPageLabels(doc);
      const plan: PageReplacementPlan[] = [];
      for (let p = 0; p < count; p++) {
        const raw = (labels[p] ?? "").trim() || (count === 1 ? baseOf(target.name) : "");
        if (!raw) continue;
        const hit = repByKey.get(normSheetKey(raw));
        if (hit) {
          hit.used = true;
          plan.push({ targetPage: p, replacement: hit.file, replacementPage: hit.page });
        }
      }
      if (!plan.length) {
        results.push({ input: target.name, outputs: [], error: "no replacement with a matching sheet label or name" });
        continue;
      }
      const r = await slipSheetDocument(target.bytes, plan, opts);
      const outName = `${stem(target.name)}.pdf`;
      files.push({ name: outName, bytes: r.bytes });
      const notes: string[] = [];
      if (r.kept) notes.push(`${r.replaced} page(s) replaced, ${r.kept} left as they were`);
      if (r.supersededAdded) notes.push(`${r.supersededAdded} superseded kept`);
      if (r.cloudsAdded) notes.push(`${r.cloudsAdded} diff cloud(s) added`);
      if (r.quantityDelta?.length) {
        quantityDeltas.push(...r.quantityDelta);
        notes.push(`${r.quantityDelta.length} quantity delta(s)`);
      }
      results.push({
        input: target.name,
        outputs: [outName],
        ...(r.kept ? { error: notes.join("; ") } : notes.length ? { note: notes.join("; ") } : {}),
      });
    } catch (e) {
      results.push({ input: target.name, outputs: [], error: describeWriteFailure(e) });
    }
  }

  const usedFiles = new Set(allRepEntries.filter((e) => e.used).map((e) => e.file.name));
  for (const r of replacements) {
    if (!usedFiles.has(r.name)) {
      results.push({ input: r.name, outputs: [], error: "this revision matched no sheet in the set" });
    }
  }

  return { files, results, ...(quantityDeltas.length ? { quantityDeltas } : {}) };
}

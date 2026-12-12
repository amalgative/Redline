import {
  PDFArray, PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, degrees,
  popGraphicsState, pushGraphicsState, rgb,
} from "pdf-lib";
import {
  applyMatrix, canonicalSize, canonicalToUser, isIdentity, normalizeQuarter, type PdfBox,
} from "../export/pageTransform";
import { pageRangeIsParseable, parsePageRange, splitByFileSize, splitByPageCount } from "../export/pageOps";
import { MIN_CROP } from "../pages/crop";
import { exportAnnotatedPdf, finishPageSubset, readMarkupsPayload } from "../export/exportPdf";
import { describeSubsetLosses, remapToPageSubset, subsetLostAnything } from "../pages/pageSubset";
import { composePrint } from "../print/compose";
import { describeScaling, type PrintJob } from "../print/job";
import { describeWriteFailure } from "../documents/encryption";
import { winAnsiSafe } from "../export/winAnsi";
import { EMPTY_DOC_FLAGS } from "../flags/flags";
import { isEmptyWatermark, type WatermarkConfig } from "../watermark/watermark";
import { getSymbol, symbolSize } from "../symbols/symbols";
import type { Markup } from "../scene/markup";
import { detectPattern } from "../sets/revisions";
import {
  isEmptyHeaderFooter, slotPosition, slotsForPage,
  type HeaderCtx, type HeaderFooterConfig,
} from "../headers/headers";

/**
 * Batch operations over MANY FILES (Feature_list.md §364-390, the Automate menu).
 *
 * ⚠ **"Batch" here means several PDFs, not several pages.** Every entry in that
 * menu is phrased "…of multiple PDFs" / "a group of documents", and the Tools
 * menu's stubs were written against it. That is the whole reason these are not
 * simply the Document-menu commands with a loop around them: the single-document
 * ops run against the OPEN document's live scene and page model, while a batch
 * runs against files on disk that were never opened, have no scene, and must not
 * be modified.
 *
 * So a batch operation is a pure function from bytes to bytes, and this module
 * holds no UI, no store and no filesystem access — the caller reads and writes.
 *
 * ⚠ **A batch NEVER writes over its input.** §368 says Split creates new
 * documents "without altering the original", and the same rule is applied to all
 * of them: results go to a caller-chosen directory. Silently rewriting a folder
 * of drawings is not recoverable.
 *
 * ⚠ **A file that fails is REPORTED, never skipped.** A batch that quietly drops
 * the two encrypted files out of forty looks exactly like a batch that worked.
 */

/** One input file: bytes plus the name to base outputs on. */
export interface BatchInput {
  /** Display name / filename stem source, e.g. "A-101.pdf". */
  name: string;
  bytes: Uint8Array;
}

/** One file the batch produced, for the caller to write. */
export interface BatchOutput {
  /** Filename only — the caller joins it to the chosen directory. */
  name: string;
  bytes: Uint8Array;
}

/** What happened to one input. */
export interface BatchFileResult {
  input: string;
  /** Files produced from it (usually one; Split produces several). */
  outputs: string[];
  /** Present when the file could not be processed at all. */
  error?: string;
  /**
   * A non-failure outcome worth stating — "no differences", "no sheet
   * references found".
   *
   * ⚠ Separate from `error` on purpose. Both mean "this file produced nothing",
   * and both were being reported through `error`, which renders them as
   * FAILURES. On Batch Compare that is the exact inversion of the truth: two
   * identical sheets are the answer the feature exists to give, and showing them
   * as errors would train the user to distrust a clean run.
   */
  note?: string;
}

export interface BatchResult {
  files: BatchOutput[];
  results: BatchFileResult[];
}

/**
 * Strip a trailing .pdf so outputs can be renamed without doubling it.
 *
 * ⚠ Exported for `batchMacro.ts`, not for general use. Output NAMING is the one
 * thing a second runner in this directory must not decide for itself: a batch
 * that writes `A-101.pdf.pdf` for one operation and `A-101.pdf` for another is
 * two features disagreeing about the same folder.
 */
export const stem = (name: string): string => name.replace(/\.pdf$/i, "") || "document";

/* ── Which pages an op touches ───────────────────────────────────────────── */

/**
 * The pages a per-page op applies to, as 0-based indices into THIS file.
 *
 * ⚠⚠ **Blank means every page, and that is the whole of the default.** A batch
 * op that has never had a page selection is being given one; every existing
 * caller passes nothing and must keep meaning "all", so the empty string and
 * `undefined` are the same answer rather than "no pages".
 *
 * ⚠⚠ **Resolved PER FILE, and it has to be.** "Batch" here means several PDFs,
 * not several pages (see this module's header), so one range string meets a
 * different document each time round the loop: `1-3,7` is most of a 4-page file
 * and a corner of a 40-page one. `parsePageRange` clamps to the file's own
 * count, so a page past the end is DROPPED rather than clamped back onto the
 * last sheet — the distinction that parser paid for in its own comment. What
 * this cannot do is stay silent about it: the runner turns the count it gets
 * back into a per-file note, because a file where the range matched nothing
 * otherwise looks exactly like a file where it matched everything.
 */
export function scopedPages(pages: string | undefined, pageCount: number): number[] {
  const spec = (pages ?? "").trim();
  if (!spec) return Array.from({ length: pageCount }, (_, i) => i);
  return parsePageRange(spec, pageCount);
}

/** How to say a page scope in a sentence — "every page", "pages 1-3,7". */
export function describePageScope(pages: string | undefined): string {
  const spec = (pages ?? "").trim();
  return spec ? `pages ${spec}` : "every page";
}

/**
 * Why this page scope cannot be used, or null if it can.
 *
 * ⚠⚠ **A scope that names NO PAGE AT ALL must stop the run, not quietly do
 * nothing to forty files.** This was found the hard way: `pages` used to be the
 * literal `"all"`, and one call site kept passing it after the field became a
 * range. `"all"` parses to no pages, so the batch ran, wrote every file, and
 * reported success having stamped nothing — the test that caught it asserts on
 * INK, not on the run's own report, which is the only reason it was caught at
 * all. `parsePageRange` ignoring junk is right for a document; for a batch it
 * has to be refused up front.
 *
 * ⚠ A range that is valid but falls past the end of a SHORT file is not this.
 * That is the ordinary mixed-set case, it gets a note, and the file is written.
 */
export function pageScopeProblem(pages: string | undefined): string | null {
  const spec = (pages ?? "").trim();
  if (!spec || pageRangeIsParseable(spec)) return null;
  return `"${spec}" is not a page range — use page numbers like 1-3,7,12- (or leave it blank for every page)`;
}

/**
 * The per-file note for a scoped op: what it actually did to THIS file.
 *
 * ⚠ Silent when no range was given — "10 of 10 pages" against every file in a
 * forty-file report is noise, and noise is what stops the two interesting lines
 * being read.
 *
 * ⚠ A range that matched NOTHING still writes the file, unchanged, and says so.
 * It is not an error: a mixed set where some sheets are shorter than the range
 * is the ordinary case, and `BatchDialog` draws `error` as a failure cross.
 * This is the same reading `cropPagesInPlace`'s "too small to trim" note has.
 */
export function scopeNote(
  pages: string | undefined,
  done: number,
  total: number,
  verb: string,
): string | undefined {
  const spec = (pages ?? "").trim();
  if (!spec) return undefined;
  if (done === 0) {
    return `no page of "${spec}" exists in this ${total}-page file — copied unchanged`;
  }
  return `${done} of ${total} page${total === 1 ? "" : "s"} ${verb}`;
}

/* ── Rotate Pages (§366) ─────────────────────────────────────────────────── */

export type Quarter90 = 90 | 180 | 270;

/**
 * Rotate a quarter turn — every page, or the ones `pages` names.
 *
 * ⚠ **Added to the page's existing `/Rotate`, not assigned.** A drawing set is
 * routinely mixed — some sheets already ship rotated — and assigning would
 * silently straighten those while turning the rest, which reads as "the batch
 * rotated some files and not others".
 *
 * ⚠ Returns the COUNT as well as the bytes: the caller cannot recover "how many
 * pages were in range" from the output, and that number is the only thing that
 * distinguishes a range which did nothing from one which did everything.
 */
export async function rotatePagesInPlace(
  bytes: Uint8Array,
  by: Quarter90,
  pages?: string,
): Promise<{ bytes: Uint8Array; turned: number; total: number }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const all = doc.getPages();
  const targets = scopedPages(pages, all.length);
  for (const i of targets) {
    const page = all[i];
    const current = page.getRotation().angle;
    page.setRotation(degrees((((current + by) % 360) + 360) % 360));
  }
  return { bytes: await doc.save(), turned: targets.length, total: all.length };
}

/* ── Crop (§364) ─────────────────────────────────────────────────────────── */

/** Margins to trim off each edge, in points. */
export interface CropInset {
  left: number;
  bottom: number;
  right: number;
  top: number;
}

/**
 * Trim pages by a margin — every page, or the ones `pages` names.
 *
 * ⚠ **An INSET, not a rectangle.** A batch spans files whose sheets are
 * different sizes — ARCH-D next to a letter transmittal — and one absolute rect
 * would crop them to wildly different regions, or off the page entirely. A
 * margin is the only parameter that means the same thing on every sheet.
 *
 * ⚠ Applied to the page's CURRENT CropBox, which is not always its MediaBox: a
 * sheet already cropped must trim further, not jump back out to the media edge.
 * A page whose inset would leave less than {@link MIN_CROP} in either axis is
 * left ALONE and reported, rather than collapsed to a sliver.
 *
 * ⚠ **Two counts come back, and they are different facts.** `cropped` is how
 * many pages this file actually had trimmed; `skipped` is how many the range
 * NAMED and the geometry then refused. A caller that reads only one of them
 * cannot tell "the range missed this file" from "every sheet in range was too
 * small" — the two say opposite things about whether the range was right. See
 * {@link cropNote}.
 *
 * ⚠⚠ **"Top" means the top of the sheet the READER sees.** The dialog's four
 * boxes are labelled Left / Top / Right / Bottom, so the inset is in canonical
 * space and has to be mapped into user space through the page's rotation — the
 * same conversion `bakeCrop` does for the single-document crop. Applying it to
 * the raw CropBox trimmed a SIDE edge at 90°/270° and the reader's BOTTOM at
 * 180°: on `charles drive` (all 21 sheets `/Rotate 270`), "trim 300 off the top"
 * took 300 off the left instead, and a batch is the one place nobody opens the
 * output to check.
 */
export async function cropPagesInPlace(
  bytes: Uint8Array,
  inset: CropInset,
  pages?: string,
): Promise<{ bytes: Uint8Array; cropped: number; skipped: number; total: number }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const all = doc.getPages();
  const targets = scopedPages(pages, all.length);
  let skipped = 0;
  for (const i of targets) {
    const page = all[i];
    const cb = page.getCropBox();
    const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
    const rot = normalizeQuarter(page.getRotation().angle);
    const { width: cw, height: ch } = canonicalSize(box, rot);
    // The region KEPT, in the reader's frame.
    const x0 = Math.max(0, inset.left);
    const y0 = Math.max(0, inset.bottom);
    const x1 = cw - Math.max(0, inset.right);
    const y1 = ch - Math.max(0, inset.top);
    if (x1 - x0 < MIN_CROP || y1 - y0 < MIN_CROP) {
      skipped++;
      continue;
    }
    const m = canonicalToUser(box, rot);
    const a = applyMatrix(m, x0, y0);
    const b = applyMatrix(m, x1, y1);
    page.setCropBox(
      Math.min(a.x, b.x),
      Math.min(a.y, b.y),
      Math.abs(b.x - a.x),
      Math.abs(b.y - a.y),
    );
  }
  return {
    bytes: await doc.save(),
    cropped: targets.length - skipped,
    skipped,
    total: all.length,
  };
}

/**
 * What a crop did to ONE file, in a sentence — or nothing worth saying.
 *
 * ⚠⚠ **A crop can do nothing for two opposite reasons, and they must not read
 * the same.** The range can miss this file (a `12-` against a 4-page
 * transmittal — ordinary in a mixed set, the range is fine), or the range can
 * hit and every sheet it hit be too small to trim (the INSET is wrong). Both
 * write an unchanged copy. `scopeNote` alone would report the second as `no
 * page of "1-3" exists in this 10-page file`, which is false and points at the
 * one setting that was right — the same class of mistake as a run that reported
 * success having stamped nothing.
 *
 * ⚠ Silent when a full-file crop trimmed everything: `10 of 10 pages cropped`
 * against forty files is the noise that stops the two interesting lines being
 * read. That is `scopeNote`'s rule and this keeps it.
 */
export function cropNote(
  pages: string | undefined,
  r: { cropped: number; skipped: number; total: number },
): string | undefined {
  if (r.cropped === 0 && r.skipped > 0) {
    // The range named pages; the geometry refused all of them.
    return `${r.skipped} page(s) too small to trim — copied unchanged`;
  }
  const scope = scopeNote(pages, r.cropped, r.total, "cropped");
  const small = r.skipped ? `${r.skipped} page(s) too small to trim, left uncropped` : undefined;
  return [scope, small].filter(Boolean).join("; ") || undefined;
}

/* ── Headers & Footers (§370) ────────────────────────────────────────────── */

/**
 * Draw a header and footer onto one file — every page, or the ones `pages`
 * names.
 *
 * ⚠ **Baked here, unlike the in-app feature.** In the editor a header is
 * configuration drawn at export, so it stays editable; a batch writes plain PDFs
 * that leave this app for good, and configuration nobody can read is worse than
 * ink. The two share `engine/headers` so the geometry and the tokens cannot
 * drift between them.
 *
 * ⚠ `{sheet}` falls back to the page number. Resolving a real sheet label means
 * reading `/PageLabels` out of a file we never opened, and a wrong sheet number
 * stamped across a drawing set is worse than an honest page number.
 *
 * ⚠⚠ **`{page}` and `{pages}` count the FILE, not the range.** The scope
 * chooses which sheets get ink; it does not renumber the document. A footer
 * reading `Page {page} of {pages}` on a `5-8` run must say "Page 5 of 10" —
 * anything else prints a page number that contradicts both the file it is on
 * and the set it belongs to, and it would be read as truth long after the run.
 * That is why this walks every page and skips the ones out of scope, rather
 * than iterating the scope.
 */
/**
 * §372/spec.md:2068 — stamp the same watermark across a whole set.
 *
 * ⚠⚠⚠ **THE EXISTING PAYLOAD IS READ AND PASSED BACK THROUGH, AND THAT IS A
 * DATA-LOSS GUARD, NOT A TIDINESS ONE.** `exportAnnotatedPdf` writes the
 * editable-markup record from the arguments it is given, so calling it with `[]`
 * over a file this app produced writes an EMPTY record — measured 2026-09-07:
 * the annotations stay on the page and `payload markups` goes 1 → 0, i.e. the
 * markups remain VISIBLE and stop being editable or removable.
 * ⚠ That hazard was invisible until `attachPayload` was fixed to replace rather
 * than append: the duplicate entry meant the OLD record kept winning, so one
 * defect was masking another. *A defect can be load-bearing for a second defect.*
 * ⚠ Passing them back does NOT redraw them — measured: annotations stay at 1,
 * because the export prunes the annotation each markup replaces.
 *
 * ⚠ Route chosen by measurement: this reuses `exportAnnotatedPdf` rather than
 * re-implementing the mark, because the BEHIND half is a scratch page, a form
 * embed and a rewritten `/Contents` — and `docs/CONTENTS_PREPEND.md` records
 * that a broken version of it passes 13 of 14 tests. `stampPages` above takes
 * the same route for the same reason.
 */
async function watermarkPages(
  bytes: Uint8Array,
  cfg: WatermarkConfig,
  pages?: string,
): Promise<{ bytes: Uint8Array; marked: number; total: number }> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const probe = await PDFDocument.load(ab, { updateMetadata: false });
  const total = probe.getPageCount();
  const targets = scopedPages(pages, total);

  /**
   * ⚠⚠⚠ **A SCOPE THAT MATCHES NO PAGE OF THIS FILE RETURNS IT UNCHANGED — IT
   * MUST NEVER REACH `appliesToPage` AS `[]`.**
   *
   * `appliesToPage` treats `undefined` AND `[]` alike as EVERY page. That is
   * right for a document watermark and catastrophic here: a range the user typed
   * to NARROW the run, matching nothing in this particular file, would silently
   * WIDEN it to every sheet. `scopedPages("")` returns every index, so an empty
   * result means the range named nothing that exists HERE.
   *
   * ⚠ Returned unchanged rather than thrown, and that is this codebase's own
   * decision rather than mine: `scopeNote` records it four lines from
   * `drawHeadersOn` — *"A range that matched NOTHING still writes the file,
   * unchanged, and says so. It is not an error: a mixed set where some sheets
   * are shorter than the range is the ordinary case, and `BatchDialog` draws
   * `error` as a failure cross."* A throw here would fail every short sheet in a
   * mixed set with a red cross. ⚠ `pageScopeProblem` does not cover this: it
   * checks the spec is PARSEABLE, not that it matches a given file.
   */
  if (targets.length === 0) return { bytes, marked: 0, total };

  const prior = await readMarkupsPayload(bytes);
  const { markups = [], watermark: _replaced, ...carried } = prior ?? { markups: [] as Markup[] };
  void _replaced;
  const out = await exportAnnotatedPdf(ab.slice(0), markups, {
    ...carried,
    watermark: { ...cfg, pages: targets },
  });
  return { bytes: out, marked: targets.length, total };
}

async function drawHeadersOn(
  bytes: Uint8Array,
  cfg: HeaderFooterConfig,
  file: string,
  now: { date: string; time: string; user: string; title: string },
  pages?: string,
): Promise<{ bytes: Uint8Array; marked: number; targeted: number; total: number }> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const all = doc.getPages();
  const inScope = new Set(scopedPages(pages, all.length));
  /** Pages that actually received text — see {@link headerNote}. */
  let marked = 0;
  const color = ((hex: string) => {
    const h = hex.replace("#", "");
    const f = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
    const v = (i: number) => (parseInt(f.slice(i, i + 2), 16) || 0) / 255;
    return rgb(v(0), v(2), v(4));
  })(cfg.color);

  all.forEach((page, i) => {
    // ⚠ Skipped INSIDE the walk, so `i` stays the page's own number in the
    // file. See the `{page}`/`{pages}` warning above.
    if (!inScope.has(i)) return;
    const ctx: HeaderCtx = {
      page: i,
      pageCount: all.length,
      sheet: String(i + 1),
      file,
      ...now,
    };
    // ⚠ The CANONICAL frame, not the CropBox read straight — the same trap the
    // single-document header draw carries a warning about. A batch is the place
    // it bites hardest: nobody opens the eighty sheets to look.
    const cb = page.getCropBox();
    const rot = normalizeQuarter(page.getRotation().angle);
    const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
    const { width: cw, height: ch } = canonicalSize(box, rot);
    const matrix = canonicalToUser(box, rot);
    const identity = isIdentity(matrix);
    // ⚠ Asked ONCE and counted: `slotsForPage` is what decides whether this
    // page gets ink, and the report must count what it decided rather than
    // what the range asked for. See `headerNote`.
    const slots = slotsForPage(cfg, ctx);
    if (slots.length) marked++;
    if (!identity) page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
    for (const slot of slots) {
      // StandardFonts are WinAnsi, and an unencodable character THROWS — which
      // here would fail the file, and the run's report would blame the PDF.
      const text = winAnsiSafe(slot.text);
      const width = font.widthOfTextAtSize(text, cfg.fontSize);
      const at = slotPosition(cfg, slot, { x: 0, y: 0, width: cw, height: ch }, width);
      page.drawText(text, { x: at.x, y: at.y, size: cfg.fontSize, font, color });
    }
    if (!identity) page.pushOperators(popGraphicsState());
  });
  return { bytes: await doc.save(), marked, targeted: inScope.size, total: all.length };
}

/**
 * What a header run did to ONE file — and it counts INK, not intent.
 *
 * ⚠⚠ **A page in range is not a page that got text.** `slotsForPage` drops a
 * slot whose text resolves to nothing and returns nothing at all for a page the
 * CONFIG's own `pages` excludes — so a config of `{user}`, which resolves to
 * the empty string in a batch unless `user` is passed, draws nothing on any
 * page while every page is squarely in range. Counting the range would have
 * reported "4 of 4 pages marked" over files with no ink on them: the exact
 * report that was once given for a stamp that stamped nothing.
 *
 * ⚠ Silent when a full-file run marked every page, like `scopeNote` — the
 * ordinary case is not worth a line against forty files.
 */
export function headerNote(
  pages: string | undefined,
  r: { marked: number; targeted: number; total: number },
): string | undefined {
  if (r.targeted === 0) return scopeNote(pages, 0, r.total, "marked");
  if (r.marked === 0) {
    return "the header and footer resolved to no text on any page in range — copied unchanged";
  }
  const scope = scopeNote(pages, r.marked, r.total, "marked");
  // ⚠ Said even without a range, unlike `scopeNote`: pages that silently got
  // nothing are the interesting ones whether or not a range was asked for.
  const blank =
    r.marked < r.targeted ? `${r.targeted - r.marked} page(s) resolved to no text` : undefined;
  return [scope, blank].filter(Boolean).join("; ") || undefined;
}

/* ── Apply Stamp (§376) ──────────────────────────────────────────────────── */

/** The stamp's canonical box on a page of the given canonical size. */
function anchorBox(
  a: StampAnchor,
  page: { w: number; h: number },
  size: { w: number; h: number },
  margin: number,
): { x: number; y: number } {
  const left = margin;
  const centreX = (page.w - size.w) / 2;
  const right = page.w - margin - size.w;
  // ⚠ Canonical space is Y-UP, so "top" is the GREATER y. Reading it as
  // screen coordinates puts every title-block stamp at the bottom of the sheet.
  const top = page.h - margin - size.h;
  const middle = (page.h - size.h) / 2;
  const bottom = margin;
  const x = a.endsWith("Left") ? left : a.endsWith("Right") ? right : centreX;
  const y = a.startsWith("top") ? top : a.startsWith("bottom") ? bottom : middle;
  return { x, y };
}

/**
 * Stamp one file.
 *
 * ⚠ Built as a `symbol` MARKUP and baked through the real exporter, rather than
 * drawn here. A stamp is a library glyph with its own draw operators, label slot
 * and aspect ratio; reimplementing that in the batch would give two renderers
 * for one thing, and they would drift. The exporter's `content` mode is exactly
 * "draw this permanently", which is what a batch stamp is.
 */
async function stampPages(
  bytes: Uint8Array,
  op: Extract<BatchOp, { kind: "stamp" }>,
): Promise<{ bytes: Uint8Array; stamped: number; total: number }> {
  const def = getSymbol(op.symbolId);
  if (!def) throw new Error(`Unknown stamp "${op.symbolId}"`);
  const natural = symbolSize(def);
  const height = op.width * (natural.h / natural.w || 1);

  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = doc.getPages();
  /**
   * ⚠ **`pages: "all" | "first"` used to live here and is GONE.** §376's "the
   * first page of each file" is `"1"` in the range this now takes, so keeping
   * the flag as well would be two ways to say one thing — and the two would be
   * free to disagree the moment somebody set both.
   */
  const targets = scopedPages(op.pages, pages.length).map((i) => pages[i]);

  const markups: Markup[] = targets.map((page, i) => {
    // ⚠⚠ The stamp is placed in CANONICAL space (the exporter maps it into user
    // space through the page's rotation), so the page size it anchors against
    // must be canonical too — a quarter turn swaps the axes. Handing it the raw
    // CropBox put a `topRight` stamp at y ≈ 2540 on a sheet only 1728 tall: not
    // merely misplaced, entirely off the page the reader sees.
    const cb = page.getCropBox();
    const { width: cw, height: ch } = canonicalSize(
      { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height },
      normalizeQuarter(page.getRotation().angle),
    );
    const at = anchorBox(op.anchor, { w: cw, h: ch }, { w: op.width, h: height }, op.margin);
    return {
      id: `batch-stamp-${i}`,
      type: "symbol",
      symbolId: op.symbolId,
      page: pages.indexOf(page),
      layerId: null,
      author: "",
      createdAt: 0,
      subject: def.name,
      strokeColor: "#c00000",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      x: at.x,
      y: at.y,
      width: op.width,
      height,
      ...(op.label ? { label: op.label } : {}),
    } as Markup;
  });

  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return {
    bytes: await exportAnnotatedPdf(ab, markups, { flags: EMPTY_DOC_FLAGS, markupOutput: "content" }),
    stamped: targets.length,
    total: pages.length,
  };
}

/* ── The batch runner ────────────────────────────────────────────────────── */

export type BatchOp =
  /**
   * ⚠ `pages` is a 1-based range string ("1-3,7,12-"), blank for every page —
   * the same syntax and the same parser as Extract Pages, Split and Print, so
   * there is one thing to learn and one place it can be wrong. See
   * `scopedPages` for what it means across files of different lengths.
   */
  | { kind: "rotate"; by: Quarter90; pages?: string }
  | { kind: "crop"; inset: CropInset; pages?: string }
  | { kind: "split"; mode: "count"; pagesPerFile: number }
  | { kind: "split"; mode: "size"; maxBytes: number }
  /** ⚠ `user`/`title` ride on the op: a batch has no app context to read them
   *  from, and `{user}` resolving to nothing across a whole set is worse than
   *  the caller being asked for it once. */
  | { kind: "headers"; config: HeaderFooterConfig; user?: string; title?: string; pages?: string }
  | { kind: "watermark"; config: WatermarkConfig; pages?: string }
  | {
      kind: "stamp";
      /** A symbol from the stamp library (`engine/symbols`). */
      symbolId: string;
      anchor: StampAnchor;
      /** Points from the page edge. */
      margin: number;
      /** Width in points; height follows the symbol's own aspect. */
      width: number;
      /**
       * §376 — "multiple PDFs OR multiple pages of a multi-paged PDF".
       *
       * ⚠ Was `"all" | "first"`; it is the same range string as `rotate` now.
       * "the first page of each file" is `"1"`, which the old flag could say and
       * nothing else could — a set stamped on its cover sheet AND its revision
       * sheet was not expressible at all.
       */
      pages?: string;
      label?: string;
    }
  /**
   * Batch Print (§404) — compose a print-ready PDF per file.
   *
   * ⚠⚠ **This op COMPOSES; it does not spool.** §H3.1 says Batch Print is a
   * loop, and `runBatch` is a pure bytes-to-bytes function by design — so the
   * loop that sends the results to a printer belongs to the caller, which is
   * also the only place that can report per-file spooler failures. Making this
   * op spool would put an effect inside the one module in the batch subsystem
   * that has no side effects at all.
   *
   * ⚠ **Markups are the FILE'S OWN.** A file in a batch was never opened, has
   * no scene and no calibration cascade, so there is nothing to bake — whatever
   * annotations the PDF already carries are what print. That is the same rule
   * every other batch op follows, and it is why this is not simply
   * `print.batch` over paths.
   */
  | { kind: "print"; job: PrintJob };

/** Where a batch stamp lands. A 3×3 grid covers what a title-block stamp needs
 *  without inventing a coordinate picker for files the user never opened. */
export type StampAnchor =
  | "topLeft" | "topCenter" | "topRight"
  | "midLeft" | "center" | "midRight"
  | "bottomLeft" | "bottomCenter" | "bottomRight";

/**
 * What a batch that does NOT go through `runBatch` will do, in one line.
 *
 * ⚠⚠ **These four had no sentence, and the dialog printed the wrong one.** Link,
 * Compare, Overlay and Slip Sheet each run through their own function, so
 * `BatchDialog` builds a PLACEHOLDER `{kind: "rotate", by: 90}` for them —
 * commented "unused" — and then handed that placeholder to `describeOp` for the
 * confirmation line. All four dialogs read **"Rotate every page 90°."**
 * immediately above their Run button: the one sentence a person reads before
 * starting a batch, describing a different operation entirely. Photographed in
 * all four.
 *
 * ⚠ Keyed by the RUN, not by the op, because that is exactly what these four
 * have instead of an op. `batchSummary.test.ts` sweeps the dialog's own
 * placeholders so a fifth cannot be added without a sentence.
 */
export const RUN_SUMMARY = {
  link: "Turn every sheet-number reference into a link to the sheet it names",
  compare: "Cloud the differences between each original and its revision",
  overlay: "Stack the chosen files into one PDF, each as its own layer",
  slip: "Replace each sheet's content with its new revision",
} as const;

/** Human description of an op, for the confirmation line and the report. */
export function describeOp(op: BatchOp): string {
  switch (op.kind) {
    case "rotate":
      return `Rotate ${describePageScope(op.pages)} ${op.by}°`;
    case "crop":
      return `Trim ${op.inset.left}/${op.inset.top}/${op.inset.right}/${op.inset.bottom} pt off ${describePageScope(op.pages)}`;
    case "headers":
      return `Draw the header and footer on ${describePageScope(op.pages)}`;
    case "watermark":
      return `Stamp the watermark "${op.config.text}" ${op.config.behind ? "behind" : "over"} ${describePageScope(op.pages)}`;
    case "stamp":
      return `Stamp ${getSymbol(op.symbolId)?.name ?? op.symbolId} on ${describePageScope(op.pages)}`;
    case "split":
      return op.mode === "count"
        ? `Split into files of ${op.pagesPerFile} page(s)`
        : `Split into files of at most ${Math.round(op.maxBytes / 1024 / 1024)} MB`;
    case "print":
      // ⚠ The TARGET is named, because "print" that quietly wrote files is the
      // half-shipped version of §404 and the line a user reads before running
      // is where that has to be unambiguous.
      return "printer" in op.job.target && op.job.target.printer
        ? `Print to ${op.job.target.printer} (${describeScaling(op.job.scaling)})`
        : `Compose a print-ready PDF (${describeScaling(op.job.scaling)})`;
  }
}

/**
 * Run one operation across many files.
 *
 * Sequential on purpose: each file loads a whole PDF into memory, and a batch is
 * routinely a full drawing set, so running them in parallel trades a modest
 * wall-clock win for the chance of exhausting memory partway through — which
 * would fail the files that had not started yet for no reason of their own.
 *
 * `onProgress` is called before each file so a caller can show which one is in
 * flight; the whole run resolves once, with a per-file report.
 */
export async function runBatch(
  inputs: readonly BatchInput[],
  op: BatchOp,
  onProgress?: (index: number, name: string) => void,
): Promise<BatchResult> {
  const files: BatchOutput[] = [];
  const results: BatchFileResult[] = [];
  /**
   * ⚠⚠ **A page scope that names no page at all stops EVERY file, before any
   * work.** Not a per-file note: the input is wrong, not the document, and the
   * alternative — which this code did until it was caught — is forty unchanged
   * copies reported as forty successes. See `pageScopeProblem`.
   *
   * ⚠ Asked of the OP's shape rather than of a list of kinds. Rotate and Stamp
   * were that list until Crop and Headers & Footers grew a range too, and a
   * fifth scoped op added to a hand-written list is exactly how the four
   * dialogs came to print `RUN_SUMMARY`'s missing sentence. Every op that has a
   * `pages` field is checked, because having the field IS being scoped.
   */
  const problem = pageScopeProblem("pages" in op ? op.pages : undefined);
  if (problem) {
    return { files: [], results: inputs.map((i) => ({ input: i.name, outputs: [], error: problem })) };
  }
  // ⚠ Resolved ONCE for the run, not per file. A batch over eighty sheets can
  // straddle midnight, and half a set dated the 26th and half the 27th is the
  // kind of thing nobody notices until an audit.
  const stamp = new Date();
  const now = {
    date: stamp.toLocaleDateString(),
    time: stamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    user: "",
    title: "",
  };

  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    onProgress?.(i, input.name);
    const base = stem(input.name);
    try {
      if (op.kind === "split") {
        const parts =
          op.mode === "count"
            ? await splitByPageCount(input.bytes, op.pagesPerFile)
            : await splitByFileSize(input.bytes, op.maxBytes);
        // One part means the split did nothing to this file. Reported rather
        // than written out as a pointless copy under a range-suffixed name.
        if (parts.length <= 1) {
          results.push({ input: input.name, outputs: [], error: "already smaller than the split size" });
          continue;
        }
        /**
         * ⚠⚠ **Defect 31's other half.** Splitting produces page SUBSETS, and
         * building one is what loses the page-indexed data: `splitByPageCount`
         * copies page content into fresh documents, so the embedded payload, the
         * `/Link` annotations and the page labels do not come along. Extract Pages
         * had the same hole and the same fix; the difference here is that a batch
         * runs on BYTES with no stores, so the source's own payload has to be read
         * back out of the file (`readMarkupsPayload`) before it can be remapped.
         *
         * ⚠ `null` for any PDF this app did not write, which is the ordinary case
         * — then a part is written exactly as before and nothing is claimed.
         */
        const payload = await readMarkupsPayload(input.bytes);
        const names: string[] = [];
        const lost: string[] = [];
        for (const part of parts) {
          const name = `${base}-p${part.from}-${part.to}.pdf`;
          let bytes = part.bytes;
          if (payload) {
            // 1-based inclusive range → the 0-based source indices this part holds.
            const indices = Array.from({ length: part.to - part.from + 1 }, (_, k) => part.from - 1 + k);
            const { data: sub, report } = remapToPageSubset(
              {
                markups: payload.markups,
                flags: payload.flags,
                links: payload.links,
                spaces: payload.spaces,
                stitch: payload.stitch,
              },
              indices,
            );
            bytes = await finishPageSubset(part.bytes, {
              ...payload,
              markups: [...(sub.markups ?? [])],
              flags: sub.flags ?? payload.flags,
              links: sub.links ?? payload.links,
              spaces: sub.spaces ?? payload.spaces,
              stitch: sub.stitch,
            });
            // ⚠ Per PART, naming the part. "3 flags dropped" against a file split
            // into nine says nothing about which nine pages lost them — the same
            // reason `CopyPlan.skipped` is per sheet rather than per base.
            if (subsetLostAnything(report)) lost.push(`${name}: ${describeSubsetLosses(report)}`);
          }
          files.push({ name, bytes });
          names.push(name);
        }
        results.push({
          input: input.name,
          outputs: names,
          // ⚠ `note`, not `error`: dropping a Space that has no page to sit on is
          // the correct outcome, and reporting it as a failure would train the
          // user to distrust a clean run — the inversion `note` exists to prevent.
          note: lost.length ? lost.join(" · ") : undefined,
        });
        continue;
      }

      if (op.kind === "print") {
        // ⚠ `current: 0` and no selection: a file that was never opened has no
        // current page and nothing selected, so "current"/"selected" would
        // resolve to page 1 / nothing. The dialog only offers All and a range.
        const composed = await composePrint({ bytes: input.bytes, job: op.job, ctx: { current: 0, selected: [] } });
        const name = `${base}-print.pdf`;
        files.push({ name, bytes: composed.bytes });
        results.push({
          input: input.name,
          outputs: [name],
          // ⚠ A NOTE, not an error — the file composed. Sheet counts differ
          // from page counts whenever tiling, and a 90-sheet set that quietly
          // became 900 tiles is something to see before it reaches paper.
          note: `${composed.sheets} sheet(s)${composed.tiled ? ` from ${composed.sourcePages} page(s)` : ""}`,
        });
        continue;
      }

      let out: Uint8Array;
      let note: string | undefined;
      if (op.kind === "rotate") {
        const r = await rotatePagesInPlace(input.bytes, op.by, op.pages);
        out = r.bytes;
        note = scopeNote(op.pages, r.turned, r.total, "turned");
      } else if (op.kind === "stamp") {
        const r = await stampPages(input.bytes, op);
        out = r.bytes;
        note = scopeNote(op.pages, r.stamped, r.total, "stamped");
      } else if (op.kind === "watermark") {
        // ⚠ Same refusal shape as headers: nothing to draw is reported, not
        // silently written as an unchanged copy.
        if (isEmptyWatermark(op.config)) {
          results.push({ input: input.name, outputs: [], error: "no watermark text to draw" });
          continue;
        }
        const r = await watermarkPages(input.bytes, op.config, op.pages);
        out = r.bytes;
        note = scopeNote(op.pages, r.marked, r.total, "watermarked");
      } else if (op.kind === "headers") {
        if (isEmptyHeaderFooter(op.config)) {
          results.push({ input: input.name, outputs: [], error: "no header or footer to draw" });
          continue;
        }
        const r = await drawHeadersOn(
          input.bytes,
          op.config,
          input.name,
          { ...now, user: op.user ?? "", title: op.title ?? "" },
          op.pages,
        );
        out = r.bytes;
        note = headerNote(op.pages, r);
      } else {
        const r = await cropPagesInPlace(input.bytes, op.inset, op.pages);
        out = r.bytes;
        // Not an error — the file is still written — but the user must be told
        // which pages were trimmed and which sheets were too small to trim.
        note = cropNote(op.pages, r);
      }
      const name = `${base}.pdf`;
      files.push({ name, bytes: out });
      // ⚠⚠ `note`, NOT `error`. The file was written; `BatchDialog` renders
      // `r.error ? "✕"`, so reporting a skipped-page count through `error` drew
      // a FAILURE cross against a file that cropped fine — while `summarize()`
      // counted it a success, so the dialog contradicted itself. That is exactly
      // the inversion `BatchFileResult.note` was added to prevent, and this line
      // reintroduced it one branch away from the docstring saying so.
      results.push({ input: input.name, outputs: [name], ...(note ? { note } : {}) });
    } catch (e) {
      // An encrypted or corrupt file must not stop the other thirty-nine.
      // ⚠ And it must be reported as what it IS: pdf-lib's own message for an
      // encrypted input recommends `ignoreEncryption: true`, which loads the
      // document with its content streams still encrypted and writes a corrupt
      // sheet. Passing that advice to a user is worse than saying nothing
      // (§H7.2 / ROADMAP:267).
      results.push({
        input: input.name,
        outputs: [],
        error: describeWriteFailure(e),
      });
    }
  }

  return { files, results };
}

/** One-line summary for the dialog: "38 of 40 files → 76 outputs, 2 failed". */
export function summarize(r: BatchResult): string {
  /**
   * ⚠⚠ **FAILED means an ERROR, not an empty output list.** This counted every
   * file that produced nothing as a failure, which is the exact inversion
   * `BatchFileResult.note` was added to prevent — and it survived there, one
   * function away from the docstring saying so. Driven on Batch Link over two
   * sheets that reference nothing: both files were fine, both were correctly
   * recorded with a NOTE ("no sheet references found") by a runner whose own
   * comment says "a sheet that names no other sheet is a normal drawing, not a
   * failed file" — and the line above the list read **"0 of 2 files → 0
   * outputs, 2 failed"**.
   *
   * ⚠ Batch Compare has the same shape and the worse consequence: two identical
   * sheets are the answer that feature exists to give, and calling them
   * failures teaches a reviewer to distrust a clean run.
   */
  const failed = r.results.filter((x) => x.error).length;
  const ok = r.results.length - failed;
  /** Fine, but produced no file — "nothing to do", which is not "went wrong". */
  const quiet = r.results.filter((x) => !x.error && !x.outputs.length).length;
  return (
    `${ok} of ${r.results.length} file${r.results.length === 1 ? "" : "s"} → ` +
    `${r.files.length} output${r.files.length === 1 ? "" : "s"}` +
    (failed ? `, ${failed} failed` : "") +
    (quiet ? `, ${quiet} with nothing to write` : "")
  );
}

/* ── Slip Sheet (§390) ───────────────────────────────────────────────────── */

/**
 * Batch Slip Sheet: "inserts new page revisions or replaces current pages with
 * new revisions for a group of documents."
 *
 * ⚠ **A different implementation from the single-document Slip Sheet, and it has
 * to be.** In the editor that op works through the live page model — it points a
 * `PageEntry` at a new source, which is what keeps the sheet's markups attached.
 * A batch runs over files that were never opened: there is no page model and no
 * scene, so the same trick is unavailable.
 *
 * What carries over instead is the file's own ANNOTATIONS. That is the point of
 * slip-sheeting: a marked-up sheet gets new content and the comments stay. A
 * batch that simply wrote the replacement out under the old name would be a
 * rename, not a slip sheet.
 */

/**
 * Build the reducer that turns a filename into the name it is PAIRED BY: its
 * stem with the group's revision suffix stripped.
 *
 * ⚠⚠ **The scheme is detected ONCE across the whole group, and that is the whole
 * point of this function.** The previous version called `detectPattern([name,
 * name])` per file, which is a silent disaster: `detectPattern` is a SET-level
 * decision — it asks "which revision convention do these names follow" — and
 * handing it one duplicated name defeats the very guard that makes it safe. That
 * guard rejects a pattern which collapses every name to one base (a common
 * prefix, not a revision scheme) but only fires for more than two names, so with
 * `[name, name]` it never fired at all. The result:
 *
 *     A-101.pdf → "a"      A-102.pdf → "a"      A-999.pdf → "a"
 *
 * Every sheet in an ordinary drawing set reduced to its discipline letter, so
 * they all "paired" with whichever file happened to be first. On Slip Sheet that
 * means **every sheet in the issue is replaced with A-101's content** — silent,
 * catastrophic, and exactly the failure `detectPattern`'s own docstring warns
 * about. Detecting once over the real group lets the guard do its job.
 *
 * ⚠ And `explicitOnly`: pairing strips only KEYWORD revisions (`_Rev B`, `_R2`).
 * See the note on `detectPattern` — the loose "bare trailing token" rule cannot
 * tell a sheet number from a revision, and a mispair is far worse than a
 * non-pair, which is reported.
 */
export function baseNamerFor(names: readonly string[]): (name: string) => string {
  const re = detectPattern(names, { explicitOnly: true });
  return (name: string): string => {
    const stem = name.replace(/\.[^.]+$/, "");
    if (!re) return stem.toLowerCase();
    const m = re.exec(stem);
    return (m?.[1] ?? stem).trim().toLowerCase();
  };
}

/**
 * Pair two groups of files by {@link baseNameOf}.
 *
 * ⚠ Shared by Slip Sheet (§390) and Batch Compare (§380) rather than written
 * twice. Both take two groups of drawings and have to answer the same question —
 * "which sheet in this issue is the same sheet as that one" — and a set whose
 * revisions pair for one feature and not the other would be indefensible.
 *
 * ⚠ A base name appearing twice on the right keeps the FIRST. There is one
 * counterpart per sheet, and silently preferring the later file would pair
 * against a revision the user may not have meant. Unmatched entries on BOTH
 * sides are returned separately, because they need different actions: an
 * unmatched left is a sheet with nothing to compare against, an unused right is
 * a sheet nobody asked about.
 */
export function matchByBaseName<T extends { name: string }>(
  left: readonly T[],
  right: readonly T[],
): { pairs: { left: T; right: T }[]; unmatchedLeft: string[]; unusedRight: string[] } {
  // ⚠ ONE reducer, built from BOTH groups. They are two issues of the same set,
  // so they share a naming convention — and detecting per group would judge each
  // on too few names. See `baseNamerFor` for what per-NAME detection cost.
  const baseOf = baseNamerFor([...left.map((f) => f.name), ...right.map((f) => f.name)]);

  const byBase = new Map<string, T>();
  for (const r of right) {
    const key = baseOf(r.name);
    if (!byBase.has(key)) byBase.set(key, r);
  }

  const pairs: { left: T; right: T }[] = [];
  const unmatchedLeft: string[] = [];
  const used = new Set<string>();
  for (const l of left) {
    const key = baseOf(l.name);
    const r = byBase.get(key);
    if (r) {
      pairs.push({ left: l, right: r });
      used.add(key);
    } else unmatchedLeft.push(l.name);
  }
  const unusedRight = right.filter((r) => !used.has(baseOf(r.name))).map((r) => r.name);
  return { pairs, unmatchedLeft, unusedRight };
}

/** Pair each target with its replacement, by name once the revision is stripped. */
export function matchSlipSheets(
  targets: readonly BatchInput[],
  replacements: readonly BatchInput[],
): {
  pairs: { target: BatchInput; replacement: BatchInput }[];
  unmatchedTargets: string[];
  unusedReplacements: string[];
} {
  const m = matchByBaseName(targets, replacements);
  return {
    pairs: m.pairs.map((p) => ({ target: p.left, replacement: p.right })),
    unmatchedTargets: m.unmatchedLeft,
    unusedReplacements: m.unusedRight,
  };
}

/**
 * Swap one file's page CONTENT for another's, keeping the target's annotations.
 *
 * ⚠ The page's `/Contents` is CLEARED before the replacement is drawn. pdf-lib's
 * `drawPage` appends, so without this the new revision would be painted on top
 * of the old one — which on a drawing reads as a printing fault rather than as a
 * bug, and would survive review.
 *
 * ⚠ Pages beyond the replacement's length are left untouched rather than
 * deleted. A shorter new issue means those sheets were not reissued; deleting
 * them would throw away drawings nobody asked to remove.
 */
export async function slipSheetFile(
  targetBytes: Uint8Array,
  replacementBytes: Uint8Array,
): Promise<{ bytes: Uint8Array; replaced: number; kept: number }> {
  const doc = await PDFDocument.load(targetBytes, { updateMetadata: false });
  const pages = doc.getPages();
  const indices = Array.from({ length: pages.length }, (_, i) => i);
  const src = await PDFDocument.load(replacementBytes, { updateMetadata: false });
  const available = Math.min(pages.length, src.getPageCount());
  if (!available) return { bytes: await doc.save(), replaced: 0, kept: pages.length };

  // ⚠ A page with NO `/Contents` is legal PDF — an annotation-only sheet, which
  // is exactly what `BB_test.pdf` (real Bluebeam output) is on all four
  // pages. pdf-lib's page embedder throws `MissingPageContentsEmbeddingError`
  // on one, which failed the WHOLE file rather than the page: a set of
  // annotation-only sheets could not be slip-sheeted at all.
  //
  // Giving those pages an empty content array is the faithful fix — an empty
  // page embeds as an empty form XObject, and the target's own content is
  // cleared below either way, so the result is the blank sheet the replacement
  // actually is. Only re-serialize when something needed it; a slip sheet runs
  // over whole sets and re-saving every replacement would not be free.
  const srcPages = src.getPages();
  let contentless = 0;
  for (let i = 0; i < available; i++) {
    if (!srcPages[i].node.get(PDFName.of("Contents"))) {
      srcPages[i].node.set(PDFName.of("Contents"), PDFArray.withContext(src.context));
      contentless++;
    }
  }
  const embedBytes = contentless ? await src.save() : replacementBytes;
  const embedded = await doc.embedPdf(embedBytes, indices.slice(0, available));
  for (let i = 0; i < available; i++) {
    const page = pages[i];
    // Clear, then draw — see the note above on why appending is wrong.
    page.node.set(PDFName.of("Contents"), PDFArray.withContext(doc.context));
    const box = page.getCropBox();
    page.drawPage(embedded[i], { x: box.x, y: box.y, width: box.width, height: box.height });
  }
  return { bytes: await doc.save(), replaced: available, kept: pages.length - available };
}

/**
 * Run a slip sheet across a group of documents.
 *
 * Its own entry point rather than a `BatchOp`: every other operation transforms
 * ONE list of files, and this one pairs two. Forcing it into that shape would
 * make the common case carry a field it never uses.
 */
export async function runSlipSheet(
  targets: readonly BatchInput[],
  replacements: readonly BatchInput[],
  onProgress?: (index: number, name: string) => void,
): Promise<BatchResult> {
  const { pairs, unmatchedTargets, unusedReplacements } = matchSlipSheets(targets, replacements);
  const files: BatchOutput[] = [];
  const results: BatchFileResult[] = [];

  for (let i = 0; i < pairs.length; i++) {
    const { target, replacement } = pairs[i];
    onProgress?.(i, target.name);
    try {
      const r = await slipSheetFile(target.bytes, replacement.bytes);
      files.push({ name: `${stem(target.name)}.pdf`, bytes: r.bytes });
      results.push({
        input: target.name,
        outputs: [`${stem(target.name)}.pdf`],
        ...(r.kept ? { error: `${r.replaced} page(s) replaced, ${r.kept} left as they were` } : {}),
      });
    } catch (e) {
      results.push({ input: target.name, outputs: [], error: describeWriteFailure(e) });
    }
  }
  // Both kinds of leftover are REPORTED. A sheet nobody reissued and a revision
  // that matched nothing are different problems, and silence hides both.
  for (const name of unmatchedTargets) {
    results.push({ input: name, outputs: [], error: "no replacement with a matching sheet name" });
  }
  for (const name of unusedReplacements) {
    results.push({ input: name, outputs: [], error: "this revision matched no sheet in the set" });
  }
  return { files, results };
}

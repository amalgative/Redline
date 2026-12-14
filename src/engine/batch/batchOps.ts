import {
  PDFDocument, StandardFonts, concatTransformationMatrix, degrees,
  popGraphicsState, pushGraphicsState, rgb,
} from "pdf-lib";
import {
  applyMatrix, canonicalSize, canonicalToUser, isIdentity, normalizeQuarter, type PdfBox,
} from "../export/pageTransform";
import { pageRangeIsParseable, parsePageRange } from "../export/pageOps";
import { MIN_CROP } from "../pages/crop";
import { exportAnnotatedPdf, readMarkupsPayload } from "../export/exportPdf";
import { winAnsiSafe } from "../export/winAnsi";
import { EMPTY_DOC_FLAGS } from "../flags/flags";
import { type WatermarkConfig } from "../watermark/watermark";
import { getSymbol, symbolSize } from "../symbols/symbols";
import type { Markup } from "../scene/markup";
import {
  slotPosition, slotsForPage,
  type HeaderCtx, type HeaderFooterConfig,
} from "../headers/headers";
/** Where a batch stamp lands. A 3×3 grid covers what a title-block stamp needs
 *  without inventing a coordinate picker for files the user never opened. */
export type StampAnchor =
  | "topLeft" | "topCenter" | "topRight"
  | "midLeft" | "center" | "midRight"
  | "bottomLeft" | "bottomCenter" | "bottomRight";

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
export async function watermarkPages(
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

export async function drawHeadersOn(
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
export async function stampPages(
  bytes: Uint8Array,
  op: { symbolId: string; anchor: StampAnchor; margin: number; width: number; pages?: string; label?: string },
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

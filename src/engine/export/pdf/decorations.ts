import { hexToRgb } from "./fonts";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNull, PDFNumber, PDFRef, StandardFonts, concatTransformationMatrix, degrees, popGraphicsState, pushGraphicsState, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { type Markup } from "../../scene/markup";
import type { OutlineNode } from "../../render/PdfRenderer";
import { hexToComponents } from "../../bookmarks/outlineColor";
import { type ScaleCalibration } from "../../measure/calibration";
import { type DocLinks } from "../../links/links";
import { type DocSpaces } from "../../spaces/spaces";
import { buildLegend } from "../../measure/legend";
import type { Units } from "../../settings/schema";
import { layoutLegend, type LegendBox, type LegendConfig } from "../../measure/legendPlace";
import { slotPosition, slotsForPage, type HeaderCtx, type HeaderFooterConfig } from "../../headers/headers";
import { appliesToPage as watermarkAppliesToPage, watermarkOrigin, type WatermarkConfig } from "../../watermark/watermark";
import { applyMatrix, canonicalSize, canonicalToUser, isIdentity, normalizeQuarter, type Matrix, type PdfBox } from "../pageTransform";
import { addHyperlinkAnnotations } from "../pdfAnnots";
import { winAnsiSafe } from "../winAnsi";
import { sweepOrphans, transitiveClosure } from "../../documents/objectGraph";
import { pdfText } from "../../pdfText";

/**
 * Write a document's hyperlinks as real PDF `/Link` annotations, so they work in
 * Acrobat and Revu rather than only here. Resolves Place and Space names to
 * destinations at write time — a link stored by name (§1725) has to become a
 * concrete page + point in the file.
 */
export async function writeLinks(
  doc: PDFDocument,
  pages: PDFPage[],
  links: DocLinks,
  spaces: DocSpaces,
): Promise<void> {
  if (!links.hyperlinks.length) return;
  const byPage = new Map<number, typeof links.hyperlinks>();
  for (const h of links.hyperlinks) {
    const list = byPage.get(h.page);
    if (list) list.push(h);
    else byPage.set(h.page, [h]);
  }
  const pageRefFor = (i: number) => pages[i]?.ref;
  const resolvePlace = (name: string) => {
    const p = links.places.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    return p ? { page: p.page, x: p.x, y: p.y } : undefined;
  };
  const resolveSpace = (name: string) => {
    const sp = spaces.spaces.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!sp) return undefined;
    const xs = sp.points.map((p) => p.x);
    const ys = sp.points.map((p) => p.y);
    return {
      page: sp.page,
      rect: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
    };
  };
  for (const [index, list] of byPage) {
    const page = pages[index];
    if (!page) continue;
    await addHyperlinkAnnotations(doc, page, list, {
      matrix: matrixForPage(page, page.getRotation().angle),
      pageRefFor,
      resolvePlace,
      resolveSpace,
    });
  }
}

/**
 * Crop Pages (§261) — bake a crop as the page's `/CropBox`.
 *
 * ⚠ **Must run BEFORE any markup is drawn on that page.** `matrixForPage`
 * derives the canonical→user transform FROM the CropBox, and markups on a
 * cropped page are authored relative to the crop's origin. Set it afterwards and
 * every markup on the sheet exports displaced by exactly the crop offset — while
 * still looking correct on our own canvas and still round-tripping through our
 * own reader, which is what makes it hard to notice.
 *
 * The crop is in the page's display space (Y-up); a `/CropBox` is user space, so
 * it converts through the same matrix the markups use.
 */
export function bakeCrop(page: PDFPage, crop: { x0: number; y0: number; x1: number; y1: number }, intrinsicRotation: number): void {
  const cb = page.getCropBox();
  const m = canonicalToUser(
    { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height },
    normalizeQuarter(intrinsicRotation),
  );
  const a = applyMatrix(m, crop.x0, crop.y0);
  const b = applyMatrix(m, crop.x1, crop.y1);
  page.setCropBox(
    Math.min(a.x, b.x),
    Math.min(a.y, b.y),
    Math.abs(b.x - a.x),
    Math.abs(b.y - a.y),
  );
}

/**
 * The page as the READER sees it: the canonical box at the origin, its size
 * after rotation, and the matrix that writes canonical coordinates into user
 * space.
 *
 * ⚠⚠ **Everything drawn at export rather than authored — headers, footers, the
 * Dynamic Legend — has to go through here.** Markups already did, via
 * `drawPageMarkups`; the features added afterwards each read `page.getCropBox()`
 * straight and positioned against it, which is right only when `/Rotate` is 0.
 * On a quarter turn the CropBox's width IS the sheet's height, so a footer
 * placed at "bottom left" landed on a side edge with its glyphs lying sideways —
 * measured on `2016.01.14 charles drive architectural set.pdf`, which is
 * `/Rotate 270` on all 21 sheets, and on 19 of the 86 in the FHES bid set.
 *
 * ⚠ The rotation is the page's CURRENT one, not the intrinsic one markups use.
 * A markup was authored in the frame the page had when it was drawn on; a header
 * is generated here and belongs on the sheet as it will finally be read, after
 * any rotation the page model bakes on.
 */
function canonicalFrame(page: PDFPage): {
  size: { x: number; y: number; width: number; height: number };
  matrix: Matrix;
} {
  const rot = normalizeQuarter(page.getRotation().angle);
  const cb = page.getCropBox();
  const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
  const { width, height } = canonicalSize(box, rot);
  return { size: { x: 0, y: 0, width, height }, matrix: canonicalToUser(box, rot) };
}

/** Run `draw` with canonical coordinates written straight through. */
function inCanonicalSpace(page: PDFPage, matrix: Matrix, draw: () => void): void {
  // The identity case is left untouched so an origin-CropBox, unrotated page —
  // every fixture in `fixtures/` bar one — produces the bytes it always did.
  if (isIdentity(matrix)) {
    draw();
    return;
  }
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
  draw();
  page.pushOperators(popGraphicsState());
}

/** The canonical→user matrix for a page at a given intrinsic rotation. */
export function matrixForPage(page: PDFPage, intrinsicRotation: number): Matrix | null {
  const cb = page.getCropBox();
  const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
  const m = canonicalToUser(box, normalizeQuarter(intrinsicRotation));
  return isIdentity(m) ? null : m;
}

/**
 * Draw the placed Dynamic Legend onto one page (§141).
 *
 * ⚠ **The rows come in already computed**, from the same `buildLegend` the
 * on-screen aid uses. Recomputing them here would let the exported legend
 * disagree with the one the user was looking at when they pressed Save — the
 * single failure a "dynamic" legend cannot have.
 *
 * ⚠ Geometry is canonical (Y-UP) and pdf-lib's page space is too, but text is
 * drawn from its BASELINE while the box is measured from its top. The row
 * baseline therefore steps DOWN from the box's top edge, not up from `y`.
 */
/**
 * Build and draw the legend for one page.
 *
 * ⚠ **Scope decides which markups count**, and it is the whole difference
 * between a legend on a drawing sheet and one on a summary sheet: `"page"`
 * totals only what is on that sheet, `"document"` prints the same set totals on
 * every page. Getting it backwards produces a number that is right for a
 * different sheet — plausible, and wrong.
 */
export function drawLegendOn(
  page: PDFPage,
  index: number,
  cfg: LegendConfig,
  markups: Markup[],
  ctx: { calibration?: ScaleCalibration; units: Units } | undefined,
  font: PDFFont,
): void {
  // ⚠ No units, no legend. `buildLegend` formats every total through them, so a
  // guessed default would print numbers in the wrong system — confidently, and
  // in ink, on a drawing someone builds from. Drawing nothing is recoverable;
  // a sheet reading "40 SF" where it means square metres is not.
  if (!ctx) return;
  const scoped = cfg.scope === "page" ? markups.filter((m) => m.page === index) : markups;
  const built = buildLegend(scoped, ctx.calibration, ctx.units, {
    measurementsOnly: cfg.measurementsOnly,
    maxRows: cfg.maxRows,
  });
  // ⚠ The CANONICAL size, not the CropBox's — see `canonicalFrame`. Laying the
  // box out against the unrotated dimensions anchors it to a corner of a sheet
  // the reader is not looking at.
  const { size, matrix } = canonicalFrame(page);
  // ⚠ The MEASURE has to sanitize too, not just the draw: `widthOfTextAtSize`
  // throws on an unencodable character exactly as `drawText` does, and the
  // layout runs first — so sanitizing only the draw moves the crash, it does
  // not fix it.
  const box = layoutLegend(built, cfg, { width: size.width, height: size.height }, (t, s) =>
    font.widthOfTextAtSize(winAnsiSafe(t), s),
  );
  if (box) inCanonicalSpace(page, matrix, () => drawLegendBox(page, box, cfg, font));
}

/** Draws in CANONICAL coordinates — the caller supplies the transform. */
function drawLegendBox(page: PDFPage, box: LegendBox, cfg: LegendConfig, font: PDFFont): void {
  const x = box.x;
  const y = box.y;

  page.drawRectangle({
    x, y, width: box.width, height: box.height,
    color: rgb(1, 1, 1),
    opacity: 0.9,
    borderColor: rgb(0.4, 0.4, 0.4),
    borderWidth: 0.5,
  });

  const fs = cfg.fontSize;
  // Top edge, stepping down one row at a time.
  let line = y + box.height - box.padding - fs;
  if (cfg.title) {
    page.drawText(winAnsiSafe(cfg.title), { x: x + box.padding, y: line, size: fs, font, color: rgb(0.1, 0.1, 0.1) });
    line -= box.rowHeight;
  }
  for (const r of box.rows) {
    page.drawRectangle({
      x: x + box.padding,
      y: line,
      width: box.swatch,
      height: box.swatch,
      color: hexToRgb(r.color),
    });
    // ⚠ `r.subject` is a markup subject, i.e. text READ OUT OF the source PDF.
    // The user has no field to go and fix if it kills the save.
    const label = winAnsiSafe(`${r.subject}  ${r.count}${r.total ? `   ${r.total}` : ""}`);
    page.drawText(label, {
      x: x + box.padding * 2 + box.swatch,
      y: line,
      size: fs,
      font,
      color: rgb(0.1, 0.1, 0.1),
    });
    line -= box.rowHeight;
  }
  if (box.hiddenRows > 0) {
    // ⚠ Announced, never silently dropped — the export must not imply the sheet
    // holds only what fitted in the box.
    page.drawText(`+${box.hiddenRows} more`, {
      x: x + box.padding * 2 + box.swatch,
      y: line,
      size: fs,
      font,
      color: rgb(0.45, 0.45, 0.45),
    });
  }
}

/**
 * Draw the configured header and footer onto one page.
 *
 * ⚠ Positioned against the **CropBox**, not the MediaBox. A consultant's drawing
 * is routinely cropped, and measuring from the media edge puts the header off
 * the visible sheet — where it is both wrong and invisible, which is the worst
 * combination for noticing.
 *
 * ⚠⚠ And against the CANONICAL frame, not the CropBox read straight: see
 * `canonicalFrame`. A quarter turn swaps the axes, so "footer, left" computed
 * from the raw CropBox lands on a side edge, sideways.
 *
 * Drawn at export rather than stored as content, so Edit and Remove stay cheap:
 * see `engine/headers/headers.ts` for why baking would be a trap.
 */

/**
 * Stamp the watermark UNDER a page's own content.
 *
 * ## ⚠⚠⚠ WHY THIS IS NOT `drawWatermark` WITH A FLAG
 *
 * `page.pushOperators` — everything else in this file — **APPENDS**, and pdf-lib
 * offers no prepend, because in a content stream drawing order IS z-order. So
 * "under" is not a parameter to the same operation; it is a different one.
 *
 * ▶ Measured 2026-09-07 before any of this was written:
 * · two `drawText` calls land in **ONE** content stream (`/Contents` array of
 *   length 1), so the mark cannot be separated from the page by re-ordering.
 * · a stream registered separately and **prepended to the `/Contents` ARRAY**
 *   survives a save-and-reload as a 2-entry array. §7.8.2 concatenates them in
 *   order, so entry 0 is drawn first — underneath.
 *
 * So: draw the mark on a SCRATCH page, embed that as a form XObject, and prepend
 * a two-operator stream that paints it.
 *
 * ⚠ **The scratch page reuses `drawWatermark` itself.** Hand-rolling `BT/Tm/Tj`
 * here would be a second copy of the placement arithmetic, free to drift from
 * the one `watermarkOrigin` is tested against — and the rotation-about-the-origin
 * correction is exactly the sort of thing that would drift silently and only at
 * angles nobody tests.
 *
 * ⚠ Embedding is CACHED BY PAGE SIZE. `embedPdf` is a full save-and-load; a
 * naive per-page embed on the 86-page bid set would do it 86 times to produce 86
 * identical forms.
 */
export async function stampWatermarkBehind(
  out: PDFDocument,
  pages: PDFPage[],
  cfg: WatermarkConfig,
): Promise<void> {
  /*
   * ⚠ No `font` parameter, and that is not an oversight: the scratch document
   * must embed its OWN font. A `PDFFont` belongs to the document that embedded
   * it, so passing the output's font in here would write a reference to an
   * object that does not exist in `scratch` — and the failure would surface as a
   * blank or broken form rather than as an error.
   */
  const cache = new Map<string, PDFRef>();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!;
    if (!watermarkAppliesToPage(cfg, i)) continue;
    const { size } = canonicalFrame(page);
    const key = `${size.width}x${size.height}`;
    let ref = cache.get(key);
    if (!ref) {
      const scratch = await PDFDocument.create();
      const sp = scratch.addPage([size.width, size.height]);
      const sfont = await scratch.embedFont(StandardFonts.Helvetica);
      /* The SAME function the over-page path uses — one placement, not two. */
      drawWatermark(sp, { ...cfg, pages: undefined }, 0, sfont);
      const [embedded] = await out.embedPdf(await scratch.save());
      ref = embedded!.ref;
      cache.set(key, ref);
    }
    const name = `AmedWmkBg${cache.size}`;
    page.node.setXObject(PDFName.of(name), ref);
    /*
     * ⚠ `q … Q` around the paint. An unbalanced state here would leak into the
     * page's own content, which is drawn immediately after this stream and would
     * inherit whatever was left set.
     */
    const paint = out.context.register(out.context.stream(`q 1 0 0 1 0 0 cm /${name} Do Q`));
    const C = PDFName.of("Contents");
    const prev = page.node.get(C);
    const list = prev instanceof PDFArray ? prev.asArray() : prev ? [prev] : [];
    page.node.set(C, out.context.obj([paint, ...list]));
  }
}

/**
 * Stamp the watermark across one page.
 *
 * ⚠⚠ **The geometry lives in `watermark/watermark.ts` and the METRICS come from
 * the real font here.** `watermarkOrigin` takes the measured width and height
 * rather than estimating them, so there is one set of numbers rather than two
 * that can disagree — the same split `drawHeaderFooter` uses below.
 *
 * ⚠ `inCanonicalSpace` for the same reason the header uses it: a rotated page or
 * a CropBox with a non-zero origin otherwise puts the mark somewhere else
 * entirely, and every fixture here bar one is the identity case that hides it.
 */
export function drawWatermark(
  page: PDFPage,
  cfg: WatermarkConfig,
  pageIndex: number,
  font: PDFFont,
): void {
  if (!watermarkAppliesToPage(cfg, pageIndex)) return;
  const text = winAnsiSafe(cfg.text);
  if (!text.trim()) return;
  const { size, matrix } = canonicalFrame(page);
  const width = font.widthOfTextAtSize(text, cfg.fontSize);
  const height = font.heightAtSize(cfg.fontSize);
  const at = watermarkOrigin(cfg, size, width, height);
  inCanonicalSpace(page, matrix, () => {
    page.drawText(text, {
      x: at.x,
      y: at.y,
      size: cfg.fontSize,
      font,
      color: hexToRgb(cfg.color),
      rotate: degrees(at.rotation),
      opacity: cfg.opacity,
    });
  });
}

export function drawHeaderFooter(
  page: PDFPage,
  cfg: HeaderFooterConfig,
  ctx: HeaderCtx,
  font: PDFFont,
): void {
  const slots = slotsForPage(cfg, ctx);
  if (!slots.length) return;
  const { size, matrix } = canonicalFrame(page);
  // hexToRgb already returns pdf-lib's RGB, NaN-guarded.
  const color = hexToRgb(cfg.color);
  inCanonicalSpace(page, matrix, () => {
    for (const s of slots) {
      const text = winAnsiSafe(s.text);
      const width = font.widthOfTextAtSize(text, cfg.fontSize);
      const at = slotPosition(cfg, s, size, width);
      page.drawText(text, {
        x: at.x,
        y: at.y,
        size: cfg.fontSize,
        font,
        color,
      });
    }
  });
}

/**
 * Put `/AcroForm` back after a `copyPages` rebuild.
 *
 * ⚠⚠ **Without this, ANY page operation silently destroyed every form field.**
 * Rotate or reorder one page and the save takes the rebuild path, whose own
 * comment already admitted it drops "OCGs, outlines, form fields, named dests" —
 * outlines and labels are re-baked afterwards and form fields were not. Fill a
 * form, rotate a page, save, and the fields were gone with no message.
 *
 * ⚠⚠ **And it looked FINE from inside this app.** `copyPages` carries the
 * `/Widget` annotations across with their `/AP` and `/V`, so the fields still
 * DREW, and pdf.js — which the Forms panel reads through — still reported their
 * names, types and values off the page. Only the catalog entry was missing, so
 * our panel showed an intact form that no other viewer could see. That
 * asymmetry is why it survived: every check inside the app agreed.
 *
 * The widgets are already here; this only rebuilds the index the catalog needs.
 * A widget merged with its field dictionary IS the field (pdf-lib writes them
 * that way for a single-widget field); one with a `/Parent` contributes its
 * parent instead, so a radio group's several widgets yield one field.
 *
 * ⚠ **Duplicate field names across COMBINED sources are left as they are, and
 * that is a decision, not an oversight.** Two sources each carrying
 * `contractor.name` produce two same-named fields. Measured: both keep their own
 * value and pdf.js reads both back correctly. ⚠ But PDF 32000-1 §12.7.3.2 says
 * fields sharing a fully-qualified name ARE one field, so a stricter viewer may
 * well propagate an edit of one to the other — **unverified, no Acrobat here.**
 * Renaming them would break any extraction keyed on the name, and dropping them
 * is what this function exists to stop. Losing every field in every case was
 * worse than a duplicate name in a rare one.
 */
export function reattachAcroForm(doc: PDFDocument): void {
  const fields: PDFRef[] = [];
  const seen = new Set<PDFRef>();
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const widget = annots.lookup(i);
      if (!(widget instanceof PDFDict)) continue;
      if (String(widget.lookup(PDFName.of("Subtype"))) !== "/Widget") continue;
      const parent = widget.lookup(PDFName.of("Parent"));
      const own = widget.has(PDFName.of("FT"));
      const inherited = parent instanceof PDFDict && parent.has(PDFName.of("FT"));
      // ⚠ A /Widget with no /FT anywhere is not a form field — leaving it out
      // keeps a stray annotation from becoming a phantom field in the panel.
      // ⚠ SHIPS UNTESTED, deliberately: no mutant kills this line, because such
      // a widget has no `/Parent` either, so `ref` comes back undefined and the
      // `PDFRef` check below already drops it. Kept as the statement of intent
      // (and as cover for a stray widget that DOES carry a non-field parent),
      // labelled rather than covered by a test that cannot fail.
      if (!own && !inherited) continue;
      const ref = own ? annots.get(i) : widget.get(PDFName.of("Parent"));
      if (ref instanceof PDFRef && !seen.has(ref)) {
        seen.add(ref);
        fields.push(ref);
      }
    }
  }
  // ⚠ Nothing to index is NOT the same as an empty form: writing an /AcroForm
  // with no /Fields onto a document that never had one is the shape that made
  // `signedFields` blind on the FHES set. Leave the catalog alone.
  if (!fields.length) return;
  const coRefs: PDFRef[] = [];
  for (const ref of fields) {
    const d = doc.context.lookup(ref);
    if (!(d instanceof PDFDict)) continue;
    const aa = d.lookup(PDFName.of("AA"));
    if (aa instanceof PDFDict && aa.has(PDFName.of("C"))) {
      coRefs.push(ref);
    }
  }
  const acro = doc.context.obj({});
  acro.set(PDFName.of("Fields"), doc.context.obj(fields));
  if (coRefs.length > 0) acro.set(PDFName.of("CO"), doc.context.obj(coRefs));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(acro));
}

/**
 * Bake a bookmark tree into the catalog as `/Outlines` (PDF 32000-1 §12.3.3).
 *
 * ⚠ **Nothing wrote outlines before this.** The panel read them and navigated,
 * so bookmark EDITING built on top would have looked like it worked and lost
 * every change the moment the file was saved.
 *
 * `undefined` leaves the source document's own `/Outlines` alone — that is the
 * common path, and rewriting an untouched outline would be a lossy no-op (we
 * model title, destination page, colour and the bold/italic flags; a real outline can
 * carry colours, actions and open/closed state we would drop). An explicit `[]`
 * CLEARS it, which is what deleting the last bookmark has to mean.
 */
export function bakeOutlines(doc: PDFDocument, tree?: OutlineNode[] | null): void {
  if (tree === undefined) return;
  const ctx = doc.context;
  /**
   * ⚠⚠⚠ **THE OLD OUTLINE IS SWEPT, BECAUSE DROPPING `/Outlines` DOES NOT
   * DELETE IT.** pdf-lib's `save()` writes every indirect object in the context,
   * referenced or not (measured 2026-09-02), so deleting the last bookmark left
   * every `/Title` in the file — bookmark titles on a drawing set are sheet
   * names, revision numbers and client names, and the user had just removed
   * them. The same is true when the outline is REPLACED: the old items are
   * detached exactly as completely.
   * ⚠ Only the outline this call detached is a candidate, and the sweep keeps
   * anything the finished document can still reach — a destination array shared
   * with a link, a page named by `/Dest`.
   */
  const oldOutline = doc.catalog.get(PDFName.of("Outlines"));
  if (!tree || tree.length === 0) {
    doc.catalog.delete(PDFName.of("Outlines"));
    if (oldOutline) sweepOrphans(doc, transitiveClosure(doc, [oldOutline]));
    return;
  }
  const pages = doc.getPages();

  /** Build one level; returns [firstRef, lastRef, visibleDescendantCount]. */
  const build = (nodes: OutlineNode[], parent: PDFRef): [PDFRef, PDFRef, number] => {
    const refs = nodes.map(() => ctx.nextRef());
    let total = 0;
    nodes.forEach((node, i) => {
      const dict = PDFDict.withContext(ctx);
      dict.set(PDFName.of("Title"), pdfText(node.title));
      dict.set(PDFName.of("Parent"), parent);
      if (i > 0) dict.set(PDFName.of("Prev"), refs[i - 1]);
      if (i < refs.length - 1) dict.set(PDFName.of("Next"), refs[i + 1]);

      // A destination page that no longer exists is dropped rather than written
      // as a dangling ref — a bookmark that goes nowhere beats one that crashes
      // a reader, and a header bookmark legitimately has none.
      const page = node.pageIndex != null ? pages[node.pageIndex] : undefined;
      if (page) {
        const dest = PDFArray.withContext(ctx);
        dest.push(page.ref);
        // /XYZ with nulls means "this page, keep the current position and zoom" —
        // the least surprising jump, and what most producers write.
        dest.push(PDFName.of("XYZ"));
        dest.push(PDFNull);
        dest.push(PDFNull);
        dest.push(PDFNull);
        dict.set(PDFName.of("Dest"), dest);
      }

      // /F bit 1 is italic, bit 2 is bold (Table 153).
      const flags = (node.italic ? 1 : 0) | (node.bold ? 2 : 0);
      if (flags) dict.set(PDFName.of("F"), PDFNumber.of(flags));

      /**
       * /C — the title colour, three 0..1 components (Table 153). Written only
       * when we have one.
       *
       * ⚠ An absent `/C` means "the viewer's default", which is not the same as
       * black: writing `[0 0 0]` onto every bookmark would repaint the entire
       * outline of any document that never had colours, and it would do it on
       * an ordinary Save.
       */
      const rgb = hexToComponents(node.color);
      if (rgb) {
        const c = PDFArray.withContext(ctx);
        for (const v of rgb) c.push(PDFNumber.of(v));
        dict.set(PDFName.of("C"), c);
      }

      let sub = 0;
      if (node.children.length) {
        const [first, last, count] = build(node.children, refs[i]);
        dict.set(PDFName.of("First"), first);
        dict.set(PDFName.of("Last"), last);
        /**
         * §1453 Save Collapse State — the SIGN of `/Count` is the state
         * (§12.3.3). Positive = open and showing this many descendants;
         * negative = CLOSED, the magnitude being how many *would* show.
         *
         * ⚠⚠ A closed node contributes only ITSELF to its parent's count,
         * because the parent's `/Count` is the number of rows the pane
         * actually shows. Adding `count` here regardless would overstate every
         * ancestor of a collapsed node — a number no reader recomputes and
         * every reader trusts.
         */
        dict.set(PDFName.of("Count"), PDFNumber.of(node.collapsed ? -count : count));
        sub = node.collapsed ? 0 : count;
      }
      ctx.assign(refs[i], dict);
      total += 1 + sub;
    });
    return [refs[0], refs[refs.length - 1], total];
  };

  const rootRef = ctx.nextRef();
  const [first, last, count] = build(tree, rootRef);
  const root = PDFDict.withContext(ctx);
  root.set(PDFName.of("Type"), PDFName.of("Outlines"));
  root.set(PDFName.of("First"), first);
  root.set(PDFName.of("Last"), last);
  root.set(PDFName.of("Count"), PDFNumber.of(count));
  ctx.assign(rootRef, root);
  doc.catalog.set(PDFName.of("Outlines"), rootRef);
  if (oldOutline) sweepOrphans(doc, transitiveClosure(doc, [oldOutline]));
}

/**
 * Bake a /PageLabels number tree into the catalog from a per-logical-page label
 * array (Number Pages / Create Page Labels). Each page gets an explicit label
 * entry (`<< /P (label) >>`, no /S so the /P is used verbatim), so a page whose
 * override differs from a numeric scheme survives. Skipped when no labels are
 * given — the original document's /PageLabels (if any) then rides untouched on
 * the in-place path. An empty entry falls back to the 1-based page number.
 */
export function bakePageLabels(doc: PDFDocument, labels?: (string | null)[]): void {
  if (!labels || labels.length === 0) return;
  const ctx = doc.context;
  const nums = PDFArray.withContext(ctx);
  labels.forEach((lab, i) => {
    nums.push(PDFNumber.of(i));
    const entry = PDFDict.withContext(ctx);
    entry.set(PDFName.of("P"), pdfText(lab && lab.length ? lab : String(i + 1)));
    nums.push(entry);
  });
  const tree = PDFDict.withContext(ctx);
  tree.set(PDFName.of("Nums"), nums);
  doc.catalog.set(PDFName.of("PageLabels"), tree);
}

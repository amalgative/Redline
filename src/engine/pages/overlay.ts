import {
  PDFArray,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
  PDFString,
  concatTransformationMatrix,
  drawObject,
  PDFOperator,
  PDFOperatorNames,
  popGraphicsState,
  pushGraphicsState,
  type PDFEmbeddedPage,
} from "pdf-lib";
import { IDENTITY, type Affine } from "../compare/registration";

/**
 * Overlay Pages (Feature_list.md §277).
 *
 * *"Reveals the differences between the pages of two PDF files by creating a
 * single layered PDF from those pages."*
 *
 * A different OUTPUT from Compare Documents (§275), not a different algorithm.
 * Compare rasterizes, diffs and clouds — it tells you where the differences are.
 * This stacks the sheets themselves into one document with a real optional
 * content group per source, so a reviewer can toggle each on and off and see the
 * drawings register against each other. Nothing is rasterized and nothing is
 * measured; the page content is carried across intact.
 *
 * ## How the layering is done
 *
 * ⚠ **`/OC` on the embedded form XObject, NOT `BDC`/`EMC` marked content in the
 * page stream.** Both are legal ways to put content in an optional content
 * group, but a page here is exactly one embedded Form XObject per layer, and an
 * XObject dictionary carries its own `/OC` entry. Wrapping the draw operators in
 * marked content instead would mean editing the content stream we just wrote and
 * would break the moment anything else drew onto the page.
 *
 * The catalog then needs `/OCProperties`: `/OCGs` listing every group, and a
 * default configuration `/D` with `/Order` (what the Layers panel shows) and
 * `/ON` (what starts visible). ⚠ **A viewer that finds an `/OC` reference with
 * no `/OCProperties` entry is entitled to ignore the group entirely**, which
 * renders as "the layers did nothing" — the content is all there and all
 * visible, permanently.
 *
 * ## ⚠ Layer order is draw order, and the LAST one is on top
 *
 * The layers are drawn in the order given, so the last one supplied paints over
 * the earlier ones wherever it is opaque. Most drawings paint no background, so
 * the sheets genuinely superimpose — but a sheet that fills its own page with
 * white WILL hide everything under it. That is a property of the source PDF, not
 * a bug here, and it is reported rather than worked around: silently reordering
 * or forcing a blend mode would falsify the drawing.
 */

/** One source in the overlay: a file, the pages to take, and what to call it. */
export interface OverlayLayer {
  /** Shown in a viewer's Layers panel, so it has to identify the source. */
  name: string;
  bytes: Uint8Array;
  /** 0-based page indices to take, in output order. */
  pages: number[];
  /**
   * The colour this sheet is drawn in, `[r, g, b]` 0..1 — §277's *"superimposed
   * in colour"*, which is the whole point of an overlay: two monochrome plots
   * stacked in their own ink are indistinguishable, and the reader cannot tell
   * which line came from which issue.
   *
   * ⚠ `null` keeps the source's own colours. Omitted takes `TINTS` by position.
   */
  tint?: readonly [number, number, number] | null;
  /**
   * §171 registration to apply to this layer, in PDF user space.
   *
   * ⚠ Omitted means the identity, which is NOT the same as "no registration
   * needed" — it is "none was supplied". Overlay refuses to guess an alignment
   * (see the header), so an unregistered layer lands at its natural size and
   * position and the difference between two plot scales stays visible rather
   * than being quietly removed.
   */
  transform?: Affine;
}

export interface OverlayResult {
  bytes: Uint8Array;
  /** Output page count — the LONGEST layer's page list. */
  pageCount: number;
  /** Layer names in `/Order`, for the caller to report. */
  layers: string[];
  /**
   * Output pages where a layer had no page to contribute.
   *
   * ⚠ Reported, never silently padded. A layer that runs out is a real
   * asymmetry between the two issues — one has sheets the other does not — and
   * an output that looks complete hides it.
   */
  shortLayers: { layer: string; missingPages: number }[];
}

/** Page size in points. */
interface Size {
  width: number;
  height: number;
}

/** The box every layer on one output page is fitted into: the largest supplied. */
function unionSize(sizes: Size[]): Size {
  return {
    width: Math.max(1, ...sizes.map((s) => s.width)),
    height: Math.max(1, ...sizes.map((s) => s.height)),
  };
}

/**
 * Register an optional content group and return its ref.
 *
 * ⚠ `/Name` is a text string and is what the viewer's Layers panel displays. A
 * group with no name shows as a blank row, which is indistinguishable from a
 * broken layer.
 */
function makeOcg(doc: PDFDocument, name: string): PDFRef {
  // ⚠ **UTF-16BE hex, not a literal string.** `PDFString.of` writes a non-ASCII
  // character as a raw byte, which readers then interpret as PDFDocEncoding —
  // and neither pdf-lib nor **pdf.js** maps it back. An em-dash came out of both
  // as U+0014, so a layer called "Plan — page 1" reads as a control character in
  // the Layers panel. Real filenames carry accents routinely, so this is not an
  // edge case. `fromText` writes the BOM + UTF-16BE form every reader handles.
  return doc.context.register(
    doc.context.obj({ Type: "OCG", Name: PDFHexString.fromText(name) }),
  );
}

/**
 * Attach `/OCProperties` to the catalog.
 *
 * ⚠ Without this the `/OC` entries below are dangling and a viewer may show
 * every layer permanently — see the header. `/D` is the DEFAULT configuration:
 * `/Order` drives the panel's list, `/ON` decides what is visible on open.
 * Everything starts ON, because an overlay whose layers are all hidden opens as
 * a blank sheet and reads as a failed export.
 */
function setOcProperties(doc: PDFDocument, ocgs: PDFRef[]): void {
  const all = doc.context.obj(ocgs);
  const order = doc.context.obj(ocgs);
  const on = doc.context.obj(ocgs);
  doc.catalog.set(
    PDFName.of("OCProperties"),
    doc.context.obj({
      OCGs: all,
      D: doc.context.obj({ Order: order, ON: on, BaseState: PDFName.of("ON") }),
    }),
  );
}

/**
 * Build one layered PDF from several sources (§277).
 *
 * ⚠ Takes N layers rather than exactly two. The spec says "two PDF files" and
 * the dialog offers two, but the shape of the work is identical for three, and
 * a two-argument signature would have to be rewritten for §382's batch overlay
 * of "multiple files". Nothing here assumes a count.
 */
/**
 * The default palette, by layer position — §277's *"superimposed in colour"*.
 *
 * ⚠ Red then blue, the pair Revu uses, because they are the two a reader can
 * still tell apart photocopied or printed by a monochrome plotter — and because
 * a drawing set's own ink is usually black, so neither collides with it.
 */
const TINTS: readonly (readonly [number, number, number])[] = [
  [0.85, 0.1, 0.1],
  [0.1, 0.3, 0.85],
  [0.1, 0.6, 0.2],
  [0.6, 0.2, 0.7],
];

/**
 * Paint one embedded page as a flat colour, using its own ink as the stencil.
 *
 * ## ⚠⚠⚠ A LUMINOSITY SOFT MASK, INVERTED — and the inversion is the trick
 *
 * The artwork is drawn into a transparency group over WHITE, so ink is dark and
 * paper is light. That group is then used as a `/Luminosity` soft mask, which
 * makes bright areas opaque — **the exact opposite of what is wanted**. The
 * `/TR` transfer function `{ 1 exch sub }` flips it, so the mask is opaque
 * where the ink is and clear where the paper is. A solid fill through that mask
 * lands only on the linework.
 *
 * ⚠⚠ **Rasterising and recolouring would have been the other option, and it is
 * the wrong one for a drawing set**: it fixes the resolution at the moment of
 * the overlay, so zooming in on a 1:100 detail shows the pixels of whatever
 * scale happened to be chosen. This stays vector.
 *
 * ⚠ The white backdrop inside the group is REQUIRED. Without it the group's
 * uninitialised backdrop is black, luminosity is 0 everywhere the artwork does
 * not draw, and the inverted mask paints the tint across the entire sheet —
 * which reads as "the overlay lost the drawing".
 */
function tintedLayer(
  out: PDFDocument,
  embRef: PDFRef,
  size: Size,
  rgb: readonly [number, number, number],
): { gsName: string; gs: PDFRef } {
  const ctx = out.context;
  const w = size.width;
  const h = size.height;
  const maskForm = ctx.flateStream("q /L Do Q", {
    Type: "XObject",
    Subtype: "Form",
    FormType: 1,
    BBox: [0, 0, w, h],
    Group: ctx.obj({ S: "Transparency", CS: "DeviceGray", I: true, K: false }),
    Resources: ctx.obj({ XObject: ctx.obj({ L: embRef }) }),
  });
  const maskRef = ctx.register(maskForm);
  /*
   * ⚠⚠⚠ `/S /Alpha`, NOT `/Luminosity` — and the first version got this wrong
   * in a way worth recording. Luminosity needs the artwork over a white
   * backdrop and then an inverted `/TR` transfer function, because bright means
   * OPAQUE and paper is the brightest thing on the sheet. Measured 2026-09-05:
   * the whole page came back tinted — 1,090,584 px on a 918×1188 render, every
   * pixel — because the inversion was not applied and white paper masked in at
   * full opacity.
   *
   * ▶ An ALPHA mask needs no inversion and no backdrop: the group's alpha is
   * nonzero exactly where the artwork put marks. `/I true` makes the group
   * isolated, so it composites against a transparent backdrop rather than
   * inheriting the page's.
   *
   * ⚠ A source that paints its own opaque white background is fully opaque by
   * this measure and will tint solid. That is a real limit of any stencil taken
   * from alpha, and it is why `tint: null` exists.
   */
  const gs = ctx.obj({
    Type: "ExtGState",
    SMask: ctx.obj({ S: "Alpha", G: maskRef }),
  });
  const gsRef = ctx.register(gs);
  return { gsName: `Tint${(rgb[0] * 255) | 0}_${(rgb[1] * 255) | 0}_${(rgb[2] * 255) | 0}`, gs: gsRef };
}

export async function buildOverlayPdf(layers: readonly OverlayLayer[]): Promise<OverlayResult> {
  if (layers.length < 2) {
    throw new Error("An overlay needs at least two sources.");
  }
  const out = await PDFDocument.create();
  const pageCount = Math.max(...layers.map((l) => l.pages.length));
  if (!pageCount) throw new Error("No pages were selected to overlay.");

  // Embed every layer's pages up front: one `embedPdf` per source rather than
  // one per page, so a 40-sheet overlay parses each file once.
  const embedded: PDFEmbeddedPage[][] = [];
  for (const layer of layers) {
    embedded.push(await out.embedPdf(layer.bytes, [...layer.pages]));
  }

  const ocgs = layers.map((l) => makeOcg(out, l.name));
  /** Form refs awaiting their `/OC`, filled once the flush below materialises them. */
  const tag: { ref: PDFRef; ocg: PDFRef }[] = [];

  for (let i = 0; i < pageCount; i++) {
    const present = layers
      .map((_layer, li) => ({ li, page: embedded[li][i] }))
      .filter((e) => !!e.page);
    const size = unionSize(present.map((e) => ({ width: e.page.width, height: e.page.height })));
    const page = out.addPage([size.width, size.height]);

    for (const { li, page: emb } of present) {
      // ⚠ Drawn at the origin at NATURAL SIZE unless a §171 registration says
      // otherwise — never scaled to FIT. Stretching one plot onto another
      // silently rescales the drawing and every measurement taken across the
      // overlay would be wrong; a registration is different, because the user
      // stated the correspondence rather than the app guessing it.
      //
      // ⚠ Written as an explicit `cm` rather than through `drawPage`'s
      // rotate/skew/scale options. Those parameters compose in a fixed order
      // that a general affine does not always decompose into, and a matrix that
      // is nearly right produces a sheet that is plausibly wrong — the failure
      // mode this whole feature exists to remove. ONE path for both cases, so
      // the unregistered overlay cannot work while the registered one breaks.
      const t = layers[li].transform ?? IDENTITY;
      const key = page.node.newXObject("Layer", emb.ref);
      /**
       * §277 *"superimposed in COLOUR"*. ⚠ Opt out with `tint: null` to keep a
       * sheet's own ink; omitting it takes `TINTS` by position.
       *
       * ⚠⚠ The `cm` is applied BEFORE the graphics state is set, so a §171
       * registration moves the mask and the paint together. Setting the state
       * first would align the colour to the page while the stencil followed the
       * drawing — a sheet tinted everywhere except where its lines are.
       *
       * ⚠ The fill rect is deliberately far larger than the page. The soft mask
       * is what confines the paint, so an oversized rect cannot spill; a
       * page-sized one CAN fall short once a registration translates the layer,
       * leaving the moved edge of the drawing uncoloured.
       */
      const tint = layers[li].tint === undefined ? TINTS[li % TINTS.length] : layers[li].tint;
      if (tint) {
        const { gsName, gs } = tintedLayer(out, emb.ref, size, tint);
        page.node.setExtGState(PDFName.of(gsName), gs);
        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(t.a, t.b, t.c, t.d, t.e, t.f),
          PDFOperator.of(PDFOperatorNames.SetGraphicsStateParams, [`/${gsName}`]),
          PDFOperator.of(PDFOperatorNames.NonStrokingColorRgb, tint.map((v) => v.toFixed(4))),
          PDFOperator.of(PDFOperatorNames.AppendRectangle, [
            String(-size.width),
            String(-size.height),
            String(size.width * 3),
            String(size.height * 3),
          ]),
          PDFOperator.of(PDFOperatorNames.FillNonZero),
          popGraphicsState(),
        );
      } else {
        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(t.a, t.b, t.c, t.d, t.e, t.f),
          drawObject(key.asString().replace(/^\//, "")),
          popGraphicsState(),
        );
      }
      // Noted now, tagged after the flush below — the form does not exist yet.
      tag.push({ ref: emb.ref, ocg: ocgs[li] });
    }
  }

  // ⚠⚠ **FLUSH BEFORE TAGGING, or the layering silently does nothing.**
  // `embedPdf` hands back a ref immediately but pdf-lib does not create the form
  // XObject until `flush()` (which `save()` calls internally). Setting `/OC`
  // before that writes to an object that is then replaced, so the output has
  // well-formed `/OCProperties`, the right number of groups, both sheets drawn —
  // and not one scrap of content inside a group. Every layer toggle does
  // nothing, which reads as a broken viewer rather than a broken file.
  await out.flush();

  for (const { ref, ocg } of tag) {
    // ⚠ THE LAYERING ITSELF. The embedded page is a Form XObject; giving its
    // dictionary an `/OC` puts everything it draws in that group.
    const form = out.context.lookup(ref);
    if (form && "dict" in form) {
      (form as { dict: { set: (k: PDFName, v: PDFRef) => void } }).dict.set(
        PDFName.of("OC"),
        ocg,
      );
    }
  }

  setOcProperties(out, ocgs);

  const shortLayers = layers
    .map((l) => ({ layer: l.name, missingPages: pageCount - l.pages.length }))
    .filter((s) => s.missingPages > 0);

  return {
    bytes: await out.save(),
    pageCount,
    layers: layers.map((l) => l.name),
    shortLayers,
  };
}

/**
 * Pair the pages of two documents by index, the way §277 describes.
 *
 * ⚠ Runs to the LONGER document, unlike Compare's `pairByIndex`, which stops at
 * the shorter. The two features want opposite things from a leftover page: a
 * comparison of a page against nothing is meaningless and would cloud the whole
 * sheet, but an overlay of a page against nothing is simply that page on its own
 * — which is the correct depiction of "this sheet exists in one issue only".
 */
export function overlayPageLists(counts: readonly number[]): number[][] {
  const longest = Math.max(0, ...counts);
  return counts.map((n) => Array.from({ length: Math.min(n, longest) }, (_, i) => i));
}

/** Read an existing document's OCG names, for a caller that wants to report them. */
export async function readLayerNames(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const props = doc.catalog.lookup(PDFName.of("OCProperties"));
  if (!props || !("get" in props)) return [];
  const ocgs = (props as { get: (k: PDFName) => unknown }).get(PDFName.of("OCGs"));
  const arr = ocgs instanceof PDFArray ? ocgs : null;
  if (!arr) return [];
  const names: string[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const g = arr.lookup(i);
    const n = g && "get" in g ? (g as { get: (k: PDFName) => unknown }).get(PDFName.of("Name")) : null;
    // Both forms are legal in a PDF we did not write, so read both.
    if (n instanceof PDFHexString || n instanceof PDFString) names.push(n.decodeText());
  }
  return names;
}

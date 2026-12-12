import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFPage } from "pdf-lib";
import { annotNM, pageAnnotDicts } from "../documents/model3d";
import {
  canonicalToUser,
  mapRect,
  normalizeQuarter,
  userToCanonical,
  type PdfBox,
  type Quarter,
} from "../export/pageTransform";
import type { Markup, Model3DMarkup } from "../scene/markup";
import { annotRect } from "./embedded";

/**
 * **The 3D model WINDOW** — `Feature_list.md:354`'s second clause, *"enables
 * resizing and moving existing 3D model windows on the PDF"*.
 *
 * ## ⚠⚠ What a window is, and what it is NOT
 *
 * A window is the **rectangle a 3D annotation occupies on a page** — nothing
 * more. This module never looks at a model, never parses a mesh, and never
 * decides whether one can be rendered. `documents/model3d.ts` answers *"what 3D
 * content is here and can we honour it"*; `embedded.ts` answers *"where are the
 * glTF bytes"*; this answers *"where on the sheet is the frame, and may I move
 * it"*. Three questions, three modules, and keeping them apart is what stops a
 * geometry decision leaking into a layout one.
 *
 * ## ⚠⚠⚠ THE WINDOW IS A PROXY. THE `/Rect` IS THE TRUTH.
 *
 * A {@link Model3DMarkup} is **derived state and is never persisted** — not into
 * the `.amed` payload, not into the exported PDF's attachment. It is re-read
 * from the annotation every time the document opens. The reason is that the
 * annotation's own `/Rect` is the only thing a *different* PDF viewer will ever
 * honour, so storing a second copy beside it would create two opinions about
 * where a window is, and nothing that could reconcile them after a third-party
 * edit. (`amalgative_build`'s B17 makes the identical call about an issue: it is
 * derived and never stored, while a mute is authored and is.)
 *
 * ▶ Consequences, all of them deliberate:
 * - A move or resize is written back by **mutating the existing annotation's
 *   `/Rect` in place** ({@link applyModel3DWindows}) — the precedent is
 *   `forms/formWrite.ts`, which is the only other thing here that edits an
 *   annotation someone else wrote rather than replacing it.
 * - **Nothing else about the annotation is touched.** Not `/3DD`, not `/AP`, not
 *   `/3DV`, not `/RichMediaContent`. §H10.4's retain proof — *"a save
 *   round-trips the PRC stream byte-identically"* — therefore still holds after
 *   a window has been dragged, and `window.roundtrip.test.ts` measures exactly
 *   that rather than assuming it.
 *
 * ## ⚠⚠⚠ THE TRAP THIS MODULE EXISTS TO AVOID, WHICH IS A FILE-DESTROYING ONE
 *
 * A markup's `id` **is** the source annotation's `/NM` (rule R4/R5 —
 * `pdfAnnots.ts`). `keptAfterReplacing` drops any existing annotation whose
 * `/NM` a markup being written claims, on the grounds that *we* represent it
 * now. For every other markup that is correct. For a model window it is
 * catastrophic: the writer's `subtypeFor` has no arm for `model3d`, so the
 * original `/RichMedia` or `/3D` annotation would be **removed from `/Annots`
 * and not written back** — the model window, its asset name tree and its stream
 * reference gone, on an ordinary Ctrl+S, with every gate green.
 *
 * ▶ So a model window is filtered OUT of the annotation writers entirely
 * ({@link isModel3DWindow}, applied once at the top of `exportAnnotatedPdf`) and
 * its geometry is applied by this module instead. `window.export.test.ts`
 * mutation-proves the filter by removing it and watching the annotation vanish.
 *
 * ## ⚠ Addressable, or honestly not
 *
 * A window can only be written back if the file gave its annotation an `/NM`,
 * because that is the only stable identity available — an array index is
 * invalidated by any third-party edit, and a `PDFRef` does not survive the
 * rebuild path's `copyPages`. An annotation **without** an `/NM` is still
 * reported (so the panel can say it is there) but is **not** turned into a
 * markup, so it cannot be selected, dragged, or silently lost.
 * ⚠ Minting an `/NM` for it would make the window movable and is a deliberate
 * non-goal here: it writes a key into a third party's annotation for our own
 * convenience, which is R5's line. It is recorded as owed rather than done.
 * ⚠⚠ **How common a missing `/NM` is in the wild is NOT MEASURED** — the corpus
 * contains exactly one file with any 3D in it and it is one we generated. Do not
 * read the fixture's two named annotations as evidence about Revit's output.
 */

/**
 * The annotation subtypes that present as a 3D model window.
 *
 * ⚠ `/RichMedia` is here because `Feature_list.md:204` names it as the Rich
 * Media viewer's own construct and it is what carries a glTF (`embedded.ts`);
 * `/3D` is ISO 32000-2's PRC/U3D annotation. Both are a framed viewport on a
 * page, which is the only property this module cares about — a window is
 * movable whether or not its contents can be drawn.
 */
export const MODEL3D_WINDOW_SUBTYPES = ["3D", "RichMedia"] as const;
export type Model3DCarrier = (typeof MODEL3D_WINDOW_SUBTYPES)[number];

/** One 3D model window found on a page. */
export interface Model3DWindow {
  /** The annotation's `/NM`. `null` when the file gives none — see the header. */
  name: string | null;
  /** Which PDF construct frames it. */
  carrier: Model3DCarrier;
  /** 0-based page index. */
  page: number;
  /**
   * The window's rect in **CANONICAL** coordinates (`plan.md` §3.2) — the space
   * every markup is authored in, not the raw `/Rect`.
   *
   * ⚠⚠ The two coincide only on an unrotated, origin-CropBox page, which is
   * every sample in `fixtures/`. `pageTransform.ts`'s header records that this
   * is exactly how the mismatch went unnoticed last time, so the conversion is
   * done here rather than left to the caller.
   */
  rect: { x: number; y: number; width: number; height: number } | null;
}

/**
 * Every 3D model window in a document, with its rect already in canonical space.
 *
 * ⚠ Never throws, on `embedded.ts`'s rule: a panel asking "are there windows
 * here" must get an answer for every file a user can open, including broken
 * ones. ⚠ An encrypted document yields an empty list rather than a wrong one —
 * pdf-lib does not decrypt, so its annotation dictionaries are not trustworthy.
 */
export async function find3DWindows(bytes: ArrayBuffer | Uint8Array): Promise<Model3DWindow[]> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes as ArrayBuffer, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
  } catch {
    return [];
  }
  if (doc.isEncrypted) return [];

  const out: Model3DWindow[] = [];
  doc.getPages().forEach((page, index) => {
    const toCanonical = userToCanonical(pageBox(page), pageQuarter(page));
    for (const dict of pageAnnotDicts(doc, page)) {
      const carrier = carrierOf(dict);
      if (!carrier) continue;
      const user = annotRect(doc, dict);
      out.push({
        name: annotNM(dict),
        carrier,
        page: index,
        rect: user
          ? boxOf(
              mapRect(toCanonical, {
                minX: user.x,
                minY: user.y,
                maxX: user.x + user.width,
                maxY: user.y + user.height,
              }),
            )
          : null,
      });
    }
  });
  return out;
}

/**
 * The markups a set of windows becomes — one per ADDRESSABLE window.
 *
 * ⚠ A window with no `/NM` or no `/Rect` yields nothing, deliberately: a markup
 * that cannot be written back would let someone drag a frame and lose the edit
 * on save, which is worse than a frame that does not move.
 */
export function model3DWindowMarkups(
  windows: readonly Model3DWindow[],
  opts: { layerId?: string | null; author?: string; createdAt?: number } = {},
): Model3DMarkup[] {
  const out: Model3DMarkup[] = [];
  for (const w of windows) {
    if (!w.name || !w.rect) continue;
    out.push({
      // ⚠⚠ The `/NM` verbatim, as R4 requires — this IS the identity the
      // writeback addresses. A minted id would move a window nobody could find.
      id: w.name,
      type: "model3d",
      page: w.page,
      layerId: opts.layerId ?? null,
      carrier: w.carrier,
      x: w.rect.x,
      y: w.rect.y,
      width: w.rect.width,
      height: w.rect.height,
      // The frame is chrome for a viewport, not ink: a thin outline, no fill.
      // ⚠ It is never exported as an appearance — see the header — so these
      // values affect the screen only.
      strokeColor: "#3b6ea5",
      strokeWidth: 1,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 0,
      lineStyle: "solid",
      author: opts.author ?? "Document",
      createdAt: opts.createdAt ?? 0,
      subject: w.carrier === "3D" ? "3D Model" : "Rich Media",
      // ⚠ Locked markups are skipped by the select tool; a window must NOT be
      // locked or the clause cannot be satisfied. Stated rather than left to a
      // default, because `effectiveLocked` also consults the layer.
      locked: false,
    });
  }
  return out;
}

/** Is this markup a 3D model window proxy? The one predicate the seams use. */
export function isModel3DWindow(m: Markup): m is Model3DMarkup {
  return m.type === "model3d";
}

/**
 * Write each window markup's rect back onto the annotation it proxies, **in
 * place**, and return how many were applied.
 *
 * ⚠⚠ **Only `/Rect` is set.** That is the whole contract, and it is what keeps
 * §H10.4's byte-identical retain proof true across a move.
 *
 * ⚠ Matched by `/NM` **within the markup's page**, never by index or ref: the
 * rebuild path copies pages, so a ref captured before the copy is stale, while
 * `/NM` survives because `copyPages` deep-copies the dictionary.
 *
 * ⚠ A markup whose annotation is no longer there is skipped silently. It is not
 * an error state: a third-party editor may legitimately have deleted the window
 * between open and save, and re-creating it from a proxy would resurrect a frame
 * with no model behind it.
 */
export function applyModel3DWindows(doc: PDFDocument, windows: readonly Model3DMarkup[]): number {
  if (!windows.length) return 0;
  const pages = doc.getPages();
  let applied = 0;
  for (const m of windows) {
    const page = pages[m.page];
    if (!page) continue;
    const toUser = canonicalToUser(pageBox(page), pageQuarter(page));
    for (const dict of pageAnnotDicts(doc, page)) {
      if (!carrierOf(dict)) continue;
      if (annotNM(dict) !== m.id) continue;
      const r = mapRect(toUser, {
        minX: m.x,
        minY: m.y,
        maxX: m.x + m.width,
        maxY: m.y + m.height,
      });
      dict.set(
        PDFName.of("Rect"),
        doc.context.obj([
          PDFNumber.of(r.minX),
          PDFNumber.of(r.minY),
          PDFNumber.of(r.maxX),
          PDFNumber.of(r.maxY),
        ]),
      );
      applied++;
      break;
    }
  }
  return applied;
}

/* ── internals ─────────────────────────────────────────────────────────────── */

/** The window carrier this annotation is, or null when it is not one. */
function carrierOf(dict: PDFDict): Model3DCarrier | null {
  const sub = String(dict.get(PDFName.of("Subtype")));
  for (const name of MODEL3D_WINDOW_SUBTYPES) if (sub === `/${name}`) return name;
  return null;
}

/**
 * The page's CropBox, falling back to its MediaBox.
 *
 * ⚠ CropBox and not MediaBox first: `pageTransform.ts` defines canonical space
 * against what pdf.js renders, and pdf.js builds its viewport from `page.view`,
 * which is the CropBox.
 */
function pageBox(page: PDFPage): PdfBox {
  const b = page.getCropBox() ?? page.getMediaBox();
  return { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
}

/** The page's intrinsic `/Rotate`, snapped to the quarter turn viewers honour. */
function pageQuarter(page: PDFPage): Quarter {
  return normalizeQuarter(page.getRotation().angle);
}

/** An {x,y,width,height} box from a min/max rect. */
function boxOf(r: { minX: number; minY: number; maxX: number; maxY: number }) {
  return { x: r.minX, y: r.minY, width: r.maxX - r.minX, height: r.maxY - r.minY };
}

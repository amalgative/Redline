/**
 * §179 step 5b, the writer — marks in, a redacted DOCUMENT out.
 *
 * This is the piece that turns four proved passes into a file, and it is where
 * two hazards live that no earlier module could see.
 *
 * ## ⚠⚠⚠ HAZARD 1 — DROPPING AN ANNOTATION FROM `/Annots` LEAVES EVERY WORD
 *
 * An annotation is an indirect **object**. Taking its reference out of the
 * page's array leaves the object in the file with `/Contents` and `/RC` intact,
 * and **deleting that object is still not enough** — its appearance stream is a
 * separate indirect object painting the same words, and it outlives its owner.
 *
 * | write | the words in the saved bytes |
 * |---|---|
 * | remove from `/Annots` | **still there** |
 * | …and delete the annotation object | **still there** |
 * | …and delete its `/AP` streams too | gone |
 *
 * ⚠⚠ **Every other instrument calls the first two a success**: pdf.js never
 * reported annotation text in the first place, and re-reading `/Annots` shows
 * the comment gone, because it IS gone from the array. Only a byte search of an
 * uncompressed save can see it. `redactPage.fixture.test.ts` pins it.
 *
 * ## ⚠⚠ HAZARD 2 — MARKS ARE IN CANONICAL SPACE, CONTENT IS IN USER SPACE
 *
 * A markup's coordinates are **canonical**: y-UP, relative to the page's CropBox
 * at its rotation, which is how pdf.js renders it. A content stream's numbers
 * are in raw **user space**. Where those differ — a rotated page, or a CropBox
 * that is not at the origin — a mark used raw names a different region, so the
 * redaction removes the wrong content and reports success.
 *
 * ⚠ This is not hypothetical here: `exportPdf`'s redaction bake shipped with
 * exactly this bug, covering the right area on screen and the wrong area in the
 * file, found by the canvas-vs-bake sweep. **The same mistake in this module
 * does not draw a misplaced box — it deletes the wrong words.**
 *
 * `canonicalToUser` and `mapRect` do the mapping and are already proved.
 * ⚠ `mapRect` re-derives from all FOUR corners: mapping only the two extreme
 * ones is wrong under any rotation, and produces an INVERTED rect whose
 * intersection test is false everywhere — "found nothing" rather than a crash.
 *
 * ⚠⚠ **AND HOW MUCH OF THAT MAPPING THE FIXTURES CAN CHECK IS MEASURED, NOT
 * ASSUMED.** Across all **185** pages in `fixtures/`:
 *
 * | | pages |
 * |---|---|
 * | `/Rotate` 270 | **33** (charles drive 21, the bid set 12) |
 * | `/Rotate` 90 | **7** (the bid set) |
 * | `/Rotate` 180 | **0** |
 * | CropBox not at the origin | **0** |
 * | CropBox ≠ MediaBox | **0** |
 *
 * ⚠⚠ **THIS TABLE ONCE READ "90 or 180 → 0" AND THAT WAS WRONG.** It was taken
 * from a TRUNCATED sample list rather than from the totals, and it caused the
 * 90° case to be written up as unexercisable. `applyRedactions.rotated.fixture.test.ts`
 * now drives BOTH quarter turns on real pages of the bid set.
 *
 * So the ROTATION half has a real control at both turns. **The CROPBOX half
 * still has none** — an offset dropped entirely would pass every fixture in this
 * repo, and only the constructed tests can fail on it.
 *
 * ## The policy
 *
 * ⚠⚠ **A PAGE REFUSES ALONE — the owner's ruling, 2026-08-31.** Apply redacts what it
 * can prove and NAMES the rest. A refused page is left **completely untouched**
 * and reported; it is never partly done. The caller must show the refusals at
 * the same volume as the successes, or a silently skipped page becomes exactly
 * the invisible limitation this feature exists to avoid.
 *
 * ⚠ **The annotation decision is taken over the WHOLE DOCUMENT**, because a
 * per-page closure cannot see a reply on page 3 to a comment redacted on page 1
 * — measured, 24 of 120 replies sit at a `/Rect` disjoint from their parent's.
 * Marks are page-tagged so one page's mark cannot reach another page's
 * annotations at the same coordinates.
 *
 * ⚠⚠ **An annotation owed removal on a REFUSED page is STRANDED and reported.**
 * It cannot be removed — the page is untouched by rule — so the redaction is
 * incomplete in a way the caller has to be able to say out loud.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream } from "pdf-lib";
import { canonicalToUser, mapRect, normalizeQuarter } from "../export/pageTransform.ts";
import { metricsForFont } from "./fontMetrics.ts";
import { operations, tokenize, type InlineImageTally } from "./contentTokens.ts";
import { redactContent, redactPage, type RedactionCounts, type RedactionStage } from "./redactPage.ts";
import { appearanceToPage, markInFormSpace } from "./formSpace.ts";
import type { ImageMasker, RewrittenForm } from "./removeImages.ts";
import {
  cloneImageInto,
  isJpegImageStream,
  maskImageStreamPixels,
  placedQuadArea,
  type DecodedRasterImage,
  type RasterDecoder,
} from "./maskImagePixels.ts";
import { removeCoveredAnnots, type AnnotRemovalResult, type MarkRect } from "./removeAnnots.ts";
import type { XObjectKind } from "./removeImages.ts";
import type { Rect } from "./removeText.ts";
import { sweepOrphans, transitiveClosure } from "../documents/objectGraph.ts";
import {
  boxOf,
  canonicalCorners,
  concatBytes,
  describeDocument,
  emptiedMcids,
  enc,
  figureAltSweep,
  fmt,
  formSourceIn,
  invokedXObjectRefs,
  resolverFor,
  sharedFormRefs,
  type DescentContext,
  type DocumentMark,
} from "./redactionXObjects.ts";

export type { DocumentMark } from "./redactionXObjects.ts";

export interface PageOutcome {
  page: number;
  /** False when this page refused; it is then byte-for-byte untouched. */
  applied: boolean;
  refusals: { stage: RedactionStage; reason: string }[];
  counts?: RedactionCounts;
  /**
   * ⚠⚠ This page's `/Thumb` was removed — see the strip site below. A thumbnail
   * is a raster of the WHOLE page, so it depicts the redacted region as a
   * picture; it is reported because the recipient's viewer will show a page with
   * no sidebar preview and nothing else would say why.
   */
  thumbStripped?: boolean;
  /** Intersected raster images masked at pixel level on this page. */
  imagesMasked?: number;
  /** True when `/PieceInfo` private metadata was stripped from this page. */
  pieceInfoStripped?: boolean;
  /**
   * ⚠ How confidently this page's inline images were delimited.
   * **The owner's ruling, 2026-08-31: proceed, and report it per page.** A `scanned`
   * extent is a very reliable guess and not a proof; refusing on it would make
   * `FHES_Bid_Set_Drawings.pdf` (31,647 inline images) entirely unredactable.
   */
  inlineImages?: InlineImageTally;
}

export interface ApplyRedactionsResult {
  /** The redacted document. Pages that refused are unchanged within it. */
  bytes: Uint8Array;
  pages: PageOutcome[];
  pagesApplied: number;
  pagesRefused: number;
  annotsRemoved: number;
  /**
   * Annotations TRIMMED rather than removed — a mark clipped part of a drawing
   * markup and the rest was kept (the owner's ruling, 2026-09-01).
   *
   * ⚠ Reported separately from `annotsRemoved` because they are different
   * outcomes to a user: one markup is gone, the other is still there with a
   * piece missing. A single number would hide which happened.
   */
  annotsTrimmed: number;
  /**
   * ⚠⚠ Annotations that SHOULD have been removed but sit on a refused page, so
   * could not be. A non-empty list means the redaction is incomplete.
   */
  stranded: { page: number; contents: string }[];
  /** ⚠ Total inline images whose extent was inferred rather than computed. */
  inferredExtents: number;
  /**
   * ⚠⚠ **Tagged `/Figure` elements whose content this operation removed — so their
   * `/Alt` now describes nothing.** Counted in BOTH modes, because the two modes owe the
   * user different things about the same fact (see `altTextsStripped`).
   */
  figuresEmptied: number;
  /**
   * ⚠⚠⚠ **Alternative texts REMOVED, and this is a redaction leak fix rather than a
   * tidy-up.** MEASURED 2026-09-18: redacting a tagged figure removed the picture and
   * left its `/Alt` — *"Site plan showing the location of the monitoring well"* —
   * extractable from the saved file. A redaction that deletes a drawing and keeps a
   * sentence describing it has not redacted anything; it is the annotation leak
   * (`annotationLeak.test.ts`) in another dictionary.
   *
   * ⚠ Zero under `annots: false`. Erase Content is an EDIT, not a purge — it already
   * leaves annotations alone by design — so it reports `figuresEmptied` and alters
   * nothing. The same distinction, on the same flag. (§34, `docs/SPIKE_A11Y.md`.)
   */
  altTextsStripped: number;
  /**
   * Pages whose `/Thumb` was stripped — the owner's ruling, 2026-09-11.
   *
   * ⚠⚠ **THERE IS DELIBERATELY NO COMPANION NUMBER FOR THE IMAGE SATELLITES**
   * (`/SMask`, `/Mask`, `/Alternates`), and the absence is the honest answer
   * rather than an omission. A `/Thumb` is **removed** by this module, so a
   * count of them is a fact it owns. A satellite is only ever **nominated**:
   * `sweepOrphans` deletes it if and only if nothing else in the finished
   * document reaches it, so a nomination count would report bytes as gone that
   * a shared satellite correctly kept. `CLAUDE.md`: a right-sounding number
   * with a false reason is worse than a wrong one.
   */
  thumbsStripped: number;
  /** Raster images masked at the pixel level (e.g. full-page scanned sheets). */
  imagesMasked: number;
  /** Page and catalog `/PieceInfo` dictionaries stripped to close private metadata leaks. */
  pieceInfoStripped: number;
}

export interface ApplyRedactionsOptions {
  /**
   * Controls partial pixel masking for intersected images:
   * - `"scanned"` (default): mask full-page images (>= 50% of page box area) and drop smaller insets whole.
   * - `"all"`: mask any supported raster image whose pixels can be decoded safely.
   * - `"off"`: disable pixel masking and drop all intersected images whole.
   */
  pixelMaskImages?: "scanned" | "all" | "off";
  /** Optional browser/worker decoder for `/DCTDecode` (JPEG) streams. */
  decodeRasterImage?: RasterDecoder;
  /** Strip `/PieceInfo` private metadata from redacted pages and catalog (default `true` for redactions). */
  stripPieceInfo?: boolean;
}

/**
 * What this pass leaves behind, and whom it is allowed to touch.
 *
 * ## ⚠⚠ THE ONLY DIFFERENCE BETWEEN APPLY REDACTIONS AND ERASE CONTENT
 *
 * `Feature_list.md:867` says it in Bluebeam's own words — *"See Erase content
 * for another method of removing content from a PDF"* — and measured against
 * this module that is exactly true. The text, vector and image passes, the form
 * descent, the shared-object rules, the refusal rules and the orphan sweep are
 * the SAME work. Two things differ, and they are both here.
 *
 * ⚠⚠⚠ **SO THERE IS ONE IMPLEMENTATION, DELIBERATELY.** A forked copy of the
 * longest and most-measured function in this repo would drift, and the drift
 * would be silent: both versions would go on reporting success.
 */
export interface RemovalOptions extends ApplyRedactionsOptions {
  /**
   * Paint a filled black rectangle over each mark once the content is gone.
   *
   * ⚠ the owner's ruling of 2026-08-31, for redaction: a recipient must be able to
   * SEE that something was taken. **An erase is not a censoring act** — it
   * leaves paper, and that is the whole visible difference between the two.
   */
  bars: boolean;
  /**
   * Remove the annotations the marks cover, and their replies and popups.
   *
   * ⚠⚠ **FALSE FOR ERASE, AND NOT AS A CONVENIENCE.** `Feature_list.md:340`
   * scopes Erase Content to *"text, vectors, and images"*; an annotation is
   * none of the three — it is somebody's markup. Taking one because a box was
   * dragged over it destroys work the user never pointed at, and unlike a
   * redaction there is no security reason that would justify over-covering.
   */
  annots: boolean;
}

/** §179 Apply Redactions — purge the marked content and leave a black bar. */
export async function applyRedactions(
  source: Uint8Array,
  marks: readonly DocumentMark[],
  options?: ApplyRedactionsOptions,
): Promise<ApplyRedactionsResult> {
  return removeMarkedContent(source, marks, { bars: true, annots: true, ...options });
}

export async function removeMarkedContent(
  source: Uint8Array,
  marks: readonly DocumentMark[],
  options: RemovalOptions,
): Promise<ApplyRedactionsResult> {
  const doc = await PDFDocument.load(source, { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;
  const R = resolverFor(doc);

  /* ⚠⚠ Taken over the WHOLE document, before anything is rewritten, for the same
     reason the annotation decision is: a per-page closure cannot see a second
     page drawing the same form object. See `sharedFormRefs`. */
  const dc: DescentContext = { shared: sharedFormRefs(doc), cloned: new Set<string>(), registered: [] };
  /* §34 — tagged figures this operation emptied, and the descriptions taken with them. */
  let figuresEmptied = 0;
  let altTextsStripped = 0;

  /*
   * ⚠ One index, built once. Looking a reference up by scanning every indirect
   * object is O(n), and the sweeps below do it in a loop — on the 86-sheet bid
   * set that is O(n²) over thousands of objects. Measured: it turned a mutation
   * run into a two-minute timeout rather than a result, which is its own kind of
   * lost evidence.
   */
  /**
   * §179 — objects this run has finished with, deleted only once the finished
   * document is measured and nothing can reach them. See `reachableFromRoots`.
   */
  const doomedObjects = new Set<string>();

  const refByString = new Map<string, PDFRef>();
  for (const [r] of ctx.enumerateIndirectObjects()) refByString.set(String(r), r);
  const refOf = (id: string): PDFRef | undefined => refByString.get(id);

  /* ── marks: canonical → user space, per page ──────────────────────────── */
  const userMarks: MarkRect[] = [];
  const byPage = new Map<number, Rect[]>();
  for (const m of marks) {
    if (m.page < 0 || m.page >= doc.getPageCount()) continue;
    const page = doc.getPage(m.page);
    const matrix = canonicalToUser(boxOf(page), normalizeQuarter(page.getRotation().angle));
    const c = canonicalCorners(m);
    const u = mapRect(matrix, c);
    const rect: Rect = { x0: u.minX, y0: u.minY, x1: u.maxX, y1: u.maxY };
    userMarks.push({ ...rect, page: m.page });
    const list = byPage.get(m.page);
    if (list) list.push(rect);
    else byPage.set(m.page, [rect]);
  }

  /* ── the annotation decision, over the WHOLE document ─────────────────── */
  const described = describeDocument(doc);
  /**
   * ⚠⚠ Synthesised when annotations are out of scope, rather than obtained by
   * passing NO marks — and the difference is real. `removeCoveredAnnots`
   * refuses on document integrity (two annotations sharing an id, one with no
   * `/Rect`) **before** it looks at a single mark, and that refusal is attached
   * to every page below. An erase over blank paper would then refuse because a
   * comment on another sheet has no rectangle: a true statement, and an answer
   * to a question nobody asked.
   */
  const annotResult: AnnotRemovalResult = options.annots
    ? removeCoveredAnnots(described.annots, userMarks)
    : {
        ok: true,
        decisions: [],
        removedIds: [],
        trimmedIds: [],
        textRemoved: 0,
        repliesFollowed: 0,
        popupsFollowed: 0,
        danglingReferences: [],
        unresolvedReplyLinks: 0,
      };

  const maskMode = options.pixelMaskImages ?? "scanned";
  const stripPieceInfo = options.annots && options.stripPieceInfo !== false;

  /* Whole-document image reference counts so shared images are cloned, never edited in place. */
  const imageRefCount = new Map<string, number>();
  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    const xo = doc.getPage(pi).node.Resources()?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    if (!xo) continue;
    for (const [, v] of xo.entries()) {
      if (!(v instanceof PDFRef)) continue;
      const x = ctx.lookup(v);
      if (x instanceof PDFRawStream && String(R(x.dict.get(PDFName.of("Subtype")))) === "/Image") {
        imageRefCount.set(String(v), (imageRefCount.get(String(v)) ?? 0) + 1);
      }
    }
  }

  /* ── the content pass, page by page ───────────────────────────────────── */
  const outcomes: PageOutcome[] = [];
  const applied = new Set<number>();
  const newContent = new Map<number, Uint8Array>();
  /** §179 — form XObject streams the descent rewrote, by page. */
  const newForms = new Map<number, RewrittenForm[]>();
  /** §179 — image objects whose `Do` was dropped (or cloned away), by page. ⚠ Same reason as
   *  `newForms`: a page later REFUSED must take its drops with it, or an image
   *  would be blanked for a page this run reported as not applied. */
  const droppedImageIds = new Map<number, string[]>();
  const maskedInPlaceByPage = new Map<number, { ref: PDFRef; origDict: PDFDict; next: PDFStream }[]>();

  for (const [pageIndex, rects] of byPage) {
    const page = doc.getPage(pageIndex);
    /*
     * ⚠⚠⚠ **INHERITING, NOT A DIRECT `get` — AND THE TWO DISAGREE ON REAL
     * DOCUMENTS.** §7.7.3.4 makes `/Resources` inheritable: a `/Pages` node may
     * hold one dictionary for every kid, and such a leaf has no `/Resources` key
     * of its own. Read directly, every XObject on that page is an "unrecognised
     * kind" and the page REFUSES — safe, and needlessly unredactable.
     * ⚠⚠ It must also agree with `sharedFormRefs`, which reads the same way. A
     * census that can see a shared form the descent cannot — or the reverse —
     * is two instruments answering about different objects, which is how a form
     * gets called unshared and rewritten in place.
     */
    const res = page.node.Resources();
    const fonts = res ? R(res.get(PDFName.of("Font"))) : undefined;
    const xobjs = res ? R(res.get(PDFName.of("XObject"))) : undefined;

    const contents = R(page.node.get(PDFName.of("Contents")));
    const list = contents instanceof PDFArray ? contents.asArray().map(R) : contents ? [contents] : [];
    const parts = list.filter((s): s is PDFRawStream => s instanceof PDFRawStream).map((s) => decodePDFRawStream(s).decode());
    const content = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
    let at = 0;
    for (const p of parts) { content.set(p, at); at += p.length; content[at++] = 0x0a; }

    const decodedImages = new Map<string, DecodedRasterImage>();
    if (maskMode !== "off" && options.decodeRasterImage && xobjs instanceof PDFDict) {
      for (const [, v] of xobjs.entries()) {
        if (!(v instanceof PDFRef)) continue;
        const x = R(v);
        if (!(x instanceof PDFRawStream)) continue;
        if (String(R(x.dict.get(PDFName.of("Subtype")))) !== "/Image") continue;
        if (!isJpegImageStream(R, x)) continue;
        const decoded = await options.decodeRasterImage(x.contents, "image/jpeg").catch(() => null);
        if (decoded) decodedImages.set(String(v), decoded);
      }
    }

    const doCounts = new Map<string, number>();
    if (maskMode !== "off") {
      for (const op of operations(tokenize(content))) {
        if (op.op !== "Do") continue;
        const t = op.operands[0];
        if (t && t.kind === "name") {
          const n = t.value as string;
          doCounts.set(n, (doCounts.get(n) ?? 0) + 1);
        }
      }
    }
    const pageBox = boxOf(page);
    const pageArea = Math.max(1, (pageBox.x1 - pageBox.x0) * (pageBox.y1 - pageBox.y0));
    const hasOwnResDict = page.node.get(PDFName.of("Resources")) !== undefined;
    const pageMaskedInPlace: { ref: PDFRef; origDict: PDFDict; next: PDFStream }[] = [];
    const pageReplacedSharedImages: string[] = [];

    const makeMaskImageFor = (targetXobjs: unknown, ownRes: boolean): ImageMasker | undefined =>
      maskMode === "off"
        ? undefined
        : (name, ctm, markRects) => {
            if (maskMode === "scanned" && placedQuadArea(ctm) / pageArea < 0.5) {
              return { masked: false };
            }
            const rawRef = targetXobjs instanceof PDFDict ? targetXobjs.get(PDFName.of(name)) : undefined;
            const x = R(rawRef);
            if (!(x instanceof PDFRawStream) || String(R(x.dict.get(PDFName.of("Subtype")))) !== "/Image") {
              return { masked: false };
            }
            const refKey = rawRef instanceof PDFRef ? String(rawRef) : null;
            const decoded = refKey ? decodedImages.get(refKey) : undefined;
            const masked = maskImageStreamPixels(ctx, R, x, ctm, markRects, decoded);
            if (!masked) return { masked: false };

            const shared =
              !(rawRef instanceof PDFRef) ||
              (imageRefCount.get(refKey!) ?? 0) > 1 ||
              (doCounts.get(name) ?? 0) > 1 ||
              !ownRes;
            if (!shared) {
              pageMaskedInPlace.push({ ref: rawRef, origDict: x.dict, next: masked.stream });
              return { masked: true };
            }
            const fresh = cloneImageInto(ctx, targetXobjs, masked.stream);
            if (!fresh) return { masked: false };
            dc.registered.push(fresh);
            if (refKey) pageReplacedSharedImages.push(refKey);
            return { masked: true, cloneName: fresh.name };
          };
    const maskImage = makeMaskImageFor(xobjs, hasOwnResDict);

    const r = redactPage({
      content,
      rects,
      lookupFont: (name) => {
        const f = fonts instanceof PDFDict ? R(fonts.get(PDFName.of(name))) : undefined;
        if (!(f instanceof PDFDict)) return { ok: false as const, reason: `/${name} is not in the page's /Font resource` };
        return metricsForFont(ctx, f);
      },
      kindOf: (name): XObjectKind => {
        const x = xobjs instanceof PDFDict ? R(xobjs.get(PDFName.of(name))) : undefined;
        if (!(x instanceof PDFRawStream)) return "unknown";
        const sub = String(R(x.dict.get(PDFName.of("Subtype"))));
        return sub === "/Image" ? "image" : sub === "/Form" ? "form" : "unknown";
      },
      /* ⚠ The object REFERENCE, never the resource name — the same identity the
         form write-back matches on, and for the same reason. */
      idOf: (name) => {
        const ref = xobjs instanceof PDFDict ? xobjs.get(PDFName.of(name)) : undefined;
        return ref instanceof PDFRef ? String(ref) : null;
      },
      formOf: (name) => formSourceIn(ctx, xobjs, name, undefined, dc, makeMaskImageFor),
      maskImage,
      /* ⚠ EMPTY on purpose — the annotation decision was taken above, over the
         whole document, because a per-page closure cannot see a cross-page
         reply. Passing them again here would decide the same thing twice with
         less information. */
      annots: [],
    });

    if (!r.ok) {
      outcomes.push({ page: pageIndex, applied: false, refusals: [...r.refusals] });
      continue;
    }
    applied.add(pageIndex);
    newContent.set(pageIndex, r.content);
    /* ⚠⚠ Collected per page so a page that is later REFUSED (the document-wide
       annotation refusal below) takes its form rewrites with it — a refused page
       must be left untouched, and a form stream written anyway would redact a
       page this run reported as not applied. */
    if (r.formsRewritten.length) newForms.set(pageIndex, [...r.formsRewritten]);
    const combinedImageIds = [...r.imagesDroppedIds, ...pageReplacedSharedImages];
    if (combinedImageIds.length) droppedImageIds.set(pageIndex, combinedImageIds);
    if (pageMaskedInPlace.length) maskedInPlaceByPage.set(pageIndex, pageMaskedInPlace);
    outcomes.push({
      page: pageIndex,
      applied: true,
      refusals: [],
      counts: r.counts,
      inlineImages: r.inlineImages,
      imagesMasked: r.counts.imagesMasked ?? 0,
    });
  }

  /* ⚠ The annotation pass can refuse for the whole document (a covered widget).
     That is not attributable to one page's content, so it refuses every page
     that had marks — rule 1, and it must not look like a success anywhere. */
  if (!annotResult.ok) {
    for (const o of outcomes) {
      o.applied = false;
      o.refusals = [...o.refusals, { stage: "annotations", reason: annotResult.reason }];
    }
    applied.clear();
    newContent.clear();
    newForms.clear();
    droppedImageIds.clear();
    maskedInPlaceByPage.clear();
  }

  /* ── write ────────────────────────────────────────────────────────────── */
  const stranded: { page: number; contents: string }[] = [];
  let annotsRemoved = 0;

  /*
   * ⚠⚠⚠ **HAZARD 1 AGAIN, IN THE PLACE THAT MATTERS MOST: REPLACING `/Contents`
   * LEAVES THE OLD CONTENT STREAM IN THE FILE.** Setting the key points the page
   * at new bytes; the object holding the ORIGINAL bytes — every word this
   * redaction just removed — is still there, merely unreferenced.
   *
   * ⚠⚠ **And pdf.js calls that a success**, because it reads the LIVE
   * `/Contents`. The extraction proof in `removeText.fixture.test.ts` is
   * therefore blind to it, and so is every other reader-based check. Measured:
   *
   * | write | the redacted word in the saved bytes |
   * |---|---|
   * | set `/Contents` to the new stream | **still there** |
   * | …and delete the old stream object | gone |
   *
   * ⚠ `/Contents` may be an ARRAY of streams, and each element is its own
   * object; deleting only the first leaves the rest.
   */
  /*
   * ⚠⚠⚠ **THE FORM STREAMS, AND DROPPING THIS SHIPS A PAGE THAT LOOKS REDACTED.**
   * The page's own `/Contents` is rewritten below, but the words the descent
   * removed live inside these FORM streams — a run that writes the page and not
   * these produces a file whose visible content is clean and whose bytes still
   * carry every covered word. `deepText` in the fixture suite is the instrument
   * that can see it; pdf.js cannot, because it reads the live objects.
   *
   * ⚠⚠ **HAZARD 1 APPLIES HERE TOO: the OLD stream object must be deleted.**
   * Repointing the `/XObject` entry at new bytes leaves the original object in
   * the file, unreferenced and complete — the same failure as replacing
   * `/Contents` without deleting what it pointed at.
   *
   * ⚠ Matched on the object REFERENCE the resolver recorded, never on the
   * resource name: `/Fm1` inside one form is a different object from `/Fm1` on
   * the page.
   */
  const rewrittenById = new Map<string, Uint8Array>();
  for (const forms of newForms.values()) for (const f of forms) rewrittenById.set(f.id, f.content);
  for (const [id, content] of rewrittenById) {
    const ref = refOf(id);
    if (!ref) continue;
    const old = ctx.lookup(ref);
    if (!(old instanceof PDFRawStream)) continue;
    /* ⚠ Every key except the ENCODING ones is carried across: /BBox, /Matrix,
       /Resources and /Group all still describe this form, and losing /Resources
       would leave its own fonts unresolvable. The new stream is uncompressed, so
       /Filter and /DecodeParms must NOT come with it, and /Length is recomputed. */
    const keep: Record<string, unknown> = {};
    for (const [k, v] of old.dict.entries()) {
      const key = k.asString();
      if (key === "/Filter" || key === "/DecodeParms" || key === "/Length") continue;
      keep[key.slice(1)] = v;
    }
    ctx.assign(ref, ctx.stream(content, keep as never));
  }

  for (const [pageIndex, bytes] of newContent) {
    const page = doc.getPage(pageIndex);
    const previous = page.node.get(PDFName.of("Contents"));
    const doomedStreams: PDFRef[] = [];
    if (previous instanceof PDFRef) {
      doomedStreams.push(previous);
      const resolved = R(previous);
      if (resolved instanceof PDFArray) {
        for (const el of resolved.asArray()) if (el instanceof PDFRef) doomedStreams.push(el);
      }
    } else if (previous instanceof PDFArray) {
      for (const el of previous.asArray()) if (el instanceof PDFRef) doomedStreams.push(el);
    }
    /*
     * ⚠⚠ **THE BLACK BAR — the owner's ruling, 2026-08-31, after the rig.** Revu's
     * applied redaction leaves a filled black box on the page; ours left blank
     * paper, so nothing said a redaction had happened and a recipient could not
     * tell. Matching Revu is the ruling.
     *
     * ⚠⚠ **THE ORIGINAL CONTENT IS WRAPPED IN `q … Q` FIRST, AND THAT IS NOT
     * TIDINESS.** A content stream may end with an unbalanced `q` or a `cm`
     * still in effect, so appending a rectangle to the end draws it through
     * WHATEVER MATRIX the page happened to finish with — a bar in the wrong
     * place, at the wrong size, over a page that reports success. Wrapping
     * restores the default CTM before the bar is drawn, so its coordinates mean
     * what this module computed them to mean.
     *
     * ⚠ The bar is drawn in USER space, from the same transformed rects the
     * removal used — never from the canonical mark, or the two would disagree on
     * a rotated page and the bar would sit somewhere the content did not.
     */
    const bars = !options.bars
      ? ""
      : (byPage.get(pageIndex) ?? [])
          .map((m) => `${fmt(m.x0)} ${fmt(m.y0)} ${fmt(m.x1 - m.x0)} ${fmt(m.y1 - m.y0)} re f`)
          .join("\n");
    /*
     * ⚠⚠ **THE BAR IS AN ARTIFACT, AND SAYING SO IS WHAT KEEPS A TAGGED DOCUMENT
     * CONFORMANT.** PDF/UA (ISO 14289-1, 7.1-3) requires every piece of content in a
     * tagged document to be either tagged as real content or declared an artifact, and
     * a redaction bar is decoration — nothing a screen reader should read. Measured
     * 2026-09-18 with veraPDF 1.30.2 `--flavour ua1` (`docs/SPIKE_A11Y.md` §2): a
     * conformant document came back FAILING on exactly this rule, because the bar was
     * appended as bare content. **We took an accessible file and handed back an
     * inaccessible one, silently.**
     *
     * ⚠ Only when the document says it is tagged: `/Artifact BMC` is legal anywhere, but
     * a marker in the 100% of real drawings that carry no structure at all would be
     * noise in every redaction this app has ever produced. `/StructTreeRoot` is checked
     * beside `/MarkInfo` because a file can carry the tree and forget the flag.
     */
    const tagged =
      doc.catalog.lookupMaybe(PDFName.of("MarkInfo"), PDFDict)?.get(PDFName.of("Marked"))?.toString() === "true" ||
      doc.catalog.has(PDFName.of("StructTreeRoot"));
    const barBlock = tagged ? `\nQ\n/Artifact BMC\nq\n0 0 0 rg\n${bars}\nQ\nEMC\n` : `\nQ\nq\n0 0 0 rg\n${bars}\nQ\n`;
    const wrapped = bars ? concatBytes([enc("q\n"), bytes, enc(barBlock)]) : bytes;

    page.node.set(PDFName.of("Contents"), ctx.register(ctx.stream(wrapped)));

    /*
     * ⚠⚠⚠ **§34: A DESCRIPTION OF REMOVED CONTENT IS STILL THE CONTENT.** Read the
     * REWRITTEN stream — the question is what is left drawing, not what was there — and
     * take the `/Alt` off any tagged figure whose marked content is now empty. Measured
     * 2026-09-18: without this, redacting a figure left "Site plan showing the location
     * of the monitoring well" in the file with the picture gone.
     * ⚠ `options.annots` is the purge/edit flag: Erase Content counts and alters nothing.
     */
    const swept = figureAltSweep(doc, page.ref, emptiedMcids(wrapped), options.annots);
    figuresEmptied += swept.figures;
    altTextsStripped += swept.stripped;
    /* ⚠⚠ DEFERRED, not deleted here: two pages may share one `/Contents`
       object, and deleting it because THIS page moved on leaves the other page
       blank. Measured — see `reachableFromRoots`. */
    for (const ref of doomedStreams) doomedObjects.add(String(ref));

    /*
     * ## ⚠⚠⚠ HAZARD 1, FIFTH FORM: `/Thumb` IS THE REDACTED PAGE AS A PICTURE
     *
     * A page's `/Thumb` (ISO 32000-1 §12.3.4) is a raster of the **whole page**
     * hanging off the page dictionary — not off anything a mark names, and not
     * inside the content stream this loop just rewrote. So the words come out of
     * `/Contents` and the same words stay in the file as pixels.
     *
     * ⚠⚠ **MEASURED 2026-09-11 WITH A WORKING CONTROL, BEFORE THIS EXISTED:**
     * `pagesRefused: 0`, `annotsRemoved: 1`, a `/FreeText` annotation's words in
     * the SAME file and the SAME run correctly gone — **and the thumbnail stream
     * still in the saved bytes.** The control is what makes it a finding rather
     * than a hunch: the instrument could see a purge succeed.
     * ⚠⚠⚠ An earlier attempt at that measurement used the page TEXT as its
     * discriminator and was **VACUOUS** — pdf-lib deflates content streams, so
     * the payload was never a searchable byte string and "gone afterwards" was
     * true before the run as well. `thumbLeak.test.ts` asserts every
     * discriminator is present in the BEFORE bytes for exactly that reason.
     *
     * ## ⚠⚠ WHY STRIP RATHER THAN REFUSE THE PAGE — the owner's ruling, 2026-09-11
     *
     * The alternative was rule 1's "a page refuses alone". Stripping wins on
     * two grounds and the owner was asked before any of it was written:
     * a thumbnail is a **regenerable cache** — every viewer that wants one
     * renders it — and the mark asked about the content it depicts, so rule 3
     * holds. Refusing would instead make a page unredactable over a preview.
     *
     * ⚠ It is **reported** (`thumbStripped`), because the user's viewer will
     * stop showing a sidebar preview for that page and nothing else would say
     * why. Reported at the same volume as the successes, as rule 1 requires.
     *
     * ⚠⚠ **THE REFERENCE IS DROPPED AND THE OBJECT IS ONLY NOMINATED.** Two
     * pages can share one thumbnail stream, and `/Thumb` may be an indirect
     * object a page this run never touched still names. `sweepOrphans` deletes
     * it only if nothing in the finished document reaches it — the same
     * protection the annotation closure relies on, and `sharing` in
     * `thumbLeak.test.ts` is the control that says it is real.
     *
     * ⚠ Prevalence, measured the same day so the PRIORITY is not guessed:
     * **0 of 190 pages** across every PDF reachable on the authoring Mac carry
     * one — including 0 of the 86-page `FHES_Bid_Set_Drawings.pdf` and 0 of the
     * 21-page charles drive set. `tools/fixture-scan/page-payloads.mjs` is the
     * command; do not quote this figure without re-running it, and note that
     * **no Acrobat- or Bluebeam-produced file was in that sample**, which is
     * precisely where a `/Thumb` is most likely to come from.
     */
    for (const m of maskedInPlaceByPage.get(pageIndex) ?? []) {
      const alts = m.origDict.get(PDFName.of("Alternates"));
      if (alts !== undefined) {
        for (const id of transitiveClosure(doc, [alts])) doomedObjects.add(id);
      }
      ctx.assign(m.ref, m.next);
    }

    const thumb = page.node.get(PDFName.of("Thumb"));
    if (thumb !== undefined) {
      page.node.delete(PDFName.of("Thumb"));
      if (thumb instanceof PDFRef) doomedObjects.add(String(thumb));
      for (const id of transitiveClosure(doc, [thumb])) doomedObjects.add(id);
      const outcome = outcomes.find((o) => o.page === pageIndex);
      if (outcome) outcome.thumbStripped = true;
    }

    if (stripPieceInfo) {
      const pieceInfo = page.node.get(PDFName.of("PieceInfo"));
      if (pieceInfo !== undefined) {
        page.node.delete(PDFName.of("PieceInfo"));
        if (pieceInfo instanceof PDFRef) doomedObjects.add(String(pieceInfo));
        for (const id of transitiveClosure(doc, [pieceInfo])) doomedObjects.add(id);
        const outcome = outcomes.find((o) => o.page === pageIndex);
        if (outcome) outcome.pieceInfoStripped = true;
      }
    }
  }

  /*
   * ⚠⚠⚠ **TRIMS — the owner's ruling, 2026-09-01.** A mark that clips only PART of a
   * text-free drawing markup redacts INSIDE its appearance stream instead of
   * deleting the whole thing: a mark over one end of a three-metre dimension
   * line no longer takes the line.
   *
   * ⚠⚠ Only ever a drawing subtype with no words — `removeAnnots.ts` decides
   * that, and the reason is that `/Contents` and `/RC` have NO GEOMETRY, so
   * trimming an annotation that carries text would redact its drawing and leave
   * every word in the file.
   *
   * ⚠ The appearance is mapped into page space by §12.5.5's algorithm
   * (`formSpace.ts`), NOT by the annotation's `/Rect` alone: the stream has its
   * own `/BBox` and `/Matrix` and is FITTED into `/Rect`.
   */
  let annotsTrimmed = 0;
  if (annotResult.ok && annotResult.trimmedIds.length) {
    for (const id of annotResult.trimmedIds) {
      const site = described.site[id];
      if (!site) continue;
      /* ⚠ A refused page is untouched by rule — a trim owed to it must not
         happen either, or a page reported as not applied loses content. */
      if (outcomes.some((o) => o.page === site.page && !o.applied)) continue;
      const marks = byPage.get(site.page);
      if (!marks?.length) continue;

      const array = described.perPage[site.page]?.array;
      const aRef = array?.get(site.slot);
      const a = R(aRef);
      if (!(a instanceof PDFDict)) continue;
      const ap = R(a.get(PDFName.of("AP")));
      const normal = ap instanceof PDFDict ? ap.get(PDFName.of("N")) : undefined;
      const stream = R(normal);
      /* ⚠ `/N` may be a DICTIONARY of appearance states (a checkbox's /Off and
         /Yes). There is no single stream to trim, so it is left alone and the
         annotation simply keeps its decision — never silently half-done. */
      if (!(stream instanceof PDFRawStream)) continue;

      const rectArr = R(a.get(PDFName.of("Rect")));
      const rn = rectArr instanceof PDFArray ? rectArr.asArray().map((v) => Number(String(R(v)))) : [];
      const bboxArr = R(stream.dict.get(PDFName.of("BBox")));
      const bn = bboxArr instanceof PDFArray ? bboxArr.asArray().map((v) => Number(String(R(v)))) : [];
      if (rn.length < 4 || bn.length < 4 || [...rn, ...bn].some((n) => !Number.isFinite(n))) continue;
      const mArr = R(stream.dict.get(PDFName.of("Matrix")));
      const mn = mArr instanceof PDFArray ? mArr.asArray().map((v) => Number(String(R(v)))) : [];
      const matrix: [number, number, number, number, number, number] =
        mn.length === 6 && mn.every((n) => Number.isFinite(n))
          ? [mn[0], mn[1], mn[2], mn[3], mn[4], mn[5]]
          : [1, 0, 0, 1, 0, 0];

      const toPage = appearanceToPage(
        { x0: rn[0], y0: rn[1], x1: rn[2], y1: rn[3] },
        { x0: bn[0], y0: bn[1], x1: bn[2], y1: bn[3] },
        matrix,
      );
      if (!toPage) continue;
      const inner = marks
        .map((m) => markInFormSpace(m, toPage))
        .filter((m): m is NonNullable<typeof m> => m !== null);
      if (!inner.length) continue;

      let decoded: Uint8Array;
      try {
        decoded = decodePDFRawStream(stream).decode();
      } catch {
        continue;
      }
      const res = R(stream.dict.get(PDFName.of("Resources")));
      const apFonts = res instanceof PDFDict ? R(res.get(PDFName.of("Font"))) : undefined;
      const apXo = res instanceof PDFDict ? R(res.get(PDFName.of("XObject"))) : undefined;
      const trimmedContent = redactContent({
        content: decoded,
        rects: inner,
        lookupFont: (name) => {
          const f = apFonts instanceof PDFDict ? R(apFonts.get(PDFName.of(name))) : undefined;
          if (!(f instanceof PDFDict)) return { ok: false as const, reason: `/${name} is not in this appearance's /Font resource` };
          return metricsForFont(ctx, f);
        },
        kindOf: (name): XObjectKind => {
          const x = apXo instanceof PDFDict ? R(apXo.get(PDFName.of(name))) : undefined;
          if (!(x instanceof PDFRawStream)) return "unknown";
          const sub = String(R(x.dict.get(PDFName.of("Subtype"))));
          return sub === "/Image" ? "image" : sub === "/Form" ? "form" : "unknown";
        },
        formOf: (name) => formSourceIn(ctx, apXo, name, res instanceof PDFDict ? res : undefined, dc),
      });
      /* ⚠ A refusal inside an appearance leaves the annotation ALONE rather than
         half-trimmed. It keeps whatever the decision said, and nothing here
         pretends the trim happened. */
      if (!trimmedContent.ok) continue;
      const same =
        trimmedContent.bytes.length === decoded.length &&
        trimmedContent.bytes.every((b, i) => b === decoded[i]);
      if (same) continue;

      const keep: Record<string, unknown> = {};
      for (const [k, v] of stream.dict.entries()) {
        const key = k.asString();
        if (key === "/Filter" || key === "/DecodeParms" || key === "/Length") continue;
        keep[key.slice(1)] = v;
      }
      if (normal instanceof PDFRef) {
        ctx.assign(normal, ctx.stream(trimmedContent.bytes, keep as never));
        annotsTrimmed++;
      }
    }
  }

  if (annotResult.ok) {
    /* Group removals by page, then drop them in DESCENDING slot order. */
    const perPage = new Map<number, number[]>();
    for (const id of annotResult.removedIds) {
      const s = described.site[id];
      if (!s) continue;
      /* ⚠ A refused page is untouched by rule, so a removal owed to it cannot
         happen and is reported rather than dropped. A page with no marks was
         never refused and is free to lose an annotation. */
      const pageRefused = outcomes.some((o) => o.page === s.page && !o.applied);
      if (pageRefused) { stranded.push({ page: s.page, contents: s.contents }); continue; }
      const list = perPage.get(s.page);
      if (list) list.push(s.slot);
      else perPage.set(s.page, [s.slot]);
    }

    for (const [pageIndex, slots] of perPage) {
      const array = described.perPage[pageIndex]?.array;
      if (!array) continue;
      const doomed: PDFRef[] = [];
      for (const slot of slots) {
        const aRef = array.get(slot);
        if (aRef instanceof PDFRef) doomed.push(aRef);
        /*
         * ⚠⚠⚠ **A WIDGET CAN BE ITS OWN FIELD, AND THEN `/AcroForm /Fields`
         * NAMES IT DIRECTLY.** The parent walk below removes a PARENT from
         * `/Fields`; a field with no parent is listed there itself, and taking
         * it out of `/Annots` alone leaves the AcroForm holding it.
         * ⚠⚠ **The old code deleted the object anyway and left `/Fields`
         * pointing at nothing** — a dangling reference the tests could not see,
         * because they asked whether the VALUE was gone and it was. Deferring
         * the delete until nothing refers to the object is what surfaced it:
         * `/Fields` still referred to it, so it survived, value and all.
         */
        if (aRef instanceof PDFRef) {
          const acroSelf = R(doc.catalog.get(PDFName.of("AcroForm")));
          if (acroSelf instanceof PDFDict) {
            const fieldsSelf = R(acroSelf.get(PDFName.of("Fields")));
            if (fieldsSelf instanceof PDFArray) {
              for (let i = fieldsSelf.size() - 1; i >= 0; i--) {
                const f = fieldsSelf.get(i);
                if (f instanceof PDFRef && f.toString() === aRef.toString()) fieldsSelf.remove(i);
              }
            }
          }
        }
        const a = R(aRef);
        if (!(a instanceof PDFDict)) continue;
        /**
         * ## ⚠⚠⚠ HAZARD 1, AND IT IS NOT ONLY THE APPEARANCE STREAM
         *
         * This walked `/AP` and nothing else, and **`/AP` is only the nearest
         * example of the shape.** An annotation's payload can hang anywhere
         * under it: a `/Screen`'s video is `/A → /R → /C → /D`, a
         * `/RichMedia`'s assets are `/RichMediaContent → /Assets`, a
         * `/FileAttachment`'s file is `/FS → /EF → /F`. Every one of those is a
         * separate indirect object that outlives its owner exactly as `/AP`
         * does — the same object-versus-reference mistake this file already
         * names for a widget's `/V`, one level further out again.
         *
         * ⚠⚠ **MEASURED 2026-09-11, and it reported complete success while
         * leaking.** A `/Screen` annotation carrying a video, under a mark
         * covering the whole page: `annotsRemoved: 2`, `pagesRefused: 0` — and
         * the video still in the saved bytes, while a `/FreeText` annotation's
         * words in the SAME file and the SAME run were correctly gone. The
         * control is what made it a finding: the instrument could see a purge
         * succeed.
         *
         * ▶ So nominate the annotation's whole transitive closure rather than
         * one key. ⚠⚠ **This is safe by construction and does NOT make the
         * sweep a garbage collector**, which `sweepOrphans`' header rightly
         * refuses: it deletes only what is BOTH nominated here AND unreachable
         * from the catalogue afterwards. A stream this annotation shares with
         * anything still in the document stays `live` and survives — the
         * protection already exists and `applyRedactions.sharedObjects.fixture.test.ts`
         * already tests it. What was too narrow was the nomination, never the
         * safety.
         * ⚠ And it stays inside rule 3: the mark asked about this annotation, so
         * bytes only this annotation could reach are bytes the mark asked about.
         */
        for (const id of transitiveClosure(doc, [a])) doomedObjects.add(id);
      }
      /*
       * ⚠⚠⚠ **A FORM FIELD'S VALUE CAN LIVE ON A PARENT, NOT ON THE WIDGET —
       * so deleting the widget alone leaves `/V` in the file.** Same
       * object-versus-reference mistake as `/Annots` and `/Contents`, one level
       * further out. The owner ruled on 2026-08-31 that a covered widget is DELETED
       * (matching Revu, which does it by default), and this is the obligation
       * that ruling moves onto the writer.
       *
       * ⚠ The widget's ref is taken out of the parent's `/Kids`; only when that
       * leaves the parent with NO kids is the parent's value cleared, the field
       * dropped from the AcroForm `/Fields` array and the object deleted. A
       * parent still serving another widget must survive — deleting a shared
       * field would break a form the user never marked.
       *
       * ⛔⛔ **UNTESTED AGAINST A REAL FORM.** All 12 widgets in the fixtures are
       * signature dictionaries, so this path has never met a field carrying a
       * value. `docs/FORM_FIXTURE_WANTED.md` is now blocking EVIDENCE, not work.
       */
      for (const slot of slots) {
        const aRef = array.get(slot);
        const a = R(aRef);
        if (!(a instanceof PDFDict)) continue;
        if (String(R(a.get(PDFName.of("Subtype")))) !== "/Widget") continue;
        let childRef: unknown = aRef;
        let parent = R(a.get(PDFName.of("Parent")));
        while (parent instanceof PDFDict) {
          const kids = R(parent.get(PDFName.of("Kids")));
          if (kids instanceof PDFArray) {
            for (let i = kids.size() - 1; i >= 0; i--) {
              const k = kids.get(i);
              if (k instanceof PDFRef && childRef instanceof PDFRef && k.toString() === childRef.toString()) kids.remove(i);
            }
            if (kids.size() > 0) break;
          }
          /*
           * ⚠⚠ **A MUTATION REMOVING THESE TWO LINES SURVIVES, AND THAT IS
           * RECORDED RATHER THAN HIDDEN.** The parent object is pushed onto
           * `doomed` a few lines below and deleted outright, so clearing its
           * value first changes no output — measured against
           * `fixtures/form-fields.pdf`, whose `reference` field holds its value
           * on a parent. **They are defence in depth, not the thing the test
           * proves.**
           *
           * ⚠ Kept because the deletion below is the part most likely to become
           * conditional — a shared grandparent, a field referenced from a page
           * this pass never saw — and on that day a field emptied but not
           * deleted is the correct outcome rather than a leak. *Rule 12: a
           * mutation that changes nothing is a result, and this one has an
           * answer.*
           */
          parent.delete(PDFName.of("V"));
          parent.delete(PDFName.of("DV"));
          const parentRef = a.get(PDFName.of("Parent")) instanceof PDFRef ? a.get(PDFName.of("Parent")) : undefined;
          const acro = R(doc.catalog.get(PDFName.of("AcroForm")));
          if (acro instanceof PDFDict) {
            const fields = R(acro.get(PDFName.of("Fields")));
            if (fields instanceof PDFArray) {
              for (let i = fields.size() - 1; i >= 0; i--) {
                const f = fields.get(i);
                if (f instanceof PDFRef && parentRef instanceof PDFRef && f.toString() === parentRef.toString()) fields.remove(i);
              }
            }
          }
          childRef = parentRef;
          const next = R(parent.get(PDFName.of("Parent")));
          if (parentRef instanceof PDFRef) doomed.push(parentRef);
          parent = next;
        }
      }

      /* ⚠ DESCENDING, or each removal shifts the slots after it and the wrong
         annotations are dropped — silently, since any slot in range removes
         *something*. */
      for (const slot of [...slots].sort((a, b) => b - a)) array.remove(slot);
      /* ⚠⚠ DEFERRED, for the same reason: two annotations may share one `/AP`
         stream, and deleting it with the removed one leaves the survivor
         drawing nothing. ⚠ The slots above are already out of `/Annots`, so a
         genuinely unreferenced object still goes. */
      for (const ref of doomed) doomedObjects.add(String(ref));
      annotsRemoved += slots.length;
    }
  }

  /*
   * ⚠⚠ **`false` IS DELIBERATE BUT NO LONGER LOAD-BEARING — read both halves,
   * because the second was true for a few hours on 2026-09-01 and is not now.**
   *
   * It began as an accident of a test's convenience with nothing recorded. It
   * was then MEASURED to matter: `deepText` — the only instrument that can see
   * an orphan this writer failed to delete — walked streams only, reaching a
   * DICTIONARY solely through its raw byte scan, and `useObjectStreams: true`
   * packs non-stream objects into a compressed `/ObjStm` that pdf-lib expands on
   * load. Both halves of the instrument lost a dict-only orphan in one move.
   *
   * ✅ **That dependency is now GONE:** `engine/testing/deepText.ts` walks
   * dictionaries as well as streams, and
   * `applyRedactions.fixture.test.ts`'s *"a DICT-ONLY orphan is found whether or
   * not the file packs its objects"* asserts it in BOTH modes. **The flag is a
   * free choice again.**
   *
   * ⚠ It is kept `false` anyway, and the reason is deliberately weak: there is
   * no measured argument to move it. `true` produced a file **0.7% SMALLER** on
   * the largest fixture (59.4 → 59.0 MB) — real, and far too small to justify
   * changing the bytes every user receives without someone deciding to.
   * ⚠⚠ Do not cite the *26.3 → 30.1 MB* figure in `HANDOFF.md` here: that was
   * measured on the redaction path, not on this flag, and it is not evidence
   * about this line.
   */
  /*
   * ⚠⚠⚠ **HAZARD 1, FOURTH FORM, AND IT IS NOT IN THE TABLE ABOVE: A COVERED
   * IMAGE IS DROPPED FROM THE PAGE AND ITS PIXELS STAY IN THE FILE.**
   *
   * `removeImages` omits the `Do` and nothing deletes the object — deliberately,
   * because deleting it would destroy every OTHER page that draws it. Measured:
   * `imagesDropped: 1`, the `Do` gone, the page renders clean, and the image
   * XObject still holds every pixel, still named by the page's `/Resources`.
   *
   * ⚠⚠ **EVERY INSTRUMENT THIS REPO HAD CALLS THAT A SUCCESS.** pdf.js renders
   * what is drawn; `deepText` searches for TEXT and is structurally blind to
   * pixels. *A control is only as good as what it can see.*
   *
   * ⚠⚠⚠ **AND THE SHARING IS REAL, NOT HYPOTHETICAL.**
   * `FHES_Bid_Set_Drawings.pdf` has **14 image XObjects reachable from more than
   * one page**, one of them from **22**. Deleting on "this page dropped it"
   * would blank a logo on twenty-one sheets nobody marked. So the question is
   * the same one the form sweep asks, and it is answered the same way: **does
   * anything still draw it, measured on the finished document.**
   *
   * ⚠ Gated on a page actually having dropped one, so the extra parse of the
   * source is not paid by every run.
   */
  const dropped = new Set<string>();
  for (const ids of droppedImageIds.values()) for (const id of ids) dropped.add(id);

  /*
   * ⚠⚠ **ONE WALK, OVER EVERYTHING THIS RUN MIGHT HAVE ORPHANED.** The images it
   * stopped drawing, the forms it cloned, and the clones themselves are all
   * asked the same question — *does anything still draw this* — so they are
   * asked together, and the walk is narrowed to exactly those objects.
   * ⚠ An earlier version diffed the whole document before and after instead.
   * It was correct and it cost **36.7 s against 0.6 s** on the 86-sheet bid set,
   * because it tokenized all 86 pages twice. `removeImages` knew the answer the
   * whole time and now says so.
   */
  const wanted = new Set<string>([...dropped, ...dc.cloned, ...dc.registered.map((c) => String(c.ref))]);
  const stillDrawn = invokedXObjectRefs(doc, wanted);

  const droppedImages = new Set<string>();
  for (const id of dropped) {
    if (stillDrawn.has(id)) continue;
    const ref = refOf(id);
    if (!ref) continue;
    const x = ctx.lookup(ref);
    if (!(x instanceof PDFRawStream)) continue;
    if (String(x.dict.get(PDFName.of("Subtype"))) !== "/Image") continue;
    droppedImages.add(id);
  }
  for (const id of droppedImages) {
    const ref = refOf(id);
    if (!ref) continue;
    /*
     * ⚠⚠ **REPLACED BY A 1×1 BLACK PIXEL, NOT EMPTIED AND NOT DELETED.** Deleting
     * it would dangle the resource entries that still name it — which may be on
     * pages this run never touched. Emptying it, as the form sweep does, is fine
     * for a form (an empty content stream is a legal form that draws nothing)
     * and NOT fine for an image: an image XObject whose `/Width` and `/Height`
     * promise samples that are not there is malformed. A minimal legal image
     * carries no original sample data and still resolves.
     */
    /*
     * ## ⚠⚠⚠ HAZARD 1, SIXTH FORM: THE SATELLITES OF THE IMAGE JUST BLANKED
     *
     * The 1×1 replacement below carries six keys and **drops every other key the
     * old dictionary had** — which stops the satellites being DRAWN and leaves
     * their objects in the file, complete:
     *
     * | key | what it is | why it is the artwork |
     * |---|---|---|
     * | `/SMask` | a separate image stream | the alpha channel — on a scan, often where the ink is |
     * | `/Mask` | a stencil stream | ditto |
     * | `/Alternates` | an array of substitute images | **a second copy of the same artwork** |
     *
     * ⚠⚠ **MEASURED 2026-09-11 WITH TWO CONTROLS IN THE SAME RUN:**
     * `imagesDropped: 1`, `pagesRefused: 0`, a `/FreeText` annotation's words
     * gone **and the image's own pixels gone** — the replacement works — while
     * `/SMask` and `/Alternates` both survived in the saved bytes. Two passes
     * proved able to purge, so the survival meant something.
     *
     * ⚠⚠⚠ **AND THIS IS THE ONE OF THE TWO THAT IS COMMON IN REAL WORK.**
     * `/SMask` is on **15 of the 86 pages** of `FHES_Bid_Set_Drawings.pdf` —
     * measured, not assumed (`tools/fixture-scan/page-payloads.mjs`). `/Thumb`
     * was on none of them. **The rarer leak is the one that was noticed first**,
     * which is the argument for sweeping the shape rather than the instance.
     *
     * ▶ **The OLD DICTIONARY'S WHOLE CLOSURE is nominated, not those three keys**
     * — the class fix, on `mediaLeak.test.ts`'s reasoning. Anything only this
     * image could reach is bytes the mark asked about (rule 3 holds), and
     * `sweepOrphans` still refuses to delete what the finished document can
     * reach, so an `/SMask` or a `/ColorSpace` shared with another image
     * survives. `sharing` in `imageSatelliteLeak.test.ts` is that control.
     * ⚠ Hardcoding the three keys would pass a test per key and leak the fourth;
     * that is the mistake the media chain already made once.
     */
    /* ⚠ Looked up again here rather than carried from the filter above: the
       closure must be taken from the dictionary that is about to be REPLACED,
       and nominating a stale one would nominate the wrong objects. */
    const old = ctx.lookup(ref);
    if (old instanceof PDFRawStream) {
      for (const id of transitiveClosure(doc, [old.dict])) doomedObjects.add(id);
    }
    ctx.assign(ref, ctx.stream(new Uint8Array([0]), {
      Type: PDFName.of("XObject"),
      Subtype: PDFName.of("Image"),
      Width: 1,
      Height: 1,
      ColorSpace: PDFName.of("DeviceGray"),
      BitsPerComponent: 8,
    } as never));
  }

  /*
   * ⚠⚠⚠ **HAZARD 1, THIRD FORM: A FORM ORIGINAL THAT NOTHING DRAWS ANY MORE.**
   * When every placement of a shared form lies under a mark, every one of them
   * is repointed at a private redacted copy — and the original is left in the
   * file, named by resource dictionaries, drawn by nobody, carrying every word
   * the mark covered. **pdf.js calls that a success** (it renders what is
   * drawn) and so does a plain byte search (the stream is compressed); only
   * `deepText` can see it. Measured before this existed: two placements, two
   * marks, two clones, `pagesRefused: 0`, and `SECRETWORD` still in the bytes.
   *
   * ⚠⚠ **THE STREAM IS EMPTIED, NOT DELETED.** The resource entries that name it
   * are still there — on pages this run may never have touched — and deleting
   * the object would leave them dangling. An empty form draws nothing, which is
   * exactly what it was doing already.
   *
   * ⚠ Only objects THIS RUN cloned are considered. A form that was already
   * undrawn when the document arrived is not this feature's business: emptying
   * it would be a change to bytes no mark asked about, against rule 3.
   */
  if (dc.cloned.size || dc.registered.length) {
    /*
     * ⚠⚠ **A CLONE NOBODY DRAWS IS TAKEN BACK OUT — see `DescentContext`.** The
     * page it was made for may have refused after it was registered, in which
     * case that page still draws the original and this object is reachable only
     * from a resource dictionary. Removing it is what keeps "a refused page is
     * left completely untouched" true.
     * ⚠ Measured, not predicted: a page can refuse for a reason discovered
     * anywhere from the next form on it to an annotation on another page, so
     * there is no point in the run at which a prediction would be reliable.
     */
    for (const c of dc.registered) {
      if (stillDrawn.has(String(c.ref))) continue;
      c.into.delete(PDFName.of(c.name));
      ctx.delete(c.ref);
    }

    for (const id of dc.cloned) {
      if (stillDrawn.has(id)) continue;
      const ref = refOf(id);
      if (!ref) continue;
      const old = ctx.lookup(ref);
      if (!(old instanceof PDFRawStream)) continue;
      const keep: Record<string, unknown> = {};
      for (const [k, v] of old.dict.entries()) {
        const key = k.asString();
        if (key === "/Filter" || key === "/DecodeParms" || key === "/Length") continue;
        keep[key.slice(1)] = v;
      }
      ctx.assign(ref, ctx.stream(new Uint8Array(0), keep as never));
    }
  }

  /*
   * ⚠⚠⚠ **THE DELETION SWEEP, AND IT RUNS TO A FIXPOINT ON PURPOSE.** Deleting a
   * removed annotation's object is what makes ITS `/AP` unreferenced, so one
   * pass would keep the appearance of an annotation that no longer exists —
   * hazard 1 again, one level down. Each pass deletes what is now unreferenced
   * and the next re-measures.
   *
   * ⚠⚠ **ONLY OBJECTS THIS RUN FINISHED WITH ARE CANDIDATES.** This is not a
   * garbage collector: a document that arrives carrying unreferenced objects
   * keeps them, because removing bytes no mark asked about is rule 3's
   * violation, and because a reference this walk cannot see would make general
   * collection destructive.
   *
   * ⚠ Bounded. A malformed structure that never settles must stop rather than
   * spin, and stopping early only ever leaves an object behind.
   */
  /*
   * ⚠⚠⚠ **THE DELETION SWEEP, AND IT DECIDES BY REACHABILITY — WHICH IT DID NOT
   * UNTIL 2026-09-02, AND HAZARD 1 WAS LIVE UNTIL IT DID.** While the decision
   * was a reference COUNT, an annotation and its `/Popup` kept each other alive:
   * `/Popup` one way, `/Parent` the other, both out of `/Annots`, both counts
   * stuck at 1, **neither object ever deleted**. Measured: a covered comment's
   * words are gone when it has no popup and still extractable when it has one.
   * A cycle with no way in from the catalogue is unreachable however many times
   * its members name each other.
   *
   * ⚠⚠ **ONLY OBJECTS THIS RUN FINISHED WITH ARE CANDIDATES.** This is not a
   * garbage collector: a document that arrives carrying unreferenced objects
   * keeps them, because removing bytes no mark asked about is rule 3's
   * violation, and because a reference the walk cannot see would make general
   * collection destructive.
   *
   * ⚠ The walk lives in `documents/objectGraph.ts` — §289 Reduce File Size
   * detaches objects too, and it shipped believing pdf-lib drops what nothing
   * references. **It does not.** One implementation, so the two cannot drift;
   * the reasoning above lives beside the function.
   */
  let catalogPieceInfoStripped = 0;
  if (stripPieceInfo && outcomes.some((o) => o.applied)) {
    const catPieceInfo = doc.catalog.get(PDFName.of("PieceInfo"));
    if (catPieceInfo !== undefined) {
      doc.catalog.delete(PDFName.of("PieceInfo"));
      if (catPieceInfo instanceof PDFRef) doomedObjects.add(String(catPieceInfo));
      for (const id of transitiveClosure(doc, [catPieceInfo])) doomedObjects.add(id);
      catalogPieceInfoStripped = 1;
    }
  }

  sweepOrphans(doc, doomedObjects);

  const bytes = await doc.save({ useObjectStreams: false });

  return {
    bytes,
    pages: outcomes,
    pagesApplied: outcomes.filter((o) => o.applied).length,
    pagesRefused: outcomes.filter((o) => !o.applied).length,
    annotsRemoved,
    annotsTrimmed,
    stranded,
    inferredExtents: outcomes.reduce((n, o) => n + (o.inlineImages?.scanned ?? 0), 0),
    figuresEmptied,
    altTextsStripped,
    thumbsStripped: outcomes.filter((o) => o.thumbStripped).length,
    imagesMasked: outcomes.reduce((n, o) => n + (o.applied ? (o.imagesMasked ?? 0) : 0), 0),
    pieceInfoStripped: outcomes.filter((o) => o.pieceInfoStripped).length + catalogPieceInfoStripped,
  };
}

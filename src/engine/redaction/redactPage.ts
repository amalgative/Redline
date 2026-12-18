/**
 * One page, all four removal passes — §179 brick 6.
 *
 * The four passes were built and proved one at a time and **nothing composed
 * them.** This does, and it is deliberately still not wired to anything: it
 * decides, it does not edit a document and it does not touch the UI.
 * `RedactionPanel.tsx`'s *"still extractable"* sentence stands.
 *
 * ## ⚠⚠ THE INTEGRATION HAZARD: `ops` CARRY BYTE SPANS INTO **THEIR OWN** SOURCE
 *
 * `contentTokens` does not parse-and-reserialise; a token holds a **span into
 * the bytes it was read from**, and `emit` re-slices those bytes. So the
 * operations from the ORIGINAL stream describe offsets that stop being true the
 * moment any pass rewrites it.
 *
 * **Handing the same `ops` to a second pass therefore slices the new bytes at
 * the old offsets** — it does not throw, it does not refuse, it emits a
 * confidently-built content stream cut at the wrong places. **Every pass here
 * re-tokenizes its predecessor's output**, and `redactPage.test.ts` pins it with
 * a page carrying text and vector ink under one mark, because a page with only
 * one kind of ink cannot tell the two apart.
 *
 * ## ⚠⚠ A PAGE REFUSES AS A UNIT
 *
 * Rule 1 says refuse rather than guess, and a partial redaction reported as a
 * success is the exact failure this feature exists to prevent — worse than
 * refusing, because it is silent. **If any pass refuses, this returns no bytes
 * at all.** There is no "content was redacted but the annotations were not"
 * result to mishandle, because that value cannot be constructed.
 *
 * ⚠ **Every reason is collected, not just the first.** A page can be
 * unredactable for more than one cause — a Type0 font AND a covered widget —
 * and reporting one at a time makes a user fix a page, retry, and be refused
 * again. The content chain stops at its first failure because the later passes
 * need the earlier one's bytes; the annotation pass is independent and always
 * runs, so its reason is never hidden behind a content one.
 *
 * ## ⚠ What this does NOT decide
 *
 * ⚠⚠ **`inlineImages` is passed through, and what to do about it is still
 * open.** `contentTokens` reports how confidently each inline image's extent was
 * established, and says in as many words that *"whoever wires Apply Redactions
 * decides what to do about this — which is why it is reported rather than
 * swallowed"*. **This module is not that caller: it composes passes, it does not
 * face a user.** A `scanned` extent is a very reliable guess and not a proof,
 * and `FHES_Bid_Set_Drawings.pdf` has 12032 of them. Surfacing it here rather
 * than dropping it is the whole point; step 5b must not let it fall on the
 * floor.
 *
 * ⚠ It does not read a PDF. Decoded content bytes, annotation descriptors and
 * two resolvers go in — the same shape as every other module here, so it stays
 * testable without a document. The pdf-lib bridge belongs to step 5b.
 */
import { operations, tokenize, type InlineImageTally } from "./contentTokens.ts";
import type { MetricsResult } from "./fontMetrics.ts";
import { walk } from "./textWalker.ts";
import { removeCoveredText, type Rect } from "./removeText.ts";
import { removeCoveredPaths } from "./removePaths.ts";
import { removeCoveredImages, type ImageMasker, type XObjectKind, type RewrittenForm } from "./removeImages.ts";
import { formMeetsMark, markInFormSpace, type PdfRect } from "./formSpace.ts";
import { multiply, type Matrix } from "./textWalker.ts";
import { removeCoveredAnnots, type AnnotDescriptor } from "./removeAnnots.ts";

/** Which pass answered. Named so a refusal says where it came from. */
export type RedactionStage = "walk" | "text" | "paths" | "images" | "annotations";

export interface PageRedactionInput {
  /** The page's DECODED content stream. Concatenated already if it was an array. */
  content: Uint8Array;
  /** The marks, in page space. */
  rects: readonly Rect[];
  /** Resolve a `/Font` resource name — the walker refuses through this. */
  lookupFont: (name: string) => MetricsResult;
  /** Resolve an `/XObject` resource name. `unknown` is treated as unsafe. */
  kindOf: (name: string) => XObjectKind;
  /** The caller's stable identity for what a resource name resolves to — the
   *  object REFERENCE, never the name. ⚠ Absent means dropped images cannot be
   *  named, so the caller gets no ids rather than wrong ones. */
  idOf?: (name: string) => string | null;
  /**
   * §179 — resolve a FORM XObject so the passes can descend into it.
   *
   * ⚠⚠ **OMIT IT AND THE PAGE REFUSES, exactly as this module always did.** A
   * caller that cannot read a form's stream must not quietly receive a page with
   * the covered content still inside one, so descending is opted INTO by being
   * able to do it.
   * ⚠ The form brings its OWN resources: its fonts and XObjects are resolved in
   * its resource dictionary, not the page's, and handing it the page's would
   * read the wrong font for its text.
   */
  formOf?: (name: string) => FormSource | null;
  /** Optional pixel-level masking callback for intersected raster images. */
  maskImage?: ImageMasker;
  /** ⚠ EVERY annotation on the page — the reply closure resolves within this list. */
  annots: readonly AnnotDescriptor[];
}

/** A form XObject, as the descent needs it. */
export interface FormSource {
  /**
   * ⚠⚠ A stable identity for this stream, chosen by the caller — the pdf-lib
   * bridge uses the object REFERENCE. A resource NAME will not do: `/Fm1` inside
   * one form is a different object from `/Fm1` on the page.
   */
  id: string;
  /** Its DECODED content stream. */
  content: Uint8Array;
  /** `/BBox` — its own clip, and what decides whether a mark reaches it. */
  bbox: PdfRect;
  /** `/Matrix`, or the identity when absent. */
  matrix: Matrix;
  lookupFont: (name: string) => MetricsResult;
  kindOf: (name: string) => XObjectKind;
  /** The caller's stable identity for what a resource name resolves to — the
   *  object REFERENCE, never the name. ⚠ Absent means dropped images cannot be
   *  named, so the caller gets no ids rather than wrong ones. */
  idOf?: (name: string) => string | null;
  /** ⚠ Forms nest. Absent here means a form inside THIS form refuses. */
  formOf?: (name: string) => FormSource | null;
  /** Optional pixel-level image masking callback scoped to this form's resources. */
  maskImage?: ImageMasker;
  /**
   * §179 — register `content` as a NEW form beside this one and return the
   * resource name to draw it with, or null when the caller cannot.
   *
   * ⚠⚠ **ONLY FOR A FORM DRAWN MORE THAN ONCE.** Its stream is shared, so
   * rewriting it would redact placements nobody marked. Cloning keeps the
   * original intact for every other `Do` and gives the marked one its own copy.
   * ⚠ Absent means the page REFUSES, exactly as it did before cloning existed —
   * a caller that cannot allocate a resource name must not silently get the
   * over-redacting answer.
   */
  cloneAs?: (content: Uint8Array) => string | null;
  /**
   * §179 — **this stream is drawn somewhere THIS PASS CANNOT SEE.**
   *
   * ⚠⚠⚠ **THE INVOCATION COUNT IS PER CONTENT STREAM, AND A FORM OBJECT IS NOT.**
   * `removeImages` counts `Do` operators in the ONE stream it is rewriting, so a
   * form object reachable from a second PAGE — or from a second form — counts as
   * one and is rewritten IN PLACE. Every other placement then loses the same
   * content, and the run reports a clean redaction on every page it did not
   * touch. Measured on `fixtures/multipage.pdf`: object `6 0 R` is the background
   * of all 16 pages, and a mark on page 0 alone took 1,471 of its 4,000 strokes
   * off all sixteen.
   *
   * ⚠ Only the caller that can see the whole document can answer this, so the
   * pure layer takes it as a fact rather than deriving it. Absent means "not
   * known to be", which is what a single-stream caller can honestly say.
   */
  sharedElsewhere?: boolean;
}

/**
 * ⚠⚠ How deep the descent will go before refusing.
 *
 * A form may legally invoke another, and a malformed file may have one invoke
 * ITSELF — directly, or around a cycle through its resources. Without a cap that
 * recurses until the stack dies, which reads to a user as the application
 * crashing on their document rather than as a refusal.
 */
const MAX_FORM_DEPTH = 8;

/** What was removed, so a caller can say what it did rather than let a user find out. */
export interface RedactionCounts {
  /** Show operations rewritten. */
  opsRewritten: number;
  glyphsRemoved: number;
  /** Straight segments that lost some or all of their length. */
  segmentsClipped: number;
  /** ⚠ Subpaths removed ENTIRELY — a curve or a fill. Over-covering. */
  subpathsDropped: number;
  /** ⚠ Whole images dropped, because there is no codec to re-encode with. */
  imagesDropped: number;
  /** Raster images masked at pixel level instead of dropping whole. */
  imagesMasked?: number;
  /** Annotations dropped from `/Annots`. */
  annotsRemoved: number;
  /** Of those, how many carried words. */
  annotTextRemoved: number;
  /** ⚠ Removed by following `/IRT` rather than by meeting a mark. */
  repliesFollowed: number;
  popupsFollowed: number;
}

export type PageRedactionResult =
  | {
      ok: true;
      /** ⚠ Byte-identical to the input when no mark met any content. */
      content: Uint8Array;
      /** Ids to drop from `/Annots`, in the order they were given. */
      annotsRemoved: readonly number[];
      counts: RedactionCounts;
      /** ⚠ KEPT annotations still naming a REMOVED one. The caller must clear these keys. */
      danglingReferences: readonly number[];
      /** ⚠⚠ Replies on other pages that this per-page pass could not reach. */
      unresolvedReplyLinks: number;
      /** ⚠⚠ See the note above — reported, and 5b must not drop it. */
      inlineImages: InlineImageTally;
      /**
       * §179 — form XObject streams the descent rewrote.
       *
       * ⚠⚠ **THE CALLER MUST WRITE THESE BACK.** The page's own content is
       * returned above and is not enough on its own: the covered content lives
       * inside these streams, and a caller that saves `content` and drops this
       * ships a page that LOOKS redacted and still carries the words.
       */
      formsRewritten: readonly RewrittenForm[];
      /**
       * §179 — the identity of every image object whose `Do` this pass dropped,
       * including inside forms it descended into.
       *
       * ⚠⚠ **THE CALLER NEEDS THIS TO CLOSE A LEAK IT CANNOT OTHERWISE SEE.**
       * Dropping the `Do` leaves the image OBJECT in the file with every pixel;
       * pdf.js renders what is drawn and calls that clean, and `deepText`
       * searches for words and cannot see pixels at all.
       */
      imagesDroppedIds: readonly string[];
    }
  | {
      ok: false;
      /** ⚠ Every reason, not just the first. */
      refusals: readonly { stage: RedactionStage; reason: string }[];
    };

/**
 * Run every removal pass over one page.
 *
 * ⚠ The passes touch disjoint operators — show operators, path operators, `Do`
 * — so the CONTENT result does not depend on their order. What does depend on
 * order is that each is handed the bytes the one before it produced, and its own
 * operations read from those bytes.
 */
/** The content half of a redaction — the three passes that rewrite a stream. */
export interface ContentRedactionInput {
  content: Uint8Array;
  rects: readonly Rect[];
  lookupFont: (name: string) => MetricsResult;
  kindOf: (name: string) => XObjectKind;
  /** The caller's stable identity for what a resource name resolves to — the
   *  object REFERENCE, never the name. ⚠ Absent means dropped images cannot be
   *  named, so the caller gets no ids rather than wrong ones. */
  idOf?: (name: string) => string | null;
  formOf?: (name: string) => FormSource | null;
  maskImage?: ImageMasker;
}

export type ContentRedactionResult =
  | {
      ok: true;
      bytes: Uint8Array;
      opsRewritten: number;
      glyphsRemoved: number;
      segmentsClipped: number;
      subpathsDropped: number;
      imagesDropped: number;
      imagesMasked: number;
      inlineImages: InlineImageTally;
      formsRewritten: readonly RewrittenForm[];
      /**
       * §179 — the identity of every image object whose `Do` this pass dropped,
       * including inside forms it descended into.
       *
       * ⚠⚠ **THE CALLER NEEDS THIS TO CLOSE A LEAK IT CANNOT OTHERWISE SEE.**
       * Dropping the `Do` leaves the image OBJECT in the file with every pixel;
       * pdf.js renders what is drawn and calls that clean, and `deepText`
       * searches for words and cannot see pixels at all.
       */
      imagesDroppedIds: readonly string[];
    }
  | { ok: false; refusals: readonly { stage: RedactionStage; reason: string }[] };

/**
 * The three content passes, over one stream.
 *
 * ⚠⚠ **A FORM XObject RUNS THIS SAME FUNCTION.** Extracted from `redactPage`
 * for exactly that reason: a second content chain for nested streams would be
 * two implementations of "what a redaction removes", and the day they disagreed
 * the difference would be *content left in the file* — which is the one
 * disagreement this feature cannot survive. The page passes its marks in page
 * space; a form passes its own, mapped by `formSpace.ts`.
 *
 * @param depth how many forms deep this call is. The page is 0.
 */
export function redactContent(input: ContentRedactionInput, depth = 0): ContentRedactionResult {
  const { content, rects, lookupFont, kindOf, idOf, formOf, maskImage } = input;
  const refusals: { stage: RedactionStage; reason: string }[] = [];

  let bytes = content;
  let opsRewritten = 0;
  let glyphsRemoved = 0;
  let segmentsClipped = 0;
  let subpathsDropped = 0;
  let imagesDropped = 0;
  let imagesMasked = 0;
  let inlineImages: InlineImageTally = { exact: 0, scanned: 0, unterminated: 0 };
  let formsRewritten: readonly RewrittenForm[] = [];
  let imagesDroppedIds: readonly string[] = [];
  let contentOk = false;

  chain: {
    const ops = operations(tokenize(bytes));

    const walked = walk(ops, lookupFont);
    if (!walked.ok) {
      refusals.push({ stage: "walk", reason: walked.reason });
      break chain;
    }

    const text = removeCoveredText(bytes, ops, walked.shows, rects);
    if (!text.ok) {
      refusals.push({ stage: "text", reason: text.reason });
      break chain;
    }
    bytes = text.bytes;
    opsRewritten = text.opsRewritten;
    glyphsRemoved = text.glyphsRemoved;
    inlineImages = text.inlineImages;

    /* ⚠⚠ RE-TOKENIZE. `ops` above indexes the ORIGINAL bytes and `text.bytes`
       is a different string; reusing them slices the new stream at the old
       offsets, which produces a corrupt page and no error. */
    const afterText = operations(tokenize(bytes));

    const paths = removeCoveredPaths(bytes, afterText, rects);
    if (!paths.ok) {
      refusals.push({ stage: "paths", reason: paths.reason });
      break chain;
    }
    bytes = paths.bytes;
    segmentsClipped = paths.segmentsClipped;
    subpathsDropped = paths.subpathsDropped;

    /* ⚠⚠ RE-TOKENIZE, for the same reason. */
    const afterPaths = operations(tokenize(bytes));

    /**
     * §179 — redact INSIDE a form XObject rather than refusing the page.
     *
     * ⚠⚠ **THE MARK IS MAPPED, NOT THE FORM.** A form has its own coordinate
     * space; the mark is drawn in the page's. `formSpace.ts` carries the maths
     * and the reason it has no real fixture behind it.
     */
    const descend = formOf
      ? (name: string, ctm: Matrix, marks: readonly Rect[], shared: boolean) => {
          const form = formOf(name);
          if (!form) {
            return { ok: false as const, reason: `/${name} is a form XObject this build could not read — this page cannot be redacted` };
          }
          if (depth >= MAX_FORM_DEPTH) {
            return { ok: false as const, reason: `form XObjects are nested more than ${MAX_FORM_DEPTH} deep at /${name} — this page cannot be redacted by this build` };
          }
          /* form space → page space. ⚠ The form's own /Matrix FIRST, then the
             CTM in force where it was invoked. */
          const toPage = multiply(form.matrix, ctm);
          /*
           * ⚠⚠ **THE REACHABILITY TEST LIVES HERE, AND THAT IS THE POINT.**
           * `removeImages` asks whether the UNIT SQUARE meets a mark, which is
           * right for an image and says nothing about a form: a form's extent is
           * its `/BBox` under `/Matrix` then the CTM. This is the only place
           * that can see the BBox, so this is where the question is answered.
           */
          const inner: Rect[] = [];
          for (const m of marks) {
            if (!formMeetsMark(form.bbox, toPage, m)) continue;
            const mapped = markInFormSpace(m, toPage);
            if (!mapped) {
              return { ok: false as const, reason: `/${name}'s placement matrix cannot be inverted, so a mark cannot be located inside it — this page cannot be redacted` };
            }
            inner.push(mapped);
          }
          /* ⚠ Nothing reaches it: hand the stream back UNCHANGED and say so, so
             the caller writes nothing. */
          if (inner.length === 0) return { ok: true as const, id: form.id, content: form.content, changed: false, nested: [] };
          const r = redactContent({
            content: form.content,
            rects: inner,
            lookupFont: form.lookupFont,
            kindOf: form.kindOf,
            idOf: form.idOf,
            formOf: form.formOf,
            maskImage: form.maskImage,
          }, depth + 1);
          if (!r.ok) {
            return { ok: false as const, reason: `inside form /${name}: ${r.refusals.map((x) => x.reason).join("; ")}` };
          }
          /* ⚠ `changed` is measured, not assumed: a mark can reach a form and
             remove nothing from it, and rewriting an identical stream would
             touch bytes for no reason. */
          const changed = r.bytes.length !== form.content.length || r.bytes.some((b, i) => b !== form.content[i]);
          /* ⚠⚠ EITHER source of sharing is disqualifying, and they are found
             by different instruments: `shared` counts `Do`s in THIS stream,
             `sharedElsewhere` is the whole document's answer about this OBJECT.
             A stream drawn once here and once on another page is invisible to
             the first and caught by the second. */
          if ((shared || form.sharedElsewhere === true) && changed) {
            /* ⚠⚠ A SHARED stream must never be rewritten in place. Clone, or
               refuse — there is no third answer that is not over-redaction. */
            const cloneName = form.cloneAs?.(r.bytes) ?? null;
            if (!cloneName) {
              return {
                ok: false as const,
                reason:
                  `/${name} is a form XObject drawn in more than one place and one of those lies under a mark. ` +
                  "Rewriting its stream would redact the other placements too — content nobody marked — and this build " +
                  "cannot clone it. This page cannot be redacted by this build",
              };
            }
            /* ⚠ `changed: false` — the ORIGINAL stream is untouched and the
               caller must not write it. The clone is already registered. */
            return { ok: true as const, id: form.id, content: form.content, changed: false, cloneName, nested: r.formsRewritten, nestedImageIds: r.imagesDroppedIds };
          }
          return { ok: true as const, id: form.id, content: r.bytes, changed, nested: r.formsRewritten, nestedImageIds: r.imagesDroppedIds };
        }
      : undefined;

    const images = removeCoveredImages(bytes, afterPaths, rects, kindOf, descend, idOf, maskImage);
    if (!images.ok) {
      refusals.push({ stage: "images", reason: images.reason });
      break chain;
    }
    bytes = images.bytes;
    imagesDropped = images.imagesDropped;
    imagesMasked = images.imagesMasked;
    formsRewritten = images.formsRewritten;
    imagesDroppedIds = images.imagesDroppedIds;

    contentOk = true;
  }


  if (!contentOk) return { ok: false, refusals };
  return {
    ok: true,
    bytes,
    opsRewritten,
    glyphsRemoved,
    segmentsClipped,
    subpathsDropped,
    imagesDropped,
    imagesMasked,
    inlineImages,
    formsRewritten,
    imagesDroppedIds,
  };
}

export function redactPage(input: PageRedactionInput): PageRedactionResult {
  const { content, rects, lookupFont, kindOf, idOf, formOf, maskImage, annots } = input;
  const refusals: { stage: RedactionStage; reason: string }[] = [];

  /*
   * ⚠ The annotation pass first, and independent of everything below: it shares
   * no state with the content chain, so a content refusal must never hide an
   * annotation one. Both are collected before anything is returned.
   */
  const annotResult = removeCoveredAnnots(annots, rects);
  if (!annotResult.ok) refusals.push({ stage: "annotations", reason: annotResult.reason });

  const body = redactContent({ content, rects, lookupFont, kindOf, idOf, formOf, maskImage });
  if (!body.ok) refusals.push(...body.refusals);

  /*
   * ⚠⚠ The unit rule. Not `if (contentOk) return partial` — there is no shape
   * in which a half-redacted page can be returned as a success, because that
   * value is the one somebody would eventually show a user.
   */
  if (refusals.length > 0 || !body.ok || !annotResult.ok) {
    return { ok: false, refusals };
  }

  return {
    ok: true,
    content: body.bytes,
    annotsRemoved: annotResult.removedIds,
    counts: {
      opsRewritten: body.opsRewritten,
      glyphsRemoved: body.glyphsRemoved,
      segmentsClipped: body.segmentsClipped,
      subpathsDropped: body.subpathsDropped,
      imagesDropped: body.imagesDropped,
      imagesMasked: body.imagesMasked,
      annotsRemoved: annotResult.removedIds.length,
      annotTextRemoved: annotResult.textRemoved,
      repliesFollowed: annotResult.repliesFollowed,
      popupsFollowed: annotResult.popupsFollowed,
    },
    danglingReferences: annotResult.danglingReferences,
    unresolvedReplyLinks: annotResult.unresolvedReplyLinks,
    inlineImages: body.inlineImages,
    formsRewritten: body.formsRewritten,
    imagesDroppedIds: body.imagesDroppedIds,
  };
}

/**
 * Removing placed images under a redaction mark — §179 brick 4.
 *
 * ⚠⚠ **AN IMAGE IS NOT PARTIALLY REMOVABLE HERE, AND THAT IS A BUILD
 * CONSTRAINT RATHER THAN A CHOICE.** Blanking the covered pixels means decoding
 * and re-encoding the image, and **most of them are JPEG** — measured, 55 of 79
 * in the charles drive set are `/DCTDecode` and 32 of 68 in the bid set. There
 * is no codec available: this module is in the BROWSER bundle, so `node:zlib`
 * and any Node image library are out, and adding a JPEG encoder is a dependency
 * decision nobody has taken. So a covered image is **dropped whole**.
 *
 * ⚠ That is rule 2's direction — over-cover, never under-cover — and the
 * measurement says it is proportionate rather than destructive here: across the
 * 21 real pages of the charles drive set, **no image covers more than 8% of its
 * sheet** and none covers more than half. They are photographs and detail insets
 * on vector drawings, not scanned pages.
 *
 * ⚠⚠ **THE HAZARD THAT MEASUREMENT DOES NOT COVER, WRITTEN DOWN RATHER THAN
 * ASSUMED AWAY: a SCANNED sheet is one full-page image**, and dropping it turns
 * the page blank. No fixture in this repo is a scanned set, so this build has
 * never met that case. `imagesDropped` is returned so a caller can say what it
 * did instead of finding out later.
 *
 * ## Form XObjects REFUSE, and that is deliberate
 *
 * `Do` also invokes FORM XObjects, which carry their own content stream — their
 * own text, paths and images. This module does not descend into one, so a form
 * under a mark leaves two bad options: keep it, and the content under the mark
 * survives; or drop it, and a form wrapping the page erases everything. **Both
 * are wrong, so the page is REFUSED by name** — rule 1, refuse rather than
 * guess. Descending into forms is what would lift that refusal.
 *
 * ⚠ Measured: the fixtures hold 20 form XObjects and **none of them shows text**,
 * so this refusal is currently reachable but unexercised by real content.
 *
 * Reference: PDF 32000-1:2008 §8.8 (XObjects) and §8.9.5 (image dictionaries).
 * ⚠ Cited, not quoted — it is not a file in this repo.
 */
import { emit, type Operation, type Token } from "./contentTokens.ts";
import { multiply, IDENTITY, type Matrix } from "./textWalker.ts";
import { applyMatrix, polygonMeetsRect } from "./geometry.ts";
import type { Rect } from "./removeText.ts";

/** What a `Do` operand names. `unknown` is treated as unsafe, like a form. */
export type XObjectKind = "image" | "form" | "unknown";

/** One form XObject the descent rewrote. */
export interface RewrittenForm {
  /**
   * ⚠⚠⚠ **THE CALLER'S OWN STABLE IDENTITY FOR THE STREAM, AND A NAME IS NOT
   * ONE.** `/Fm1` inside one form is a DIFFERENT OBJECT from `/Fm1` on the page
   * — a resource name is unique only within its own dictionary. Reporting the
   * name alone would have the pdf-lib bridge write a redacted stream over the
   * wrong object: content removed from a form nobody marked, and the marked one
   * left intact. The bridge uses the object reference; the pure layer never
   * looks inside this string.
   */
  id: string;
  /** For messages only — see the warning on `id`. */
  name: string;
  content: Uint8Array;
}

export type ImageMaskResult = { masked: true; cloneName?: string } | { masked: false };
export type ImageMasker = (name: string, ctm: Matrix, marks: readonly Rect[]) => ImageMaskResult;

export type ImageRemovalResult =
  | {
      ok: true;
      bytes: Uint8Array;
      /** Whole images removed. Over-covering — a caller should report it. */
      imagesDropped: number;
      /** Covered inline images (`BI…EI`) removed from the stream. */
      inlineImagesRemoved?: number;
      /** Images whose covered pixels were blanked in-place instead of dropping whole. */
      imagesMasked: number;
      /**
       * §179 — the caller's identity for each image object whose `Do` was
       * dropped, in the order dropped.
       *
       * ⚠⚠ **REPORTED RATHER THAN REDISCOVERED.** Only this pass knows which
       * image a dropped `Do` named; a caller that wants to know has to diff the
       * whole document before and after, which on the 86-sheet bid set is two
       * full tokenizations — **measured at 36.7 s against 0.6 s for the same
       * redaction.** Saying so here costs nothing.
       * ⚠ Empty when the caller supplied no `idOf`; it cannot name what it
       * cannot resolve, and an empty list is honest about that.
       */
      imagesDroppedIds: readonly string[];
      /** §179 — forms descended into. ⚠ The CALLER must write these back. */
      formsRewritten: readonly RewrittenForm[];
    }
  | { ok: false; reason: string };

/**
 * §179 — descend into a form XObject rather than refusing the page.
 *
 * ⚠⚠ **ABSENT MEANS REFUSE, WHICH IS THE BEHAVIOUR THIS MODULE SHIPPED WITH.**
 * A caller that cannot resolve a form's stream must not silently get a page with
 * the covered content still in it, so the descent is something a caller OPTS IN
 * to by being able to do it — the same shape as the `precisionAnchor` seam.
 */
export type FormDescent = (
  name: string,
  /** The CTM in force at the `Do`, so the callee can build form→page space. */
  ctm: Matrix,
  marks: readonly Rect[],
  /**
   * ⚠⚠ True when this form is drawn MORE THAN ONCE on the page, so its stream is
   * SHARED. The callee must then CLONE rather than rewrite: redacting the shared
   * object would take content out of placements nobody marked.
   */
  shared: boolean,
) =>
  | {
      ok: true;
      content: Uint8Array;
      /** The caller's identity for the stream just rewritten — see `RewrittenForm`. */
      id: string;
      /**
       * Set when the callee CLONED instead of rewriting: this one `Do` must be
       * repointed at this resource name, leaving every other placement of the
       * original untouched.
       */
      cloneName?: string;
      /** ⚠ False when the mark could not reach this form: the caller must then
       *  leave the stream alone rather than rewrite bytes it had no reason to
       *  touch. Only the callee can tell — it is the only thing that sees the
       *  `/BBox` the reachability test needs. */
      changed: boolean;
      nested: readonly RewrittenForm[];
      /** ⚠ Images dropped INSIDE this form; the caller owns them too. */
      nestedImageIds?: readonly string[];
    }
  | { ok: false; reason: string };

const numOf = (t: Token | undefined): number => (t && t.kind === "number" ? (t.value as number) : 0);

/**
 * The four page-space corners of a placed XObject.
 *
 * ⚠⚠ **An image is drawn into the UNIT SQUARE and placed entirely by the CTM.**
 * Its own `/Width` and `/Height` are pixel counts and say nothing about where it
 * lands or how big it is on the page — reading them instead of the matrix is the
 * obvious wrong turn here, and it would put every image at the origin.
 */
function placement(ctm: Matrix): [number, number][] {
  return [
    applyMatrix(ctm, 0, 0),
    applyMatrix(ctm, 1, 0),
    applyMatrix(ctm, 1, 1),
    applyMatrix(ctm, 0, 1),
  ];
}

/**
 * Drop every image whose placement meets a mark.
 *
 * ⚠ `ops` must be the WHOLE page's operations in order — placement is entirely a
 * function of the CTM, which is only correct if it has been tracked from the top.
 */
export function removeCoveredImages(
  source: Uint8Array,
  ops: readonly Operation[],
  rects: readonly Rect[],
  kindOf: (name: string) => XObjectKind,
  descend?: FormDescent,
  /**
   * The caller's stable identity for the XObject a resource name resolves to —
   * the object REFERENCE, never the name. ⚠ Optional: a caller that cannot
   * resolve one simply gets no ids back.
   */
  idOf?: (name: string) => string | null,
  maskImage?: ImageMasker,
): ImageRemovalResult {
  const pieces: Uint8Array[] = [];
  let imagesDropped = 0;
  let inlineImagesRemoved = 0;
  let imagesMasked = 0;
  const imagesDroppedIds: string[] = [];
  const formsRewritten: RewrittenForm[] = [];

  /*
   * ⚠⚠⚠ **HOW OFTEN EACH FORM IS INVOKED, COUNTED BEFORE ANYTHING IS REWRITTEN.**
   * A form XObject is a SHARED OBJECT: the same `/Fm0` can be drawn twice at
   * different places by different CTMs. Rewriting its stream because ONE
   * placement lies under a mark would redact the OTHER placement too — content
   * the user never marked, gone, with nothing on screen to say so. Over-
   * redaction is the safe direction but it is still a wrong answer, so a form
   * invoked more than once REFUSES rather than being quietly rewritten.
   * ⚠ Cloning the form once per placement is what would lift THAT refusal — the
   * same shape as the sentence below, and phrased the same way on purpose: this
   * is a refusal the code makes at run time, not a docstring claiming a
   * subsystem is absent. `sourceHygiene.test.ts` draws that line and it drew it
   * on this very comment.
   */
  const invocations = new Map<string, number>();
  for (const o of ops) {
    if (o.op !== "Do") continue;
    const t = o.operands[0];
    if (t && t.kind === "name") invocations.set(t.value as string, (invocations.get(t.value as string) ?? 0) + 1);
  }

  let ctm: Matrix = IDENTITY;
  const stack: Matrix[] = [];

  for (const o of ops) {
    const a = o.operands;
    let opTokens = o.tokens;
    if (opTokens.some((t) => t.kind === "inlineImage" && t.value !== "unterminated")) {
      const quad = placement(ctm);
      if (rects.some((r) => polygonMeetsRect(quad, r))) {
        opTokens = opTokens.filter((t) => {
          if (t.kind === "inlineImage" && t.value !== "unterminated") {
            imagesDropped++;
            inlineImagesRemoved++;
            return false;
          }
          return true;
        });
      }
    }

    if (o.op === "Do") {
      const nameTok = a[0];
      const name = nameTok && nameTok.kind === "name" ? (nameTok.value as string) : "";
      if (!name) {
        return { ok: false, reason: "a Do operator has no XObject name — this page cannot be redacted by this build" };
      }
      const kind = kindOf(name);

      /*
       * ⚠⚠⚠ **A FORM IS NOT DRAWN INTO THE UNIT SQUARE, AND ASKING THE IMAGE
       * QUESTION ABOUT ONE SKIPS IT SILENTLY.** `placement` is the unit square
       * under the CTM, which is exactly right for an image — §8.9.5 — and says
       * nothing about a form, whose extent is its own `/BBox` under
       * `/Matrix` then the CTM. Measured while building the descent: a form
       * holding marked text was left untouched and the page reported a CLEAN
       * REDACTION, because its unit square happened to sit outside the mark
       * while its BBox lay under it. **The callee owns the reachability test
       * because it is the only thing here that can see the BBox.**
       */
      if (kind === "form" && descend) {
        /*
         * ⚠⚠⚠ **A SHARED FORM IS CLONED, NOT REWRITTEN.** The same `/Fm0` can be
         * drawn twice at different places; rewriting its stream because ONE
         * placement lies under a mark would redact the OTHER placement too —
         * content nobody marked, gone, with nothing on screen to say so. This
         * REFUSED the page until 2026-09-01. It now asks the caller to register
         * the redacted content as a NEW form and repoints this one `Do` at it,
         * so every other placement keeps the original untouched.
         * ⚠ A caller that cannot clone still gets the refusal — the descent is
         * opted into by being able to do it, and so is this.
         */
        const shared = (invocations.get(name) ?? 0) > 1;
        const inner = descend(name, ctm, rects, shared);
        if (!inner.ok) return { ok: false, reason: inner.reason };
        if (inner.cloneName) {
          /*
           * ⚠⚠ The `Do`'s OPERAND is rewritten and nothing else is. Everything
           * before and after the name token is re-emitted from the ORIGINAL
           * bytes, so the surrounding whitespace and the operator are untouched
           * — rule 3, a redaction does not touch bytes it has no reason to.
           */
          const at = o.tokens.findIndex((t) => t.kind === "name");
          if (at < 0) {
            return { ok: false, reason: `/${name}'s Do has no name token to repoint — this page cannot be redacted by this build` };
          }
          formsRewritten.push(...inner.nested);
          if (inner.nestedImageIds) imagesDroppedIds.push(...inner.nestedImageIds);
          if (at > 0) pieces.push(emit(opTokens.slice(0, at), source));
          pieces.push(new TextEncoder().encode(`/${inner.cloneName}`));
          pieces.push(emit(opTokens.slice(at + 1), source));
          continue;
        }
        /* ⚠ Only a form whose bytes actually CHANGED is reported: an untouched
           stream must not be rewritten by the caller, or a redaction touches a
           file it had no reason to change. */
        if (inner.changed) formsRewritten.push({ id: inner.id, name, content: inner.content });
        formsRewritten.push(...inner.nested);
        if (inner.nestedImageIds) imagesDroppedIds.push(...inner.nestedImageIds);
        /* ⚠ The `Do` is KEPT. The form still draws; what changed is its own
           stream. Dropping it here would erase everything the form wraps — the
           very thing the old refusal existed to prevent. */
        pieces.push(emit(opTokens, source));
        continue;
      }

      const quad = placement(ctm);
      const meets = rects.some((r) => polygonMeetsRect(quad, r));
      if (!meets) { pieces.push(emit(opTokens, source)); continue; }

      if (kind === "image") {
        const masked = maskImage?.(name, ctm, rects);
        if (masked?.masked) {
          imagesMasked++;
          if (masked.cloneName) {
            const at = opTokens.findIndex((t) => t.kind === "name");
            if (at < 0) {
              return { ok: false, reason: `/${name}'s Do has no name token to repoint — this page cannot be redacted by this build` };
            }
            if (at > 0) pieces.push(emit(opTokens.slice(0, at), source));
            pieces.push(new TextEncoder().encode(`/${masked.cloneName}`));
            pieces.push(emit(opTokens.slice(at + 1), source));
          } else {
            pieces.push(emit(opTokens, source));
          }
          continue;
        }
        /* ⚠ Only the `Do` is omitted. The `q`/`cm`/`Q` around it are graphics
           state that now draws nothing, and rewriting them would touch bytes
           this feature has no reason to touch — rule 3. */
        const lead = opTokens.findIndex((t) => t.kind !== "space");
        if (lead > 0) pieces.push(emit(opTokens.slice(0, lead), source));
        imagesDropped++;
        const id = idOf?.(name) ?? null;
        if (id !== null) imagesDroppedIds.push(id);
        continue;
      }
      return {
        ok: false,
        reason:
          `/${name} is a ${kind === "form" ? "form XObject" : "an XObject of an unrecognised kind"} lying under a mark, and this build does not ` +
          "descend into one — keeping it would leave the covered content in the file and dropping it could erase the page. " +
          "This page cannot be redacted by this build",
      };
    }

    if (o.op === "q") stack.push(ctm);
    else if (o.op === "Q") ctm = stack.pop() ?? IDENTITY;
    else if (o.op === "cm") ctm = multiply([numOf(a[0]), numOf(a[1]), numOf(a[2]), numOf(a[3]), numOf(a[4]), numOf(a[5])], ctm);
    if (opTokens.length > 0) pieces.push(emit(opTokens, source));
  }

  let len = 0;
  for (const p of pieces) len += p.length;
  const bytes = new Uint8Array(len);
  let at = 0;
  for (const p of pieces) { bytes.set(p, at); at += p.length; }
  return {
    ok: true,
    bytes,
    imagesDropped,
    ...(inlineImagesRemoved > 0 ? { inlineImagesRemoved } : {}),
    imagesMasked,
    imagesDroppedIds,
    formsRewritten,
  };
}

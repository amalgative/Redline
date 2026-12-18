import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from "pdf-lib";
import { type PdfBox } from "../export/pageTransform.ts";
import { metricsForFont } from "./fontMetrics.ts";
import { operations, tokenize } from "./contentTokens.ts";
import { type FormSource } from "./redactPage.ts";
import { type AnnotDescriptor } from "./removeAnnots.ts";
import type { XObjectKind } from "./removeImages.ts";
import type { Rect } from "./removeText.ts";
/** A mark, as the scene holds it: CANONICAL space, y-up, page-relative. */
export interface DocumentMark {
  /** 0-based page index. */
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** The markup's own display rotation, radians CCW about its centre. */
  rotation?: number;
}

export const enc = (t: string): Uint8Array => new TextEncoder().encode(t);

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * A number for the content stream.
 *
 * ⚠ PDF has no exponent notation, and `toString()` switches to it below 1e-7 —
 * which would emit a token no reader can parse. Fixed notation, trimmed.
 */
export function fmt(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const s = v.toFixed(4);
  return s.replace(/\.?0+$/, "") || "0";
}

export const resolverFor = (doc: PDFDocument) => {
  const ctx = doc.context;
  return (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
};

export function boxOf(page: ReturnType<PDFDocument["getPage"]>): PdfBox {
  const cb = page.getCropBox();
  return { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
}

/**
 * A mark's four canonical corners, honouring the markup's own rotation.
 *
 * ⚠ A rotated box is not axis-aligned, so its axis-aligned bound is used —
 * larger than the box. That over-covers, which is rule 2's direction.
 */
export function canonicalCorners(m: DocumentMark): { minX: number; minY: number; maxX: number; maxY: number } {
  const x1 = m.x + m.width;
  const y1 = m.y + m.height;
  if (!m.rotation) return { minX: m.x, minY: m.y, maxX: x1, maxY: y1 };
  const cx = m.x + m.width / 2;
  const cy = m.y + m.height / 2;
  const cos = Math.cos(m.rotation);
  const sin = Math.sin(m.rotation);
  const pts = [[m.x, m.y], [x1, m.y], [x1, y1], [m.x, y1]].map(([px, py]) => {
    const dx = (px as number) - cx;
    const dy = (py as number) - cy;
    return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos] as const;
  });
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** Every annotation in the document, described for the closure. */
export function describeDocument(doc: PDFDocument) {
  const R = resolverFor(doc);
  const annots: AnnotDescriptor[] = [];
  /** Global id → where it lives, so a decision can be applied back. */
  const site: { page: number; slot: number; contents: string }[] = [];
  const perPage: { array: PDFArray | null; refs: unknown[] }[] = [];

  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    const an = R(doc.getPage(pi).node.get(PDFName.of("Annots")));
    perPage.push({ array: an instanceof PDFArray ? an : null, refs: an instanceof PDFArray ? an.asArray() : [] });
  }

  /*
   * ⚠⚠ TWO PASSES, and the first one is load-bearing. A `/IRT` target may live
   * on a LATER page than the reply that names it, so every reference has to be
   * numbered before any is resolved. A single pass reports a forward link as
   * `replyTargetUnresolved` — which reads as "a cross-page reply we cannot
   * reach" when in fact we can, and the reply then keeps its words.
   */
  const ids = new Map<string, number>();
  let next = 0;
  for (const p of perPage) {
    for (const aRef of p.refs) {
      if (aRef instanceof PDFRef) ids.set(aRef.toString(), next);
      next++;
    }
  }

  next = 0;
  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    perPage[pi]!.refs.forEach((aRef, slot) => {
      const id = next++;
      const a = R(aRef);
      if (!(a instanceof PDFDict)) {
        annots.push({ id, page: pi, subtype: "?", rect: null, carriesText: false });
        site.push({ page: pi, slot, contents: "" });
        return;
      }
      const rectA = R(a.get(PDFName.of("Rect")));
      let rect: Rect | null = null;
      if (rectA instanceof PDFArray && rectA.size() === 4) {
        const n = rectA.asArray().map((v) => Number(String(R(v))));
        if (n.every((v) => Number.isFinite(v))) {
          rect = { x0: Math.min(n[0]!, n[2]!), y0: Math.min(n[1]!, n[3]!), x1: Math.max(n[0]!, n[2]!), y1: Math.max(n[1]!, n[3]!) };
        }
      }
      const c = R(a.get(PDFName.of("Contents")));
      const contents = (c instanceof PDFString || c instanceof PDFHexString) ? c.asString().trim() : "";
      let apShowsText = false;
      const ap = R(a.get(PDFName.of("AP")));
      if (ap instanceof PDFDict) {
        const n = R(ap.get(PDFName.of("N")));
        if (n instanceof PDFRawStream) {
          try {
            for (const op of operations(tokenize(decodePDFRawStream(n).decode()))) {
              if (op.op === "Tj" || op.op === "TJ" || op.op === "'" || op.op === '"') { apShowsText = true; break; }
            }
          } catch { /* an unreadable appearance is not what this measures */ }
        }
      }
      const irtRaw = a.get(PDFName.of("IRT"));
      const irt = irtRaw instanceof PDFRef ? ids.get(irtRaw.toString()) : undefined;
      const popRaw = a.get(PDFName.of("Popup"));
      const pop = popRaw instanceof PDFRef ? ids.get(popRaw.toString()) : undefined;

      annots.push({
        id,
        page: pi,
        subtype: String(R(a.get(PDFName.of("Subtype"))) ?? "?"),
        rect,
        carriesText: contents.length > 0 || a.get(PDFName.of("RC")) != null || apShowsText,
        ...(irt !== undefined ? { inReplyTo: irt } : {}),
        ...(irtRaw != null && irt === undefined ? { replyTargetUnresolved: true } : {}),
        ...(pop !== undefined ? { popup: pop } : {}),
      });
      site.push({ page: pi, slot, contents });
    });
  }
  return { annots, site, perPage };
}

/**
 * Apply a set of marks to a document.
 *
 * ⚠ `marks` are in CANONICAL space — the coordinates a markup is stored in.
 * Converting them is this module's job precisely so no caller has to know that
 * the two spaces differ.
 */
/**
 * Resolve a form XObject named in `xobjs` into what the descent needs, or null.
 *
 * ⚠⚠ **`id` IS THE OBJECT REFERENCE, NOT THE NAME.** `/Fm1` inside one form is a
 * different object from `/Fm1` on the page, so a name-keyed write-back would put
 * a redacted stream over the wrong object — content removed from a form nobody
 * marked, and the marked one left whole. This is the identity the write loop
 * matches on.
 *
 * ⚠ A form with no `/Resources` of its own INHERITS the page's, per §8.10.1, so
 * `fallback` is passed down rather than defaulted away.
 */
/**
 * Register `content` as a NEW form beside `original` in the resource dictionary
 * `into`, and return the fresh resource name.
 *
 * ⚠⚠ **THE CLONE CARRIES THE ORIGINAL'S DICT — `/BBox`, `/Matrix`, `/Resources`
 * — MINUS THE ENCODING KEYS.** A clone with a different BBox or Matrix would
 * draw in a different place, so the marked placement would move on the page
 * while looking redacted. Only the bytes differ.
 *
 * ⚠ The name is derived from a counter over the dictionary's existing keys, so
 * it cannot collide with a name the producer already used — a collision would
 * silently repoint some OTHER `Do` at the redacted copy.
 */
function cloneFormInto(
  ctx: PDFDocument["context"],
  into: unknown,
  original: PDFRawStream,
  content: Uint8Array,
): { name: string; ref: PDFRef; into: PDFDict } | null {
  if (!(into instanceof PDFDict)) return null;
  const keep: Record<string, unknown> = {};
  for (const [k, v] of original.dict.entries()) {
    const key = k.asString();
    if (key === "/Filter" || key === "/DecodeParms" || key === "/Length") continue;
    keep[key.slice(1)] = v;
  }
  const taken = new Set([...into.keys()].map((k) => k.asString()));
  let n = 0;
  let fresh = `AmedRedacted${n}`;
  while (taken.has(`/${fresh}`)) fresh = `AmedRedacted${++n}`;
  const ref = ctx.register(ctx.stream(content, keep as never));
  into.set(PDFName.of(fresh), ref);
  return { name: fresh, ref, into };
}

/**
 * What the descent needs to know that ONE content stream cannot tell it.
 *
 * ⚠⚠ Both members are about OBJECTS, not resource names, and both exist because
 * the pure layer's view is a single stream. `shared` is the whole document's
 * answer to *"is this drawn anywhere else"*; `cloned` records what this run
 * actually gave a private copy to, so the orphan sweep afterwards knows which
 * originals to ask about.
 */
export interface DescentContext {
  readonly shared: ReadonlySet<string>;
  readonly cloned: Set<string>;
  /**
   * ⚠⚠⚠ **EVERY CLONE THIS RUN REGISTERED, SO ONE NOBODY ENDS UP DRAWING CAN BE
   * TAKEN BACK OUT.** A clone is registered DURING the descent, and the page it
   * was made for can still refuse afterwards — at a later form on the same page,
   * or document-wide when an annotation cannot be answered for. The page's own
   * content is then never rewritten, so it goes on drawing the original and the
   * clone is drawn by nothing. Measured before this ledger existed: a run
   * reporting `applied: 0, refused: 1` still handed back a file whose page 0
   * resources had gained `/AmedRedacted0` — against this module's own rule that
   * **a refused page is left completely untouched**.
   * ⚠ No content leaked: a clone holds the REDACTED bytes. What was wrong is the
   * promise, and a promise a user is asked to trust is not a detail.
   */
  readonly registered: { into: PDFDict; name: string; ref: PDFRef }[];
}

export function formSourceIn(
  ctx: PDFDocument["context"],
  xobjs: unknown,
  name: string,
  fallback: PDFDict | undefined,
  dc: DescentContext,
  maskImageFor?: (targetXobjs: unknown, hasOwnRes: boolean) => import("./removeImages.ts").ImageMasker | undefined,
): FormSource | null {
  const R = (v: unknown) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const dict = xobjs instanceof PDFDict ? xobjs : undefined;
  if (!dict) return null;
  const ref = dict.get(PDFName.of(name));
  const x = R(ref);
  if (!(x instanceof PDFRawStream)) return null;
  if (String(R(x.dict.get(PDFName.of("Subtype")))) !== "/Form") return null;

  let content: Uint8Array;
  try {
    content = decodePDFRawStream(x).decode();
  } catch {
    /* ⚠ An undecodable stream is NOT descended into. Returning null makes the
       page refuse by name, which is the right answer: this build cannot see
       what is inside, so it cannot say the mark did not cover anything. */
    return null;
  }

  const own = R(x.dict.get(PDFName.of("Resources")));
  const resources = own instanceof PDFDict ? own : fallback;
  const fonts = resources ? R(resources.get(PDFName.of("Font"))) : undefined;
  const nested = resources ? R(resources.get(PDFName.of("XObject"))) : undefined;

  const bboxArr = R(x.dict.get(PDFName.of("BBox")));
  const nums = bboxArr instanceof PDFArray ? bboxArr.asArray().map((v) => Number(String(R(v)))) : [];
  /* ⚠ A form with no usable /BBox cannot be located, so whether a mark reaches
     it is unanswerable — refuse rather than guess. §8.10.1 makes /BBox required. */
  if (nums.length < 4 || nums.some((n) => !Number.isFinite(n))) return null;

  const mArr = R(x.dict.get(PDFName.of("Matrix")));
  const mNums = mArr instanceof PDFArray ? mArr.asArray().map((v) => Number(String(R(v)))) : [];
  const matrix: [number, number, number, number, number, number] =
    mNums.length === 6 && mNums.every((n) => Number.isFinite(n))
      ? [mNums[0], mNums[1], mNums[2], mNums[3], mNums[4], mNums[5]]
      : [1, 0, 0, 1, 0, 0];

  return {
    /*
     * §179 — allocate a clone beside this form and return its resource name.
     *
     * ⚠ The pure layer calls this ONLY for a shared stream. It is always offered
     * here because this caller can always allocate a name; `cloneFormInto`
     * still answers null when the resource dictionary is unusable, and the page
     * then refuses exactly as it did before cloning existed.
     * ⚠⚠ The clone is RECORDED against the object it copies, because a form all
     * of whose placements get their own copy is left drawn by nothing — and an
     * undrawn original still carries every word the mark covered.
     */
    cloneAs: (content: Uint8Array) => {
      const fresh = cloneFormInto(ctx, dict, x, content);
      if (fresh === null) return null;
      if (ref instanceof PDFRef) dc.cloned.add(String(ref));
      dc.registered.push(fresh);
      return fresh.name;
    },
    /* ⚠⚠ The document's answer, not this stream's. See `FormSource`. */
    sharedElsewhere: ref instanceof PDFRef && dc.shared.has(String(ref)),
    id: ref instanceof PDFRef ? String(ref) : `inline:${name}`,
    content,
    bbox: { x0: nums[0], y0: nums[1], x1: nums[2], y1: nums[3] },
    matrix,
    lookupFont: (fontName) => {
      const f = fonts instanceof PDFDict ? R(fonts.get(PDFName.of(fontName))) : undefined;
      if (!(f instanceof PDFDict)) return { ok: false as const, reason: `/${fontName} is not in form /${name}'s /Font resource` };
      return metricsForFont(ctx, f);
    },
    kindOf: (n): XObjectKind => {
      const y = nested instanceof PDFDict ? R(nested.get(PDFName.of(n))) : undefined;
      if (!(y instanceof PDFRawStream)) return "unknown";
      const sub = String(R(y.dict.get(PDFName.of("Subtype"))));
      return sub === "/Image" ? "image" : sub === "/Form" ? "form" : "unknown";
    },
    /* ⚠ Resolved in THIS form's own resources — `/Im1` inside a form is a
       different object from `/Im1` on the page. */
    idOf: (n) => {
      const y = nested instanceof PDFDict ? nested.get(PDFName.of(n)) : undefined;
      return y instanceof PDFRef ? String(y) : null;
    },
    /* ⚠ A nested form gets a cloner over ITS OWN resource dictionary, not the
       page's — a clone must be reachable from the `Do` that draws it. */
    formOf: (n) => formSourceIn(ctx, nested, n, resources, dc, maskImageFor),
    ...(maskImageFor ? { maskImage: maskImageFor(nested ?? xobjs, own instanceof PDFDict) } : {}),
  };
}

/** Every XObject a resource dictionary names, as `[name, ref, stream, subtype]`. */
function xobjectEntriesOf(
  ctx: PDFDocument["context"],
  xobjs: unknown,
): [string, PDFRef, PDFRawStream, string][] {
  if (!(xobjs instanceof PDFDict)) return [];
  const out: [string, PDFRef, PDFRawStream, string][] = [];
  for (const [k, v] of xobjs.entries()) {
    if (!(v instanceof PDFRef)) continue;
    const x = ctx.lookup(v);
    if (!(x instanceof PDFRawStream)) continue;
    out.push([k.asString().slice(1), v, x, String(x.dict.get(PDFName.of("Subtype")))]);
  }
  return out;
}

/** Just the FORM ones, for the share census. */
function formEntriesOf(ctx: PDFDocument["context"], xobjs: unknown): [string, PDFRef, PDFRawStream][] {
  return xobjectEntriesOf(ctx, xobjs).filter(([, , , sub]) => sub === "/Form").map(([n, r, s]) => [n, r, s]);
}

/** A dictionary's `/Resources /XObject`, resolved. */
function xobjectsOf(ctx: PDFDocument["context"], holder: PDFDict | undefined): PDFDict | undefined {
  const R = (v: unknown) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const res = holder ? R(holder.get(PDFName.of("Resources"))) : undefined;
  const xo = res instanceof PDFDict ? R(res.get(PDFName.of("XObject"))) : undefined;
  return xo instanceof PDFDict ? xo : undefined;
}

/**
 * §179 — form XObject OBJECTS that are drawn in more than one place.
 *
 * ⚠⚠⚠ **THIS IS THE FACT `removeImages` CANNOT HAVE.** It counts `Do` operators
 * in the ONE stream it is rewriting, so a form object reachable from a second
 * page counts as one and is rewritten IN PLACE — and every other page loses the
 * same content while the run reports it never touched them. Measured on
 * `fixtures/multipage.pdf`, whose object `6 0 R` is the background of all 16
 * pages under 16 DIFFERENT resource names: a mark on page 0 alone took 1,471 of
 * its 4,000 strokes off all sixteen, `pagesRefused: 0`.
 *
 * ⚠⚠ **IT COUNTS REFERENCES, NOT INVOCATIONS, AND THAT IS DELIBERATE.** A
 * dictionary may name a form it never draws, so this OVER-counts; it never
 * under-counts, and the two errors are not symmetric. Under-counting rewrites a
 * shared stream — content nobody marked, gone, silently. Over-counting makes an
 * unnecessary private copy, and the orphan sweep then empties an original that
 * nothing draws. **Counting invocations instead would mean tokenizing every page
 * of every document to answer a question that is almost always "no".**
 *
 * ⚠⚠ **A FORM REACHED THROUGH ANOTHER FORM IS SHARED WHATEVER ITS OWN COUNT
 * SAYS.** Its multiplicity is its parent's, and its parent's true multiplicity
 * needs the invocation counts this deliberately does not take. The conservative
 * answer is the safe one here, for the same asymmetry as above.
 *
 * ⚠ The page's `/Resources` are read with pdf-lib's inheriting accessor, not a
 * direct `get`: a `/Pages` node may hold the resources for every kid, which is
 * itself a way to share a form across pages, and a direct read would miss it —
 * in the fatal direction.
 */
export function sharedFormRefs(doc: PDFDocument): Set<string> {
  const ctx = doc.context;
  const named = new Map<string, number>();
  const shared = new Set<string>();

  const roots: PDFDict[] = [];
  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    const xo = doc.getPage(pi).node.Resources();
    if (xo) roots.push(xo);
  }

  /* Pass 1 — count how many resource entries name each object, from PAGES. */
  const queue: PDFRawStream[] = [];
  const seen = new Set<string>();
  for (const res of roots) {
    const xo = res.lookupMaybe(PDFName.of("XObject"), PDFDict);
    for (const [, ref, stream] of formEntriesOf(ctx, xo)) {
      named.set(String(ref), (named.get(String(ref)) ?? 0) + 1);
      if (seen.has(String(ref))) continue;
      seen.add(String(ref));
      queue.push(stream);
    }
  }

  /* Pass 2 — anything a FORM names is shared outright; see the note above. */
  for (let i = 0; i < queue.length && i < 100_000; i++) {
    const parent = queue[i];
    for (const [, ref, stream] of formEntriesOf(ctx, xobjectsOf(ctx, parent.dict))) {
      shared.add(String(ref));
      if (seen.has(String(ref))) continue;
      seen.add(String(ref));
      queue.push(stream);
    }
  }

  for (const [ref, n] of named) if (n > 1) shared.add(ref);
  return shared;
}

/**
 * §179 — XObject objects some `Do` still reaches, read off the FINAL document
 * rather than predicted.
 *
 * ⚠⚠⚠ **AN ORIGINAL THAT NOTHING DRAWS ANY MORE STILL CARRIES EVERY COVERED
 * WORD.** When every placement of a shared form lies under a mark, every one of
 * them is given a private redacted copy and the original is left behind —
 * referenced by resource dictionaries, drawn by nobody, complete. **pdf.js calls
 * that a success**, because it renders what is drawn; only `deepText`, which
 * decodes every object, can see it. It is hazard 1 in its third form.
 *
 * ⚠⚠ **MEASURED, NOT PREDICTED, AND THAT IS THE POINT.** The share census above
 * deliberately over-counts, so a prediction of *"all its placements were
 * cloned"* would be wrong exactly when it matters. This reads the bytes that
 * were actually written.
 */
export function invokedXObjectRefs(doc: PDFDocument, wanted: ReadonlySet<string>): Set<string> {
  const ctx = doc.context;
  const R = (v: unknown) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const found = new Set<string>();
  const walked = new Set<string>();
  if (wanted.size === 0) return found;

  /*
   * ⚠⚠⚠ **NARROWED BY THE RESOURCE GRAPH BEFORE ANY CONTENT IS DECODED, AND THE
   * COST IS THE REASON.** Only the objects in `wanted` matter, and a stream that
   * cannot reach one of them cannot change the answer. Decoding every page
   * anyway is what a naive version did: **measured on the 86-sheet bid set,
   * 36.7 s against 0.6 s for the same redaction** — and it surfaced as a
   * mutation run timing out rather than as a result, which is its own kind of
   * lost evidence.
   * ⚠ This narrows WHERE it looks, never WHAT it concludes: every stream that
   * could name a wanted object is still read in full.
   */
  const reachCache = new Map<string, boolean>();
  const reaches = (formRef: PDFRef, stack: Set<string>): boolean => {
    const key = String(formRef);
    const memo = reachCache.get(key);
    if (memo !== undefined) return memo;
    /* ⚠ A malformed file may make a form reachable from itself. Treat a cycle as
       "does not reach" for this branch rather than recursing forever. */
    if (stack.has(key)) return false;
    stack.add(key);
    const stream = ctx.lookup(formRef);
    let answer = false;
    if (stream instanceof PDFRawStream) {
      for (const [, ref, , sub] of xobjectEntriesOf(ctx, xobjectsOf(ctx, stream.dict))) {
        if (wanted.has(String(ref))) { answer = true; break; }
        if (sub === "/Form" && reaches(ref, stack)) { answer = true; break; }
      }
    }
    stack.delete(key);
    reachCache.set(key, answer);
    return answer;
  };
  const dictReaches = (xo: PDFDict | undefined): boolean => {
    if (!xo) return false;
    for (const [, ref, , sub] of xobjectEntriesOf(ctx, xo)) {
      if (wanted.has(String(ref))) return true;
      if (sub === "/Form" && reaches(ref, new Set())) return true;
    }
    return false;
  };

  const visit = (content: Uint8Array, xobjs: PDFDict | undefined) => {
    if (!xobjs) return;
    const drawn = new Set<string>();
    for (const o of operations(tokenize(content))) {
      if (o.op !== "Do") continue;
      const t = o.operands[0];
      if (t && t.kind === "name") drawn.add(String(t.value));
    }
    for (const [name, ref, stream, sub] of xobjectEntriesOf(ctx, xobjs)) {
      if (!drawn.has(name)) continue;
      if (wanted.has(String(ref))) found.add(String(ref));
      if (sub !== "/Form") continue;
      if (!reaches(ref, new Set())) continue;
      if (walked.has(String(ref))) continue;
      walked.add(String(ref));
      let inner: Uint8Array;
      try {
        inner = decodePDFRawStream(stream).decode();
      } catch {
        /* ⚠ Undecodable: what it draws cannot be known, so nothing it names is
           reported as undrawn. Refusing to guess keeps an object alive rather
           than removing one something still uses. */
        for (const [, r] of xobjectEntriesOf(ctx, xobjectsOf(ctx, stream.dict))) {
          if (wanted.has(String(r))) found.add(String(r));
        }
        continue;
      }
      visit(inner, xobjectsOf(ctx, stream.dict));
    }
  };

  /** Every appearance stream on an annotation, including a `/N` state dict. */
  const appearances = (annot: PDFDict): PDFRawStream[] => {
    const out: PDFRawStream[] = [];
    const ap = R(annot.get(PDFName.of("AP")));
    if (!(ap instanceof PDFDict)) return out;
    for (const k of ap.keys()) {
      const v = R(ap.get(k));
      if (v instanceof PDFRawStream) { out.push(v); continue; }
      /* ⚠ `/N` may be a DICTIONARY of appearance states (a checkbox's /Off and
         /Yes). Each state is its own stream and each can draw. */
      if (v instanceof PDFDict) {
        for (const sk of v.keys()) {
          const sv = R(v.get(sk));
          if (sv instanceof PDFRawStream) out.push(sv);
        }
      }
    }
    return out;
  };

  for (let pi = 0; pi < doc.getPageCount(); pi++) {
    const page = doc.getPage(pi);
    const res = page.node.Resources();
    const pageXo = res ? res.lookupMaybe(PDFName.of("XObject"), PDFDict) : undefined;
    /* ⚠ The reachability test comes BEFORE the decode, because decoding is the
       cost. A page that cannot name a wanted object is skipped unread. */
    if (dictReaches(pageXo)) {
      const contents = R(page.node.get(PDFName.of("Contents")));
      const list = contents instanceof PDFArray ? contents.asArray().map(R) : contents ? [contents] : [];
      const parts: Uint8Array[] = [];
      for (const el of list) {
        if (!(el instanceof PDFRawStream)) continue;
        try {
          parts.push(decodePDFRawStream(el).decode());
        } catch { /* ⚠ Same reasoning as above; an unreadable page draws nothing here. */ }
      }
      const joined = new Uint8Array(parts.reduce((n, x) => n + x.length + 1, 0));
      let at = 0;
      for (const x of parts) { joined.set(x, at); at += x.length; joined[at++] = 0x0a; }
      visit(joined, pageXo);
    }

    /*
     * ⚠⚠⚠ **ANNOTATION APPEARANCES DRAW TOO, AND LEAVING THEM OUT IS THE FATAL
     * DIRECTION.** This walk decides what is still in use; an object it fails to
     * see is deleted or emptied. Measured while sweeping for exactly this shape:
     * an annotation whose appearance drew one form twice was TRIMMED, its marked
     * placement repointed at a clone — and the clone was then rolled back as
     * "drawn by nothing", leaving the appearance drawing `/AmedRedacted0` with
     * no such resource. **A dangling name, and the trimmed drawing gone.**
     * ⚠ `BB_image.pdf` is the standing reminder that this is not exotic: its
     * only image is inside a `/Stamp` annotation's appearance and a
     * page-content scan reports the file has none.
     */
    const annots = R(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (const aRef of annots.asArray()) {
      const a = R(aRef);
      if (!(a instanceof PDFDict)) continue;
      for (const stream of appearances(a)) {
        if (!dictReaches(xobjectsOf(ctx, stream.dict))) continue;
        let inner: Uint8Array;
        try {
          inner = decodePDFRawStream(stream).decode();
        } catch {
          for (const [, r] of xobjectEntriesOf(ctx, xobjectsOf(ctx, stream.dict))) {
            if (wanted.has(String(r))) found.add(String(r));
          }
          continue;
        }
        visit(inner, xobjectsOf(ctx, stream.dict));
      }
    }
  }
  return found;
}

/**
 * Operators that put MARKS on the page, as opposed to changing the state.
 *
 * ⚠ State operators (`q`, `cm`, `gs`, `rg`, `Tf`, `BT`/`ET` …) are deliberately absent:
 * a marked-content span containing nothing but those draws nothing, which is exactly the
 * state a redaction leaves behind when it takes the content out of one.
 */
const CONTENT_OPS = new Set(["Tj", "TJ", "'", '"', "Do", "sh", "EI", "f", "F", "f*", "B", "B*", "b", "b*", "S", "s"]);

/**
 * The MCIDs whose marked-content span no longer draws anything.
 *
 * ⚠⚠ A content operator marks EVERY open span, not just the innermost: a figure whose
 * nested span still paints has not been emptied. The stack is what gets that right.
 */
export function emptiedMcids(bytes: Uint8Array): Set<number> {
  const open: { mcid: number | null; drew: boolean }[] = [];
  const emptied = new Set<number>();
  const drew = new Set<number>();
  for (const op of operations(tokenize(bytes))) {
    if (op.op === "BDC" || op.op === "BMC") {
      let mcid: number | null = null;
      for (let i = 0; i < op.operands.length; i++) {
        const t = op.operands[i];
        if (t.kind === "name" && String(t.value) === "MCID") {
          const n = op.operands[i + 1];
          if (n?.kind === "number") mcid = n.value as number;
        }
      }
      open.push({ mcid, drew: false });
      if (mcid !== null) emptied.add(mcid);
    } else if (op.op === "EMC") {
      open.pop();
    } else if (CONTENT_OPS.has(op.op)) {
      for (const span of open) {
        span.drew = true;
        if (span.mcid !== null) drew.add(span.mcid);
      }
    }
  }
  for (const id of drew) emptied.delete(id);
  return emptied;
}

/**
 * ⚠⚠⚠ **A `/Figure` WHOSE CONTENT IS GONE BUT WHOSE `/Alt` REMAINS IS A LEAK, NOT A
 * BLEMISH.** See `altTextsStripped`. `strip` is `options.annots`: the flag that already
 * separates a purge from an edit, so redaction removes the description and Erase Content
 * only reports it.
 *
 * ⚠ `/E` (the expansion of an abbreviation) and `/ActualText` go with `/Alt` — all three
 * are text about the content, and leaving either behind would keep the leak open through
 * a different key.
 */
export function figureAltSweep(
  doc: PDFDocument,
  pageRef: PDFRef,
  emptied: Set<number>,
  strip: boolean,
): { figures: number; stripped: number } {
  const root = doc.catalog.lookupMaybe(PDFName.of("StructTreeRoot"), PDFDict);
  if (!root || !emptied.size) return { figures: 0, stripped: 0 };
  let figures = 0;
  let stripped = 0;
  const seen = new Set<PDFDict>();
  const visit = (node: unknown, pageOfParent: PDFRef | null) => {
    const v = doc.context.lookup(node as PDFRef);
    if (v instanceof PDFArray) {
      for (let i = 0; i < v.size(); i++) visit(v.get(i), pageOfParent);
      return;
    }
    if (!(v instanceof PDFDict) || seen.has(v)) return;
    seen.add(v);
    const own = v.get(PDFName.of("Pg"));
    const pg = own instanceof PDFRef ? own : pageOfParent;
    if (v.get(PDFName.of("S"))?.toString() === "/Figure") {
      /* Every MCID this figure owns, whether a bare number or an /MCR leaf. */
      const mine: number[] = [];
      const collect = (k: unknown) => {
        const kv: unknown = doc.context.lookup(k as PDFRef);
        if (kv instanceof PDFNumber) mine.push(kv.asNumber());
        else if (kv instanceof PDFArray) for (let i = 0; i < kv.size(); i++) collect(kv.get(i));
        else if (kv instanceof PDFDict && kv.get(PDFName.of("Type"))?.toString() === "/MCR") {
          const id: unknown = doc.context.lookup(kv.get(PDFName.of("MCID")));
          if (id instanceof PDFNumber) mine.push(id.asNumber());
        }
      };
      collect(v.get(PDFName.of("K")));
      /* ⚠ ALL of them, not any: a figure with one span still painting is still drawn. */
      const gone = mine.length > 0 && mine.every((m) => emptied.has(m));
      if (gone && (pg === null || String(pg) === String(pageRef))) {
        figures++;
        const had = ["Alt", "ActualText", "E"].filter((k) => v.has(PDFName.of(k)));
        if (strip && had.length) {
          for (const k of had) v.delete(PDFName.of(k));
          stripped++;
        }
      }
    }
    const kids = v.get(PDFName.of("K"));
    if (kids !== undefined) visit(kids, pg);
  };
  visit(root.get(PDFName.of("K")), null);
  return { figures, stripped };
}

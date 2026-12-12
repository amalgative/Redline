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
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString, decodePDFRawStream } from "pdf-lib";
import { canonicalToUser, mapRect, normalizeQuarter, type PdfBox } from "../export/pageTransform.ts";
import { metricsForFont } from "./fontMetrics.ts";
import { operations, tokenize, type InlineImageTally } from "./contentTokens.ts";
import { redactContent, redactPage, type FormSource, type RedactionCounts, type RedactionStage } from "./redactPage.ts";
import { appearanceToPage, markInFormSpace } from "./formSpace.ts";
import type { RewrittenForm } from "./removeImages.ts";
import { removeCoveredAnnots, type AnnotDescriptor, type AnnotRemovalResult, type MarkRect } from "./removeAnnots.ts";
import type { XObjectKind } from "./removeImages.ts";
import type { Rect } from "./removeText.ts";
import { sweepOrphans, transitiveClosure } from "../documents/objectGraph.ts";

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
}

const enc = (t: string): Uint8Array => new TextEncoder().encode(t);

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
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
function fmt(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const s = v.toFixed(4);
  return s.replace(/\.?0+$/, "") || "0";
}

const resolverFor = (doc: PDFDocument) => {
  const ctx = doc.context;
  return (o: unknown) => (o instanceof PDFRef ? ctx.lookup(o) : o);
};

function boxOf(page: ReturnType<PDFDocument["getPage"]>): PdfBox {
  const cb = page.getCropBox();
  return { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
}

/**
 * A mark's four canonical corners, honouring the markup's own rotation.
 *
 * ⚠ A rotated box is not axis-aligned, so its axis-aligned bound is used —
 * larger than the box. That over-covers, which is rule 2's direction.
 */
function canonicalCorners(m: DocumentMark): { minX: number; minY: number; maxX: number; maxY: number } {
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
function describeDocument(doc: PDFDocument) {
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
interface DescentContext {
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

function formSourceIn(
  ctx: PDFDocument["context"],
  xobjs: unknown,
  name: string,
  fallback: PDFDict | undefined,
  dc: DescentContext,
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
    formOf: (n) => formSourceIn(ctx, nested, n, resources, dc),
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
function sharedFormRefs(doc: PDFDocument): Set<string> {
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
function invokedXObjectRefs(doc: PDFDocument, wanted: ReadonlySet<string>): Set<string> {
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
export interface RemovalOptions {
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
): Promise<ApplyRedactionsResult> {
  return removeMarkedContent(source, marks, { bars: true, annots: true });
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
function emptiedMcids(bytes: Uint8Array): Set<number> {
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
function figureAltSweep(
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

  /* ── the content pass, page by page ───────────────────────────────────── */
  const outcomes: PageOutcome[] = [];
  const applied = new Set<number>();
  const newContent = new Map<number, Uint8Array>();
  /** §179 — form XObject streams the descent rewrote, by page. */
  const newForms = new Map<number, RewrittenForm[]>();
  /** §179 — image objects whose `Do` was dropped, by page. ⚠ Same reason as
   *  `newForms`: a page later REFUSED must take its drops with it, or an image
   *  would be blanked for a page this run reported as not applied. */
  const droppedImageIds = new Map<number, string[]>();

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
      /*
       * §179 — resolve a form XObject so the passes can descend into it rather
       * than refusing the page.
       *
       * ⚠⚠ **THE FORM'S OWN `/Resources`, NOT THE PAGE'S.** Its fonts and its
       * nested XObjects are named in its own dictionary; handing it the page's
       * would read the wrong font for its text and mis-measure every glyph.
       * ⚠ `/Resources` is OPTIONAL on a form — a form with none inherits the
       * page's — so the page's are the fallback rather than the default.
       */
      formOf: (name) => formSourceIn(ctx, xobjs, name, undefined, dc),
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
    if (r.imagesDroppedIds.length) droppedImageIds.set(pageIndex, [...r.imagesDroppedIds]);
    outcomes.push({ page: pageIndex, applied: true, refusals: [], counts: r.counts, inlineImages: r.inlineImages });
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
    const thumb = page.node.get(PDFName.of("Thumb"));
    if (thumb !== undefined) {
      page.node.delete(PDFName.of("Thumb"));
      if (thumb instanceof PDFRef) doomedObjects.add(String(thumb));
      for (const id of transitiveClosure(doc, [thumb])) doomedObjects.add(id);
      const outcome = outcomes.find((o) => o.page === pageIndex);
      if (outcome) outcome.thumbStripped = true;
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
  };
}

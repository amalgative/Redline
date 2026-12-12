/**
 * Removing ANNOTATIONS under a redaction mark — §179 step 5c.
 *
 * ⚠⚠ **A DOCUMENT'S TEXT DOES NOT ALL LIVE IN THE CONTENT STREAM, AND §179's
 * PLAN DID NOT SAY SO UNTIL 2026-08-30.** An annotation carries its words in
 * `/Contents`, usually again as rich text in `/RC`, and PAINTS them from its own
 * appearance stream. `removeCoveredText` is handed one page's content bytes, so
 * **a mark over a FreeText comment purges the paper underneath and leaves the
 * comment sitting on top of it, fully extractable.**
 *
 * ⚠⚠ **AND THE pdf.js PROOF CANNOT SEE IT.** `getTextContent` reads the content
 * stream and does not report annotation text either — so our instrument and the
 * independent one agree the text is gone, about the wrong half of the file.
 * *Two instruments agreeing is not coverage if both are pointed the same way.*
 *
 * ## The policy: a covered annotation is removed WHOLE
 *
 * Not "blank its `/Contents`". An annotation's words live in at least three
 * places and a partial strip leaves the other two — and worse, converts a
 * visible leak into an invisible one. Removing the annotation takes `/Contents`,
 * `/RC` and the appearance stream in ONE action, so there is no half state to
 * reason about.
 *
 * ⚠ That is rule 2's direction — over-cover, never under-cover — and, exactly as
 * for `removeImages.ts`, it is accepted on a MEASUREMENT rather than a hope.
 * Across the 11 annotated fixtures (919 annotations), **no text-bearing
 * annotation covers more than 7.39% of its page**; the median is 0.45% and
 * **none exceeds 10%**. They are comments, callouts and dimension labels, not
 * full-sheet overlays.
 *
 * ## ⚠⚠ REPLIES ARE THE CATEGORY A RECT TEST CANNOT REACH
 *
 * A reply is a SEPARATE annotation with its OWN `/Contents`, linked to its
 * parent by `/IRT`. **Measured across the fixtures: 120 annotations carry
 * `/IRT`, 39 of those carry their own words, and 24 sit at a `/Rect` DISJOINT
 * from their parent's — 20 of those carrying words.** So a mark placed over a
 * comment removes the comment and leaves twenty pieces of that same
 * conversation's text elsewhere on the page, which no intersection test will
 * ever find.
 *
 * **Following `/IRT` is therefore load-bearing, and it is measured rather than
 * assumed.** A reply to a removed annotation is removed, transitively, to the
 * end of the thread. ⚠ The reverse does NOT hold: removing a reply does not
 * remove the comment it answers, which was never marked.
 *
 * ## Popups, and why the rule is asymmetric
 *
 * ⚠ Measured: all 8 popups in the fixtures carry **no `/Contents` of their own**
 * and all 8 sit at a `/Rect` that does not overlap their parent's. A popup is a
 * bubble that opens elsewhere and shows the PARENT's words.
 *
 * - A removed parent removes its popup — it is a view of content that has gone,
 *   and leaving it dangles a reference.
 * - A covered popup removes ONLY the popup. Its parent was not marked, and
 *   removing a comment somewhere else on the sheet because an invisible bubble's
 *   rectangle happened to lie under the mark is over-redaction of the surprising
 *   kind rule 2 does not licence.
 *
 * ## What REFUSES, by name
 *
 * - **An annotation with no usable `/Rect`.** Whether it lies under a mark is
 *   then unanswerable, and a redaction that guesses is the thing this feature
 *   exists not to be.
 *
 * ## What this module is NOT
 *
 * ⚠⚠ It does not descend INTO an appearance stream to redact part of one. A
 * covered annotation goes whole, so nothing is left half-purged — but an
 * annotation that merely OVERLAPS a mark also goes whole, and trimming that
 * over-redaction needs the form-space descent that `removeImages.ts`'s form
 * XObject refusal also needs. **That is the same job; it is not this one, and
 * this module closing the leak does not lift that refusal.**
 *
 * Reference: PDF 32000-1:2008 §12.5 (annotations), §12.5.6.14 (popup),
 * §12.5.6.2 (`/IRT` and reply threads). ⚠ Cited, not quoted — not a file here.
 */
import type { Rect } from "./removeText.ts";

/**
 * One annotation, described in the terms this decision needs.
 *
 * ⚠ The caller reads the PDF and fills this in; the decision itself is pure, so
 * it can be tested without a document. `id` is whatever stable identity the
 * caller uses — the index in the page's `/Annots` array is the obvious one.
 */
export interface AnnotDescriptor {
  id: number;
  /**
   * Which page this annotation is on.
   *
   * ⚠⚠ **Only needed when the list spans a DOCUMENT**, which is the scope a
   * cross-page reply requires: a per-page closure cannot see a reply on page 3
   * to a comment redacted on page 1, and `unresolvedReplyLinks` exists to report
   * exactly that blindness. When every descriptor and every mark omits this, the
   * behaviour is unchanged.
   */
  page?: number;
  /** As written in the file, `/FreeText` and so on. Compared only for `/Widget`. */
  subtype: string;
  /** `null` when the annotation has no readable `/Rect` — that REFUSES. */
  rect: Rect | null;
  /**
   * Does this annotation carry extractable words — `/Contents`, `/RC`, or text
   * shown by its appearance stream?
   *
   * ⚠ This does NOT gate removal: a covered annotation with no text is still ink
   * under a mark and still goes. It is what makes `textRemoved` mean something,
   * and it is why a reply chain is worth following.
   */
  carriesText: boolean;
  /** `/IRT`, resolved to an id in this same list. */
  inReplyTo?: number;
  /** `/IRT` is present but names something not in this list — a cross-page reply. */
  replyTargetUnresolved?: boolean;
  /** `/Popup`, resolved to an id in this same list. */
  popup?: number;
}

/** Why an annotation was removed. Reported so a caller can say what it did. */
export type RemovalCause = "covered" | "reply-to-removed" | "popup-of-removed";

export interface AnnotDecision {
  id: number;
  /**
   * `trim` = keep the annotation and redact INSIDE its appearance stream.
   *
   * ⚠⚠⚠ **ONLY EVER FOR AN ANNOTATION THAT CARRIES NO WORDS, AND THE REASON IS
   * THAT WORDS HAVE NO GEOMETRY.** `/Contents` and `/RC` are single blobs: there
   * is no such thing as "the part of a comment lying under the mark". Trimming
   * an annotation that carries text would redact its DRAWING and leave every
   * word of its text in the file, while the page looked redacted — the exact
   * failure this feature exists to prevent. So an annotation with words that
   * meets a mark still goes WHOLE, however little of it is covered.
   */
  action: "remove" | "keep" | "trim";
  /** Present only on a removal. */
  cause?: RemovalCause;
}

export type AnnotRemovalResult =
  | {
      ok: true;
      decisions: AnnotDecision[];
      /**
       * Ids to drop from `/Annots`, in the order they were given.
       *
       * ⚠⚠⚠ **DROPPING THE ID IS NOT ENOUGH, AND A CALLER THAT DOES ONLY THAT
       * SHIPS A FILE CONTAINING EVERY WORD WHILE REPORTING SUCCESS.** An
       * annotation is an indirect OBJECT: removing its reference from the page's
       * array leaves the object in the file with `/Contents` and `/RC` intact.
       * **And deleting that object is still not enough** — its appearance stream
       * is a SEPARATE indirect object painting the same words, and it outlives
       * its owner.
       *
       * Measured on `BB_textpad.pdf`, three writes of the same decision:
       *
       * | write | the words in the saved bytes |
       * |---|---|
       * | remove from `/Annots` | **still there** |
       * | …and delete the annotation object | **still there** |
       * | …and delete its `/AP` streams too | gone |
       *
       * ⚠⚠ **Every other instrument calls this a success.** pdf.js never
       * reported annotation text in the first place, and re-reading `/Annots`
       * shows the comment gone — because it IS gone from the array. Only a
       * byte-level search of an uncompressed save can see it, and that is what
       * found it. `redactPage.fixture.test.ts` pins the hazard and demonstrates
       * the correct write.
       *
       * ⚠ **The caller must delete an object SUBTREE, not an entry** — and must
       * remove array entries in DESCENDING index order, or each removal shifts
       * the ones after it and the wrong slots are dropped, silently.
       */
      removedIds: number[];
      /**
       * Annotations to TRIM rather than remove — redact inside the appearance
       * stream and keep the annotation.
       *
       * ⚠⚠ **A CALLER THAT IGNORES THIS LEAVES THE MARKED PART OF A DRAWING ON
       * THE PAGE**, having reported a clean redaction. It is not optional in the
       * way `danglingReferences` is optional: those are tidying, this is content.
       */
      trimmedIds: number[];
      /** How many of the removed annotations carried words. */
      textRemoved: number;
      /** Removed by following `/IRT` rather than by intersecting a mark. */
      repliesFollowed: number;
      /** Removed as the popup of a removed annotation. */
      popupsFollowed: number;
      /**
       * ⚠ KEPT annotations still pointing at a REMOVED one. The caller MUST
       * clear those keys, or the file is left with dangling references.
       */
      danglingReferences: number[];
      /**
       * ⚠⚠ Annotations whose `/IRT` names something outside this page's list —
       * a reply on another page. This pass cannot reach them, so a caller that
       * removed anything should treat a non-zero count as unfinished business
       * rather than as success.
       */
      unresolvedReplyLinks: number;
    }
  | { ok: false; reason: string };

/**
 * A mark. `page` scopes it when the annotation list spans a document — without
 * it, a mark at (100,100) on page 1 would seed an annotation at (100,100) on
 * page 3, which is a redaction of something nobody pointed at.
 */
export type MarkRect = Rect & { page?: number };

/** Two boxes touching at an edge count as meeting — over-cover, never under. */
function meets(r: Rect, m: Rect): boolean {
  return !(r.x0 > m.x1 || m.x0 > r.x1 || r.y0 > m.y1 || m.y0 > r.y1);
}

/**
 * Subtypes whose appearance stream IS the user's drawing, and so is the thing a
 * partial mark should clip.
 *
 * ⚠⚠ **A WHITELIST, NOT A LIST OF EXCEPTIONS, AND AN EXISTING TEST IS WHY.** The
 * first draft trimmed anything text-free that was not a `/Widget`, and
 * `removeAnnots.test.ts` caught it on a `/Popup`: a popup is an INVISIBLE BUBBLE
 * that opens elsewhere — it has no drawing to clip, so "trimming" one leaves it
 * on the page where the old behaviour removed it. A `/Widget` is the other way
 * round: its appearance is GENERATED FROM ITS VALUE, so a viewer may rebuild it
 * and undo the trim entirely.
 *
 * ⚠ Anything not listed falls back to removal, which is this module's behaviour
 * as it always was — an unknown subtype is refused a clever answer rather than
 * given one, and the failure direction is over-removal rather than a markup left
 * with content under a mark.
 */
const TRIMMABLE: ReadonlySet<string> = new Set([
  "/Square", "/Circle", "/Line", "/PolyLine", "/Polygon", "/Ink",
]);

/** Does the mark contain the annotation ENTIRELY? */
function contains(m: Rect, r: Rect): boolean {
  return m.x0 <= r.x0 && m.y0 <= r.y0 && m.x1 >= r.x1 && m.y1 >= r.y1;
}

/** ⚠ A mark only reaches an annotation on its OWN page. Untagged means any. */
function sameSheet(a: AnnotDescriptor, m: MarkRect): boolean {
  return m.page === undefined || a.page === undefined || m.page === a.page;
}

/**
 * Decide which annotations a set of marks removes.
 *
 * ⚠ `annots` must be every annotation on the page, not only the ones the caller
 * thinks are interesting: the reply closure and the popup link are both
 * resolved within this list, and an incomplete list silently under-removes.
 */
export function removeCoveredAnnots(
  annots: readonly AnnotDescriptor[],
  rects: readonly MarkRect[],
): AnnotRemovalResult {
  const byId = new Map<number, AnnotDescriptor>();
  for (const a of annots) {
    if (byId.has(a.id)) {
      return { ok: false, reason: `two annotations share the id ${a.id} — the caller's identities are not stable` };
    }
    byId.set(a.id, a);
  }

  /* ⚠ Refuse BEFORE deciding anything. A page that cannot be answered for must
     not come back as a partial answer that looks complete. */
  for (const a of annots) {
    if (a.rect === null) {
      return {
        ok: false,
        reason: `annotation ${a.id} (${a.subtype}) has no usable /Rect, so whether it lies under a mark cannot be answered — this page cannot be redacted by this build`,
      };
    }
  }

  const cause = new Map<number, RemovalCause>();
  const queue: number[] = [];
  /**
   * Mark one annotation for removal. Returns whether this call is what marked
   * it — false if it was already going.
   *
   * ⚠⚠ **THE `cause.has` TEST LIVES HERE AND NOWHERE ELSE, ON PURPOSE.** The
   * first version also re-checked at each call site, which made this line
   * redundant: deleting it left the closure terminating anyway, on the callers'
   * checks, so a mutation that removed the cycle guard passed every test and
   * looked exactly like a guard that works. Returning a boolean makes the one
   * remaining copy load-bearing for BOTH termination and the counters, so a
   * mutation to it now goes red.
   */
  const mark = (id: number, why: RemovalCause): boolean => {
    if (cause.has(id)) return false;
    cause.set(id, why);
    queue.push(id);
    return true;
  };

  /*
   * Seed: everything a mark actually touches — EXCEPT a `/Link`.
   *
   * ⚠⚠ **A COVERED LINK IS KEPT, AND THAT IS A DELIBERATE LEAK, RULED BY THE OWNER ON
   * 2026-08-31 AFTER MEASURING REVU.** Revu eXtreme 20.2.30 was driven on the
   * rig: a redaction applied over a link removed the page text under it and left
   * the `/Link` intact, **URI, host, path and query string all present**. Its
   * Apply dialog offers no per-region option for links at all — only a
   * document-wide "All Hyperlinks", off by default.
   *
   * ⚠ The cost is accepted with its name on it: **a URI under a mark stays
   * extractable**, and a query string can carry a client or a token. The reason
   * to accept it is that a link is navigation rather than content, and link
   * rectangles are routinely large invisible boxes over a title block — removing
   * them on overlap destroys navigation across the sheet.
   *
   * ⚠⚠ **`/Link` is excluded from the SEED, not from the closure.** A link is
   * never a reply and never a popup, so nothing reaches one that way today — but
   * excluding it later would silently keep a link that a future relation says
   * should go. See `REVU_INTEROP.md`, the 2026-08-31 run.
   */
  /**
   * ⚠⚠ **TRIMMED, NOT REMOVED, WHEN A MARK ONLY CLIPS THE CORNER OF A DRAWING.**
   * Until 2026-09-01 any intersection removed the whole annotation, so a mark
   * over one end of a 3-metre dimension line took the entire line — over-
   * redaction of the surprising kind rule 2 does not licence. An annotation that
   * is only PARTLY covered and carries no words is now redacted inside its own
   * appearance stream instead, which `formSpace.ts` made possible.
   *
   * ⚠ Three conditions, and each one is doing work:
   *   · **not fully contained** — if the mark swallows it, removing is simpler
   *     and identical in effect;
   *   · **no text** — see `AnnotDecision.action`; words have no geometry;
   *   · **a DRAWING subtype** — see {@link TRIMMABLE}.
   */
  const trimmed = new Set<number>();
  for (const a of annots) {
    if (a.subtype === "/Link") continue;
    const hit = rects.filter((m) => sameSheet(a, m) && meets(a.rect as Rect, m));
    if (!hit.length) continue;
    const swallowed = hit.some((m) => contains(m, a.rect as Rect));
    if (!swallowed && !a.carriesText && TRIMMABLE.has(a.subtype)) {
      trimmed.add(a.id);
      continue;
    }
    mark(a.id, "covered");
  }

  /*
   * The closure. ⚠ A worklist with a visited set, deliberately: `/IRT` is a
   * reference written by a foreign producer and nothing in the format forbids a
   * cycle. `mark` refuses to re-enqueue, so a loop terminates rather than
   * hanging — rule 73, a parser whose input is a file the user picked must
   * terminate on rubbish.
   */
  let repliesFollowed = 0;
  let popupsFollowed = 0;
  const repliesOf = new Map<number, number[]>();
  for (const a of annots) {
    if (a.inReplyTo === undefined) continue;
    const list = repliesOf.get(a.inReplyTo);
    if (list) list.push(a.id);
    else repliesOf.set(a.inReplyTo, [a.id]);
  }

  /*
   * ⚠⚠ **A HARD BOUND, so that losing the visited set REFUSES instead of
   * HANGING.** Every id is marked at most once, so the queue can never yield
   * more than `annots.length` pops — a cap one above that is unreachable by any
   * well-formed input. It is here because of what the mutation actually did:
   * with the guard removed the suite did not fail, it **ran forever**, and rule
   * 73 is explicit that `node:test` has no per-assertion timeout, so a hang
   * reads like a broken machine rather than a failing test. A refusal is a
   * result somebody can act on.
   */
  const bound = annots.length + 1;
  let steps = 0;

  while (queue.length > 0) {
    if (++steps > bound) {
      return { ok: false, reason: `the /IRT reply closure did not settle within ${bound} steps — this page's annotation links cannot be resolved by this build` };
    }
    const id = queue.shift() as number;
    const a = byId.get(id) as AnnotDescriptor;

    for (const r of repliesOf.get(id) ?? []) {
      if (mark(r, "reply-to-removed")) repliesFollowed++;
    }

    if (a.popup !== undefined && byId.has(a.popup)) {
      if (mark(a.popup, "popup-of-removed")) popupsFollowed++;
    }
  }

  /*
   * ⚠⚠ **A COVERED `/Widget` IS NOW REMOVED, NOT REFUSED — the owner's ruling,
   * 2026-08-31, after the rig showed Revu has an answer where we had none.**
   * Revu eXtreme deletes form fields intersecting a redaction region **by
   * default** (the checkbox is on when the dialog opens). We were refusing the
   * page, which is a worse answer than the reference implementation's.
   *
   * ⚠⚠ **THE OBLIGATION THIS MOVES ONTO THE CALLER IS REAL: a field's VALUE can
   * live on a parent field in the AcroForm tree, not on the widget.** Deleting
   * the widget alone would leave `/V` in the file — the same object-versus-
   * reference mistake as `/Annots` and `/Contents`. `applyRedactions` walks the
   * `/Parent` chain and the AcroForm `/Fields` array for exactly this.
   *
   * ⛔⛔ **AND IT IS UNTESTED AGAINST A REAL FORM.** All 12 widgets in the
   * fixtures are SIGNATURE dictionaries, not text fields, so nothing here has
   * ever met a field carrying a value somebody would want removed.
   * `docs/FORM_FIXTURE_WANTED.md` is still the ask, and it is now blocking
   * evidence rather than blocking work.
   */

  const decisions: AnnotDecision[] = annots.map((a) => {
    const why = cause.get(a.id);
    if (why) return { id: a.id, action: "remove" as const, cause: why };
    return trimmed.has(a.id)
      ? { id: a.id, action: "trim" as const }
      : { id: a.id, action: "keep" as const };
  });

  const removedIds = annots.filter((a) => cause.has(a.id)).map((a) => a.id);
  /* ⚠ A trim loses to a removal: the closure can reach an annotation that was
     first only clipped — a reply to something removed goes whole, and keeping a
     trimmed copy of it would leave half a deleted conversation on the page. */
  const trimmedIds = annots.filter((a) => trimmed.has(a.id) && !cause.has(a.id)).map((a) => a.id);
  const textRemoved = annots.filter((a) => cause.has(a.id) && a.carriesText).length;

  /* Kept annotations still naming a removed one. */
  const dangling: number[] = [];
  for (const a of annots) {
    if (cause.has(a.id)) continue;
    const pointsAtRemoved =
      (a.inReplyTo !== undefined && cause.has(a.inReplyTo)) ||
      (a.popup !== undefined && cause.has(a.popup));
    if (pointsAtRemoved) dangling.push(a.id);
  }

  const unresolvedReplyLinks = annots.filter((a) => a.replyTargetUnresolved === true).length;

  return {
    ok: true,
    decisions,
    removedIds,
    trimmedIds,
    textRemoved,
    repliesFollowed,
    popupsFollowed,
    danglingReferences: dangling,
    unresolvedReplyLinks,
  };
}

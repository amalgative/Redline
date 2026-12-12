import { PDFArray, PDFDict, PDFDocument, PDFRawStream, PDFRef } from "pdf-lib";

/**
 * Indirect-object bookkeeping shared by the two features that DETACH objects —
 * §179 Apply Redactions and §289 Reduce File Size.
 *
 * ## ⚠⚠⚠ The premise that made this module necessary
 *
 * `optimize.ts` used to say, in its own header, that *"pdf-lib serializes the
 * object GRAPH, so anything no longer referenced simply isn't written"*.
 * **Measured 2026-09-02, that is false.** `save()` writes every indirect object
 * in the context, referenced or not. Deleting `/Names /EmbeddedFiles`,
 * `/Metadata`, `/Thumb`, `/PieceInfo` and `/StructTreeRoot` from one document
 * removed six keys and **left all six payloads extractable**, saving 68 bytes of
 * 1302 while the report claimed seven removals.
 *
 * ⚠ **The half of that sentence that IS true, and is why the mistake was
 * plausible:** a file that has been saved repeatedly carries superseded objects
 * reachable only through an older cross-reference table, and those DO go —
 * pdf-lib never parses them, so they were never in the context. Measured on a
 * hand-built incremental update: the superseded revision is unreachable
 * immediately after `load()`. **Objects pdf-lib parsed and you then unlinked are
 * a different case entirely**, and that is the one the sentence got wrong.
 *
 * ## ⚠⚠ This is NOT a garbage collector, and the restriction is the design
 *
 * Only objects the CALLER says its run finished with are candidates. A document
 * that arrives carrying unreferenced objects keeps them: a reference this walk
 * cannot see would make general collection destructive, and for redaction
 * specifically, removing bytes no mark asked about is rule 3's violation.
 */

/**
 * Every indirect object the FINISHED document can still be reached at, walking
 * from the catalogue and the trailer's own roots.
 *
 * ⚠⚠⚠ **THIS EXISTS BECAUSE TWO DELETE SITES ASKED NOBODY BEFORE DESTROYING AN
 * OBJECT.** A page's old `/Contents` and a removed annotation's `/AP` were each
 * deleted because ONE referrer was going away. Measured 2026-09-02 on generated
 * files this corpus has no instance of:
 *
 * | shared object | what a mark on one of them did |
 * |---|---|
 * | one `/Contents` stream on two pages | **page 1 lost its content entirely** — blank, `pagesRefused: 0` |
 * | one `/AP` stream on two annotations | the SURVIVING markup's `/AP /N` **dangled** — it draws nothing |
 *
 * ⚠⚠ **NEITHER CASE EXISTS IN ANY FIXTURE HERE** — the census is 0 and 0 across
 * all fifteen PDFs — so both paths were safe only because the state was
 * unreachable. Rule 30: *a fixture that makes a state unreachable looks exactly
 * like a feature that works.*
 *
 * ## ⚠⚠⚠ REACHABILITY, NOT A REFERENCE COUNT, AND A COUNT LEAKED
 *
 * This was a count until 2026-09-02, and **a count cannot see a cycle**. A
 * comment annotation and its `/Popup` name each other — `/Popup` one way,
 * `/Parent` the other — so with both removed from `/Annots` each kept the
 * other's count at 1 and **neither object was ever deleted**. Measured through
 * `applyRedactions`: a covered `/Square` carrying `"CONFIDENTIAL-COMMENT-TEXT"`
 * is gone when it has no popup and **still extractable when it has one** —
 * §179's own hazard 1, live, on the ordinary shape a real commenting tool
 * writes. ⚠ All 8 popups in this repo's fixtures are that shape.
 *
 * ⚠⚠ **AND "EXCLUDE REFERENCES FROM DOOMED OBJECTS" IS THE WRONG FIX**, which
 * is worth saying because it is the first one that comes to mind. A doomed
 * object may be KEPT — a page reached through a `/StructTreeRoot` element's
 * `/Pg` is in the closure and is obviously staying — and it still references its
 * own `/Contents`. Discounting it would delete a live page's content stream.
 * **Reachability answers both cases at once**: an object survives if anything
 * still reachable names it, whoever that is.
 *
 * ⚠⚠ **THE TRAILER ROOTS CANNOT MATTER TODAY, AND THAT IS RECORDED RATHER THAN
 * TRUSTED.** No candidate set either caller builds intersects `/Info`,
 * `/Encrypt` or `/ID`. **The mutant that deletes that line SURVIVES. It is kept
 * because the failure it prevents is the fatal direction** — an object named
 * only by the trailer reading as garbage — and because the candidate set is the
 * kind of thing that widens. Said here so the next reader does not spend a
 * session trying to kill a mutant that cannot die.
 *
 * ⚠ An object the file ARRIVED with unreferenced is unreachable by definition,
 * which is exactly why the caller's doomed set — not this walk — decides what
 * may be deleted. See `sweepOrphans`.
 *
 * ⚠ Depth-bounded. A malformed structure that never settles must stop rather
 * than spin; stopping early leaves an object out of the reachable set, so the
 * bound is checked by the tests rather than assumed harmless.
 */
export function reachableFromRoots(doc: PDFDocument): Set<string> {
  const ctx = doc.context;
  const seen = new Set<string>();
  const queue: PDFRef[] = [];
  const push = (o: unknown, depth: number): void => {
    if (depth > 64) return;
    if (o instanceof PDFRef) {
      if (seen.has(String(o))) return;
      seen.add(String(o));
      queue.push(o);
      return;
    }
    if (o instanceof PDFArray) { for (const v of o.asArray()) push(v, depth + 1); return; }
    if (o instanceof PDFRawStream) { push(o.dict, depth + 1); return; }
    if (o instanceof PDFDict) for (const [, v] of o.entries()) push(v, depth + 1);
  };

  push(doc.catalog, 0);
  const trailer = ctx.trailerInfo as Record<string, unknown> | undefined;
  if (trailer) for (const k of ["Root", "Info", "Encrypt", "ID"]) push(trailer[k], 0);
  while (queue.length) push(ctx.lookup(queue.shift()!), 0);
  return seen;
}

/**
 * Every object reachable FROM `seed`, `seed` included, as `PDFRef` strings.
 *
 * ⚠⚠ **`seed` TAKES VALUES, NOT ONLY REFERENCES, AND THAT IS NOT A CONVENIENCE.**
 * A key being deleted may hold its value DIRECTLY — `/Names` commonly holds
 * `/EmbeddedFiles` as an inline dictionary — and that value has no indirect
 * object of its own to sweep while the filespecs and file streams UNDER it very
 * much do. Seeding only refs left exactly those behind: measured 2026-09-02, the
 * first version of this sweep took four of six payloads out and left the two
 * whose containers were direct. Undefined entries are ignored, so a caller can
 * hand over a `get` that found nothing.
 *
 * ⚠⚠ **Reaching a live object here is not a bug and must not be "fixed".** A
 * `/StructTreeRoot` names pages through `/Pg`; a `/PieceInfo` may point at
 * something a second page also uses. Such an object lands in the closure and is
 * then saved by still being REACHABLE, which is the check that decides. Trimming
 * the closure to "things only the seed can reach" would duplicate that decision
 * in a second place, and the two would drift.
 *
 */
export function transitiveClosure(doc: PDFDocument, seed: Iterable<unknown>): Set<string> {
  const ctx = doc.context;
  const out = new Set<string>();
  const queue: PDFRef[] = [];

  const push = (o: unknown, depth: number): void => {
    if (depth > 64) return;
    if (o instanceof PDFRef) {
      if (out.has(String(o))) return;
      out.add(String(o));
      queue.push(o);
      return;
    }
    if (o instanceof PDFArray) { for (const v of o.asArray()) push(v, depth + 1); return; }
    if (o instanceof PDFRawStream) { push(o.dict, depth + 1); return; }
    if (o instanceof PDFDict) for (const [, v] of o.entries()) push(v, depth + 1);
  };

  for (const v of seed) push(v, 0);
  while (queue.length) {
    const ref = queue.shift()!;
    push(ctx.lookup(ref), 0);
  }
  return out;
}

/**
 * Delete the doomed objects the finished document can no longer reach.
 *
 * ⚠⚠⚠ **ONE PASS, AND IT USED TO NEED A FIXPOINT — THAT CHANGE IS THE FIX, NOT A
 * TIDY-UP.** While the decision was a reference COUNT, deleting an annotation
 * was what made ITS `/AP` unreferenced, so the loop had to re-measure. It also
 * meant **a cycle could never be collected**: an annotation and its `/Popup`
 * name each other, and both kept the other's count at 1 for ever. Reachability
 * answers the whole graph at once — a cycle with no way in from the catalogue is
 * unreachable however many times its members name each other. See
 * `reachableFromRoots` for the measurement.
 *
 * ⚠⚠ **ONLY OBJECTS THE CALLER SAYS ITS RUN FINISHED WITH ARE CANDIDATES, AND
 * THAT RESTRICTION IS THE WHOLE DESIGN.** Every object a file arrived with
 * unreferenced is unreachable too, so without `doomed` this would be a garbage
 * collector — and for §179 specifically, removing bytes no mark asked about is
 * rule 3's violation.
 *
 * @returns how many objects were actually deleted.
 */
export function sweepOrphans(doc: PDFDocument, doomed: Set<string>): number {
  const ctx = doc.context;
  const live = reachableFromRoots(doc);
  let deleted = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    const id = String(ref);
    if (!doomed.has(id) || live.has(id)) continue;
    ctx.delete(ref);
    deleted++;
  }
  return deleted;
}

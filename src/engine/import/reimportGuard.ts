import type { Markup } from "../scene/markup";

/**
 * Recognise our OWN markups in a file another editor has rewritten.
 *
 * ## The defect this closes
 *
 * On open, `App.tsx`'s `importPdfAnnotations` reads a PDF's annotations as
 * editable markups and drops the ones already in the scene by id — and that id
 * comes from `/NM`. Our exporter writes `/NM` on every annotation
 * (`export/annotIdentity.test.ts` guards it), so our own round trip is clean.
 *
 * ⚠⚠ **But a third-party editor can destroy `/NM`, and then we duplicate every
 * markup it touched.** Measured on `amalgative-all-tools-annotations.pdf` after
 * **macOS Preview** re-saved it: Preview rewrites the annotation types it can
 * edit and drops `/NM` (and `/CA`), leaving `/NM` on 7 of 20 — and re-opening
 * inserted **10 duplicate markups**, stacked on top of the originals and
 * stealing the click. Several also came back degraded (callout → plain `text`,
 * highlight → `rectangle`, length/lengthdim → bare `line`).
 *
 * ## Why this does NOT match on geometry
 *
 * The obvious fix — "same page, same type, bounds within ε" — was measured and
 * **rejected on the evidence.** On that file:
 *
 * | quantity | value |
 * |---|---|
 * | worst bounds drift between an orphan and the markup it duplicates | **194.15 pt** |
 * | closest distinct pair of payload markups (the headroom) | **193.15 pt** |
 *
 * **The drift exceeds the headroom**, so no tolerance both catches the worst
 * true match and avoids latching onto a different shape. Preview does not merely
 * nudge a rect: it rewrote one `/Line`'s rect to extend 39 pt *past the page
 * edge*. A plausible-looking ε would have shipped as a silent mismatcher.
 * ⚠ Do not reintroduce a geometric tolerance without re-measuring both numbers.
 *
 * Type equality is out for the same reason — it fails on exactly the annotations
 * that need it most (4 of the 10 orphans came back as a different type).
 *
 * ## The rule, and why each condition is load-bearing
 *
 * An imported markup is treated as one of ours-rewritten (and dropped) when ALL
 * of these hold:
 *
 * 1. **The document carried our own markups payload.** Without this, a PDF
 *    authored entirely in Preview — every annotation legitimately `/NM`-less —
 *    would have its annotations swallowed instead of imported. ⚠ This condition
 *    is written explicitly but is *implied by* condition 3: no payload means no
 *    subject index, so nothing can be claimed regardless. See the note at the
 *    line — a mutant deleting it kills nothing, and saying so is better than a
 *    test that cannot fail.
 * 2. **The source annotation had NO `/NM` at all** — absent, not merely
 *    unrecognised. An annotation carrying an unknown `/NM` is a third party's
 *    (Revu and Acrobat both write one) and must still import; that is the R5
 *    review round trip. Absence is the signal, because ours always have one.
 * 3. **Some payload markup on the SAME page has a non-empty `subject` equal to
 *    this markup's.** A positive corroborating signal rather than pure
 *    elimination, and the one key Preview preserved on all 10 orphans.
 * 4. **One-to-one.** Each payload markup can be claimed once, so N orphans can
 *    never be swallowed by a single markup — the count is a budget.
 *
 * ## The residual gap, stated rather than hidden
 *
 * A brand-new annotation *added in Preview* to a file we wrote has no `/NM`
 * either. If its `/Subj` happens to match one of our markups' subjects on that
 * page and a budget is free, it is dropped instead of imported. It still
 * **renders** — dropped annotations are left visible in the raster, exactly like
 * an un-modelable one — so the cost is "not editable yet", against "every markup
 * in the file duplicates". ⚠ An orphan with an EMPTY `/Subj` is never claimed,
 * so it still duplicates; that case is untested against a real file because no
 * fixture produces one.
 */

export interface ReimportDecision {
  /** Ids of imported markups to DROP: ours, rewritten by another editor. */
  readonly skip: ReadonlySet<string>;
  /** Which payload markup each dropped id was recognised as (for the report). */
  readonly claimed: readonly { importedId: string; payloadId: string; subject: string }[];
}

/**
 * @param imported        markups produced from the file's annotations
 * @param payloadMarkups  markups that came from our embedded payload
 * @param namesInFile     every `/NM` present in the file's annotation dicts —
 *                        an imported id absent from this set means its source
 *                        annotation carried no `/NM`
 */
export function claimRewrittenAnnots(
  imported: readonly Markup[],
  payloadMarkups: readonly Markup[],
  namesInFile: ReadonlySet<string>,
): ReimportDecision {
  const skip = new Set<string>();
  const claimed: { importedId: string; payloadId: string; subject: string }[] = [];
  // Condition 1: only in a document we authored.
  // ⚠ **UNTESTED BY CONSTRUCTION, and labelled rather than papered over.** A
  // mutant deleting this line kills nothing: with no payload the subject index
  // below is empty, so no orphan can find a match and nothing is claimed anyway.
  // Condition 3 is what actually enforces the scoping rule. This is a fast path
  // and an explicit statement of intent — not the guard. The BEHAVIOUR it names
  // is still pinned ("nothing is claimed in a document that carried no payload
  // of ours"), just by the line below rather than by this one.
  if (!payloadMarkups.length) return { skip, claimed };

  // Condition 3's index, consumed as a budget (condition 4). Keyed by page and
  // subject; a markup with no subject can never be claimed against.
  // ⚠ The separator is a NUL (`\u0000`) — a subject cannot contain it, so the composite
  // key cannot be forged by a subject that happens to look like "0 rectangle".
  // Written as the ESCAPE, never the raw byte: a literal NUL makes the file
  // binary to grep, and `sourceHygiene.test.ts` fails the build over it (it
  // caught this very line).
  const budget = new Map<string, string[]>();
  for (const p of payloadMarkups) {
    if (!p.subject) continue;
    const key = `${p.page}\u0000${p.subject}`;
    const list = budget.get(key);
    if (list) list.push(p.id);
    else budget.set(key, [p.id]);
  }

  for (const m of imported) {
    // Condition 2: the source annotation carried no /NM.
    if (namesInFile.has(m.id)) continue;
    if (!m.subject) continue;
    const key = `${m.page}\u0000${m.subject}`;
    const list = budget.get(key);
    if (!list?.length) continue;
    const payloadId = list.shift()!;
    skip.add(m.id);
    claimed.push({ importedId: m.id, payloadId, subject: m.subject });
  }
  return { skip, claimed };
}

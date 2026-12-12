import type { AnnotDegrade } from "./pdfAnnots";

/**
 * Turning `ExportOptions.onAnnotationDegrade` reports into one sentence.
 *
 * ⚠⚠ **THE TWO REASONS ARE NOT THE SAME SEVERITY, AND THE SENTENCE MUST NOT
 * FLATTEN THEM.** `unmeasurable` means the annotation was **never written** —
 * the markup is not in the exported file at all. `no-appearance` means it IS
 * there, with geometry, identity and subject, but without an `/AP`; a reader
 * synthesizes one for standard subtypes, so the usual outcome is a fidelity
 * loss rather than a missing markup. Collapsing them into "3 markups had
 * problems" tells a user nothing they can act on, and the whole reason the sink
 * carries a REASON is that these need different answers.
 *
 * ⚠ **One builder, because two callers report this.** `saveDocument` /
 * `saveDocumentAs` put it in the menu-bar notice; the `export.pdf` conductor
 * action returns it to a model. The same discipline as `signedRefusal` in
 * `formValues.ts`: two hand-written wordings for one condition drift, and then
 * the app and the assistant describe the same file differently.
 *
 * ⚠ **The success word is NOT here.** The caller owns its own frame — "Saved"
 * is right for a save and wrong for an action that returns a result object —
 * and this owns only the facts. Prefixing here would force one of the two to
 * lie about what it just did.
 */

export interface DegradeCounts {
  /** Never written to the file. Total loss. */
  unmeasurable: number;
  /** Written, but with no appearance stream. Fidelity loss. */
  noAppearance: number;
}

export function countDegrades(records: readonly { reason: AnnotDegrade }[]): DegradeCounts {
  let unmeasurable = 0;
  let noAppearance = 0;
  for (const r of records) {
    if (r.reason === "unmeasurable") unmeasurable++;
    else noAppearance++;
  }
  return { unmeasurable, noAppearance };
}

const plural = (n: number) => (n === 1 ? "markup" : "markups");

/**
 * The degrade clause, or **null when there is nothing to say**.
 *
 * ⚠ Null rather than "0 markups degraded". A channel that speaks on every
 * successful save is a channel users stop reading, and the measured baseline is
 * that real files produce nothing here — `BB_test.pdf`'s 72 Revu markups and a
 * 21-type fixture both export with zero degrades. **The sink is only worth
 * wiring because it stays silent.**
 */
export function summarizeDegrades(records: readonly { reason: AnnotDegrade }[]): string | null {
  const { unmeasurable, noAppearance } = countDegrades(records);
  if (!unmeasurable && !noAppearance) return null;

  // ⚠ The total loss leads, always. It is the one a user has to act on, and
  // burying it behind the milder count is how a missing markup goes unnoticed.
  const lost = unmeasurable
    ? `${unmeasurable} ${plural(unmeasurable)} could not be measured and ${
        unmeasurable === 1 ? "is" : "are"
      } not in the file`
    : null;
  const thin = noAppearance
    ? `${unmeasurable ? "a further " : ""}${noAppearance} ${plural(noAppearance)} ${
        noAppearance === 1 ? "was" : "were"
      } written without an appearance, so some readers will draw nothing for ${
        noAppearance === 1 ? "it" : "them"
      }`
    : null;

  return [lost, thin].filter(Boolean).join("; ") + ".";
}

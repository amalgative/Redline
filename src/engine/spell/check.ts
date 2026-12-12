import { isWord, loadDictionary } from "./dictionary";
import { tokenize, type Token } from "./tokenize";

/**
 * §358 — *"Performs spell checks for markups and form fields in the active
 * PDF."*
 *
 * ⚠⚠ **Markups and form fields ONLY, and that is the whole scope.** §360
 * (*"Markup Spelling Mistakes: Performs spell checks for PDF content"*) is
 * deliberately NOT built: the page's text is content-layer ink resolved through
 * pdf.js, its quality depends on extraction, and the owner's decision on
 * 2026-08-26 was to leave it unbuilt and say so rather than ship a sweep whose
 * results nobody can trust. `docs/TODO.md` F3 carries the reasoning.
 */
export interface Misspelling extends Token {
  /** Which thing carried it — a markup id, or a form field's fully-qualified name. */
  ownerId: string;
  /** How to describe the owner in the results list. */
  ownerLabel: string;
}

export interface SpellTarget {
  id: string;
  label: string;
  text: string;
}

/**
 * Check every target, in order.
 *
 * ⚠ Returns positions, not just words: the caller has to be able to take the
 * user TO the mistake. A list of bare strings would make "Check Spelling" a
 * report rather than a tool, and §356 puts it in a menu beside commands that
 * act.
 */
export async function checkSpelling(targets: readonly SpellTarget[]): Promise<Misspelling[]> {
  const dict = await loadDictionary();
  const out: Misspelling[] = [];
  for (const t of targets) {
    for (const tok of tokenize(t.text)) {
      if (isWord(tok.text, dict)) continue;
      out.push({ ...tok, ownerId: t.id, ownerLabel: t.label });
    }
  }
  return out;
}

/**
 * Re-place the remaining mistakes after one has been corrected.
 *
 * ⚠⚠ **An edit moves every later offset in the SAME text.** Replacing
 * `thicknes` (8 chars) with `thickness` (9) shifts everything after it by one,
 * so a second mistake in the same note would then be corrected one character
 * off — **silently producing a new misspelling while fixing one**, which is the
 * worst thing a spell checker can do.
 *
 * ⚠ Only hits in the SAME owner move, and only those starting AFTER the edit.
 * A different markup's text is untouched by this edit, and shifting it would
 * corrupt a note nobody had opened.
 *
 * ⚠ Lives here, not in the dialog, because it is a decision rather than a
 * rendering: rule 63 — *put it in a pure module or it cannot be tested at all.*
 * The React state update is one `map` over the result.
 */
export function shiftAfterEdit(
  hits: readonly Misspelling[],
  edited: { ownerId: string; start: number; end: number },
  replacement: string,
): Misspelling[] {
  const delta = replacement.length - (edited.end - edited.start);
  if (delta === 0) return [...hits];
  return hits.map((h) =>
    h.ownerId === edited.ownerId && h.start > edited.start
      ? { ...h, start: h.start + delta, end: h.end + delta }
      : h,
  );
}

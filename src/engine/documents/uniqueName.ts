/**
 * A display name that is not already taken by another open document.
 *
 * ⚠⚠ **Every `File ▸ New PDF…` document was called `Untitled.pdf`, full stop.**
 * `createNewPdf` passed that literal, nothing dedupes a display name, and the
 * result is two tabs the user cannot tell apart — measured 2026-08-28 by driving
 * the release AppImage with two New PDFs open.
 *
 * ⚠⚠ **What made it worth fixing is the QUIT GUARD.** Its whole job is to let
 * somebody decide whether to discard unsaved work, and it decides by naming the
 * documents. Driven with two stranded documents it said, verbatim:
 *
 *     "Untitled.pdf", "Untitled.pdf" have markups that have not been saved
 *     and no file to save them to. Quitting will discard them.
 *
 * The plural branch had never executed before that run. It is not wrong about
 * the count and its grammar is right — it simply identifies nothing, and the
 * tab bar behind it says `Untitled.pdf` twice as well, so there is nothing to
 * cross-reference either. `probe-closeguard.mjs` asserts of the singular path
 * that the question "names the document, so the answer is not a guess"; with
 * two documents it was exactly a guess. See `docs/CLOSE_GUARD_DATA_LOSS.md`.
 *
 * ⚠ **The suffix goes on the STEM, not the end of the string** — `Untitled-2.pdf`,
 * never `Untitled.pdf-2`. The name seeds `Save As`, `-print.pdf` and the export
 * stems in `App.tsx`, all of which strip a trailing `.pdf`; a suffix after the
 * extension survives that stripping and lands in the saved filename.
 *
 * ⚠ **The FIRST name is never rewritten.** Same reasoning as Draft's own
 * `uniqueName` (`commands/draw3d/flatshotCommand.ts`): the second arrival gets a
 * new name rather than silently redefining the first, because renaming a
 * document somebody is already looking at moves the label out from under them.
 *
 * ⚠ Only for names the APP MANUFACTURES — `File ▸ New PDF…` and
 * `File ▸ New from Template…`. A document opened from disk keeps its real
 * filename: its identity is its path, and showing a tab that disagrees with the
 * file on disk would be a worse lie than a duplicate label.
 */
export function uniqueDocumentName(name: string, taken: readonly string[]): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  const dot = name.lastIndexOf(".");
  // ⚠ A leading dot is the whole name (`.profile`), not an extension.
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * Replacement candidates for a misspelling — the "Change to" list in §358's
 * walker.
 *
 * ## ⚠ Generated from the WORD, never scanned from the dictionary
 *
 * The obvious implementation compares the misspelling against all 107k entries
 * and keeps the closest. That is 107k edit-distance computations per mistake,
 * on the UI thread, for every word in a document.
 *
 * Instead the candidates are generated: every string one edit away from the
 * misspelling (delete, transpose, replace, insert) is built and *tested for
 * membership*, which is a hash lookup. A 10-character word yields ~570
 * candidates — trivial, and independent of dictionary size.
 *
 * ⚠ The cost is that only single-edit corrections are offered. `thicknes` →
 * `thickness` is found; `thckns` is not. That is the right trade: a suggestion
 * list is a convenience, and a wrong-but-confident suggestion is worse than
 * none — the user can always type the word.
 */

const ALPHABET = "abcdefghijklmnopqrstuvwxyz";

/** Every string one edit from `word`. */
function edits1(word: string): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i <= word.length; i++) {
    const head = word.slice(0, i);
    const tail = word.slice(i);
    if (tail) {
      out.add(head + tail.slice(1)); // delete
      if (tail.length > 1) out.add(head + tail[1] + tail[0] + tail.slice(2)); // transpose
      for (const c of ALPHABET) out.add(head + c + tail.slice(1)); // replace
    }
    for (const c of ALPHABET) out.add(head + c + tail); // insert
  }
  out.delete(word);
  return out;
}

/**
 * Up to `limit` suggestions, best first.
 *
 * ⚠⚠ **Case is restored from the original.** The dictionary is lowercase, so a
 * raw candidate for `Thicknes` comes back `thickness` — offering that as the
 * replacement would silently lowercase the first word of a sentence every time
 * someone accepted a correction. A checker that introduces a different error
 * while fixing one is worse than a checker that says nothing.
 */
export function suggest(word: string, dict: Set<string>, limit = 5): string[] {
  const lower = word.toLowerCase();
  const hits: string[] = [];
  for (const cand of edits1(lower)) {
    if (dict.has(cand)) hits.push(cand);
  }
  // Shorter edits first is meaningless at distance 1; sort alphabetically so the
  // list is STABLE — a suggestion list that reorders between openings makes the
  // first item unsafe to click without reading.
  hits.sort();
  return hits.slice(0, limit).map((c) => matchCase(word, c));
}

/** Re-apply the original's capitalisation shape to a lowercase candidate. */
function matchCase(original: string, candidate: string): string {
  if (original === original.toUpperCase() && original !== original.toLowerCase()) {
    return candidate.toUpperCase(); // ALL CAPS — common on drawings
  }
  if (original[0] === original[0]?.toUpperCase()) {
    return candidate[0].toUpperCase() + candidate.slice(1);
  }
  return candidate;
}

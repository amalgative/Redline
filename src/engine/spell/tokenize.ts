/**
 * Split markup text into the tokens a spell checker may judge — Feature_list.md
 * §358.
 *
 * ## ⚠⚠ On a drawing, most "words" are not words
 *
 * This is where a spell checker for AEC lives or dies. A sheet is full of
 * strings that are correct, meaningful, and in no dictionary:
 *
 *   `A-101`  `DETAIL.A`  `W12x26`  `2'-6"`  `1/2"`  `REV.03`  `3000psi`
 *
 * Flagging those makes the checker noise, and a noisy checker is switched off in
 * the first hour — a feature that ships and is never used is indistinguishable
 * from one that was never built. So the rule is deliberately conservative:
 *
 * > **A token is only judged if it is letters, with at most internal
 * > apostrophes.** Anything carrying a digit, a slash, a dot, a quote or any
 * > other mark is a designation, not a word, and is skipped.
 *
 * ⚠ That accepts some false NEGATIVES — a typo fused to a number (`2x4s` for
 * `2x4`) is never seen. That is the right side to err on: a missed typo costs
 * nothing beyond the status quo, while a false positive costs the feature.
 *
 * ⚠ **Hyphenated compounds are split and each part judged separately**
 * (`weather-tight` → `weather`, `tight`). Enumerating every hyphenation in a
 * dictionary is impossible, and treating the whole thing as one token flags
 * every compound a drafter invents.
 */

export interface Token {
  /** The word as written, case intact — the caller shows this to the user. */
  text: string;
  /** Offset of `text` in the source string. */
  start: number;
  end: number;
}

/**
 * ⚠ The apostrophe class includes U+2019. Word processors and Revu both produce
 * the curly form, so `don’t` arrives with it, and a checker that only knew the
 * ASCII quote would split it into `don` and `t` — flagging `t` on every
 * contraction anyone typed in a real editor. The bundled dictionary's own
 * README records the same fix being made to Hunspell's `WORDCHARS` in 2026.
 */
const APOSTROPHE = "'’";
const LETTER = /\p{L}/u;

const isLetter = (c: string) => LETTER.test(c);
const isApostrophe = (c: string) => APOSTROPHE.includes(c);

/**
 * Every judgeable token in `text`.
 *
 * ⚠ A run is collected first and then ACCEPTED OR REJECTED WHOLE. Rejecting
 * character by character would turn `A-101` into the token `A`, which is
 * exactly the noise this module exists to prevent — the designation must
 * disqualify the whole run, not contribute its letters to it.
 */
const SEPARATOR = /[\s,;:()[\]{}<>"“”]/;

export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    if (SEPARATOR.test(text[i])) {
      i++;
      continue;
    }
    /**
     * ⚠⚠ A run is bounded by SEPARATORS, never by letters. The first version
     * skipped non-letters looking for a place to start, so leading digits were
     * consumed before the run began and **`3000psi` emitted `psi`** — the
     * designation disqualified nothing because the tokenizer had already
     * stepped over the part that made it one. The run must contain everything
     * between the spaces before it can be judged.
     */
    const start = i;
    while (i < text.length && !SEPARATOR.test(text[i])) i++;
    for (const part of splitRun(text.slice(start, i), start)) out.push(part);
  }
  return out;
}

/** A trailing `.` or `,` is punctuation, not part of the designation. */
const TRAILING = /[.,!?;:]+$/;

function splitRun(run: string, base: number): Token[] {
  // Strip trailing sentence punctuation before judging the shape, or every
  // word ending a sentence would be disqualified by its own full stop.
  const trimmed = run.replace(TRAILING, "");
  if (!trimmed) return [];

  // ⚠⚠ The disqualifier. Anything that is not a letter, an apostrophe or a
  // hyphen means this is a designation (`A-101`, `W12x26`, `3000psi`).
  for (const c of trimmed) {
    if (!isLetter(c) && !isApostrophe(c) && c !== "-") return [];
  }

  const out: Token[] = [];
  let offset = 0;
  for (const piece of trimmed.split("-")) {
    if (piece) {
      // A piece that is only apostrophes is not a word.
      if ([...piece].some(isLetter)) out.push({ text: piece, start: base + offset, end: base + offset + piece.length });
    }
    offset += piece.length + 1;
  }
  return out;
}

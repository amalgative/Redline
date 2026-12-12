/**
 * Making text safe for a StandardFont.
 *
 * ⚠⚠ **pdf-lib's StandardFonts are WinAnsi (CP1252), and a character outside it
 * does not degrade — it THROWS.** `widthOfTextAtSize` and `drawText` both raise
 * `WinAnsi cannot encode "→" (0x2192)`, and neither is wrapped anywhere in the
 * export path, so one such character in a header, a legend title, a markup
 * subject or even the FILENAME took down the whole save. The document could not
 * be written at all, and the message names a code point rather than telling the
 * user which field to fix. That is the same failure mode as the empty-appearance
 * bug (`HANDOFF.md`, 2026-07-29): a defect in one markup killing the file.
 *
 * ## Why this is not just `[^\x20-\x7E]`
 *
 * The markup draw path stripped to printable ASCII, under a comment reading
 * "strip characters it can't encode". But WinAnsi encodes **218** code points,
 * not 95: every accent in `é à ü ñ ç ø å`, the typographic dashes and quotes
 * macOS substitutes as you type, `° • † ‡ € ™ ½`. Stripping those threw away
 * characters that would have written fine — "Café" exported as "Caf", on a
 * continent's worth of drawings.
 *
 * ## The two policies, and why they differ
 *
 * - **Unencodable, visible** (`→`, CJK, emoji, `Ł`) → `?`. Dropping it silently
 *   turns a Japanese subject into an empty string, and an empty header slot is
 *   dropped entirely — so the user gets a blank sheet and no reason for it. A
 *   `?` is honest about what happened and where.
 * - **Whitespace and control characters** → dropped. `\r` is not encodable, and
 *   `/Contents` imported from Acrobat and Revu is routinely CRLF-terminated;
 *   turning those into `?` would put a visible question mark at the end of every
 *   line of every imported comment. Nothing is lost by dropping them — the
 *   callers that care about `\n` split on it before getting here.
 */

/**
 * The set WinAnsiEncoding covers, as code points.
 *
 * ⚠ Written out rather than derived from a range, because CP1252's 0x80-0x9F
 * block is a scatter of typographic characters from all over Unicode. It is
 * verified against pdf-lib's own encoder over the whole BMP in
 * `winAnsi.test.ts` — the list is a restatement of what the font does, not a
 * guess at it, and the test fails the moment the two disagree.
 */
const ENCODABLE: ReadonlyArray<readonly [number, number]> = [
  [0x0020, 0x007e], // printable ASCII
  [0x00a0, 0x00ff], // Latin-1 supplement
  [0x0152, 0x0153], // Œ œ
  [0x0160, 0x0161], // Š š
  [0x0178, 0x0178], // Ÿ
  [0x017d, 0x017e], // Ž ž
  [0x0192, 0x0192], // ƒ
  [0x02c6, 0x02c6], // ˆ
  [0x02dc, 0x02dc], // ˜
  [0x2013, 0x2014], // – —
  [0x2018, 0x201a], // ‘ ’ ‚
  [0x201c, 0x201e], // “ ” „
  [0x2020, 0x2022], // † ‡ •
  [0x2026, 0x2026], // …
  [0x2030, 0x2030], // ‰
  [0x2039, 0x203a], // ‹ ›
  [0x20ac, 0x20ac], // €
  [0x2122, 0x2122], // ™
];

/** Can a StandardFont write this code point without throwing? */
export function isWinAnsiEncodable(codePoint: number): boolean {
  for (const [lo, hi] of ENCODABLE) if (codePoint >= lo && codePoint <= hi) return true;
  return false;
}

/**
 * `text`, with everything a StandardFont cannot write removed or replaced.
 *
 * ⚠ **Every `drawText` / `widthOfTextAtSize` call on a StandardFont must pass
 * its string through here**, including ones whose text "obviously" comes from
 * us: a legend row's label is a markup SUBJECT read out of a third-party file,
 * and a summary report's heading is the document's FILENAME.
 */
export function winAnsiSafe(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (isWinAnsiEncodable(cp)) out += ch;
    // Control characters and any other whitespace are dropped rather than
    // marked — see the module comment: `\r` alone would otherwise pepper every
    // imported comment with question marks.
    else if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || /\s/u.test(ch)) continue;
    else out += "?";
  }
  return out;
}

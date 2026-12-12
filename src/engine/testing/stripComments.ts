/**
 * Remove comments from JS/TS/TSX source **without eating code**.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS REPLACES, MEASURED
 *
 * **Twenty-two sites across fourteen files** stripped comments by regex: one
 * pattern for block comments, then a second that matched a comment marker
 * ANYWHERE and ran to end of line. That second one does not know what a string
 * is, so **any `//` inside a string literal deletes the rest of the line** — a
 * URL is enough.
 *
 * ⚠ I first wrote "eleven guards" here, from an incomplete grep. It is 22 in 14
 * — counted, after being caught stating a number I had not measured in the same
 * hour I flagged a peer session for doing exactly that.
 *
 * Measured 2026-09-06 against `settings/settingsHistory.test.ts`, which asserts
 * a dialog no longer promises *"cannot be undone"*. Injecting into real code:
 *
 *     const helpHref = "https://example.invalid/stamps";
 *     const warn = "This cannot be undone";        // <- same line
 *
 * the guard passed **16/16**. The forbidden sentence was present, user-facing,
 * and invisible: `//example.invalid…` began a "comment" that ran to end of line.
 *
 * ▶ **An absence assertion over a lossy stripper cannot fail for the right
 * reason.** It reports clean over source it never saw.
 *
 * ⚠ Found because the Amalgative Draft session reported the same FAMILY in its
 * own repo — a stripper that only removed `//` at line start, desynchronised by
 * an apostrophe in a trailing comment. Different mechanism, identical result.
 * Redline's variant was not the one described, so it had to be looked for.
 *
 * ## What this handles, and what it does not
 *
 * Tracks `'`, `"` and `` ` `` strings including escapes, so a `//` inside any of
 * them survives.
 *
 * ⚠ It does NOT parse regex literals. `/don't/` opens a string at the
 * apostrophe — the lexer has no way to know it is inside a regex.
 *
 * ⚠⚠ **AND THAT IS SAFE FOR THE REASON THAT MATTERS, WHICH IS NOT THE ONE THIS
 * COMMENT FIRST GAVE.** The original claim here was that a slash inside a regex
 * must be written `\/` so the sequence cannot arise. True, and irrelevant: the
 * reachable case is an APOSTROPHE, not a slash, and the argument did not cover
 * it. ▶ A comment asserting the safety of the code beneath it, on reasoning
 * that misses the live case — the Amalgative Draft session found exactly that
 * shape in its own lexer and pointed here, 2026-09-06.
 *
 * The real property, measured:
 *
 * | | naive regex | this |
 * | --- | --- | --- |
 * | misparse drops code | **yes — silent** | no |
 * | misparse keeps a comment | no | **yes — loud** |
 *
 * A misread string COPIES its contents to the output rather than deleting them,
 * so the worst a confused regex literal can do is leave a comment unstripped.
 * A guard then sees MORE text than it should and fails — a false positive
 * somebody investigates. It cannot pass over text it never saw, which is the
 * failure this module exists to end.
 *
 * ⚠ The newline rule is what confines it: a misparsed `'` string ends at the end
 * of its line, so one apostrophe costs one line of over-retention, not a file.
 *
 * ⚠ Comments become a SPACE, not nothing: `a/*x*\/b` is two tokens, and joining
 * them would invent an identifier that is not in the source.
 */
export function stripComments(src: string): string {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];

    if (c === "/" && d === "/") {
      while (i < n && src[i] !== "\n") i++;
      out += " ";
      continue;
    }
    if (c === "/" && d === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const quote = c;
      out += c;
      i++;
      while (i < n) {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += src[i];
        if (src[i] === quote) {
          i++;
          break;
        }
        /*
         * ⚠ An unterminated single- or double-quoted string does not run to the
         * end of the file — it ends at the newline. Without this, one stray
         * apostrophe would swallow everything after it and the scan would go
         * quiet, which is precisely the failure being fixed.
         */
        if (src[i] === "\n" && quote !== "`") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

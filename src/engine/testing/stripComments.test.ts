import { test } from "node:test";
import assert from "node:assert/strict";
import { stripComments } from "./stripComments.ts";

/**
 * The stripper eleven guards depend on.
 *
 * ⚠⚠ Each case below is a way the previous regex silently deleted CODE — it
 * matched a comment marker anywhere and ran to end of line. A guard asserting that something is absent cannot
 * fail for the right reason over a lossy stripper: it reports clean on source it
 * never saw.
 */

test("⚠⚠⚠ a URL in a string does NOT eat the rest of the line", () => {
  // The measured defect: this exact shape made settingsHistory.test.ts pass
  // 16/16 with "cannot be undone" present in a user-facing string.
  const src = 'const href = "https://example.invalid/x"; const warn = "This cannot be undone";';
  const out = stripComments(src);
  assert.match(out, /cannot be undone/, "the naive regex deleted from // to end of line");
  assert.match(out, /example\.invalid/, "the URL itself was truncated");
});

test("⚠⚠ a real trailing comment IS removed, even beside a string", () => {
  // The control. A stripper that keeps everything is as useless as one that
  // eats everything — the guards strip comments precisely so prose ABOUT the
  // code is not mistaken for the code.
  const out = stripComments('const a = "keep"; // drop cannot be undone');
  assert.match(out, /keep/);
  assert.doesNotMatch(out, /cannot be undone/, "the comment survived — prose would be scanned as code");
});

test("⚠⚠ an APOSTROPHE in a comment does not desynchronise the rest of the file", () => {
  /*
   * This is the shape the Amalgative Draft session hit in its own repo: a
   * trailing comment containing `doesn't` opened a string that never closed, and
   * everything after it went unscanned — the guard reported clean over source it
   * could not see.
   */
  const src = ["// it doesn't matter here", 'const found = "TARGET";', "const x = 1;"].join("\n");
  const out = stripComments(src);
  assert.match(out, /TARGET/, "an apostrophe in a comment swallowed the following code");
  assert.match(out, /const x = 1/);
});

test("⚠ block comments go, and do not weld their neighbours together", () => {
  const out = stripComments("a/* gone */b");
  assert.doesNotMatch(out, /gone/);
  assert.doesNotMatch(out, /\bab\b/, "a and b were joined into an identifier that is not in the source");
});

test("⚠ a comment marker inside a template literal survives", () => {
  const out = stripComments("const t = `see https://x/y and ${v}`;");
  assert.match(out, /https:\/\/x\/y/, "a template literal was truncated at its URL");
  assert.match(out, /\$\{v\}/);
});

test("⚠ an escaped quote does not end the string early", () => {
  const out = stripComments('const s = "a \\" // still string"; const after = "AFTER";');
  assert.match(out, /AFTER/, "an escaped quote ended the string and the rest of the line was eaten");
});

test("⚠⚠ an UNTERMINATED quote stops at the NEWLINE, so later comments are still stripped", () => {
  /*
   * ## ⚠⚠⚠ THE FIRST VERSION OF THIS TEST WAS VACUOUS
   *
   * It asserted that code after a stray `'` survived. It always does — a
   * misread string COPIES its contents to the output rather than deleting them,
   * so the text is there whether or not the newline rule exists. Deleting the
   * rule left the suite GREEN, which is how the vacuity was found: the mutation
   * survived.
   *
   * ▶ What the rule actually buys is that the damage stops at the end of ONE
   * line. Without it, a stray apostrophe makes every later COMMENT part of a
   * string, so prose about the code gets scanned as code — for the rest of the
   * file. That is what this asserts now.
   */
  const src = ["const bad = 'oops", "// cannot be undone", "const good = 1;"].join("\n");
  const out = stripComments(src);
  assert.doesNotMatch(
    out,
    /cannot be undone/,
    "a stray apostrophe turned every later comment into string contents — prose is now scanned as code",
  );
  assert.match(out, /const good = 1/, "the code after the stray quote was lost");
});

test("⚠⚠⚠ no guard strips comments by regex again", async () => {
  /*
   * The naive shape deletes the rest of any line after a `//` inside a string.
   * Twenty-two sites in fourteen files carried it; one of them —
   * `settingsHistory.test.ts` — passed **16/16** with a forbidden sentence
   * present in user-facing code, because a URL on the same line hid it.
   *
   * ⚠ An ABSENCE assertion over a lossy stripper cannot fail for the right
   * reason. That is why this refuses the pattern outright rather than counting
   * it down from a baseline: there is no honest use of it left.
   */
  const { readdirSync, readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const root = fileURLToPath(new URL("../..", import.meta.url));

  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = `${dir}/${e.name}`;
      if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(full);
      return /\.(ts|tsx|mjs)$/.test(e.name) ? [full] : [];
    });

  const files = walk(root);
  assert.ok(files.length > 200, `only ${files.length} files scanned — the sweep has stopped reading src/`);

  // ⚠ Built at runtime so this file does not contain the pattern it forbids.
  const naive = new RegExp("replace\\(/\\\\/\\\\/\\[\\^\\\\n\\]\\*/g");
  const offenders = files
    .filter((f) => !f.endsWith("stripComments.ts") && !f.endsWith("stripComments.test.ts"))
    .filter((f) => naive.test(readFileSync(f, "utf8")))
    .map((f) => f.slice(root.length));

  assert.deepEqual(
    offenders,
    [],
    `these strip comments by regex and will go blind on any line with a // inside a string — ` +
      `use stripComments() from engine/testing:\n    ${offenders.join("\n    ")}`,
  );
});

test("⚠⚠ a regex literal is NOT parsed — and the misparse fails LOUD, never silent", () => {
  /*
   * `/don't/` opens a string at the apostrophe; the lexer cannot know it is
   * inside a regex. The question is which way that fails.
   *
   * ▶ It fails by keeping TOO MUCH: a misread string copies its contents out
   * rather than deleting them, so a comment may survive unstripped and a guard
   * sees more text than it should — a false positive somebody investigates.
   * It can never pass over text it did not see.
   *
   * ⚠ The original doc comment argued this was safe because a slash inside a
   * regex must be written `\/`. True, and about the wrong character. Pinned
   * here so the reasoning cannot quietly revert to the version that missed it.
   */
  const withRegex = `const re = /don't/; const TARGET = "keep me";`;
  const out = stripComments(withRegex);
  assert.match(out, /TARGET/, "a regex literal swallowed the code after it — SILENT loss");
  assert.match(out, /keep me/);

  // The loud direction: a real comment after the misparse survives.
  const withComment = `const re = /don't/; // cannot be undone\nconst next = 1;`;
  const out2 = stripComments(withComment);
  assert.match(out2, /cannot be undone/, "expected over-retention (loud), not deletion");
  assert.match(out2, /const next = 1/, "the misparse leaked past its own line");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../engine/testing/stripComments.ts";
import { isTextMarkTool } from "./Viewport.tsx";

/**
 * **A text-selection tool that misses one call site arms, shows a text cursor,
 * and silently does nothing.**
 *
 * ## ⚠⚠ WHY A SOURCE GUARD
 *
 * `highlight` builds markups from a DOM text selection rather than from a drag,
 * so `Viewport.tsx` has to opt it out of the canvas pointer path in **six
 * separate places**: the cursor, the text layer's `active` class, the selection
 * listener, the pointer-down skip, the ghost skip, and the commit. Every one of
 * them tested the string `"highlight"` by name.
 *
 * ▶ Adding `redactselect` (Select Redact, 2026-09-08) by repeating
 * `|| t === "redactselect"` six times is how the seventh site gets missed — and
 * a missed site is not a crash, it is a tool that looks armed and does nothing.
 * **That is HANDOFF trap 12's shape**: `getTool` falls back to Select SILENTLY,
 * "armed from the toolbar, behaving as Select, nothing erased and no error
 * anywhere".
 *
 * ⚠ This repo has no jsdom, so `Viewport.tsx` cannot be rendered here. The
 * predicate itself is imported and tested for real; the SITES are checked by
 * source text, which is the only instrument available for them.
 */

const SRC = stripComments(readFileSync(fileURLToPath(new URL("./Viewport.tsx", import.meta.url)), "utf8"));

test("the predicate answers for both tools and nothing else", () => {
  assert.equal(isTextMarkTool("highlight"), true);
  assert.equal(isTextMarkTool("redactselect"), true);
  // ⚠ `textselect` is NOT one: it selects text and creates nothing. Sweeping it
  // in here would make it emit markups, which is the one thing it must not do.
  assert.equal(isTextMarkTool("textselect"), false);
  assert.equal(isTextMarkTool("redaction"), false, "the DRAG redaction tool goes through the tool registry");
  assert.equal(isTextMarkTool("select"), false);
});

test("⚠⚠⚠ no site in Viewport.tsx tests `\"highlight\"` on its own", () => {
  /**
   * ⚠ The parse is asserted non-vacuous first: a regex that silently matched
   * nothing would report clean over a file full of the thing it forbids, which
   * is the failure this repo keeps paying for.
   */
  assert.ok(SRC.includes("isTextMarkTool"), "Viewport.tsx does not use the predicate at all");
  assert.ok(SRC.length > 50_000, "the stripped source is too small — the strip ate the file");

  const offenders = SRC.split("\n")
    .map((line, i) => ({ line: line.trim(), n: i + 1 }))
    // ⚠ The predicate's own DEFINITION is the one place the string belongs, and
    // it is exempted by what it is rather than by line number — the three
    // fixed-window guards that expired today are the argument for that.
    .filter(({ line }) => !line.includes("isTextMarkTool ="))
    .filter(({ line }) => /===\s*"highlight"|"highlight"\s*===/.test(line));

  assert.deepEqual(
    offenders.map((o) => `${o.n}: ${o.line}`),
    [],
    "a call site still special-cases `highlight` by name. Select Redact takes the same path, so " +
      "that site silently excludes it — the tool arms, shows a text cursor and does nothing.",
  );
});

test("⚠⚠ the commit routes BOTH tools, and picks the markup by which one is armed", () => {
  /**
   * ⚠ The one place the two tools legitimately differ. Checked by text because
   * the alternative — asserting only that `isTextMarkTool` is used — would pass
   * on a commit that routed both tools to `highlight` and produced no redaction
   * mark at all, which is the failure that looks most like success.
   */
  assert.match(
    SRC,
    /commitTextMarks\(\s*tool === "redactselect" \? "redaction" : "highlight"\s*\)/,
    "the text-mark commit does not choose its markup from the armed tool",
  );
});

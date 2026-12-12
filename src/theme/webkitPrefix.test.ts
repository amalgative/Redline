import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * **Every `user-select` carries its `-webkit-` twin.**
 *
 * ## ⚠⚠⚠ THE REPORT
 *
 * The owner, macOS, 2026-09-08: Text Select, Select Redact and Highlight all fail to
 * select text — and Preview selects the same file happily.
 *
 * ▶ Measured first, and it cleared the obvious suspects: pdf.js extracts 1552
 * characters from his document, and driven in the browser build the text layer
 * renders **47 spans** with the right text, gains `active`, computes
 * `pointer-events: auto` and `user-select: text`, and a drag really does select.
 * **The file is fine and Chromium is fine.**
 *
 * ⚠ The desktop app is a **WKWebView on macOS** and **WebKitGTK on Linux**, and
 * `tokens.css` carried the unprefixed property 20 times and the prefixed one
 * **zero** times. Selectability depends on a child re-enabling selection inside
 * an ancestor that switched it off — the shape WebKit has historically wanted
 * the prefix for.
 *
 * ⚠⚠ **THIS RULE IS NOT PROOF THAT IT FIXES HIS BUG.** No WebKit engine runs on
 * the machine it was written on, so the hypothesis could not be executed. It is
 * kept because it is free and correct regardless: an app shipping on two
 * WebKit-family runtimes should carry the prefix, and a rule is the only way a
 * property added next month gets it too.
 *
 * ⚠ `src/licensing/` is VENDORED — "DO NOT EDIT HERE", enforced byte-for-byte by
 * `licensingDrift.test.ts` — so its stylesheet is exempt by path, with the
 * reason, rather than by pattern.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const VENDORED = "src/licensing/";

const cssFiles = readdirSync(ROOT + "src", { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".css"))
  .map((f) => `src/${f}`)
  .filter((f) => !f.startsWith(VENDORED));

test("the sweep finds this repo's own stylesheets", () => {
  assert.ok(cssFiles.length >= 1, "no CSS found — the sweep is looking in the wrong place");
  const all = cssFiles.map((f) => readFileSync(ROOT + f, "utf8")).join("\n");
  assert.ok(all.includes("user-select"), "no `user-select` anywhere — this rule has nothing to guard");
});

test("⚠⚠⚠ every `user-select` is followed by `-webkit-user-select` with the same value", () => {
  /**
   * ⚠ Adjacency AND equal value. A prefixed line carrying a different value
   * would be worse than none: the two engines would disagree about whether the
   * text layer is selectable, and only one of them is the one users run.
   */
  const wrong: string[] = [];
  for (const rel of cssFiles) {
    const lines = readFileSync(ROOT + rel, "utf8").split("\n");
    lines.forEach((line, i) => {
      const m = /^\s*user-select:\s*([^;]+);/.exec(line);
      if (!m) return;
      const next = lines[i + 1] ?? "";
      const n = /^\s*-webkit-user-select:\s*([^;]+);/.exec(next);
      if (!n) wrong.push(`${rel}:${i + 1} \`${m[1]!.trim()}\` has no -webkit- twin`);
      else if (n[1]!.trim() !== m[1]!.trim()) {
        wrong.push(`${rel}:${i + 1} says \`${m[1]!.trim()}\` but the -webkit- twin says \`${n[1]!.trim()}\``);
      }
    });
  }
  assert.deepEqual(
    wrong,
    [],
    `${wrong.join("\n")}\n\nThe desktop app runs on WebKit (WKWebView on macOS, WebKitGTK on Linux). ` +
      `An unprefixed-only declaration may simply not apply there, and text selection is the feature ` +
      `that depends on it.`,
  );
});

test("⚠⚠ the text layer's two selectability rules are BOTH prefixed — they are the ones that matter", () => {
  // ⚠ Named explicitly rather than trusted to the sweep: these two are what
  // Text Select, Select Redact and Highlight all ride on, and a future refactor
  // that moved them to another file would leave the sweep passing over nothing.
  const css = readFileSync(ROOT + "src/theme/tokens.css", "utf8");
  assert.match(
    css,
    /\.text-layer\.active span \{[^}]*user-select: text;[^}]*-webkit-user-select: text;/,
    "`.text-layer.active span` does not re-enable selection for WebKit",
  );
  assert.match(
    css,
    /\.text-layer span,\s*\n\s*\.text-layer br \{[^}]*-webkit-user-select: none;/,
    "the text layer's spans do not carry the prefixed default",
  );
});

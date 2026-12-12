import { test } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LETTER, MEDIA, defaultPrintJob, pagesToPrint, scaleFor } from "./job.ts";

/**
 * The print job model — `spec_hard.md` §H3.2.
 *
 * ⚠⚠ **The default scaling mode is the most consequential line in this module.**
 * Every other PDF application defaults to fit-to-page; §H3.2 refuses to, because
 * on a scaled construction drawing that silently makes every printed dimension
 * wrong. A drawing marked 1" = 20' printed at 94% is one somebody scales off
 * with a ruler and gets a wrong answer from, with nothing on the sheet saying so.
 */

test("⚠⚠ the default is `actual`, NOT `fit` — a scaled drawing prints 1:1", () => {
  // If this ever "gets fixed" to match other PDF apps, that is the regression.
  assert.equal(defaultPrintJob("d").scaling.mode, "actual");
  assert.equal(scaleFor({ mode: "actual" }, { widthPt: 2592, heightPt: 3456 }).scale, 1);
});

test("⚠ hidden layers can never be printed — the type says so", () => {
  // Typed as the literal `false`, so `content.hiddenLayers = true` does not
  // compile. A layer switched off must not reappear on paper, where nobody
  // notices before it reaches a contractor.
  assert.equal(defaultPrintJob("d").content.hiddenLayers, false);
});

test("⚠ `fit` shrinks but never ENLARGES", () => {
  const archE = { widthPt: 2592, heightPt: 3456 };
  // A big sheet onto Letter: shrinks.
  const down = scaleFor({ mode: "fit", media: LETTER }, archE);
  assert.ok(down.scale > 0 && down.scale < 1, `expected a shrink, got ${down.scale}`);
  // The TIGHTER of the two ratios wins, and for ARCH E onto Letter that is the
  // height (792/3456 = 0.229) rather than the width (612/2592 = 0.236). Taking
  // the looser one overflows the sheet on the other axis.
  assert.ok(Math.abs(down.scale - 792 / 3456) < 1e-9, `expected the height ratio, got ${down.scale}`);
  assert.ok(down.scale < 612 / 2592, "the width ratio would have been the looser fit");
  // A small page onto ARCH E: stays 1:1 rather than blowing a hairline up to
  // a 4 pt rule, which is never what "fit to page" is asked for.
  const up = scaleFor({ mode: "fit", media: MEDIA.find((m) => m.name === "ARCH E")! },
                      { widthPt: 200, heightPt: 200 });
  assert.equal(up.scale, 1);
});

test("⚠ a degenerate custom percentage falls back to 1:1, never to an empty sheet", () => {
  for (const percent of [0, -50]) {
    assert.equal(scaleFor({ mode: "custom", percent }, { widthPt: 612, heightPt: 792 }).scale, 1);
  }
  assert.equal(scaleFor({ mode: "custom", percent: 50 }, { widthPt: 612, heightPt: 792 }).scale, 0.5);
});

test("⚠ tiling cuts at 1:1 — keeping the scale is the REASON to tile", () => {
  // A tiled ARCH D that shrank to fit Letter would defeat its own purpose:
  // the point is to carry a full-size drawing onto small sheets.
  const t = scaleFor({ mode: "tile", media: LETTER, overlapPt: 18, marks: true },
                     { widthPt: 1728, heightPt: 2592 });
  assert.equal(t.scale, 1);
  assert.equal(t.media?.name, "Letter");
});

test("page selection resolves each mode to 0-based indices", () => {
  const ctx = { current: 2, selected: [4, 1, 1] };
  assert.deepEqual(pagesToPrint("all", 4, ctx), [0, 1, 2, 3]);
  assert.deepEqual(pagesToPrint("current", 4, ctx), [2]);
  // De-duplicated and sorted — a caller indexes pages with this directly, so a
  // repeat would print a sheet twice and an unsorted list out of order.
  assert.deepEqual(pagesToPrint("selected", 6, ctx), [1, 4]);
  assert.deepEqual(pagesToPrint({ ranges: "1-2,6-" }, 7, ctx), [0, 1, 5, 6]);
});

test("⚠⚠ a selection naming no existing page resolves EMPTY, for the caller to refuse", () => {
  // The number that must never become "printed 0 pages, success". `"20-"` on a
  // 5-page document is a mistake the user has to be told about.
  const ctx = { current: 0, selected: [] };
  assert.deepEqual(pagesToPrint({ ranges: "20-" }, 5, ctx), []);
  assert.deepEqual(pagesToPrint("selected", 5, ctx), []);
  assert.deepEqual(pagesToPrint("current", 5, { current: 9, selected: [] }), []);
});

test("⚠ the media table carries the LARGE formats — this is an AEC tool", () => {
  // A "fit to Letter" that cannot name ARCH D as the source is guesswork, and a
  // drawing set is authored at ARCH D/E far more often than at A4.
  for (const name of ["ARCH D", "ARCH E", "A0", "Letter", "A4"]) {
    assert.ok(MEDIA.some((m) => m.name === name), `${name} missing from the media table`);
  }
  for (const m of MEDIA) {
    assert.ok(m.widthPt > 0 && m.heightPt > 0, `${m.name} has no size`);
    assert.ok(m.heightPt > m.widthPt, `${m.name} should be listed portrait`);
  }
});

/* ── the caller, which is where "selected" actually broke ────────────────── */

test("⚠⚠ NO CALLER HANDS THE PRINT CONTEXT A HARDCODED EMPTY SELECTION", () => {
  /**
   * ⚠⚠ **`pagesToPrint`'s `"selected"` branch was complete and correct, and
   * fully tested above, while the feature did not work at all** — because
   * `App.tsx` passed `selected: []` at both `runPrintJob` call sites. Choosing
   * "Selected pages" would have resolved to nothing and been REFUSED with *"that
   * page selection matches no page"*, which reads as the selection being the
   * broken part rather than the wiring.
   *
   * ⚠ No unit test could have caught it: every one of them supplies its own
   * `ctx`. The defect lived entirely in what the app passed, so the guard has to
   * look there. This is the `FormsPanel` selector shape — a whole gate's worth
   * of green over a caller that hardcoded the empty case.
   */
  const strip = (s: string) =>
    stripComments(s.replace(/\{\/\*[\s\S]*?\*\/\}/g, ""));

  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(full, out);
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(full);
    }
    return out;
  };

  const root = fileURLToPath(new URL("../../ui", import.meta.url));
  const files = walk(root);
  assert.ok(files.length > 30, `only ${files.length} files scanned — the sweep is vacuous`);

  const offenders: string[] = [];
  for (const f of files) {
    for (const line of strip(readFileSync(f, "utf8")).split("\n")) {
      // `selected: []` handed to a print/compose context.
      if (/\bselected\s*:\s*\[\s*\]/.test(line)) {
        offenders.push(`${f.slice(root.length + 1)}: ${line.trim().slice(0, 90)}`);
      }
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `these hand print an empty selection, so "Selected pages" can only ever refuse:\n  ${offenders.join("\n  ")}`,
  );
});

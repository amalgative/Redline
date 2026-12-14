import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LINE_STYLES, type LineStyle } from "./markup.ts";
import { LineStyleSchema } from "../settings/schema.ts";
import { LINE_STYLE_OPTS, TOOL_DEFAULT_LINE_STYLE_OPTS } from "../../ui/lineStyles.ts";
import { effectiveDash } from "../render/dash.ts";

/**
 * **The line-style vocabulary is written ONCE, and this is what keeps it that
 * way.**
 *
 * ⚠⚠ It was written six times: the type union, `settings/schema.ts`'s `z.enum`,
 * a `{value,label}[]` in each of `PropertiesBar.tsx`, `PropertiesPanel.tsx` and
 * `SettingsPanel.tsx`, and the dash-pattern map in `render/dash.ts`.
 *
 * ⚠⚠ **The handover called it "three UI files plus the schema", and that was an
 * UNDERCOUNT ARRIVED AT THE SAME WAY THE BUG WAS.** A search for
 * `LINE_STYLE_OPTS` finds two of the three UI copies — the third is called
 * `LINE_STYLE_OPTIONS`. *A duplicate in a different shape is invisible to a
 * search for the shape*, and that applies to the search that goes looking for
 * duplicates too.
 *
 * ⚠ And they had already diverged: `SettingsPanel`'s ran to seven entries where
 * the others ran to eight.
 */

/** The `src` tree — this file lives at `src/engine/scene/`. */
const SRC = fileURLToPath(new URL("../../", import.meta.url));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(p)) out.push(p);
  }
  return out;
}

test("⚠⚠ every LineStyle has a label, and the picker offers all of them", () => {
  assert.equal(LINE_STYLE_OPTS.length, LINE_STYLES.length,
    "the picker and the vocabulary have different lengths");
  assert.deepEqual(LINE_STYLE_OPTS.map((o) => o.value), [...LINE_STYLES],
    "the picker's ORDER is no longer the vocabulary's");
  for (const o of LINE_STYLE_OPTS) {
    assert.ok(o.label && o.label.trim().length > 0, `${o.value} has no label`);
  }
  // ⚠ Labels must be distinct, or two rows of the picker read the same and a
  // user cannot tell which one they chose.
  assert.equal(new Set(LINE_STYLE_OPTS.map((o) => o.label)).size, LINE_STYLE_OPTS.length,
    "two line styles share a label");
});

test("⚠⚠ the settings schema accepts EXACTLY the vocabulary", () => {
  for (const v of LINE_STYLES) {
    assert.equal(LineStyleSchema.safeParse(v).success, true, `the schema rejects ${v}`);
  }
  assert.equal(LineStyleSchema.safeParse("hatched").success, false,
    "the schema accepts a style that does not exist — it is no longer derived");
  assert.equal(LineStyleSchema.options.length, LINE_STYLES.length,
    "the schema and the vocabulary have different lengths");
});

test("⚠ a TOOL DEFAULT may be any style — including `cloud`, which is a DECISION", () => {
  /**
   * ⚠⚠ **THIS ASSERTED THE OPPOSITE THIS MORNING**, and deliberately: the
   * exclusion was found by de-duplication, pinned as it stood, and NOT decided
   * by the change that found it — adding `cloud` under a tidy-up would have been
   * a feature smuggled in. The owner then allowed it, so this is the rewrite.
   *
   * ⚠ What it guards now is the other direction: the settings list must not
   * quietly go back to being SHORTER than the vocabulary, which is the state
   * nobody could see for as long as three UI files each kept their own copy.
   */
  assert.equal(TOOL_DEFAULT_LINE_STYLE_OPTS.length, LINE_STYLE_OPTS.length,
    "the tool-default list is no longer the full vocabulary — if that is intended, say why here");
  assert.ok(TOOL_DEFAULT_LINE_STYLE_OPTS.some((o) => o.value === "cloud"),
    "`cloud` is no longer offered as a tool default — the owner's 2026-08-20 call has been reversed");
  // ⚠ …and the schema must still accept every one of them, or the UI offers a
  // value that will not survive being saved and read back.
  for (const o of TOOL_DEFAULT_LINE_STYLE_OPTS) {
    assert.equal(LineStyleSchema.safeParse(o.value).success, true,
      `the settings UI offers ${o.value}, which the settings schema rejects`);
  }
});

test("⚠ every dashed style actually draws a pattern, and the two solids do not", () => {
  /**
   * ⚠ `render/dash.ts`'s map is keyed by name and was typed `Record<string, …>`,
   * so a typo'd key compiled. This checks coverage from the vocabulary's side
   * instead: everything that is not `solid` or `cloud` must produce ink.
   */
  for (const v of LINE_STYLES) {
    const d = effectiveDash({ lineStyle: v as LineStyle });
    if (v === "solid" || v === "cloud") {
      assert.ok(!d || d.length === 0, `${v} produced a dash pattern (${JSON.stringify(d)})`);
    } else {
      assert.ok(d && d.length >= 2, `${v} has no dash pattern — dash.ts does not know it`);
    }
  }
});

test("⚠⚠ NOBODY re-enumerates the vocabulary — scanned in every SHAPE, not by name", () => {
  /**
   * ⚠⚠ **A scan for `LINE_STYLE_OPTS` is a scan for a spelling**, and that is
   * how "three UI files" turned out to be a miscount. This looks for the
   * VOCABULARY instead: any file that mentions three or more of the distinctive
   * member names is enumerating it, whatever the variable is called and whatever
   * shape it is in.
   */
  const MEMBERS = ["longdashdot", "dashdash", "dashdot", "longdash", "dotted", "dashed"];
  /**
   * ⚠⚠ **Each exemption carries its REASON, and each is checked for staleness
   * below.** *A stale exemption covering nothing is a hole nobody is watching* —
   * so this list is asserted in both directions: nothing outside it may
   * enumerate, and everything inside it must still be doing the thing it was
   * excused for.
   */
  const allowed = new Map([
    ["engine/scene/markup.ts", "the source"],
    ["engine/render/dash.ts", "the dash pattern each style draws"],
    ["ui/lineStyles.ts", "the labels"],
    ["engine/scene/lineStyleSource.test.ts", "this file"],
    /**
     * ⚠ Not duplicates, and proximity alone cannot tell them apart — both have
     * our style names as the TARGET of a mapping from something else, which is
     * the opposite of re-declaring the vocabulary:
     */
    ["engine/import/pdfAnnotHelpers.ts", "classifies a FOREIGN dash array into one of our names"],
    ["engine/export/dashRevuMeasured.test.ts", "maps REVU's six style names onto ours"],
  ]);
  /**
   * ⚠⚠ **A WINDOW, not a whole-file count, and the difference is the point.**
   * The first version flagged `import/pdfAnnotImport.ts` and
   * `export/dashRevuMeasured.test.ts`, and neither is a duplicate: the first
   * CLASSIFIES a foreign dash array into one of our names across a chain of
   * branches, the second measures Revu's styles and names ours. Both legitimately
   * mention several members, spread over hundreds of lines.
   *
   * A re-enumeration is dense — a `{value,label}[]` puts every member inside a
   * few hundred characters. So the test is proximity, not presence, and a
   * consumer that reasons about styles one at a time is left alone.
   */
  const WINDOW = 400;
  const offenders: string[] = [];
  for (const f of sourceFiles(SRC)) {
    const rel = f.slice(f.indexOf("/src/") + 5);
    if (allowed.has(rel)) continue;
    const src = readFileSync(f, "utf8");
    const at: { m: string; i: number }[] = [];
    for (const m of MEMBERS) {
      // ⚠ Quoted value OR bare object key: `"dashed"` and `dashed:` are the
      // same declaration in two shapes, and a scan for one is a scan for a
      // spelling — the rule this whole file is about.
      const re = new RegExp(`(["'\`]${m}["'\`]|\\b${m}\\s*:)`, "g");
      for (let x = re.exec(src); x; x = re.exec(src)) at.push({ m, i: x.index });
    }
    at.sort((a, b) => a.i - b.i);
    for (let k = 0; k < at.length; k++) {
      const near = new Set<string>();
      for (let j = k; j < at.length && at[j].i - at[k].i <= WINDOW; j++) near.add(at[j].m);
      if (near.size >= 4) { offenders.push(`${rel} (${[...near].join(", ")})`); break; }
    }
  }
  assert.deepEqual(offenders, [],
    `these enumerate the line-style vocabulary again:\n  ${offenders.join("\n  ")}`);

  /**
   * ⚠⚠ **THE OTHER DIRECTION.** An exemption for a file that no longer mentions
   * the vocabulary is a hole with a comment over it — the next re-enumeration
   * could land there and this test would wave it through.
   */
  const stale: string[] = [];
  for (const [rel, why] of allowed) {
    if (rel.endsWith("lineStyleSource.test.ts")) continue;
    const src = readFileSync(join(SRC, rel), "utf8");
    const hits = MEMBERS.filter((m) => new RegExp(`(["'\`]${m}["'\`]|\\b${m}\\s*:)`).test(src));
    if (hits.length < 2) stale.push(`${rel} — excused as "${why}" but names only ${hits.length}`);
  }
  assert.deepEqual(stale, [],
    `these exemptions no longer cover anything:\n  ${stale.join("\n  ")}`);
  // ⚠ Non-vacuity: the scanner must be able to SEE the sanctioned copies, or it
  // is looking for a pattern that no longer exists and would pass on anything.
  const home = readFileSync(join(SRC, "engine/scene/markup.ts"), "utf8");
  assert.ok(MEMBERS.filter((m) => new RegExp(`(["'\`]${m}["'\`]|\\b${m}\\s*:)`).test(home)).length >= 3,
    "the scanner cannot even find the source file's own list — it is measuring nothing");
});

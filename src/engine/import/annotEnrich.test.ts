import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { AMED_BOOL, AMED_NUM, AMED_STR, enrichAnnot, type AnnotDictInfo } from "./annotDicts.ts";

/**
 * **The JOIN between the dictionary reader and the markup importer.**
 *
 * ⚠⚠ **Both ends were right and the middle threw the data away.**
 * `readAnnotDicts` decodes the eighteen private `/Amed*` model fields,
 * `strokeOpacity` and `borderWidth`; `pdfAnnots.ts` writes every one of them;
 * each end has tests and each end passed. The merge in `App.tsx` was a
 * hand-written spread of eighteen keys BY NAME, and it had fallen five behind —
 * so a takeoff's label styling, its `depth` (a QUANTITY), and the stroke opacity
 * were written to the file, read back out of the file, and dropped on the way to
 * the importer.
 *
 * ⚠ Measured on a save/reopen of `BB_test.pdf`: `/AmedLabelRotate` went
 * out to the PDF and came back `undefined`. The whole `/Amed*` mechanism was
 * write-only.
 *
 * ⚠⚠ **Nothing could have caught it, and that is the point of this file.** A
 * key missing from a spread is not a type error — every field on `RawAnnot` is
 * optional, so dropping one compiles cleanly. The only way to see it is to
 * compare the two lists, which is what the first test does. It needs no fixture
 * and runs in every clone.
 */

/**
 * Every field name `AnnotDictInfo` declares, read from the SOURCE.
 *
 * ⚠ From the interface, not from a sample object: a sample only has the keys
 * whichever annotation produced it happened to carry, so a field nothing in the
 * fixture uses would be invisible — which is exactly how `depth` and `tickStyle`
 * came to be dropped without anyone noticing.
 */
function declaredFields(): string[] {
  const src = readFileSync(fileURLToPath(new URL("./annotDicts.ts", import.meta.url)), "utf8");
  // ⚠ Anchored on a REGEX, not the literal `… AnnotDictInfo {`. Adding
  // `extends AmedFields` broke a literal `indexOf`, which returned -1 — and
  // `slice(-1)` yields one character rather than throwing, so the scan silently
  // found nothing and the tests below would have passed on an empty list. That
  // is why the vacuity check comes first and why this throws instead.
  const at = /export interface AnnotDictInfo[^{]*\{/.exec(src);
  if (!at) throw new Error("AnnotDictInfo declaration not found — this scan is measuring nothing");
  const body = src.slice(at.index, src.indexOf("\n}", at.index));
  // Field declarations only: `name?: type;` at one indent level. Doc comments
  // and their `* …` lines never match, and neither does a nested object's guts.
  const names = [...body.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]);
  // ⚠ Plus the `/Amed*` model fields, which reach the type through a MAPPED
  // type (`AmedFields`) and so have no line a source scan could match. Taken
  // from the very arrays the decoder loops over, not from a second list —
  // a hand-copied list here would be the same defect this file is about.
  return [...new Set([...names, ...AMED_NUM, ...AMED_STR, ...AMED_BOOL, "labelBg"])];
}

test("⚠ the interface scan is not vacuous — an empty list makes every test below pass", () => {
  const f = declaredFields();
  assert.ok(f.length >= 25, `only found ${f.length} fields on AnnotDictInfo`);
  for (const k of ["nm", "subj", "depth", "strokeOpacity", "borderWidth", "labelRotate"]) {
    assert.ok(f.includes(k), `the scan missed ${k}`);
  }
});

test("⚠⚠ EVERY field the reader decodes reaches the importer — the five that did not", () => {
  /**
   * The regression itself. `enrichAnnot` derives its list from the record now,
   * so this passes by construction — which is the fix. It stays as a test
   * because the obvious "tidy-up" is to go back to naming the keys, and this is
   * what makes that fail instead of silently costing five fields again.
   */
  const fields = declaredFields();
  const d = Object.fromEntries(fields.map((k, i) => [k, `v${i}`])) as unknown as AnnotDictInfo;
  const got = enrichAnnot({ id: "9R" }, d) as Record<string, unknown>;

  // The six renames, named here so a change to one is a decision rather than a
  // drift. `raw*` marks a value that must WIN over pdf.js's version.
  const RENAMED: Record<string, string> = {
    nm: "name", subj: "subject", contents: "rawContents",
    interiorColor: "rawInteriorColor", line: "rawLine", rectDifference: "rawRectDifference",
  };
  // `scale` is the DOCUMENT's, read by the caller — not a per-annotation field.
  const NOT_PASSED = new Set(["scale"]);

  const missing = fields
    .filter((k) => !NOT_PASSED.has(k))
    .filter((k) => !(RENAMED[k] ?? k in got ? (RENAMED[k] ?? k) in got : false));
  assert.deepEqual(missing, [], `decoded by readAnnotDicts and never reaching the importer: ${missing.join(", ")}`);

  // And the ones the regression actually lost, pinned by name.
  for (const k of ["depth", "labelRotate", "tickStyle", "strokeOpacity", "borderWidth", "showTotalLabel"]) {
    assert.ok(k in got, `${k} is decoded from the file and then dropped before the importer sees it`);
  }
  assert.equal(got.id, "9R", "the annotation's own fields must survive the merge");
});

test("⚠ the renames are applied, not passed through under the reader's name", () => {
  const got = enrichAnnot({ id: "1R" }, {
    nm: "NM-1", subj: "Wall", contents: "own text",
    interiorColor: [1, 0, 0], line: [0, 0, 10, 10], rectDifference: [1, 1, 1, 1],
  } as AnnotDictInfo) as Record<string, unknown>;
  assert.equal(got.name, "NM-1", "/NM must arrive as `name` — `nm` is not read by the importer");
  assert.equal(got.subject, "Wall");
  assert.equal(got.rawContents, "own text", "a group member's OWN /Contents must win over the leader's");
  assert.deepEqual(got.rawInteriorColor, [1, 0, 0]);
  assert.deepEqual(got.rawLine, [0, 0, 10, 10], "the UNNORMALIZED /L — pdf.js's loses the direction");
  assert.deepEqual(got.rawRectDifference, [1, 1, 1, 1]);
  assert.ok(!("nm" in got), "the reader's own name must not also leak through");
});

test("⚠ `/Subj` falls back to pdf.js's when the dictionary has none", () => {
  // An annotation the dictionary pass could not reach still has pdf.js's
  // `subject`; overwriting it with `undefined` would lose the takeoff grouping
  // this whole field exists for.
  const got = enrichAnnot({ subject: "from pdf.js" }, { nm: "x" } as AnnotDictInfo) as Record<string, unknown>;
  assert.equal(got.subject, "from pdf.js");
  const won = enrichAnnot({ subject: "from pdf.js" }, { subj: "from the dict" } as AnnotDictInfo) as Record<string, unknown>;
  assert.equal(won.subject, "from the dict", "the dictionary is the authority when it has a value");
});

test("⚠ no dictionary record means the annotation passes through UNTOUCHED", () => {
  const a = { id: "3R", subject: "keep" };
  assert.equal(enrichAnnot(a, undefined), a, "an annotation with no record must not be copied or altered");
});

test("⚠ an `undefined` in the record does not overwrite a real value", () => {
  // `readAnnotDicts` omits what it did not find, but a caller building a record
  // by hand can leave keys explicitly undefined — and `{...a, x: undefined}`
  // DELETES `a.x` for every practical read.
  const got = enrichAnnot({ subject: "keep", intent: "keep too" }, {
    nm: "n", subj: undefined, intent: undefined,
  } as AnnotDictInfo) as Record<string, unknown>;
  assert.equal(got.subject, "keep");
  assert.equal(got.intent, "keep too", "an absent key erased a value the annotation already had");
});

test("⚠⚠ nothing hand-rolls this merge — seven copies had already drifted apart", () => {
  /**
   * `App.tsx` and six test harnesses each carried their own `{ ...a, name: d.nm,
   * … }` spread. The app's was five fields short; the harnesses were shorter
   * still, so a fixture test could pass while exercising a merge the product
   * does not use — which is how `/AmedLabelRotate` round-tripped "fine" in the
   * tests and vanished in the app.
   *
   * ⚠ The scan is for the SHAPE, not for a specific field: any spread that
   * renames `d.nm` to `name` is rebuilding this function. That is the pattern
   * worth banning, because the next copy will be short of something else.
   */
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const self = fileURLToPath(import.meta.url);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === "dist") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && p !== self) files.push(p);
    }
  };
  walk(root);
  assert.ok(files.length > 100, `the source scan found only ${files.length} files — it is vacuous`);
  const rolled = files.filter((f) => /\.\.\.\w+,\s*name:\s*\w+\.nm\b/.test(readFileSync(f, "utf8")));
  assert.deepEqual(
    rolled.map((f) => relative(root, f)),
    [],
    "these rebuild `enrichAnnot` by hand and will fall behind AnnotDictInfo the way the last seven did",
  );
});

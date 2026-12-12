import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFDict } from "pdf-lib";
import { fixtureAbsent, BB_DASHES } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent. */
const NO_FIX = fixtureAbsent(BB_DASHES);

/**
 * **Revu's dash vocabulary, MEASURED — the fixture `dashRevu.test.ts` asked for.**
 *
 * ⚠⚠ That file records `spec_interop.md` §6/L3 #4 as *"NOT MEASURABLE ON THIS
 * FIXTURE"*, because all 55 `/BS` entries in `BB_test.pdf` are `/S /S` — solid.
 * It says in as many words: *"a dashed-line convention needs a fixture that
 * contains one"*, and that what we emit is *"untested-against-Revu"*.
 *
 * This is that fixture. Six Line markups were authored **in Bluebeam Revu 20**
 * on the reference VM (2026-08-19), one per entry in Revu's line-style menu, and
 * the file was brought back over the HTTP bridge unmodified. See
 * `REVU_INTEROP.md` target 3.
 *
 * ⚠ **These constants ARE the evidence, and must never be re-measured to make a
 * different file pass** (`ENVIRONMENT.md`). If they fail, either the fixture was
 * replaced or Revu changed — investigate, do not update.
 *
 * ⚠ Revu offers pattern line types too (Fenceline Circle/Square, Gas, Hot Water,
 * Zig Zag). Those are NOT simple dash arrays and are deliberately not covered
 * here; they would need appearance-stream comparison, not a `/D` read.
 */

/**
 * Revu 20's six dash styles at `/W 1`, in menu order.
 *
 * ⚠ Mapped to menu order by the `/L` coordinates of the authored lines, not
 * assumed from array order in the file: PDF writers are free to reorder
 * `/Annots`, and "the order I drew them" is not a fact the file records.
 */
const REVU_DASHES: Readonly<Record<string, readonly number[]>> = Object.freeze({
  "Dashed 1": [2, 2],
  "Dashed 2": [3, 3],
  "Dashed 3": [4, 4],
  "Dashed 4": [4, 3, 2, 3],
  "Dashed 5": [4, 3, 16, 3],
  "Dashed 6": [8, 4, 4, 4],
});

/** Every dash array on a Line annotation authored in this fixture. */
async function dashArrays(): Promise<number[][]> {
  const doc = await PDFDocument.load(new Uint8Array(readFileSync(BB_DASHES)));
  const out: number[][] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (String(a.get(PDFName.of("Subtype"))) !== "/Line") continue;
      const bs = a.lookup(PDFName.of("BS")) as PDFDict | undefined;
      if (!bs || String(bs.get(PDFName.of("S"))) !== "/D") continue;
      const d = bs.get(PDFName.of("D"));
      if (!d) continue;
      out.push(
        d
          .toString()
          .replace(/[[\]]/g, " ")
          .trim()
          .split(/\s+/)
          .map(Number),
      );
    }
  }
  return out;
}

test("⚠⚠ the fixture really contains six DASHED borders — the thing BB_test.pdf lacks", { skip: NO_FIX }, async () => {
  const arrays = await dashArrays();
  assert.equal(
    arrays.length,
    6,
    `expected six /S /D borders authored in Revu, found ${arrays.length}. ` +
      `If this is 0 the fixture is the wrong file — BB_test.pdf itself has no dashed border at all.`,
  );
});

test("⚠⚠ Revu 20's six dash arrays, as measured", { skip: NO_FIX }, async () => {
  const found = (await dashArrays()).map((a) => a.join(","));
  for (const [name, expected] of Object.entries(REVU_DASHES)) {
    assert.ok(
      found.includes(expected.join(",")),
      `Revu's ${name} should write /D [${expected.join(" ")}] — not found among [${found.join("] [")}]`,
    );
  }
});

/**
 * ⚠⚠ **NOT ONE OF OUR FIVE MATCHES ANY OF REVU'S SIX**, and this test records
 * that as a measured fact rather than fixing it.
 *
 * `pdfAnnots.ts:dashArrayFor` emits `[6,4]` dashed, `[1.5,3]` dotted,
 * `[6,3,1.5,3]` dashdot, `[12,5]` longdash, `[12,4,1.5,4]` longdashdot.
 *
 * ⚠ Aligning them is a PRODUCT DECISION, not a bug fix: the constants change
 * how markups **already issued in customer files** re-render, and `REVU_INTEROP.md`
 * target 4 warns against inventing a shape before watching what Revu does
 * (defect 23 is its monument). The owner decides. Until then this asserts the gap
 * exists, so it cannot be closed by accident and cannot be forgotten.
 */
test("⚠⚠ our dash arrays are NOT Revu's — recorded, awaiting a product decision", async () => {
  // ⚠⚠ READ FROM THE SOURCE, not copied into this file. A hardcoded copy of
  // our five arrays would go on agreeing with itself after `dashArrayFor`
  // changed — the test would keep passing while the fact it asserts stopped
  // being true. That is the failure mode this whole directory is written
  // against, so the numbers come out of `pdfAnnots.ts` itself.
  //
  // ⚠ Not gated on the fixture: it compares our source against constants
  // measured from Revu, so it is meaningful even where the PDF is absent.
  /**
   * ⚠⚠ **THEY MOVED, 2026-08-20.** The five arrays were written out in THREE
   * files — `pdfAnnots.ts`'s `dashArrayFor`, `exportPdf.ts`'s `dashFor` and
   * `MarkupRenderer.ts`'s `applyLineDash`, the last two saying so in comments —
   * and now live once in `render/dash.ts`. This scan followed them rather than
   * being relaxed: its reason for reading SOURCE is unchanged, and a copy in
   * this file would go on agreeing with itself after the real numbers changed.
   */
  const src = readFileSync(new URL("../render/dash.ts", import.meta.url), "utf8");
  const body = src.match(/const NAMED[\s\S]*?\}\);/)?.[0];
  assert.ok(body, "the NAMED dash table was renamed or removed — this test can no longer find our dash arrays");
  const OURS = [...body.matchAll(/:\s*\[([^\]]+)\]/g)].map((m) =>
    m[1].split(",").map((t) => Number(t.trim())),
  );
  assert.ok(OURS.length >= 5, `expected at least five dash styles in dashArrayFor, parsed ${OURS.length}`);
  const revu = new Set(Object.values(REVU_DASHES).map((a) => a.join(",")));
  const collisions = OURS.filter((o) => revu.has(o.join(","))).map((o) => `[${o.join(" ")}]`);
  assert.deepEqual(
    collisions,
    [],
    `one of our dash arrays now equals a Revu one (${collisions.join(", ")}). ` +
      `If that was deliberate, this test is the place the decision gets recorded — update it and say why.`,
  );

  /**
   * ⚠⚠ **And they must live in ONE place.** Three files held these numbers, two
   * of them admitting it in a comment — the shape that produced the arrowhead
   * floors, the cloud radius, the flag caption and `TEXT_PAD`. A second copy is
   * how "our arrays are not Revu's" could become true of one path and false of
   * another.
   */
  for (const [file, rel] of [["pdfAnnots.ts", "./pdfAnnots.ts"], ["exportPdf.ts", "./exportPdf.ts"],
                             ["MarkupRenderer.ts", "../render/MarkupRenderer.ts"]] as const) {
    const other = readFileSync(new URL(rel, import.meta.url), "utf8");
    // The tell is a literal pair from the table, scaled by `s` the way all
    // three copies wrote it.
    assert.doesNotMatch(other, /\[6 \* s, 4 \* s\]/, `${file} has its own copy of the dash arrays again`);
  }
});

/* ── Revu → Editor: what the import actually makes of them ───────────────── */

/**
 * ⚠⚠ **The half the measurement above cannot see.** Knowing what Revu WRITES
 * says nothing about what we make of it on the way in, and that is where the
 * round trip was losing information: `lineStyleOf` read `dashArray[0]` alone, so
 * a FOUR-element pattern was indistinguishable from a two-element one.
 *
 * The consequence, measured before the fix: all three of Revu's four-element
 * styles arrived as a plain `dashed`, and `dashdot` / `longdashdot` were
 * **unreachable from import** — two of our five line styles that no file from
 * any application could produce. A Revu dash-dot opened here and saved came back
 * a plain dash, which is the silent ink loss rule R5 exists to prevent.
 *
 * ⚠⚠ **THIS TABLE IS NOW ABOUT THE NAME, NOT THE INK.** Since `dashArray` is
 * carried (2026-08-20) a foreign pattern is re-emitted verbatim whatever it is
 * classified as, so a wrong row here is a wrong label in the properties dropdown
 * rather than a changed drawing. It is still worth asserting — the dropdown is
 * how a user finds out what they are looking at — but the stakes moved.
 *
 * ⚠ **`Dashed 6` moved from `dashdot` to `dashdash`.** `[8 4 4 4]` is a
 * long-short with no dot in it; before a sixth style existed it had to be
 * called a dash-dot, naming a mark the file does not contain. That was the
 * closest of five, not a match, and it is why the sixth was added.
 */
const IMPORTS_AS: Readonly<Record<string, string>> = Object.freeze({
  "Dashed 1": "dotted",
  "Dashed 2": "dashed",
  "Dashed 3": "dashed",
  "Dashed 4": "dashdot",
  "Dashed 5": "longdashdot",
  "Dashed 6": "dashdash",
});

test("⚠⚠ Revu's six dash styles import to the right shape, four-element ones included", { skip: NO_FIX }, async () => {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { markupsFromAnnots } = await import("../import/pdfAnnotImport.ts");
  const { enrichAnnot, readAnnotDicts } = await import("../import/annotDicts.ts");

  const bytes = new Uint8Array(readFileSync(BB_DASHES));
  const doc = await pdfjs.getDocument({ data: bytes, useSystemFonts: true }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const dicts = await readAnnotDicts(bytes);
  const view = page.view;

  const byArray = new Map(Object.entries(REVU_DASHES).map(([name, arr]) => [arr.join(","), name]));
  const seen = new Map<string, string>();
  let n = 0;
  for (const a of raw) {
    if ((a as { subtype?: string }).subtype !== "Line") continue;
    const d = (a as { borderStyle?: { dashArray?: number[] } }).borderStyle?.dashArray;
    const name = Array.isArray(d) ? byArray.get(d.join(",")) : undefined;
    if (!name) continue;
    // ⚠ The dict is looked up PER ANNOTATION by id, as `revuRoundTrip.test.ts`
    // does — `readAnnotDicts` returns a Map, not one annotation's entry.
    const id = (a as { id?: string }).id;
    const dict = id ? dicts.get(id) : undefined;
    const { markups } = markupsFromAnnots([enrichAnnot(a as object, dict)] as never, 0, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `d${n++}`,
      layerId: null,
    });
    seen.set(name, markups[0]?.lineStyle ?? "(not imported)");
  }

  assert.equal(seen.size, 6, `expected all six Revu styles in the fixture, matched ${seen.size}`);
  for (const [name, expected] of Object.entries(IMPORTS_AS)) {
    assert.equal(seen.get(name), expected, `Revu ${name} must import as ${expected}`);
  }
});

test("⚠⚠ dashdot and longdashdot are REACHABLE from import — they were not", { skip: NO_FIX }, () => {
  // The regression this pins: reading only `dashArray[0]` makes both styles
  // impossible to produce from any file, and nothing else in the suite would
  // notice, because BB_test.pdf has no dashed border at all to notice with.
  const reachable = new Set(Object.values(IMPORTS_AS));
  for (const style of ["dashdot", "longdashdot"]) {
    assert.ok(reachable.has(style), `${style} is unreachable from import again`);
  }
});

/* ── the ROUND TRIP: what Revu gets back ─────────────────────────────────── */

/**
 * ⚠⚠ **THE HALF NEITHER MEASUREMENT ABOVE COULD SEE.** Knowing what Revu writes,
 * and knowing what we make of it on the way in, still says nothing about what we
 * write back. Measured 2026-08-20, before the fix: **all six changed**, and two
 * of them collapsed onto one array —
 *
 * ```
 *   [2,2]      → [1.5,3]         [4,3,2,3]  → [6,3,1.5,3]  ┐ two visibly different
 *   [3,3]      → [6,4]           [8,4,4,4]  → [6,3,1.5,3]  ┘ Revu lines, one of ours
 *   [4,4]      → [6,4]           [4,3,16,3] → [12,4,1.5,4]
 * ```
 *
 * That is rule R5 failing — *we must not eat what we can model* — rather than a
 * convention we merely do not share, and it is why the fix is to CARRY the array
 * rather than to align our five with Revu's six. Aligning would re-render every
 * dashed markup in every existing file; carrying costs them nothing.
 */
test("⚠⚠ every Revu dash comes back EXACTLY — it used to come back as ours", { skip: NO_FIX }, async () => {
  const { markupsFromAnnots } = await import("../import/pdfAnnotImport.ts");
  const { enrichAnnot, readAnnotDicts } = await import("../import/annotDicts.ts");
  const { exportAnnotatedPdf } = await import("./exportPdf.ts");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

  const orig = new Uint8Array(readFileSync(BB_DASHES));
  const ab = orig.buffer.slice(orig.byteOffset, orig.byteOffset + orig.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const jd = await pdfjs.getDocument({ data: orig.slice() }).promise;
  const ms: Parameters<typeof exportAnnotatedPdf>[1] = [];
  for (let p = 1; p <= jd.numPages; p++) {
    const pg = await jd.getPage(p);
    const view = pg.view as number[];
    const raw = (await pg.getAnnotations({ intent: "display" })) as never[];
    const en = raw.map((x: { id?: string }) => {
      const d = x.id ? dicts.get(x.id) : undefined;
      return d ? enrichAnnot(x as never, d) : x;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en as never[], p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `m${p}_${n++}`,
      layerId: null,
    });
    ms.push(...markups);
  }
  await jd.loadingTask.destroy();

  const out = await exportAnnotatedPdf(ab, ms, { markupOutput: "annotations" });
  const before = (await dashArrays()).map((d) => d.join(",")).sort();
  const after = await dashArraysOf(new Uint8Array(out));
  assert.equal(before.length, 6, `the fixture no longer holds six dashes (${before.length})`);
  assert.deepEqual(after, before, "a Revu dash changed on the way back out — the ink is not what its author drew");

  /**
   * ⚠ And ONLY the foreign ones carry the key. If every markup gained a
   * `dashArray`, our own files would grow a field that repeats what `lineStyle`
   * already says — one more thing to keep in step, and the `lineStyle` dropdown
   * would be dead on markups we authored ourselves.
   */
  const carried = ms.filter((m) => (m as { dashArray?: number[] }).dashArray).length;
  assert.equal(carried, 6, `${carried} markups carry a dashArray, expected exactly the six foreign dashes`);
});

/** The same extraction as `dashArrays`, over bytes rather than the fixture. */
async function dashArraysOf(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const out: string[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (String(a.get(PDFName.of("Subtype"))) !== "/Line") continue;
      const bs = a.lookup(PDFName.of("BS")) as PDFDict | undefined;
      if (!bs || String(bs.get(PDFName.of("S"))) !== "/D") continue;
      const d = bs.get(PDFName.of("D"));
      if (!d) continue;
      out.push(d.toString().replace(/[[\]]/g, " ").trim().split(/\s+/).map(Number).join(","));
    }
  }
  return out.sort();
}

test("⚠⚠ OUR OWN dashed markup carries NO array — the control the fixture cannot give", async () => {
  /**
   * ⚠⚠ **Mutation found this gap.** The test above asserts exactly six markups
   * carry a `dashArray`, and `BB_dashes.pdf`'s only dashed markups ARE those
   * six — so carrying the array on EVERY dashed markup satisfies it just as
   * well as carrying it on the foreign ones. The count could not tell the two
   * apart, and the mutation passed.
   *
   * A markup of OURS is what distinguishes them: its array is one of our five,
   * so `isNamedDash` must suppress the key. Without that, every dashed markup we
   * author gains a field repeating what `lineStyle` already says — and the
   * `lineStyle` dropdown goes dead on our own drawings, because the carried
   * array wins.
   *
   * ⚠ Not gated on the fixture: it authors its own markup.
   */
  const { markupsFromAnnots } = await import("../import/pdfAnnotImport.ts");
  const { enrichAnnot, readAnnotDicts } = await import("../import/annotDicts.ts");
  const { exportAnnotatedPdf } = await import("./exportPdf.ts");
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

  const base = await PDFDocument.create();
  base.addPage([612, 792]);
  const blank = await base.save();
  const m = {
    id: "d", page: 0, layerId: null, type: "line", x1: 100, y1: 400, x2: 400, y2: 400,
    strokeColor: "#e5342a", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1,
    lineStyle: "dashed", author: "t", createdAt: 0, subject: "Line",
  } as unknown as Parameters<typeof exportAnnotatedPdf>[1][number];

  const out = await exportAnnotatedPdf(
    blank.buffer.slice(blank.byteOffset, blank.byteOffset + blank.byteLength) as ArrayBuffer,
    [m], { markupOutput: "annotations" },
  );
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const jd = await pdfjs.getDocument({ data: out.slice() }).promise;
  const pg = await jd.getPage(1);
  const view = pg.view as number[];
  const raw = (await pg.getAnnotations({ intent: "display" })) as never[];
  const en = raw.map((x: { id?: string }) => {
    const d = x.id ? dicts.get(x.id) : undefined;
    return d ? enrichAnnot(x as never, d) : x;
  });
  let n = 0;
  const { markups } = markupsFromAnnots(en as never[], 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `r${n++}`,
    layerId: null,
  });
  await jd.loadingTask.destroy();

  const back = markups[0] as unknown as { lineStyle: string; dashArray?: number[] };
  assert.ok(back, "our own dashed line did not come back at all");
  assert.equal(back.lineStyle, "dashed", "the named style was lost");
  assert.equal(
    back.dashArray,
    undefined,
    `our own dash came back carried as ${JSON.stringify(back.dashArray)} — the key is meant for FOREIGN patterns only`,
  );
});

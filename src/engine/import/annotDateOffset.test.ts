import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString } from "pdf-lib";
import { markupsFromAnnots } from "./pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { formatPdfDate, parsePdfDate } from "../pdfDate.ts";
import { fixtureAbsent, BB_TEST, BB_REPLIES } from "../testing/fixtures.ts";

const NO_BB = fixtureAbsent(BB_TEST);
const NO_REPLIES = fixtureAbsent(BB_REPLIES);

/**
 * **Every date Revu writes carries a UTC OFFSET, and we were dropping it.**
 *
 * ⚠⚠ Measured 2026-08-20 across the fixture store: **150 of 150** annotation
 * dates in `BB_test.pdf`, **8 of 8** in `BB_replies.pdf` and 168 in
 * `BB_tools.pdf` are of the form `D:20260725111918-07'00'`. Not one is bare UTC.
 *
 * `import/pdfAnnotImport.ts` matched only through the seconds and handed the
 * result to `Date.UTC`, so **every imported markup and every imported reply was
 * seven hours early** — the whole fixture store, and every Revu file a user
 * opens from a timezone that is not UTC.
 *
 * ⚠⚠ **THE CORRECT PARSER WAS ALREADY IN THIS CODEBASE, EXPORTED, WITH A
 * COMMENT NAMING THIS EXACT HAZARD.** `sign/signatures.ts` parses the offset
 * because otherwise *"`new Date(...)` reads `D:20250521145333-07'00'` as
 * `Invalid Date` and would silently drop every signing time in the FHES set"*.
 * It was written for signatures and never reused; two more copies were written
 * beside it, both wrong, and they diverged in silence.
 *
 * ⚠ **The handover called this "`pdfDate` is duplicated in two files".** It was
 * — and those two are the WRITERS, which are byte-identical and harmless. The
 * duplication that mattered was three PARSERS in a different shape, which no
 * search for the named one would ever reach. That is rule 7 of the startup
 * prompt, arriving for the eighth time.
 */

const txt = (v: unknown) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined);

/**
 * The instants Revu's own strings denote, parsed INDEPENDENTLY of the engine.
 *
 * ⚠ Written out by hand rather than imported, so this cannot agree with the
 * implementation by sharing its bug. `-07'00'` means the clock reading is seven
 * hours BEHIND UT, so UT is the reading plus seven.
 */
function expectedInstant(s: string): number | undefined {
  const m = /^D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:([+-])(\d{2})'(\d{2})')?/.exec(s);
  if (!m) return undefined;
  const base = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (!m[7]) return base;
  const off = (+m[8] * 60 + +m[9]) * 60_000;
  return m[7] === "+" ? base - off : base + off;
}

/**
 * Raw `/CreationDate` **and** `/M` strings, by `/NM`, straight out of the file.
 *
 * ⚠ Both, because the importer reads `creationDate ?? modificationDate` and
 * pdf.js does not surface a `/CreationDate` for every subtype. An earlier
 * version of this test compared only against `/CreationDate` and failed by ONE
 * SECOND on a markup that had legitimately fallen back to `/M` — Revu's `/M`
 * trails its own creation by the seconds spent typing, which is exactly the
 * measurement the previous session withdrew an "edited" marker over. A one
 * second difference is that; a seven hour one is the bug.
 */
async function rawDates(path: string): Promise<Map<string, string[]>> {
  const b = new Uint8Array(readFileSync(path));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const out = new Map<string, string[]>();
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      if (!a) continue;
      const nm = txt(a.lookup(PDFName.of("NM")));
      if (!nm) continue;
      const both = [txt(a.lookup(PDFName.of("CreationDate"))), txt(a.lookup(PDFName.of("M")))]
        .filter((x): x is string => !!x);
      if (both.length) out.set(nm, both);
    }
  }
  return out;
}

/** Import a page the way the app does. */
async function importPage(path: string, pageNum: number) {
  const bytes = new Uint8Array(readFileSync(path));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(pageNum);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const annots = raw.map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  let n = 0;
  const { markups } = markupsFromAnnots(annots as never, pageNum - 1, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `d${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();
  return markups as unknown as { id: string; nm?: string; createdAt: number; replies?: { createdAt: number }[] }[];
}

test("⚠⚠ every annotation date in the fixtures carries an OFFSET — else this file is vacuous", { skip: NO_BB }, async () => {
  const dates = [...(await rawDates(BB_TEST)).values()].flat();
  assert.ok(dates.length >= 50, `only ${dates.length} dated annotations — the scan found nothing`);
  const offset = dates.filter((d) => /[+-]\d{2}'\d{2}'$/.test(d));
  assert.equal(offset.length, dates.length,
    `${dates.length - offset.length} of ${dates.length} dates are bare UTC — the premise here changed`);
  // ⚠ And the offset must be NON-ZERO, or dropping it would be harmless and
  // every assertion below would pass against the bug it exists to catch.
  assert.ok(dates.some((d) => !/[+-]00'00'$/.test(d)), "every offset is zero — this cannot detect a dropped offset");
});

test("⚠⚠ an imported markup's date is the instant Revu wrote, not seven hours early", { skip: NO_BB }, async () => {
  const raw = await rawDates(BB_TEST);
  const markups = await importPage(BB_TEST, 1);
  assert.ok(markups.length >= 10, `only ${markups.length} markups imported — vacuous`);
  let checked = 0;
  for (const m of markups) {
    const nm = (m as { nm?: string }).nm ?? m.id;
    const strs = raw.get(nm);
    if (!strs) continue;
    const want = strs.map(expectedInstant).filter((x): x is number => x !== undefined);
    if (!want.length) continue;
    checked++;
    assert.ok(want.includes(m.createdAt),
      `${nm}: imported as ${new Date(m.createdAt).toISOString()}, which is none of the annotation's own ` +
        `dates [${strs.join(", ")}] — off by ` +
        want.map((w) => `${((m.createdAt - w) / 3600000).toFixed(2)}h`).join(" / "));
  }
  assert.ok(checked >= 5, `matched only ${checked} markups to a raw date — the comparison is vacuous`);
});

test("⚠⚠ …and a REPLY's date too — the half last session's date fix did not reach", { skip: NO_REPLIES }, async () => {
  /**
   * ⚠ The previous session made a reply's `/CreationDate` and `/M` SURVIVE a
   * save, which they did not. Both halves were needed and only one was seen:
   * the value being carried was already seven hours out when it was read.
   */
  const raw = [...(await rawDates(BB_REPLIES)).values()].flat();
  const want = raw.map(expectedInstant).filter((x): x is number => x !== undefined).sort((a, b) => a - b);
  assert.ok(want.length >= 4, `only ${want.length} dated annotations in the reply fixture`);
  const markups = await importPage(BB_REPLIES, 1);
  const got: number[] = [];
  for (const m of markups) {
    got.push(m.createdAt);
    for (const r of m.replies ?? []) got.push(r.createdAt);
  }
  got.sort((a, b) => a - b);
  assert.ok(got.length >= 4, `imported ${got.length} dated things from the reply fixture`);
  for (const t of got) {
    assert.ok(want.includes(t),
      `an imported date ${new Date(t).toISOString()} matches no date in the file — nearest offsets: ` +
        want.map((w) => `${((t - w) / 3600000).toFixed(2)}h`).slice(0, 4).join(", "));
  }
});

test("⚠⚠ what we WRITE names its zone — an unzoned date is a reader's local time", () => {
  /**
   * ⚠⚠ **This test exists because a mutation found nothing.** Deleting the `Z`
   * from `formatPdfDate` left 28 tests green across the date, signature and XFDF
   * suites — because our own parser treats a missing zone as UT, so the round
   * trip through ourselves still works and nothing notices.
   *
   * It is not harmless. §7.9.4 makes the zone optional and a reader that
   * assumes LOCAL time is conforming, so an unzoned date is a file that means
   * something different in Denver than it does in London. That is the same
   * class of defect this whole file is about, pointed the other way: we would be
   * writing the ambiguity instead of misreading it.
   *
   * ⚠ Asserted as "round-trips AND is explicit", not just "round-trips" — the
   * round trip alone is what the mutation already passed.
   */
  const t = Date.UTC(2026, 7, 20, 18, 20, 57);
  const wrote = formatPdfDate(t);
  assert.match(wrote, /Z$/, `we wrote ${wrote}, which does not name a zone`);
  assert.equal(parsePdfDate(wrote), t, `${wrote} does not read back as the instant it was made from`);
  // ⚠ Non-vacuity: the SAME string without its zone must parse to the same
  // instant through our parser, which is precisely why the round trip cannot
  // detect this and why the explicit assertion above is the one doing the work.
  assert.equal(parsePdfDate(wrote.replace(/Z$/, "")), t,
    "our parser now distinguishes a missing zone — the reasoning in this comment needs re-checking");
  // ⚠ And seconds must survive: a formatter that dropped them would still end
  // in Z and still round-trip to a *different* instant.
  assert.ok(wrote.includes("182057"), `${wrote} lost its seconds`);
});

test("⚠⚠ ONE parser, and one formatter — the duplication that hid the bug", () => {
  /**
   * ⚠⚠ **A scan for the SHAPE, in every shape it has taken.** The handover named
   * two copies of `pdfDate`; there were also three of `parsePdfDate`, which no
   * search for the first would reach. This fails on a fourth of either.
   *
   * ⚠ It scans SOURCE because the failure is a second definition that nothing
   * at run time can observe — both copies work, they just disagree.
   */
  const dir = new URL("../", import.meta.url);
  const files = [
    "export/pdfAnnots.ts", "export/xfdf.ts", "import/pdfAnnotImport.ts", "sign/signatures.ts", "pdfDate.ts",
  ];
  let defs = 0;
  for (const f of files) {
    const src = readFileSync(new URL(f, dir), "utf8");
    defs += (src.match(/^(export )?function (format|parse)?[pP]df[dD]ate\b/gm) ?? []).length;
  }
  assert.equal(defs, 2, `${defs} definitions of a PDF-date helper across the engine; there must be exactly 2 (format + parse), both in pdfDate.ts`);
  const home = readFileSync(new URL("pdfDate.ts", dir), "utf8");
  assert.match(home, /export function formatPdfDate\b/, "formatPdfDate is not in the shared module");
  assert.match(home, /export function parsePdfDate\b/, "parsePdfDate is not in the shared module");
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream, degrees } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { pageTextRuns, replaceTextRun, replaceTextRunInFont } from "./pageText.ts";
// ⚠ For the one test that calls the walker as REDACTION does — with no options.
import { walk } from "../redaction/textWalker.ts";
import { operations, tokenize } from "../redaction/contentTokens.ts";
import { metricsForFont } from "../redaction/fontMetrics.ts";

/**
 * `spec.md` §45.1 — Edit page text in place.
 *
 * ⚠⚠ The oracle is pdf.js — where IT places each text item, and what IT reads — not
 * this module's own arithmetic, which is what is under test.
 */

const LIB = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))));

/** A page with raw `content` over a non-embedded Helvetica /F1 (WinAnsi). */
async function helveticaPage(content: string | string[], opts: { rotate?: number; forms?: Record<string, string>; pages?: number } = {}) {
  const d = await PDFDocument.create();
  const font = d.context.register(d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const xobjects: Record<string, unknown> = {};
  for (const [name, body] of Object.entries(opts.forms ?? {})) {
    const form = d.context.stream(body, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Matrix: [1, 0, 0, 1, 30, 40], Resources: { Font: { F1: font } } });
    xobjects[name] = d.context.register(form);
  }
  for (let p = 0; p < (opts.pages ?? 1); p++) {
    const page = d.addPage([612, 792]);
    page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: font }, XObject: xobjects as Record<string, never> }));
    const parts = Array.isArray(content) ? content : [content];
    const refs = parts.map((c) => d.context.register(d.context.stream(c)));
    page.node.set(PDFName.of("Contents"), refs.length === 1 ? refs[0] : d.context.obj(refs));
    if (opts.rotate) page.setRotation(degrees(opts.rotate));
  }
  return d.save();
}

/** pdf.js's items: text, and their origin in CANONICAL space (y-up, rotation applied). */
async function itemsOf(bytes: Uint8Array, pageNo = 1) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await doc.getPage(pageNo);
  const vp = page.getViewport({ scale: 1 });
  const items = ((await page.getTextContent()).items as { str: string; transform: number[] }[])
    .filter((i) => i.str.trim())
    .map((i) => {
      const [x, y] = vp.convertToViewportPoint(i.transform[4], i.transform[5]);
      return { str: i.str, x, y: vp.height - y };
    });
  await doc.loadingTask.destroy();
  return items;
}

const load = (b: Uint8Array) => PDFDocument.load(b, { updateMetadata: false });
const LINE = "BT /F1 12 Tf 72 700 Td [(SHEET A-101)] TJ [-8000 (REV 3)] TJ ET";

test("⚠⚠ runs are listed with their text, and each box starts where pdf.js places the text", async () => {
  const bytes = await helveticaPage(LINE);
  const r = pageTextRuns(await load(bytes), 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.runs.map((x) => x.text), ["SHEET A-101", "REV 3"]);
  const items = await itemsOf(bytes);
  for (const run of r.runs) {
    const it = items.find((i) => i.str.includes(run.text!.slice(0, 3)))!;
    assert.ok(Math.abs(run.box.minX - it.x) < 0.5, `${run.text}: box x ${run.box.minX} vs pdf.js ${it.x}`);
    assert.ok(run.box.minY <= it.y && it.y <= run.box.maxY, `${run.text}: baseline ${it.y} inside ${run.box.minY}..${run.box.maxY}`);
  }
  assert.equal(r.runs[0].size, 12);
  assert.equal(r.runs[0].fontName, "Helvetica", "the font's own name, not the resource key /F1");
});

test("⚠ on a ROTATED page the boxes are in canonical space — still where pdf.js puts the text", async () => {
  const bytes = await helveticaPage(LINE, { rotate: 90 });
  const r = pageTextRuns(await load(bytes), 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  const it = (await itemsOf(bytes)).find((i) => i.str.includes("SHE"))!;
  const b = r.runs[0].box;
  assert.ok(b.minX - 0.5 <= it.x && it.x <= b.maxX + 0.5 && b.minY - 0.5 <= it.y && it.y <= b.maxY + 0.5, `pdf.js origin ${it.x},${it.y} in box ${JSON.stringify(b)}`);
  assert.ok(b.maxY - b.minY > b.maxX - b.minX, "the run reads vertically on the rotated sheet");
});

async function replaceAndMeasure(bytes: Uint8Array, text: string, run = 0) {
  const before = await itemsOf(bytes);
  const doc = await load(bytes);
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok);
  if (!r.ok) throw new Error();
  const result = replaceTextRun(doc, r.runs[run].ref, text);
  const out = await doc.save();
  return { result, before, after: await itemsOf(out), out };
}

test("⚠⚠⚠ replacing a run: the new text reads back, and the text after it does not move (≤ 0.1 pt)", async () => {
  const { result, before, after } = await replaceAndMeasure(await helveticaPage(LINE), "SHEET A-1010 (REVISED)");
  assert.deepEqual(result, { ok: true, before: "SHEET A-101", after: "SHEET A-1010 (REVISED)" });
  assert.ok(after.some((i) => i.str.includes("A-1010 (REVISED)")), JSON.stringify(after));
  const [b, a] = [before, after].map((l) => l.find((i) => i.str.includes("REV 3"))!);
  assert.ok(Math.abs(a.x - b.x) <= 0.1, `REV 3: ${b.x} → ${a.x}`);
});

test("⚠ character spacing (Tc) is honoured — a longer string with 2 Tc still leaves the next run in place", async () => {
  const { result, before, after } = await replaceAndMeasure(await helveticaPage("BT /F1 12 Tf 2 Tc 72 700 Td [(A-101)] TJ 0 Tc [-8000 (REV 3)] TJ ET"), "A-10199");
  assert.equal(result.ok, true);
  const [b, a] = [before, after].map((l) => l.find((i) => i.str.includes("REV"))!);
  assert.ok(Math.abs(a.x - b.x) <= 0.1, `REV: ${b.x} → ${a.x}`);
});

test("Tj, ' and \" are rewritten as TJ that still do what the original did", async () => {
  for (const [content, next] of [
    // ⚠ The gap before END keeps pdf.js from merging it with MID into one item.
    ["BT /F1 12 Tf 14 TL 72 700 Td (TOP) Tj (MID) ' [-8000 (END)] TJ ET", "END"],
    ['BT /F1 12 Tf 14 TL 72 700 Td (TOP) Tj 0 1 (MID) " 0 Tc [-8000 (END)] TJ ET', "END"],
  ] as const) {
    const { result, before, after } = await replaceAndMeasure(await helveticaPage(content), "MIDDLE", 1);
    assert.equal(result.ok, true, content);
    assert.ok(after.some((i) => i.str.includes("MIDDLE")), `${content}: ${JSON.stringify(after)}`);
    const [b, a] = [before, after].map((l) => l.find((i) => i.str.includes(next))!);
    assert.ok(Math.abs(a.x - b.x) <= 0.1 && Math.abs(a.y - b.y) <= 0.1, `${content}: ${next} ${b.x},${b.y} → ${a.x},${a.y}`);
  }
});

test("⚠⚠ text INSIDE a form XObject is found, placed through the form's matrix, and editable", async () => {
  const bytes = await helveticaPage("q 1 0 0 1 10 5 cm /Fm1 Do Q", { forms: { Fm1: "BT /F1 10 Tf 100 300 Td (ROOM 101) Tj ET" } });
  const r = pageTextRuns(await load(bytes), 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.runs.length, 1);
  assert.equal(r.runs[0].text, "ROOM 101");
  assert.ok(r.runs[0].ref.form !== null);
  const it = (await itemsOf(bytes)).find((i) => i.str.includes("ROOM"))!;
  assert.ok(Math.abs(r.runs[0].box.minX - it.x) < 0.5, `form text x ${r.runs[0].box.minX} vs pdf.js ${it.x} (100 + form 30 + cm 10 = 140)`);
  const { result, after } = await replaceAndMeasure(bytes, "ROOM 102");
  assert.equal(result.ok, true);
  const moved = after.find((i) => i.str.includes("ROOM 102"))!;
  assert.ok(moved && Math.abs(moved.x - it.x) < 0.1, "the edited text is where the original was");
});

test("⚠⚠ a form drawn on SEVERAL pages is refused — editing it would change every sheet", async () => {
  const bytes = await helveticaPage("/Fm1 Do", { forms: { Fm1: "BT /F1 10 Tf 100 300 Td (TITLE) Tj ET" }, pages: 2 });
  const doc = await load(bytes);
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok && r.runs[0].pages === 2, "the run knows it is on 2 pages");
  if (!r.ok) return;
  const res = replaceTextRun(doc, r.runs[0].ref, "TITLE 2");
  assert.equal(res.ok, false);
  assert.match((res as { reason: string }).reason, /drawn on 2 pages/);
});

test("a page whose content is SEVERAL streams: edited once, and everything else on it survives", async () => {
  const bytes = await helveticaPage(["BT /F1 12 Tf 72 700 Td (FIRST) Tj ET", "BT /F1 12 Tf 72 600 Td (SECOND) Tj ET"]);
  const { result, after } = await replaceAndMeasure(bytes, "2ND", 1);
  assert.equal(result.ok, true);
  assert.deepEqual(after.map((i) => i.str), ["FIRST", "2ND"]);
});

test("⚠⚠ a subset font refuses a character it never drew, by name — and accepts its own characters", async () => {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const f = await d.embedFont(LIB, { subset: true });
  d.addPage([612, 792]).drawText("SHEET A-101", { font: f, x: 72, y: 700, size: 12 });
  const bytes = await d.save();
  const doc = await load(bytes);
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  const run = r.runs.find((x) => x.text === "SHEET A-101")!;
  assert.ok(run, JSON.stringify(r.runs.map((x) => x.text)));
  assert.deepEqual(replaceTextRun(doc, run.ref, "SHEET A-201"), { ok: false, reason: "the font has no glyph for some characters", missing: ["2"] });
  const ok = replaceTextRun(doc, run.ref, "SHEET A-110");
  assert.equal(ok.ok, true);
  assert.ok((await itemsOf(await doc.save())).some((i) => i.str.includes("A-110")));
});

test("⚠⚠ a run with a code that cannot be read is NULL — never the text with a character left out", async () => {
  const d = await PDFDocument.create();
  const font = d.context.register(
    d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: { Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: [47, PDFName.of("g47")] } }),
  );
  const page = d.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: font } }));
  page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream("BT /F1 12 Tf 72 700 Td (1/2) Tj ET")));
  const r = pageTextRuns(await load(await d.save()), 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.runs[0].text, null, "not \"12\"");
});

test("⚠⚠ …and the same through a /ToUnicode map with no entry for a drawn code — the FHES shape", async () => {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const f = await d.embedFont(LIB, { subset: true });
  d.addPage([612, 792]).drawText("1/2", { font: f, x: 72, y: 700, size: 12 });
  const doc = await load(await d.save());
  // Remove the mapping for "/" (U+002F) from the font's CMap, leaving the glyph drawn.
  let removed = 0;
  for (const [ref, o] of doc.context.enumerateIndirectObjects()) {
    if (!(o instanceof PDFDict) || !o.has(PDFName.of("ToUnicode"))) continue;
    const tuRef = o.get(PDFName.of("ToUnicode"));
    const tu = doc.context.lookup(tuRef) as PDFRawStream;
    const text = new TextDecoder("latin1").decode(decodePDFRawStream(tu).decode());
    const cut = text.split("\n").filter((l) => !/<002[fF]>\s*$/.test(l.trim()) && !/<[0-9A-Fa-f]+>\s*<[0-9A-Fa-f]+>\s*<002[fF]>/.test(l)).join("\n");
    removed += text.length - cut.length;
    doc.context.assign(tuRef as never, doc.context.stream(cut));
    void ref;
  }
  assert.ok(removed > 0, "the fixture really removed a mapping");
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.runs.map((x) => x.text), [null], "not \"12\"");
});

/* ── path 2: another font ─────────────────────────────────────────────────── */

async function subsetSheet() {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const f = await d.embedFont(LIB, { subset: true });
  const page = d.addPage([612, 792]);
  page.drawText("SHEET A-101 REV 3", { font: f, x: 72, y: 700, size: 1 });
  // One text object: the sheet number, then a far-off label in the same subset font.
  const key = [...page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict).asMap().keys()][0].asString();
  const h = (t: string) => f.encodeText(t).toString();
  page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream(`BT ${key} 12 Tf 2 Tc 72 700 Td [${h("SHEET A-101")}] TJ 0 Tc [-8000 ${h("REV 3")}] TJ ET`)));
  return d.save();
}

test("⚠⚠⚠ path 2: text the subset cannot draw goes in ANOTHER font — read back whole, and the next run stays put", async () => {
  const bytes = await subsetSheet();
  const before = await itemsOf(bytes);
  const doc = await load(bytes);
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  const run = r.runs.find((x) => x.text === "SHEET A-101")!;
  assert.equal(replaceTextRun(doc, run.ref, "SHEET A-201").ok, false, "CONTROL: path 1 refuses — the subset has no 2");
  // ⚠ LONGER than the original, so compensation has work to do (same length measured ~0).
  const res = await replaceTextRunInFont(doc, run.ref, "SHEET A-2019", LIB);
  assert.deepEqual(res, { ok: true, before: "SHEET A-101", after: "SHEET A-2019" });
  const out = await doc.save();
  const after = await itemsOf(out);
  // ⚠ Whitespace dropped: with 2 Tc pdf.js reads letter-spaced text as "S H E E T".
  assert.match(after.map((i) => i.str).join("").replace(/\s/g, ""), /SHEETA-2019/, JSON.stringify(after));
  const [b, a] = [before, after].map((l) => l.find((i) => i.str.includes("REV"))!);
  assert.ok(Math.abs(a.x - b.x) <= 0.1, `REV 3 (with 2 Tc on the edited run): ${b.x} → ${a.x}`);
  // …and the page still lists both runs, the edited one readable.
  const again = pageTextRuns(await load(out), 0);
  assert.ok(again.ok && again.runs.some((x) => x.text === "SHEET A-2019") && again.runs.some((x) => x.text === "REV 3"), JSON.stringify(again.ok && again.runs.map((x) => x.text)));
});

test("path 2 refuses a character the chosen font lacks too, and changes nothing", async () => {
  const doc = await load(await subsetSheet());
  const r = pageTextRuns(doc, 0);
  if (!r.ok) throw new Error();
  const run = r.runs.find((x) => x.text === "SHEET A-101")!;
  const res = await replaceTextRunInFont(doc, run.ref, "SHEET ☃", LIB);
  assert.deepEqual(res, { ok: false, reason: "the chosen font has no glyph for some characters", missing: ["☃"] });
  const still = pageTextRuns(doc, 0);
  assert.ok(still.ok && still.runs.some((x) => x.text === "SHEET A-101"), "the page is unchanged");
});

/* ── path 2 INSIDE a form XObject ─────────────────────────────────────────── */

/**
 * A subset font used only inside a form, and ⚠ the page's own resources hold NO font
 * at all — so a new font added to the wrong dictionary cannot be read back.
 */
async function subsetForm(pages = 1) {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const f = await d.embedFont(LIB, { subset: true });
  const seed = d.addPage([612, 792]);
  seed.drawText("SHEET A-101 REV 3", { font: f, x: 72, y: 700, size: 1 }); // seeds the subset's glyphs
  const fonts = seed.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
  const [fontKey, fontRef] = [...fonts.asMap().entries()][0];
  const h = (t: string) => f.encodeText(t).toString();
  const body = `BT /${fontKey.asString().slice(1)} 12 Tf 2 Tc 100 300 Td [${h("SHEET A-101")}] TJ 0 Tc [-8000 ${h("REV 3")}] TJ ET`;
  const form = d.context.register(
    d.context.stream(body, {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 612, 792],
      Matrix: [1, 0, 0, 1, 30, 40],
      Resources: { Font: { [fontKey.asString().slice(1)]: fontRef } },
    }),
  );
  const xobjects: Record<string, unknown> = { Fm1: form };
  for (let p = 0; p < pages; p++) {
    const page = p === 0 ? seed : d.addPage([612, 792]);
    page.node.set(PDFName.of("Resources"), d.context.obj({ XObject: xobjects as Record<string, never> }));
    page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream("q 1 0 0 1 10 5 cm /Fm1 Do Q")));
  }
  return d.save();
}

/** The Font dictionaries of every form XObject, and of every page, by name. */
function fontNames(doc: PDFDocument) {
  const names = (r: PDFDict | undefined) =>
    [...(r?.lookupMaybe(PDFName.of("Font"), PDFDict)?.asMap().keys() ?? [])].map((k) => k.asString());
  const forms = doc.context
    .enumerateIndirectObjects()
    .map(([, o]) => o)
    .filter((o): o is PDFRawStream => o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype"))?.toString() === "/Form")
    .flatMap((o) => names(o.dict.lookupMaybe(PDFName.of("Resources"), PDFDict)));
  return { forms, pages: doc.getPages().flatMap((p) => names(p.node.Resources())) };
}

test("⚠⚠⚠ path 2 inside a FORM: the new font goes in the FORM's resources, and the text reads back where pdf.js puts it", async () => {
  const bytes = await subsetForm();
  const before = await itemsOf(bytes);
  assert.ok(before.some((i) => i.str.includes("REV")), JSON.stringify(before));
  const doc = await load(bytes);
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  const run = r.runs.find((x) => x.text === "SHEET A-101")!;
  assert.ok(run.ref.form !== null, "the run is inside the form");
  assert.equal(replaceTextRun(doc, run.ref, "SHEET A-201").ok, false, "CONTROL: path 1 refuses — the subset has no 2");
  const res = await replaceTextRunInFont(doc, run.ref, "SHEET A-2019", LIB);
  assert.deepEqual(res, { ok: true, before: "SHEET A-101", after: "SHEET A-2019" });
  const out = await doc.save();
  const after = await itemsOf(out);
  assert.match(after.map((i) => i.str).join("").replace(/\s/g, ""), /SHEETA-2019/, JSON.stringify(after));
  // ⚠ The x is the form's matrix (30) plus the page's cm (10) plus 100 — read from pdf.js,
  // which is also the instrument that would show the font failing to resolve.
  // ⚠ The FIRST item, not one whose text matches: with 2 Tc pdf.js splits the run in three.
  assert.ok(Math.abs(after[0].x - 140) < 0.5, `edited run starts at x ${after[0].x}, expected 140 (form 30 + cm 10 + 100)`);
  const [b, a] = [before, after].map((l) => l.find((i) => i.str.includes("REV"))!);
  assert.ok(Math.abs(a.x - b.x) <= 0.1, `REV 3 after a form edit with 2 Tc: ${b.x} → ${a.x}`);
  // ⚠⚠ WHERE the font landed: in the form's own Font dictionary, not the page's.
  const where = fontNames(await load(out));
  assert.ok(where.forms.some((n) => n.startsWith("/EdT")), `form fonts ${JSON.stringify(where.forms)}`);
  assert.ok(!where.pages.some((n) => n.startsWith("/EdT")), `the page's fonts gained nothing: ${JSON.stringify(where.pages)}`);
});

test("⚠⚠ path 2 refuses a form drawn on SEVERAL pages, and adds no font while refusing", async () => {
  const doc = await load(await subsetForm(2));
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.runs.map((x) => x.text), ["SHEET A-101", "REV 3"]);
  const res = await replaceTextRunInFont(doc, r.runs[0].ref, "SHEET A-2019", LIB);
  assert.deepEqual(res, {
    ok: false,
    reason: "this text is part of a block drawn on 2 pages, and editing it here would change all of them",
  });
  const where = fontNames(await load(await doc.save()));
  assert.ok(!where.forms.some((n) => n.startsWith("/EdT")) && !where.pages.some((n) => n.startsWith("/EdT")), JSON.stringify(where));
});

/* ── a string that ends mid-character ────────────────────────────────────── */

/**
 * A 2-byte CMap and a literal string of an ODD length — `docs/FHES_BLOCK_A.md` §1(B).
 * ⚠ It must be a LITERAL string: a hex string cannot carry an odd byte count, because
 * it pads its last nibble.
 */
async function midCharacterPage(odd: boolean) {
  const d = await PDFDocument.create();
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
4 beginbfchar <0041> <0041> <0042> <0042> <004F> <004F> <004B> <004B> endbfchar
endcmap end end`;
  const tu = d.context.register(d.context.stream(cmap));
  const font = d.context.register(
    d.context.obj({
      Type: "Font",
      Subtype: "Type0",
      BaseFont: "Odd",
      Encoding: "Identity-H",
      ToUnicode: tu,
      DescendantFonts: [
        d.context.obj({
          Type: "Font",
          Subtype: "CIDFontType2",
          BaseFont: "Odd",
          CIDSystemInfo: d.context.obj({ Registry: "Adobe", Ordering: "Identity", Supplement: 0 }),
          DW: 600,
        }),
      ],
    }),
  );
  const page = d.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: font } }));
  // ⚠ `odd` is the only difference: "A" plus a STRAY BYTE (three bytes under a two-byte
  // CMap) against the same text whole. The control shares the font, the CMap and the
  // page, so a refusal can only be about the bytes.
  // ⚠ `odd` is the only difference in the FIRST block: "A" plus a stray byte against
  // the same text whole. ⚠⚠ The SECOND block is identical in both and is the point of
  // the fixture — `BT` resets the text and line matrices, so the damage must stop there.
  const run = odd ? "(\\000A\\000)" : "(\\000A\\000B)";
  page.node.set(
    PDFName.of("Contents"),
    d.context.register(
      d.context.stream(`BT /F1 12 Tf 72 700 Td (\\000A\\000B) Tj ${run} Tj ET BT /F1 12 Tf 72 640 Td (\\000O\\000K) Tj ET`),
    ),
  );
  return d.save();
}

test("⚠⚠ a string that ends MID-CHARACTER refuses its own TEXT BLOCK, and the rest of the sheet still reads", async () => {
  const doc = await load(await midCharacterPage(true));
  const r = pageTextRuns(doc, 0);
  // ⚠ The page is NOT refused — that is the walker's default, which redaction keeps.
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) return;
  // ⚠ TWO entries, not three: the bad string itself measures NO glyphs, so it lists as
  // no run at all — what is left is the "AB" beside it in the same block, now null.
  assert.deepEqual(r.runs.map((x) => x.text), [null, "OK"], JSON.stringify(r.runs.map((x) => x.text)));
  // ⚠⚠ BOTH runs of the bad block are refused, including the one BEFORE the bad string:
  // the pen stopped advancing there, so what follows cannot be compensated.
  assert.deepEqual(
    replaceTextRun(doc, r.runs[0].ref, "AA"),
    { ok: false, reason: "a string drawn in /F1 has 3 bytes for 2-byte codes, so this block of text cannot be measured" },
  );
  // …and the second block, after the BT that resets the matrices, edits normally.
  // ⚠ "KO": the CMap maps only A, B, O and K — a replacement needing any other letter
  // would be refused for a DIFFERENT reason, which would prove nothing here.
  assert.equal(replaceTextRun(doc, r.runs[1].ref, "KO").ok, true);
});

test("⚠ THE CONTROL — the same font and CMap with an EVEN string reads and edits", async () => {
  const doc = await load(await midCharacterPage(false));
  const r = pageTextRuns(doc, 0);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) return;
  // ⚠ Three: the first block draws "AB" twice when nothing is malformed.
  assert.deepEqual(r.runs.map((x) => x.text), ["AB", "AB", "OK"]);
  assert.equal(replaceTextRun(doc, r.runs[0].ref, "BA").ok, true);
});

test("⚠⚠⚠ REDACTION still refuses the whole page — the two answers are not interchangeable", async () => {
  const doc = await load(await midCharacterPage(true));
  const page = doc.getPage(0);
  const bytes = decodePDFRawStream(doc.context.lookup(page.node.get(PDFName.of("Contents"))) as PDFRawStream).decode();
  const fonts = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
  // The walker as REDACTION calls it: no options.
  const plain = walk([...operations(tokenize(bytes))], (name) => {
    const f = fonts.lookupMaybe(PDFName.of(name), PDFDict);
    return f ? metricsForFont(doc.context, f) : { ok: false, reason: `no font /${name}` };
  });
  assert.equal(plain.ok, false);
  if (plain.ok) return;
  assert.match(plain.reason, /this page cannot be redacted by this build/, plain.reason);
});

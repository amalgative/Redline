import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDict, PDFDocument, PDFName, degrees } from "pdf-lib";
import { FHES, fixtureAbsent } from "../testing/fixtures.ts";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { measureReflow, pageTextLines, paragraphText, proposeParagraph, reflowParagraph, reflowParagraphBytes, reflowParagraphBytesInFont, type PageTextLine } from "./paragraph.ts";

const LIB = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))));

/**
 * `spec.md` §45.2 — Edit Paragraph.
 *
 * ⚠⚠ The oracle is pdf.js — what IT reads and where IT places each item — not this module's
 * arithmetic. The fixture is the shape `docs/SPIKE_REFLOW.md` measured on a real set: every
 * line ONE `TJ` of single-glyph strings with kerning between them, a hanging first line,
 * uneven leading, an x-scale in the text matrix and a scaled CTM.
 */

const L1 = "1. PROVIDE FIRE RESISTANT CLOSURE AT ALL GAPS";
const L2 = "AROUND PENETRATING DUCTS AND PIPES AT ALL FIRE";
const L3 = "RATED WALLS.";
const BEFORE = `${L1} ${L2} ${L3}`;

const esc = (c: string) => (c === "(" || c === ")" || c === "\\" ? `\\${c}` : c);
/** `[(A) 12 (B) -7 …]` — one string per glyph, a kerning number between each. */
const perGlyph = (t: string) => `[${[...t].map((c, i) => `(${esc(c)})${i % 2 ? " -7" : " 12"}`).join("")}]`;

interface NoteOpts {
  /** Extra content drawn after the text object, inside the same q…Q (pre-CTM coordinates). */
  below?: string;
  /** Replaces the three paragraph lines' drawing (still inside BT, after the first Tm). */
  body?: string;
  rotate?: number;
  crop?: [number, number, number, number];
  /** Draw the whole note inside a form XObject placed by a /Matrix and a `cm`. */
  inForm?: boolean;
  /** Pages drawing it (a shared form when `inForm`). */
  pages?: number;
  image?: boolean;
  /**
   * A SECOND text object elsewhere on the page whose string ends mid-character (three bytes
   * under a two-byte CMap). Edit Text refuses only that block; Erase — redaction's reader —
   * refuses the whole PAGE, because it cannot know what it missed.
   */
  oddBlock?: boolean;
}

const BODY = `${perGlyph(L1)} TJ 6 -7.14 Td ${perGlyph(L2)} TJ 7.02 TL T* ${perGlyph(L3)} TJ`;
/** What FOLLOWS the paragraph in the same text object: beside its last line, and below it. */
const AFTER = `[-26000 (TAIL)] TJ 0 -40 Td [(BELOW)] TJ`;

async function note(o: NoteOpts = {}): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  const f1 = d.context.register(d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const f2 = d.context.register(d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica-Bold", Encoding: "WinAnsiEncoding" }));
  // F1b is the SAME object under another name; F1c a second object saying the same thing.
  const f1c = d.context.register(d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const fonts: Record<string, unknown> = { F1: f1, F2: f2, F1b: f1, F1c: f1c };
  if (o.oddBlock) {
    const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfchar <0041> <0041> endbfchar
endcmap end end`;
    fonts.F3 = d.context.register(
      d.context.obj({
        Type: "Font",
        Subtype: "Type0",
        BaseFont: "Odd",
        Encoding: "Identity-H",
        ToUnicode: d.context.register(d.context.stream(cmap)),
        DescendantFonts: [d.context.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: "Odd", CIDSystemInfo: d.context.obj({ Registry: "Adobe", Ordering: "Identity", Supplement: 0 }), DW: 600 })],
      }),
    );
  }
  const xobjects: Record<string, unknown> = {};
  if (o.image) {
    const img = d.context.stream(new Uint8Array([0, 0, 0]), { Type: "XObject", Subtype: "Image", Width: 1, Height: 1, ColorSpace: "DeviceRGB", BitsPerComponent: 8 });
    xobjects.Im1 = d.context.register(img);
  }
  const odd = o.oddBlock ? " BT /F3 12 Tf 72 60 Td (\\000A\\000) Tj ET" : "";
  const text = `q 2 0 0 2 0 0 cm BT /F1 5 Tf 0.99 0 0 1 50 300 Tm ${o.body ?? BODY} ${AFTER} ET ${o.below ?? ""} Q${odd}`;
  let content = text;
  if (o.inForm) {
    const form = d.context.stream(text, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Matrix: [1, 0, 0, 1, 20, 30], Resources: { Font: fonts as Record<string, never>, XObject: xobjects as Record<string, never> } });
    xobjects.Fm1 = d.context.register(form);
    content = "q 1 0 0 1 -10 -10 cm /Fm1 Do Q";
  }
  for (let p = 0; p < (o.pages ?? 1); p++) {
    const page = d.addPage([612, 792]);
    page.node.set(PDFName.of("Resources"), d.context.obj({ Font: fonts as Record<string, never>, XObject: xobjects as Record<string, never> }));
    page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream(content)));
    if (o.crop) page.setCropBox(...o.crop);
    if (o.rotate) page.setRotation(degrees(o.rotate));
  }
  return d.save();
}

const load = (b: Uint8Array) => PDFDocument.load(b, { updateMetadata: false });

/** pdf.js's text items in CANONICAL space: text, origin, and how far the text runs. */
async function itemsOf(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const items = ((await page.getTextContent()).items as { str: string; transform: number[]; width: number }[])
    .filter((i) => i.str.trim())
    .map((i) => {
      const [x, y] = vp.convertToViewportPoint(i.transform[4], i.transform[5]);
      return { str: i.str, x, y: vp.height - y, width: i.width };
    });
  await doc.loadingTask.destroy();
  return items;
}
const where = (items: Awaited<ReturnType<typeof itemsOf>>, s: string) => {
  const it = items.find((i) => i.str.includes(s));
  assert.ok(it, `pdf.js found no “${s}” among ${JSON.stringify(items.map((i) => i.str))}`);
  return it!;
};

async function linesOf(bytes: Uint8Array): Promise<PageTextLine[]> {
  const r = pageTextLines(await load(bytes), 0);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) throw new Error();
  return r.lines;
}
const idOf = (lines: PageTextLine[], starts: string) => {
  const l = lines.find((x) => x.text?.startsWith(starts));
  assert.ok(l, `no line starting “${starts}” among ${JSON.stringify(lines.map((x) => x.text))}`);
  return l!.id;
};
/** The proposed paragraph around the line starting `starts`. */
async function paragraphOf(bytes: Uint8Array, starts = "AROUND") {
  const lines = await linesOf(bytes);
  const ids = proposeParagraph(lines, idOf(lines, starts));
  return { lines, ids, picked: ids.map((id) => lines.find((l) => l.id === id)!) };
}

test("⚠⚠ a LINE is whole show operations on a baseline — the per-glyph TJ reads as one line of text", async () => {
  const lines = await linesOf(await note());
  assert.deepEqual(
    lines.map((l) => l.text).sort(),
    [L1, L2, L3, "TAIL", "BELOW"].sort(),
    "five lines: the note's three, the text beside its last line (too far to be the same line), and the text below",
  );
  const [a, b] = [lines.find((l) => l.text === L1)!, lines.find((l) => l.text === L2)!];
  assert.ok(b.x0 - a.x0 > 10, `the first line HANGS left of the body (${a.x0} vs ${b.x0})`);
  assert.equal(a.fontName, "Helvetica");
  assert.ok(Math.abs(a.size - 10) < 0.01, `5 pt under a 2× CTM is 10 pt on the page (${a.size})`);
});

test("⚠ the proposal joins the HANGING first line, from any line of the note — and nothing else", async () => {
  const bytes = await note();
  for (const start of ["1. PROVIDE", "AROUND", "RATED"]) {
    const { picked } = await paragraphOf(bytes, start);
    assert.deepEqual(picked.map((l) => l.text), [L1, L2, L3], `clicked “${start}”`);
  }
  const { picked } = await paragraphOf(bytes);
  assert.equal(paragraphText(picked), BEFORE, "one flowing text: lines trimmed and joined by a single space");
  // A line that is not part of a paragraph proposes only itself.
  assert.deepEqual((await paragraphOf(bytes, "TAIL")).picked.map((l) => l.text), ["TAIL"]);
});

const EDITED = "1. PROVIDE AND INSTALL FIRE RESISTANT CLOSURE AT ALL GAPS AROUND PENETRATING DUCTS AND PIPES AT ALL FIRE RATED WALLS.";

async function reflowed(bytes: Uint8Array, text: string, starts = "AROUND") {
  const before = await itemsOf(bytes);
  const { ids, picked } = await paragraphOf(bytes, starts);
  const doc = await load(bytes);
  const r = reflowParagraph(doc, 0, ids, text);
  const out = await doc.save();
  return { r, before, after: r.ok ? await itemsOf(out) : before, out, picked };
}
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
/**
 * The paragraph's items after a reflow, in READING order: everything that is not the text
 * beside or below it.
 * ⚠ Reading order is top-to-bottom only on an unrotated sheet. `axis` says which way the
 * lines step (taken from two ORIGINAL lines), so a rotated page is read the way it reads.
 */
type Items = Awaited<ReturnType<typeof itemsOf>>;
const stepOf = (before: Items) => {
  const [a, b] = [where(before, "1."), where(before, "AROUND")];
  return Math.abs(a.y - b.y) >= Math.abs(a.x - b.x) ? { key: "y" as const, dir: Math.sign(b.y - a.y) } : { key: "x" as const, dir: Math.sign(b.x - a.x) };
};
const paraItems = (items: Items, axis: { key: "x" | "y"; dir: number } = { key: "y", dir: -1 }) =>
  items.filter((i) => !/TAIL|BELOW|OBSTACLE|BESIDE/.test(i.str)).sort((p, q) => (p[axis.key] - q[axis.key]) * axis.dir);

test("⚠⚠ re-wrapped: pdf.js reads the new text, every line starts at its ORIGINAL line's origin, none passes the measure", async () => {
  const { r, before, after } = await reflowed(await note(), EDITED);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.equal(r.linesBefore, 3);
  assert.equal(r.linesAfter, 3, "two more words still fit three lines here");
  const now = paraItems(after);
  assert.equal(now.length, 3, `three lines of text: ${JSON.stringify(now.map((i) => i.str))}`);
  assert.equal(norm(now.map((i) => i.str).join(" ")), EDITED, "pdf.js reads the new paragraph");
  const was = [where(before, "1."), where(before, "AROUND"), where(before, "RATED")];
  now.forEach((it, k) => {
    assert.ok(Math.abs(it.x - was[k].x) < 0.1 && Math.abs(it.y - was[k].y) < 0.1, `line ${k + 1} origin ${it.x},${it.y} vs original ${was[k].x},${was[k].y}`);
  });
  // The measure is the furthest any ORIGINAL line reached.
  const right = Math.max(...[where(before, "1."), where(before, "AROUND")].map((i) => i.x + i.width));
  for (const it of now) assert.ok(it.x + it.width <= right + 0.2, `“${it.str}” ends at ${it.x + it.width}, past the measure ${right}`);
  assert.notEqual(now[0].str.trim(), L1, "the control: the first line really changed");
});

test("⚠⚠ what FOLLOWS the paragraph does not move — beside its last line (the pen) and below it (the line matrix)", async () => {
  const { r, before, after } = await reflowed(await note(), EDITED);
  assert.ok(r.ok);
  for (const s of ["TAIL", "BELOW"]) {
    const [a, b] = [where(before, s), where(after, s)];
    assert.ok(Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1, `${s} moved: ${a.x},${a.y} → ${b.x},${b.y}`);
  }
});

test("⚠⚠ text drawn straight AFTER the first line's operation stays put — the pen is put back, not just the line", async () => {
  // SIDE is positioned by the PEN after line 1's `TJ` (a TJ number, no Td/Tm). The new lines
  // are written right there with `Tm`s; unless the pen is walked back along the restored
  // line, SIDE lands wherever the last new line ended.
  const body = `${perGlyph(L1)} TJ [-9000 (SIDE)] TJ 6 -7.14 Td ${perGlyph(L2)} TJ 7.02 TL T* ${perGlyph(L3)} TJ`;
  const bytes = await note({ body });
  const lines = await linesOf(bytes);
  assert.ok(lines.some((l) => l.text === "SIDE"), "the fixture: SIDE is its own line");
  const ids = proposeParagraph(lines, idOf(lines, "AROUND"));
  const before = await itemsOf(bytes);
  const doc = await load(bytes);
  const r = reflowParagraph(doc, 0, ids, "1. PROVIDE CLOSURE AT ALL GAPS.");
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const after = await itemsOf(await doc.save());
  for (const s of ["SIDE", "TAIL", "BELOW"]) {
    const [a, b] = [where(before, s), where(after, s)];
    assert.ok(Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1, `${s} moved: ${a.x},${a.y} → ${b.x},${b.y}`);
  }
});

test("⚠ a new line is drawn at the paragraph's own SCALE — the same words are as wide as they were", async () => {
  // Line 1 re-typed as itself (the break is typed, so the wrap cannot move it). The original
  // was kerned ~1% tighter than the font's own advances; a dropped matrix scale would make it
  // half as wide, a doubled one twice.
  const { r, before, after } = await reflowed(await note(), `${L1}\nRATED WALLS.`);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  const [was, now] = [where(before, "1."), where(after, "1.")];
  assert.equal(norm(now.str), L1);
  assert.ok(Math.abs(now.width / was.width - 1) < 0.03, `line 1 was ${was.width} wide and is now ${now.width}`);
});

test("⛔⛔ a line's own TRAILING SPACE is not an obstacle — every FHES line ends with one", async () => {
  // The real file refused every edit, even one that shortened the note: the band a longer
  // line claims started at the last INK, and the one glyph in it was the line's own space.
  const sp = (t: string) => perGlyph(`${t} `);
  const body = `${sp(L1)} TJ 6 -7.14 Td ${sp(L2)} TJ 7.02 TL T* ${sp(L3)} TJ`;
  const bytes = await note({ body });
  const { ids, picked } = await paragraphOf(bytes);
  assert.ok(picked.every((l) => l.text!.endsWith(" ")), "the fixture: every line carries a trailing space");
  assert.ok(picked.every((l) => l.xEnd > l.x1 + 1), "…which reaches past the last ink");
  const text = `${L1}\nAROUND PENETRATING DUCTS AND PIPES AT ALL\nRATED WALLS AND FLOORS AND ROOFS.`;
  const doc = await load(bytes);
  const m = measureReflow(doc, 0, ids, text);
  assert.ok(m.ok && m.claims.length >= 1, "the fixture: line 3 reaches further than it did, so there IS a band to check");
  const r = await reflowParagraphBytes(bytes, 0, ids, text);
  assert.ok(r.ok, r.ok ? "" : `refused over its own trailing space: ${r.reason}`);
});

test("⚠ trailing spaces do not widen the measure — the right edge is the last INK", async () => {
  const plain = (await linesOf(await note())).find((l) => l.text === L2)!;
  const padded = `${perGlyph(L1)} TJ 6 -7.14 Td ${perGlyph(`${L2}        `)} TJ 7.02 TL T* ${perGlyph(L3)} TJ`;
  const line = (await linesOf(await note({ body: padded }))).find((l) => l.text?.startsWith("AROUND"))!;
  assert.ok(line.text!.endsWith("    "), "the fixture: the line really carries trailing spaces");
  assert.ok(Math.abs(line.x1 - plain.x1) < 0.01, `right edge ${line.x1} with trailing spaces, ${plain.x1} without`);
});

test("FEWER lines leaves the rest empty, and what follows still does not move", async () => {
  const { r, before, after } = await reflowed(await note(), "1. PROVIDE CLOSURE AT ALL GAPS.");
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.linesAfter, 1);
  assert.deepEqual(paraItems(after).map((i) => norm(i.str)), ["1. PROVIDE CLOSURE AT ALL GAPS."]);
  for (const s of ["TAIL", "BELOW"]) {
    const [a, b] = [where(before, s), where(after, s)];
    assert.ok(Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1, `${s} moved`);
  }
});

test("a typed line break is kept as a line break", async () => {
  const { r, after } = await reflowed(await note(), "1. PROVIDE CLOSURE.\nSEE A-601.");
  assert.ok(r.ok);
  assert.deepEqual(paraItems(after).map((i) => norm(i.str)), ["1. PROVIDE CLOSURE.", "SEE A-601."]);
});

test("⚠ the same on a ROTATED, CROPPED page and INSIDE A FORM placed by a /Matrix and a cm", async () => {
  for (const o of [{ rotate: 90, crop: [10, 20, 590, 760] as [number, number, number, number] }, { inForm: true }, { inForm: true, rotate: 270 }]) {
    const { r, before, after } = await reflowed(await note(o), EDITED);
    assert.ok(r.ok, `${JSON.stringify(o)}: ${r.ok ? "" : r.reason}`);
    const now = paraItems(after, stepOf(before));
    assert.equal(norm(now.map((i) => i.str).join(" ")), EDITED, JSON.stringify(o));
    const first = where(before, "1.");
    const got = now.find((i) => i.str.startsWith("1."))!;
    assert.ok(Math.abs(got.x - first.x) < 0.1 && Math.abs(got.y - first.y) < 0.1, `${JSON.stringify(o)}: first line at ${got.x},${got.y}, was ${first.x},${first.y}`);
    for (const s of ["TAIL", "BELOW"]) {
      const [a, b] = [where(before, s), where(after, s)];
      assert.ok(Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1, `${JSON.stringify(o)}: ${s} moved`);
    }
  }
});

test("lines shown by Tj, by ' and by \" are emptied and what follows stays put", async () => {
  // `'` and `"` move to the next line THEMSELVES, and `"` sets Tw and Tc — the emptied
  // operation must still do both.
  const body = `(${L1}) Tj 7.14 TL 6 -7.14 Td (${L2}) Tj 7.02 TL 0 0 (${L3}) "`;
  const { r, before, after } = await reflowed(await note({ body }), EDITED);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(norm(paraItems(after).map((i) => i.str).join(" ")), EDITED);
  for (const s of ["TAIL", "BELOW"]) {
    const [a, b] = [where(before, s), where(after, s)];
    assert.ok(Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1, `${s} moved: ${a.x},${a.y} → ${b.x},${b.y}`);
  }
});

/* ── the empty-space rule ────────────────────────────────────────────────── */

const LONGER = `${EDITED} COORDINATE WITH THE MECHANICAL AND PLUMBING DRAWINGS BEFORE CLOSING ANY WALL.`;

test("⚠⚠ MORE lines are written into EMPTY space — the extra line continues at the last step", async () => {
  const bytes = await note();
  const { ids } = await paragraphOf(bytes);
  const r = await reflowParagraphBytes(bytes, 0, ids, LONGER);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.ok(r.linesAfter > 3, `the fixture really grows (${r.linesAfter} lines)`);
  const now = paraItems(await itemsOf(r.bytes));
  assert.equal(norm(now.map((i) => i.str).join(" ")), LONGER);
  // Lines 2→3 step 7.02 × the 2× CTM; line 4 continues at that step, at the body's edge.
  assert.ok(Math.abs(now[2].y - now[3].y - 14.04) < 0.1, `step to the extra line: ${now[2].y - now[3].y}`);
  assert.ok(Math.abs(now[3].x - now[2].x) < 0.1, "the extra line starts at the body's left edge");
});

test("⛔⛔ …and REFUSED over text, over a stroked line and over an image — each on its own — leaving nothing written", async () => {
  // Line 4's baseline is at y = 278.82 in the q-scaled space (557.64 on the page).
  // ⚠ The text obstacle is NOT aligned with the note's body (x 124 against 111.9, more than
  // one size out). Aligned, at the note's own leading, it IS the note's next line as far as
  // anyone can tell — the proposal takes it into the paragraph, and there is no collision.
  // The first version of this fixture did exactly that and the edit was, rightly, written.
  const cases: Record<string, NoteOpts> = {
    text: { below: "BT /F1 5 Tf 62 278.82 Td (OBSTACLE) Tj ET" },
    "a stroked line": { below: "0.5 w 56 280 m 90 280 l S" },
    "an image": { below: "q 20 0 0 4 60 278 cm /Im1 Do Q", image: true },
  };
  for (const [what, o] of Object.entries(cases)) {
    const bytes = await note(o);
    const { ids, picked } = await paragraphOf(bytes);
    assert.equal(picked.length, 3, `over ${what}: the fixture's obstacle must NOT have been proposed as a line of the note`);
    const r = await reflowParagraphBytes(bytes, 0, ids, LONGER);
    assert.equal(r.ok, false, `over ${what} it was written anyway`);
    if (r.ok) continue;
    assert.match(r.reason, /needs \d+ more lines? than it has, and the space it would run into is not empty/, what);
    assert.ok((r.overBy ?? 0) >= 1, what);
    // ⚠ The control: the SAME obstacle does not refuse an edit that stays inside the note.
    const fits = await reflowParagraphBytes(bytes, 0, ids, EDITED);
    assert.ok(fits.ok, `over ${what}, an edit that needs no new space was refused: ${fits.ok ? "" : fits.reason}`);
  }
});

test("⛔ UNKNOWN IS NOT FREE: on a page Erase cannot read, an edit that needs new space is refused — and one that does not is written", async () => {
  // Elsewhere on the sheet a string ends mid-character. Edit Text refuses only that block, so
  // the note is still listed and editable; redaction's reader refuses the whole PAGE, so
  // nobody can say what is in the space below the note.
  const bytes = await note({ oddBlock: true });
  const { ids, picked } = await paragraphOf(bytes);
  assert.equal(picked.length, 3, "the note is still listed on a page with one unreadable block");
  const grow = await reflowParagraphBytes(bytes, 0, ids, LONGER);
  assert.equal(grow.ok, false, "written into space nobody could vouch for");
  if (!grow.ok) assert.match(grow.reason, /is not empty/);
  // ⚠ The control: the same edit on the same sheet WITHOUT the bad block is written (tested
  // above), and here an edit that claims no new space still goes through.
  const stay = await reflowParagraphBytes(bytes, 0, ids, "1. PROVIDE CLOSURE.");
  assert.ok(stay.ok, stay.ok ? "" : stay.reason);
});

test("⛔ a kept line that re-wraps LONGER is refused when it would run over what is drawn beside it", async () => {
  // TAIL sits beside the note's short last line, INSIDE the measure this time.
  const body = `${perGlyph(L1)} TJ 6 -7.14 Td ${perGlyph(L2)} TJ 7.02 TL T* ${perGlyph(L3)} TJ`;
  const bytes = await note({ body: `${body} [-9000 (BESIDE)] TJ` });
  const lines = await linesOf(bytes);
  assert.ok(lines.some((l) => l.text === "BESIDE"), "the fixture: BESIDE is its own line, not part of the note's last line");
  const ids = proposeParagraph(lines, idOf(lines, "AROUND"));
  // Three lines still (the breaks are typed, so the wrap cannot add a fourth), but the last
  // one now reaches where BESIDE is.
  // ⚠ Line 2 is typed one word SHORTER than the original: the original was kerned tighter
  // than the font's own advances, so the very same words set plain are a point too wide for
  // the measure and wrap — which is the paragraph working, and would make this four lines.
  const text = `${L1}\nAROUND PENETRATING DUCTS AND PIPES AT ALL\nRATED WALLS AND FLOORS AND ROOFS.`;
  const doc = await load(bytes);
  const m = measureReflow(doc, 0, ids, text);
  assert.ok(m.ok && m.linesAfter === 3, `the fixture: still three lines (${JSON.stringify(m)})`);
  const r = await reflowParagraphBytes(bytes, 0, ids, text);
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /a line would run over something drawn beside the paragraph/);
  // ⚠ The control: with nothing beside it, the very same edit is written.
  const clear = await note();
  const ok = await reflowParagraphBytes(clear, 0, (await paragraphOf(clear)).ids, text);
  assert.ok(ok.ok, ok.ok ? "" : ok.reason);
});

test("⚠ the check never finds the paragraph's OWN old ink — an edit that only shortens lines is not 'over' anything", async () => {
  const bytes = await note();
  const { ids } = await paragraphOf(bytes);
  const doc = await load(bytes);
  const m = measureReflow(doc, 0, ids, "1. PROVIDE CLOSURE.");
  assert.ok(m.ok);
  if (m.ok) assert.deepEqual(m.claims, [], "no new ink beyond the old: nothing to check");
  const grow = measureReflow(doc, 0, ids, LONGER);
  assert.ok(grow.ok && grow.claims.length >= 1, "the growing edit DOES claim space (the control)");
});

/* ── refusals ────────────────────────────────────────────────────────────── */

async function refusal(o: NoteOpts, text = EDITED, pick?: (lines: PageTextLine[]) => string[]) {
  const bytes = await note(o);
  const lines = await linesOf(bytes);
  const ids = pick ? pick(lines) : lines.filter((l) => l.text !== "TAIL" && l.text !== "BELOW").map((l) => l.id);
  const doc = await load(bytes);
  const r = reflowParagraph(doc, 0, ids, text);
  const untouched = Buffer.from(await doc.save()).equals(Buffer.from(await (await load(bytes)).save()));
  return { r, untouched };
}

test("⛔ what v1 refuses, each in words, leaving the file untouched", async () => {
  const cases: [string, NoteOpts, RegExp, string?][] = [
    ["two fonts", { body: `${perGlyph(L1)} TJ 6 -7.14 Td /F2 5 Tf ${perGlyph(L2)} TJ /F1 5 Tf 7.02 TL T* ${perGlyph(L3)} TJ` }, /more than one font/],
    ["two sizes", { body: `${perGlyph(L1)} TJ 6 -7.14 Td /F1 5.4 Tf ${perGlyph(L2)} TJ /F1 5 Tf 7.02 TL T* ${perGlyph(L3)} TJ` }, /more than one size/],
    ["spacing", { body: `${perGlyph(L1)} TJ 6 -7.14 Td 0.4 Tc ${perGlyph(L2)} TJ 0 Tc 7.02 TL T* ${perGlyph(L3)} TJ` }, /spaced or drawn differently/],
    ["colour", { body: `${perGlyph(L1)} TJ 6 -7.14 Td 1 0 0 rg ${perGlyph(L2)} TJ 0 g 7.02 TL T* ${perGlyph(L3)} TJ` }, /changes colour part-way/],
    ["a shared form", { inForm: true, pages: 2 }, /drawn on 2 pages/],
    ["a missing glyph", {}, /no glyph/, "1. PROVIDE → CLOSURE"],
    ["a word wider than the measure", {}, /wider than the paragraph/, `1. ${"W".repeat(80)}`],
    ["…and when it is the FIRST word", {}, /wider than the paragraph/, "W".repeat(80)],
  ];
  for (const [what, o, re, text] of cases) {
    const { r, untouched } = await refusal(o, text);
    assert.equal(r.ok, false, `${what}: it was written`);
    if (!r.ok) assert.match(r.reason, re, what);
    assert.ok(untouched, `${what}: a refusal changed the file`);
  }
  const missing = await refusal({}, "1. PROVIDE → CLOSURE");
  assert.deepEqual(!missing.r.ok && missing.r.missing, ["→"], "the missing character is NAMED");
});

test("⚠⚠ a font RESOURCE NAME is not the font — one font under several names is one font", async () => {
  // pdf-lib names a resource per drawText call: the probe's first real paragraph arrived as
  // four names for one Helvetica and was refused as "more than one font".
  for (const [what, second, third] of [["the same object under another name", "F1b", "F1b"], ["a second object saying the same thing", "F1c", "F1b"]] as const) {
    const body = `${perGlyph(L1)} TJ 6 -7.14 Td /${second} 5 Tf ${perGlyph(L2)} TJ /${third} 5 Tf 7.02 TL T* ${perGlyph(L3)} TJ /F1 5 Tf`;
    const { r, after } = await reflowed(await note({ body }), EDITED);
    assert.ok(r.ok, `${what}: ${r.ok ? "" : r.reason}`);
    assert.equal(norm(paraItems(after).map((i) => i.str).join(" ")), EDITED, what);
  }
});

test("⛔ text drawn at an angle is its own line, is never proposed into a paragraph, and is refused", async () => {
  const angled = `${BODY} ET BT /F1 5 Tf 0 1 -1 0 40 200 Tm (UPWARD TEXT) Tj`;
  const bytes = await note({ body: angled });
  const lines = await linesOf(bytes);
  const up = lines.find((l) => l.text === "UPWARD TEXT")!;
  assert.ok(up.angled);
  assert.ok(Math.abs(up.size - 10) < 0.01, `a turned line still has its size (${up.size}) — measured along its own "up", where d is 0`);
  assert.deepEqual(proposeParagraph(lines, up.id), [up.id]);
  const r = reflowParagraph(await load(bytes), 0, [up.id], "SIDEWAYS");
  assert.ok(!r.ok && /at an angle/.test(r.reason));
});

test("⛔ lines in two different streams are refused, and so is a stale selection", async () => {
  // The same note on the page AND in a form: one line from each.
  const d = await PDFDocument.create();
  const f1 = d.context.register(d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }));
  const form = d.context.register(d.context.stream("BT /F1 10 Tf 72 500 Td (IN THE FORM) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Resources: { Font: { F1: f1 } } }));
  const page = d.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: f1 }, XObject: { Fm1: form } }));
  page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream("BT /F1 10 Tf 72 514 Td (ON THE PAGE) Tj ET /Fm1 Do")));
  const bytes = await d.save();
  const lines = await linesOf(bytes);
  assert.equal(lines.length, 2);
  const r = reflowParagraph(await load(bytes), 0, lines.map((l) => l.id), "ONE PARAGRAPH");
  assert.ok(!r.ok && /more than one block/.test(r.reason), r.ok ? "written" : r.reason);
  const stale = reflowParagraph(await load(bytes), 0, ["page#9999"], "X");
  assert.ok(!stale.ok && /changed after the paragraph was picked/.test(stale.reason));
});

test("⛔ a paragraph with a character that cannot be read is refused — never edited around it", async () => {
  const d = await PDFDocument.create();
  const font = d.context.register(
    d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: { Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: [47, PDFName.of("g47")] } }),
  );
  const page = d.addPage([612, 792]);
  page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: font } }));
  page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream("BT /F1 10 Tf 14 TL 72 700 Td (USE 1/2 INCH BOARD) Tj T* (AT ALL WALLS) Tj ET")));
  const bytes = await d.save();
  const lines = await linesOf(bytes);
  assert.equal(lines.find((l) => l.ops.length && l.text === null)?.text, null, "the line with the unreadable code reads as null, not as “USE 12 INCH BOARD”");
  assert.equal(paragraphText(lines), null);
  const r = reflowParagraph(await load(bytes), 0, lines.map((l) => l.id), "USE 5/8 INCH BOARD AT ALL WALLS");
  assert.ok(!r.ok && /can't be read/.test(r.reason), r.ok ? "written" : r.reason);
});

test("⚠ a gap with NO space character still reads as a space — a CAD exporter may never draw one", async () => {
  // Words placed by TJ numbers alone: 600/1000 × 5 pt × 0.99 × 2 = 5.9 pt, over a quarter of the size.
  const body = `[(USE) -600 (TYPE) -600 (X) -600 (BOARD)] TJ 7 TL T* [(AT) -600 (ALL) -600 (WALLS)] TJ`;
  const lines = await linesOf(await note({ body }));
  assert.deepEqual(lines.filter((l) => !/TAIL|BELOW/.test(l.text ?? "")).map((l) => l.text), ["USE TYPE X BOARD", "AT ALL WALLS"]);
  // ⚠ The control: ordinary kerning is NOT a space.
  const tight = await linesOf(await note({ body: `[(US) -40 (E)] TJ` }));
  assert.ok(tight.some((l) => l.text === "USE"), JSON.stringify(tight.map((l) => l.text)));
});

test("⚠⚠ lines set TIGHT are not obstacles to one another — the check reads a copy with the paragraph emptied", async () => {
  // Leading 4.6 at size 5: the line above's descenders reach into the band a longer line 2
  // would be checked over. They are the paragraph's OWN ink, about to be emptied.
  const body = `${perGlyph("A SHORT FIRST LINE OF THE NOTE THAT IS LONG ENOUGH TO SET A MEASURE gjpqy")} TJ 4.6 TL T* ${perGlyph("gjpqy SHORT")} TJ T* ${perGlyph("gjpqy THIRD LINE OF THE NOTE WITH DESCENDERS gjpqy")} TJ`;
  const bytes = await note({ body });
  const lines = await linesOf(bytes);
  const ids = proposeParagraph(lines, idOf(lines, "gjpqy SHORT"));
  assert.equal(ids.length, 3);
  const text = "A SHORT FIRST LINE OF THE NOTE THAT IS LONG ENOUGH\ngjpqy SHORT BUT NOW MUCH LONGER gjpqy\ngjpqy THIRD LINE OF THE NOTE";
  const doc = await load(bytes);
  const m = measureReflow(doc, 0, ids, text);
  assert.ok(m.ok && m.linesAfter === 3 && m.claims.length >= 1, `the fixture: line 2 reaches further than it did (${JSON.stringify(m)})`);
  const r = await reflowParagraphBytes(bytes, 0, ids, text);
  assert.ok(r.ok, r.ok ? "" : `refused over its own neighbouring lines: ${r.reason}`);
});

/* ── the real drawing set ────────────────────────────────────────────────── */

const NO_FHES = fixtureAbsent(FHES);

test("⛔⛔ FHES: a real general note is re-wrapped, pdf.js reads it, and every OTHER character on the sheet is where it was", { skip: NO_FHES }, async () => {
  // Sheet 2's note 18 — four lines, a hanging number, ~230 single-glyph strings, every line
  // ending in a space character. The synthetic fixture above was built from this shape, and
  // still missed the trailing space until the real file refused every edit.
  const bytes = new Uint8Array(readFileSync(FHES));
  const page = 1;
  const listed = pageTextLines(await load(bytes.slice()), page);
  assert.ok(listed.ok, listed.ok ? "" : listed.reason);
  if (!listed.ok) return;
  const hit = listed.lines.find((l) => l.text?.includes("PROVIDE FIRE RESISTANT CLOSURE"));
  assert.ok(hit, "note 18 is on sheet 2");
  const ids = proposeParagraph(listed.lines, hit!.id);
  const picked = ids.map((id) => listed.lines.find((l) => l.id === id)!);
  assert.equal(picked.length, 4, `the proposal is the note's four lines: ${JSON.stringify(picked.map((l) => l.text))}`);
  assert.ok(picked[0].text!.startsWith("18. PROVIDE"), "…the hanging first line among them");
  assert.ok(picked[0].x0 < picked[1].x0 - picked[0].rsize, "…and it really hangs");
  const before = paragraphText(picked)!;
  const after = before.replace("PROVIDE FIRE RESISTANT CLOSURE", "PROVIDE AND INSTALL FIRE RESISTANT CLOSURE");
  assert.notEqual(after, before);

  const r = await reflowParagraphBytes(bytes, page, ids, after);
  assert.ok(r.ok, r.ok ? "" : r.reason);
  if (!r.ok) return;

  // pdf.js, on the sheet before and after.
  const items = async (b: Uint8Array) => {
    const doc = await pdfjs.getDocument({ data: b.slice(), verbosity: 0 }).promise;
    const pg = await doc.getPage(page + 1);
    const out = ((await pg.getTextContent()).items as { str: string; transform: number[] }[])
      .filter((i) => i.str.trim())
      .map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5] }));
    await doc.loadingTask.destroy();
    return out;
  };
  const [was, now] = [await items(bytes), await items(r.bytes)];
  // The note's box, a little generous; this sheet is unrotated, so user space is canonical.
  const box = {
    x0: Math.min(...picked.map((l) => l.box.minX)) - 2,
    x1: Math.max(...picked.map((l) => l.box.maxX)) + 2,
    y0: Math.min(...picked.map((l) => l.box.minY)) - 2,
    y1: Math.max(...picked.map((l) => l.box.maxY)) + 2,
  };
  const inside = (i: { x: number; y: number }) => i.x >= box.x0 && i.x <= box.x1 && i.y >= box.y0 && i.y <= box.y1;
  const key = (i: { str: string; x: number; y: number }) => `${i.str}@${i.x.toFixed(1)},${i.y.toFixed(1)}`;
  const [elseWas, elseNow] = [was.filter((i) => !inside(i)).map(key).sort(), now.filter((i) => !inside(i)).map(key).sort()];
  assert.ok(elseWas.length > 500, `the control: the rest of the sheet is a real population (${elseWas.length} items)`);
  assert.deepEqual(elseNow, elseWas, "something outside the note moved, appeared or vanished");
  // …and inside it, the new words — read by pdf.js, whitespace aside.
  const noteNow = now.filter(inside).sort((p, q) => q.y - p.y || p.x - q.x).map((i) => i.str).join("").replace(/\s+/g, "");
  assert.ok(noteNow.includes("PROVIDEANDINSTALLFIRERESISTANTCLOSURE"), `pdf.js reads: ${noteNow.slice(0, 160)}`);
  assert.ok(!was.filter(inside).map((i) => i.str).join("").replace(/\s+/g, "").includes("ANDINSTALL"), "the control: it was not there before");
  // And this app's own reader agrees with what was typed.
  const again = pageTextLines(await load(r.bytes), page);
  assert.ok(again.ok);
  if (!again.ok) return;
  const h2 = again.lines.find((l) => l.text?.startsWith("18. PROVIDE AND INSTALL"))!;
  assert.equal(norm(paragraphText(proposeParagraph(again.lines, h2.id).map((id) => again.lines.find((l) => l.id === id)!))!), norm(after));
});

test("reflowParagraphBytesInFont embeds a fallback font when the sheet font lacks glyphs and still enforces empty space", { skip: fixtureAbsent(FHES) }, async () => {
  // 1) Synthetic subset-embedded paragraph lacking glyphs (e.g. "Q", "z", "9").
  const subDoc = await PDFDocument.create();
  subDoc.registerFontkit((await import("@pdf-lib/fontkit")).default);
  const subFont = await subDoc.embedFont(LIB, { subset: true });
  const pg0 = subDoc.addPage([500, 400]);
  pg0.drawText("ALPHA BETA GAMMA DELTA EPSILON ZETA", { font: subFont, x: 50, y: 320, size: 12 });
  const fontKey = [...pg0.node.Resources()!.lookup(PDFName.of("Font"), PDFDict).asMap().keys()][0].asString();
  const encSub = (s: string) => subFont.encodeText(s).toString();
  pg0.node.set(
    PDFName.of("Contents"),
    subDoc.context.register(
      subDoc.context.stream(`BT ${fontKey} 12 Tf 1 0 0 1 50 320 Tm ${encSub("ALPHA BETA GAMMA")} Tj 1 0 0 1 50 304 Tm ${encSub("DELTA EPSILON ZETA")} Tj ET`),
    ),
  );
  const subBytes = new Uint8Array(await subDoc.save());
  const subListed = pageTextLines(await load(subBytes.slice()), 0);
  assert.ok(subListed.ok);
  if (!subListed.ok) return;
  const subIds = proposeParagraph(subListed.lines, subListed.lines[0]!.id);
  const subsetEdit = "Quick brown quiz 999";

  const nativeRes = await reflowParagraphBytes(subBytes, 0, subIds, subsetEdit);
  assert.equal(nativeRes.ok, false);
  if (!nativeRes.ok) assert.ok((nativeRes.missing?.length ?? 0) > 0);

  const altRes = await reflowParagraphBytesInFont(subBytes, 0, subIds, subsetEdit, LIB);
  assert.ok(altRes.ok, altRes.ok ? "" : altRes.reason);
  if (!altRes.ok) return;
  const pdfDoc = await pdfjs.getDocument({ data: altRes.bytes.slice(), verbosity: 0 }).promise;
  const pdfPg = await pdfDoc.getPage(1);
  const txt = ((await pdfPg.getTextContent()).items as { str: string }[]).map((i) => i.str).join("").replace(/\s+/g, "");
  await pdfDoc.loadingTask.destroy();
  assert.ok(txt.includes("Quickbrownquiz999"), `fallback text readable by pdf.js: ${txt}`);

  // 2) FHES Note 18 overflow onto drawn content below still refuses under fallback font.
  const bytes = new Uint8Array(readFileSync(FHES));
  const page = 1;
  const listed = pageTextLines(await load(bytes.slice()), page);
  assert.ok(listed.ok);
  if (!listed.ok) return;
  const hit = listed.lines.find((l) => l.text?.includes("PROVIDE FIRE RESISTANT CLOSURE"));
  assert.ok(hit);
  const ids = proposeParagraph(listed.lines, hit!.id);
  const picked = ids.map((id) => listed.lines.find((l) => l.id === id)!);
  const before = paragraphText(picked)!;
  const tooLong = `${before} `.repeat(18).trim();
  const overflow = await reflowParagraphBytesInFont(bytes, page, ids, tooLong, LIB);
  assert.equal(overflow.ok, false);
  if (!overflow.ok) assert.ok((overflow.overBy ?? 0) > 0, overflow.reason);
});

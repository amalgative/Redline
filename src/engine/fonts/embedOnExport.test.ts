import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import { tables } from "./sfnt.ts";
import type { ExportFonts, FaceFile, FontFallback } from "./prepareFace.ts";

/**
 * `spec.md` §62.3 and §62.5 — a text markup's OWN font goes into the exported PDF.
 *
 * ⚠ The oracle is pdf.js reading the TEXT back, not pdf-lib — the library that
 * embedded a font agrees with itself whatever it wrote. And the text carries `→`
 * and `Ω`, which no StandardFont can encode: `winAnsiSafe` drops them, so their
 * presence is what distinguishes "embedded" from "drew something".
 * ⚠ The "installed" font is LiberationSans from pdfjs-dist (SIL OFL, fsType 0), so
 * this runs the same on every host.
 */

const font = (name: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../node_modules/pdfjs-dist/standard_fonts/${name}`, import.meta.url))));
const REGULAR = font("LiberationSans-Regular.ttf");
const BOLD = font("LiberationSans-Bold.ttf");

const FAMILY = "Liberation Sans";
const CONTENT = "Area Ω → 12 m²";

function withFsType(d: Uint8Array, fs: number): Uint8Array {
  const out = d.slice();
  const os2 = tables(out, 0)!.find((t) => t.tag === "OS/2")!;
  out[os2.offset + 8] = fs >> 8;
  out[os2.offset + 9] = fs & 0xff;
  return out;
}

function text(extra: Record<string, unknown> = {}): Markup {
  return {
    id: "t", page: 0, layerId: null, type: "text",
    x: 40, y: 40, width: 300, height: 60,
    fontFamily: FAMILY, content: CONTENT,
    fontSize: 18, textColor: "#000000", lineHeight: 1.2,
    bold: false, italic: false, underline: false, align: "left",
    strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "t", createdAt: 0, subject: "t",
    ...extra,
  } as unknown as Markup;
}

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** A computer that has Liberation Sans regular and bold, and nothing else. */
function computer(faces: Record<string, Uint8Array> = { "0": REGULAR, "1": BOLD }): { fonts: ExportFonts; fallbacks: FontFallback[]; asked: string[] } {
  const fallbacks: FontFallback[] = [];
  const asked: string[] = [];
  return {
    fallbacks,
    asked,
    fonts: {
      lookup: async (family, bold): Promise<FaceFile | null> => {
        asked.push(family);
        if (family !== FAMILY) return null;
        const bytes = faces[bold ? "1" : "0"];
        return bytes ? { bytes, index: 0 } : null;
      },
      onFallback: (f) => fallbacks.push(f),
    },
  };
}

/** What a reader of the exported page sees: its text, and whether a font FILE is inside. */
async function exported(m: Markup, mode: "content" | "annotations", fonts?: ExportFonts) {
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: mode, fonts });
  // ⚠ Searched in the OBJECTS, not the raw bytes: pdf-lib writes object streams, so
  // a raw-byte search for /FontFile2 finds nothing even when the font is there.
  const lib = await PDFDocument.load(out);
  const fontFiles = lib.context
    .enumerateIndirectObjects()
    .filter(([, o]) => o instanceof PDFDict && (o.has(PDFName.of("FontFile2")) || o.has(PDFName.of("FontFile3")))).length;
  const embeddedFile = fontFiles > 0;
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  // ⚠ Page text only: an annotation's appearance is not page content, so in
  // "annotations" mode the test asserts the embedded FILE, not this string.
  const seen = ((await page.getTextContent()).items as { str: string }[]).map((i) => i.str).join("");
  await doc.loadingTask.destroy();
  return { text: seen, embeddedFile, fontFiles };
}

test("⚠ CONTROL — without the computer's fonts, → and Ω cannot survive a StandardFont", async () => {
  const r = await exported(text(), "content");
  assert.ok(r.text.includes("Area"), `the markup was drawn at all (${JSON.stringify(r.text)})`);
  assert.ok(!r.text.includes("Ω") && !r.text.includes("→"), `a StandardFont lost them, as winAnsiSafe must (${JSON.stringify(r.text)})`);
  assert.equal(r.embeddedFile, false, "no font file is embedded for a StandardFont");
});

test("⚠⚠⚠ with the font installed, the exported page CARRIES it — the typed text survives whole", async () => {
  const c = computer();
  const r = await exported(text(), "content", c.fonts);
  assert.equal(r.embeddedFile, true, "a /FontFile2 is inside the PDF");
  assert.ok(r.text.includes("Ω") && r.text.includes("→") && r.text.includes("m²"), `pdf.js reads the typed text back (${JSON.stringify(r.text)})`);
  assert.deepEqual(c.fallbacks, [], "nothing fell back");
});

test("⚠⚠ the annotations path embeds the same face into the appearance", async () => {
  const c = computer();
  const r = await exported(text(), "annotations", c.fonts);
  assert.equal(r.embeddedFile, true, "the appearance stream's font is embedded");
  /* ⚠ EXACTLY one: the page path draws no markup text in this mode, so a second font
     file is an unused one — and it would also satisfy the check above on its own. */
  assert.equal(r.fontFiles, 1, `one font file, in the appearance (${r.fontFiles})`);
  assert.deepEqual(c.fallbacks, []);
  const control = await exported(text(), "annotations");
  assert.equal(control.embeddedFile, false, "CONTROL: no font file without the lookup");
});

test("⚠⚠ a RESTRICTED font is not embedded — it falls back, and SAYS so", async () => {
  for (const mode of ["content", "annotations"] as const) {
    const c = computer({ "0": withFsType(REGULAR, 0x0002) });
    const r = await exported(text(), mode, c.fonts);
    assert.equal(r.embeddedFile, false, `${mode}: the restricted face stayed out of the file`);
    assert.ok(c.fallbacks.length >= 1, `${mode}: the fallback was reported`);
    assert.deepEqual(
      c.fallbacks[0],
      { family: FAMILY, bold: false, italic: false, reason: "restricted" },
      `${mode}: reported as the LICENCE, not as a failure`,
    );
  }
});

test("a family this computer lacks falls back as not-installed, and the export still completes", async () => {
  const c = computer();
  const r = await exported(text({ fontFamily: "Some Font Nobody Has" }), "content", c.fonts);
  assert.ok(r.text.includes("Area"), "the text is still there, in a StandardFont");
  assert.deepEqual(c.fallbacks, [{ family: "Some Font Nobody Has", bold: false, italic: false, reason: "not-installed" }]);
});

test("⚠ a lookup that THROWS, or bytes that are not a font, fall back as unreadable — never a failed save", async () => {
  const throwing: ExportFonts = {
    lookup: async () => {
      throw new Error("disk gone");
    },
    onFallback: (f) => got.push(f.reason),
  };
  const got: string[] = [];
  await exported(text(), "content", throwing);
  const garbage: ExportFonts = { lookup: async () => ({ bytes: new Uint8Array(64), index: 0 }), onFallback: (f) => got.push(f.reason) };
  await exported(text(), "content", garbage);
  assert.deepEqual(got, ["unreadable", "unreadable"]);
});

test("bold asks for the BOLD face, and each family/style is looked up once per pass", async () => {
  const c = computer();
  const r = await exported(text({ bold: true }), "content", c.fonts);
  assert.equal(r.embeddedFile, true);
  assert.ok(r.text.includes("Ω"));
  const two = computer();
  await exportAnnotatedPdf(await blank(), [text({ id: "a" }), text({ id: "b" })], { markupOutput: "content", fonts: two.fonts });
  assert.equal(two.asked.length, 1, `two markups in one family and style: one lookup (${two.asked.length})`);
});

test("⚠ a family that IS a StandardFont falls back SILENTLY — Helvetica in Helvetica looks the same", async () => {
  const c = computer();
  await exported(text({ fontFamily: "Helvetica" }), "content", c.fonts);
  assert.deepEqual(c.fallbacks, [], "no note for the old default");
  await exported(text({ fontFamily: "Times New Roman" }), "content", c.fonts);
  assert.equal(c.fallbacks.length, 1, "CONTROL: Times New Roman is NOT Times, so its fallback is reported");
});

test("⚠⚠ §62.4 — a family this computer lacks is saved BYTE-FOR-BYTE, through a real export and reopen", async () => {
  const { readMarkupsPayload } = await import("../export/exportPdf.ts");
  const name = "Gotham Rounded SSm Book № 2";
  const c = computer();
  const out = await exportAnnotatedPdf(await blank(), [text({ fontFamily: name })], { markupOutput: "annotations", fonts: c.fonts });
  assert.equal(c.fallbacks[0]?.reason, "not-installed", "CONTROL: it really was absent, and fell back");
  const parsed = await readMarkupsPayload(out);
  assert.ok(parsed && parsed.markups.length === 1, "the saved payload reopens with the markup");
  assert.equal((parsed!.markups[0] as unknown as { fontFamily: string }).fontFamily, name, "the name is never rewritten to the fallback");
});

/* ── §62.3 borrowed glyphs ─────────────────────────────────────────────────── */

/** A computer with Liberation Sans, offering it as the fallback family. */
function withFallback(): { fonts: ExportFonts; fallbacks: FontFallback[] } {
  const c = computer();
  return { fallbacks: c.fallbacks, fonts: { ...c.fonts, fallbackFamilies: ["Liberation Sans"] } };
}

test("⚠ CONTROL — without fallback families, a font lacking Ω and → leaves them as '?'", async () => {
  const c = computer();
  const r = await exported(text({ fontFamily: "Gotham" }), "content", c.fonts);
  assert.ok(r.text.includes("Area") && !r.text.includes("Ω") && !r.text.includes("→"), JSON.stringify(r.text));
});

test("⚠⚠⚠ characters the markup's font lacks are BORROWED from a fallback family, and the file carries both", async () => {
  const c = withFallback();
  const r = await exported(text({ fontFamily: "Gotham" }), "content", c.fonts);
  assert.ok(r.text.includes("Ω") && r.text.includes("→"), `pdf.js reads the borrowed characters back (${JSON.stringify(r.text)})`);
  assert.ok(r.text.includes("Area") && r.text.includes("12 m²"), "the characters the StandardFont HAS are still there");
  assert.equal(r.fontFiles, 1, "the fallback face is embedded, once");
  assert.deepEqual(
    c.fallbacks.map((f) => [f.reason, f.chars ?? "", f.from ?? ""]),
    [["not-installed", "", ""], ["borrowed", "Ω→", "Liberation Sans"]],
    "both facts reported: the font was missing, and which characters came from where",
  );
});

test("⚠⚠ the annotations path borrows the same way", async () => {
  const c = withFallback();
  const r = await exported(text({ fontFamily: "Gotham" }), "annotations", c.fonts);
  assert.equal(r.fontFiles, 1, "the appearance carries the borrowed face");
  assert.ok(c.fallbacks.some((f) => f.reason === "borrowed" && f.chars === "Ω→"));
});

test("a character NO font has is reported as no-glyph, and the save completes", async () => {
  const c = withFallback();
  const r = await exported(text({ content: "Snow ☃ here" }), "content", c.fonts);
  assert.ok(r.text.includes("Snow") && r.text.includes("here"), "the rest of the text is drawn");
  assert.equal(r.fontFiles, 1, "⚠ Liberation Sans embedded ONCE — not again as its own fallback");
  assert.deepEqual(
    c.fallbacks.map((f) => [f.reason, f.chars]),
    [["no-glyph", "☃"]],
    "⚠ the markup's own family is never tried as its own fallback",
  );
});

test("⚠ an embedded face's glyph test is REAL — Liberation has Ω, not ☃ — so nothing is borrowed needlessly", async () => {
  const c = withFallback();
  await exported(text(), "content", c.fonts);
  assert.deepEqual(c.fallbacks, [], "Liberation Sans draws 'Area Ω → 12 m²' itself; nothing borrowed, nothing reported");
});

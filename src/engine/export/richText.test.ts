import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { defaultStyle, richContent, escapeXml, REVU_LINE_HEIGHT_RATIO } from "./richText.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * `spec_interop.md` §5.2 — `/DS` + `/RC`, step 5 of §9's build order.
 *
 * ## ✅ §5.2's PREMISE IS TRUE AS OF 2026-09-19
 *
 * ⚠⚠ **It was FALSE when these tests were written, and they were shaped by
 * that.** §5.2 says *"Our `TextSpan` model already carries runs, so this is a
 * serialiser, not a new model."* There was no `TextSpan` in `src/` and no
 * per-run model at all — a `TextMarkup` had one `content` and one style — so the
 * benefit §5.2 names (preserving bold/colour/size changes WITHIN a text box) was
 * not available to us, and the tests below could only assert what `/DS`
 * genuinely recovered: **alignment, line height, vertical alignment and margin**,
 * none of which `/DA` can express.
 *
 * `engine/scene/textSpan.ts` is now that model. The `/DS` assertions are
 * unchanged BY DESIGN — `/DS` is the BOX's style, which is exactly what ISO
 * 32000-1 §12.7.3.4 means by the default style for the rich content — and the
 * per-run section at the end of this file is the part §5.2 was always describing.
 */

const FIXTURE = BB_TEST;

const textMarkup = (over: Record<string, unknown> = {}): Markup =>
  ({
    id: "t1", page: 0, layerId: null, type: "text",
    x: 40, y: 40, width: 200, height: 60,
    content: "Hello", fontFamily: "Helvetica", fontSize: 12, textColor: "#ff0000",
    bold: false, italic: false, underline: false, align: "center", lineHeight: 1.15,
    strokeColor: "#000000", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 0,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "Text Box", ...over,
  }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const strOf = (a: PDFDict, k: string): string | undefined => {
  const v = a.lookup(PDFName.of(k));
  if (v instanceof PDFRawStream) return Buffer.from(decodePDFRawStream(v).decode()).toString("utf8");
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;
};

async function annotsOf(bytes: Uint8Array): Promise<PDFDict[]> {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray);
  if (!arr) return [];
  const out: PDFDict[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const d = arr.lookup(i, PDFDict);
    if (d) out.push(d);
  }
  return out;
}

/* ── against Revu's own strings ───────────────────────────────────────────── */

test("⚠⚠ Revu's line-height is EXACTLY 1.15× the font size, on every /DS it writes", { skip: NO_BB }, async () => {
  // Measured rather than taken from §5.2's single example: 18→20.7, 15→17.25,
  // 12→13.8, 10.4→11.96, 9.15→10.5225. If a fixture ever disagrees, the ratio
  // is not a constant and this module's default is wrong.
  const b = new Uint8Array(readFileSync(FIXTURE));
  const doc = await PDFDocument.load(
    b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    { updateMetadata: false, throwOnInvalidObject: false },
  );
  const ratios: number[] = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = annots.lookup(i, PDFDict);
      const ds = a ? strOf(a, "DS") : undefined;
      if (!ds) continue;
      const font = /font:\s*[^\s]+\s+([\d.]+)pt/.exec(ds);
      const lh = /line-height:\s*([\d.]+)pt/.exec(ds);
      if (font && lh) ratios.push(Number(lh[1]) / Number(font[1]));
    }
  }
  assert.ok(ratios.length >= 10, `only ${ratios.length} /DS values found — the scan is vacuous`);
  for (const r of ratios) assert.ok(Math.abs(r - REVU_LINE_HEIGHT_RATIO) < 1e-6, `ratio ${r} is not 1.15`);
});

test("⚠ our /DS carries the four things /DA cannot", async () => {
  const ds = defaultStyle(textMarkup())!;
  assert.match(ds, /text-align:center/);
  assert.match(ds, /text-valign:middle/);
  assert.match(ds, /margin:0pt/);
  assert.match(ds, /line-height:13\.8pt/, "12pt at 1.15 is 13.8");
  assert.match(ds, /font: Helvetica 12pt/);
  assert.match(ds, /color:#FF0000/);
});

test("⚠ the markup's OWN lineHeight wins over Revu's ratio", async () => {
  // §6: a convention applies to newly drawn markups; the file must describe what
  // we drew, not what Revu would have drawn.
  const ds = defaultStyle(textMarkup({ lineHeight: 2 }))!;
  assert.match(ds, /line-height:24pt/);
});

/* ── the envelope, and the identity question ──────────────────────────────── */

test("⚠⚠ we do NOT claim to be Revu — the APIVersion is ours", () => {
  // Revu writes xfa:APIVersion="BluebeamPDFRevu:2018". Copying it would assert
  // our output was produced by Bluebeam, which is worse than the invented values
  // §10 already forbids.
  const rc = richContent(textMarkup())!;
  assert.ok(!rc.includes("BluebeamPDFRevu"), "our /RC claims to have been written by Revu");
  assert.match(rc, /xfa:APIVersion="Amalgative:1"/);
  // The rest of the envelope matches Revu's shape.
  assert.match(rc, /^<\?xml version="1\.0"\?><body /);
  assert.match(rc, /xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/);
  assert.match(rc, /xfa:contentType="text\/html"/);
});

test("⚠ content is XML-escaped — a markup reading `a < b & \"c\"` must not break the file", () => {
  const rc = richContent(textMarkup({ content: 'a < b & "c" > d' }))!;
  assert.ok(rc.includes("a &lt; b &amp; &quot;c&quot; &gt; d"), rc);
  assert.equal(escapeXml("<&>"), "&lt;&amp;&gt;");
});

test("⚠ one <p> per line, and an EMPTY line survives as an empty <p>", () => {
  // Dropping it would silently close up a deliberate blank line.
  const rc = richContent(textMarkup({ content: "one\n\ntwo" }))!;
  assert.ok(rc.includes("<p>one</p><p></p><p>two</p>"), rc);
});

/* ── through the exporter ─────────────────────────────────────────────────── */

test("⚠⚠ a text annotation carries BOTH /DS and /RC, or neither", async () => {
  // ISO 32000-1 §12.7.3.4: /DS is the default style FOR the rich content, so a
  // /DS with no /RC is inert.
  const out = await exportAnnotatedPdf(await blank(), [textMarkup()], { markupOutput: "annotations" });
  const a = (await annotsOf(out))[0];
  const ds = strOf(a, "DS");
  const rc = strOf(a, "RC");
  assert.ok(ds, "no /DS");
  assert.ok(rc, "no /RC");
  assert.ok(rc!.includes("Hello"));
});

test("⚠ a NON-text markup gets neither", async () => {
  const rect = { ...(textMarkup() as unknown as Record<string, unknown>), id: "r1", type: "rectangle" } as unknown as Markup;
  const out = await exportAnnotatedPdf(await blank(), [rect], { markupOutput: "annotations" });
  const a = (await annotsOf(out))[0];
  assert.equal(strOf(a, "DS"), undefined);
  assert.equal(strOf(a, "RC"), undefined);
});

test("⚠ a markup with no font size gets neither, rather than a half-built style", async () => {
  assert.equal(defaultStyle({ type: "text" } as unknown as Markup), undefined);
  assert.equal(richContent({ type: "text" } as unknown as Markup), undefined);
});

/* ── per-run typography, which §5.2 assumed all along ─────────────────────── */

/** `scene/textSpan.ts` — the runs are a style OVERLAY; `content` is the text. */
const spanned = (spans: unknown[], over: Record<string, unknown> = {}): Markup =>
  textMarkup({ content: "one two", spans, ...over });

test("✅ §5.2 — a per-run BOLD survives into /RC as a <span>", () => {
  const rc = richContent(spanned([{ text: "one" }, { text: " two", bold: true }]))!;
  assert.ok(rc.includes('<p>one<span style="font-weight:bold"> two</span></p>'), rc);
});

test("✅ §5.2 — a per-run COLOUR and SIZE survive, and only the DIFFERENCES are written", () => {
  const rc = richContent(spanned([
    { text: "one", textColor: "#00ff00" },
    { text: " two", fontSize: 24 },
  ]))!;
  assert.ok(rc.includes('<span style="color:#00FF00">one</span>'), rc);
  assert.ok(rc.includes('<span style="font-size:24pt"> two</span>'), rc);
  // ⚠ The run that differs only in colour must NOT restate the size, or /RC
  // becomes a second, competing copy of the box style and /DS stops meaning
  // anything.
  assert.ok(!/color:#00FF00[^"]*font-size/.test(rc), `the colour run also restated the size: ${rc}`);
});

test("⚠⚠ a UNIFORM box emits NO <span> AT ALL — existing documents are byte-identical", () => {
  // The backward-compatibility claim for this file, as bytes. A markup with no
  // `spans`, and one whose runs merely restate the box style, must both produce
  // exactly what a pre-spans build produced.
  const plain = richContent(textMarkup())!;
  assert.ok(!plain.includes("<span"), plain);
  assert.ok(plain.includes("<p>Hello</p>"), plain);
  const restated = richContent(textMarkup({ spans: [{ text: "Hel", bold: false }, { text: "lo" }] }))!;
  assert.equal(restated, plain, "a run restating the box style changed the bytes");
});

test("⚠ a run spanning a LINE BREAK is split across the two <p>s, not dropped", () => {
  const rc = richContent(spanned([{ text: "ab\ncd", bold: true }], { content: "ab\ncd" }))!;
  assert.ok(rc.includes('<p><span style="font-weight:bold">ab</span></p>'), rc);
  assert.ok(rc.includes('<p><span style="font-weight:bold">cd</span></p>'), rc);
});

test("⚠⚠ a BOX-level underline now reaches /RC — it never did, and that was a real loss", () => {
  // `/DS` has no `text-decoration` (its five fields are Revu's, measured, in
  // Revu's order), so an underlined text box regenerated by a foreign reader
  // came back NOT underlined. Found only because runs forced the question "what
  // is the default a run deviates from?" to be answered.
  const rc = richContent(textMarkup({ underline: true }))!;
  assert.ok(rc.includes('<p style="text-decoration:underline">Hello</p>'), rc);
  // …and a run that switches it OFF says so explicitly.
  const off = richContent(spanned([{ text: "one" }, { text: " two", underline: false }], { underline: true }))!;
  assert.ok(off.includes('<span style="text-decoration:none"> two</span>'), off);
});

test("⚠ a span's text is XML-escaped like any other — the <span> is not an escape hatch", () => {
  const rc = richContent(spanned([{ text: "a<b", bold: true }, { text: "&c" }], { content: "a<b&c" }))!;
  assert.ok(rc.includes('<span style="font-weight:bold">a&lt;b</span>&amp;c'), rc);
});

test("⚠ /DS is the BOX's style and per-run values never leak into it", () => {
  // ISO 32000-1 §12.7.3.4: /DS is the DEFAULT for the rich content. A run's
  // 24 pt appearing there would make every unspanned character 24 pt in a reader
  // that honours /DS and ignores our spans.
  const ds = defaultStyle(spanned([{ text: "one", fontSize: 24, textColor: "#00ff00" }, { text: " two" }]))!;
  assert.match(ds, /font: Helvetica 12pt/);
  assert.match(ds, /color:#FF0000/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFString, PDFHexString } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * **A PDF string is not a PDF name, and a bare JS string becomes the wrong
 * one.**
 *
 * ⚠⚠ `pdf-lib`'s `ctx.obj()` turns a JS string into a **NAME**. Every
 * string-valued key in `pdfAnnots.ts` is therefore wrapped in `PDFString.of` —
 * `NM`, `T`, `Subj`, `Contents`, `DS`, `RC` — and `/DA` was not. It went out as
 * `/1#200#200#20rg#20#2FHelv#2018#20Tf`, an escaped name where ISO 32000-1
 * §12.7.3.3 requires a text string.
 *
 * ⚠⚠ **Nothing in this repo could see it, and the reason is worth keeping.**
 * pdf.js reads a name's own text when it wants `/DA`, so our own round trip was
 * perfect — 22 text markups back with the right size and colour — while poppler
 * refused the file outright: **23 "Bad appearance for annotation" across the
 * pages** of our re-write of a fixture that is clean going in, 0 after the fix.
 * A round-trip test asks "can WE read it"; interop asks "can anyone else", and
 * only the second one failed.
 *
 * ⚠ The sweep below is the general form. Enumerating the three `/DA` writers
 * would pin today's bug; a name with a SPACE in it is the fingerprint of the
 * whole class, and it costs nothing to check every key of every annotation.
 */

const BASE = {
  page: 0,
  layerId: null,
  author: "t",
  createdAt: 0,
  subject: "S",
  strokeColor: "#ff0000",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid" as const,
};

/** The three annotations that carry a `/DA`, plus two that must not grow one. */
const MARKUPS = [
  {
    ...BASE, id: "t1", type: "text", x: 20, y: 30, width: 160, height: 40,
    content: "hello", fontFamily: "Helvetica", fontSize: 18, textColor: "#ff0000",
    align: "center", bold: false, italic: false, underline: false, lineHeight: 1.2,
  },
  {
    ...BASE, id: "c1", type: "callout", x: 200, y: 200, width: 120, height: 40,
    content: "note", fontFamily: "Helvetica", fontSize: 12, textColor: "#0000ff",
    align: "left", bold: false, italic: false, underline: false, lineHeight: 1.2,
    leaders: [[{ x: 10, y: 10 }, { x: 40, y: 60 }, { x: 90, y: 90 }]],
  },
  { ...BASE, id: "f1", type: "flag", x: 40, y: 40, width: 20, height: 20, label: "F" },
  { ...BASE, id: "r1", type: "rectangle", x: 10, y: 20, width: 100, height: 50 },
  { ...BASE, id: "l1", type: "line", x1: 5, y1: 6, x2: 105, y2: 106 },
] as unknown as Markup[];

async function exported(): Promise<PDFDict[]> {
  const blank = await PDFDocument.create();
  blank.addPage([612, 792]);
  const src = await blank.save();
  const ab = src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer;
  const out = await exportAnnotatedPdf(ab, MARKUPS, { markupOutput: "annotations" });
  const doc = await PDFDocument.load(out, { updateMetadata: false });
  const ctx = doc.context;
  const look = (v: unknown) => (v instanceof PDFRef ? ctx.lookup(v) : v);
  const dicts: PDFDict[] = [];
  for (const page of doc.getPages()) {
    const annots = look(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (const ref of annots.asArray()) {
      const a = look(ref);
      if (a instanceof PDFDict) dicts.push(a);
    }
  }
  return dicts;
}

test("⚠⚠ /DA is a STRING on every annotation that carries one", async () => {
  const dicts = await exported();
  const withDa = dicts.filter((d) => d.has(PDFName.of("DA")));
  // text, callout and flag — the three writers. A fourth appearing here is
  // fine; a zero means the harness stopped exercising them and the test below
  // would then be passing over nothing.
  assert.ok(withDa.length >= 3, `expected at least 3 annotations with /DA, saw ${withDa.length}`);
  for (const d of withDa) {
    const da = d.get(PDFName.of("DA"));
    assert.ok(
      da instanceof PDFString || da instanceof PDFHexString,
      `/DA is ${da?.constructor.name} — ISO 32000-1 §12.7.3.3 requires a string, and poppler rejects a name`,
    );
    // …and it must still SAY something: a string that lost its content would
    // pass the type check and leave a reader with no colour or font at all.
    assert.match(
      (da as PDFString).asString(),
      /rg \/Helv [\d.]+ Tf/,
      "the default appearance must still name a colour, a font and a size",
    );
  }
});

test("⚠⚠ SWEEP: no annotation value is a NAME containing a space", async () => {
  /**
   * The fingerprint of this whole class. `PDFName` escapes a space as `#20`, so
   * any name with one in it is a JS string that was meant to be a PDF string —
   * whatever key it turns up under, including keys nobody has written yet.
   */
  for (const d of await exported()) {
    for (const key of d.keys()) {
      const v = d.get(key);
      if (!(v instanceof PDFName)) continue;
      const text = v.asString();
      assert.ok(
        !text.includes("#20") && !text.includes(" "),
        `${String(key)} is the NAME ${text} — a name with a space is a string that took the wrong type`,
      );
    }
  }
});

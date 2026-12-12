import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { interopSubject, INTEROP_SUBJECT } from "./interopSubject.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * `spec_interop.md` §5.3 — `/Subj` carries Revu's TOOL IDENTITY, so a markup
 * with no user Subject exported `/Subj ()` and arrived in Revu's Markups List as
 * nothing in particular. That is every markup drawn here and sent out.
 */

const stub = (type: string, over: Record<string, unknown> = {}): Markup =>
  ({
    id: `m-${type}`, page: 0, layerId: null, type,
    x: 40, y: 40, width: 120, height: 60,
    x1: 40, y1: 40, x2: 160, y2: 40,
    points: [{ x: 40, y: 40 }, { x: 160, y: 40 }, { x: 160, y: 100 }],
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    // ⚠ text fields included because a callout's /DA reads them; without
    // them `rgbTriple(undefined)` throws inside the exporter.
    textColor: "#111111", fontSize: 12, lineHeight: 1.2, align: "left",
    author: "t", createdAt: 0, ...over,
  }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([612, 792]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

async function subjectsOf(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes);
  const arr = doc.getPages()[0].node.lookup(PDFName.of("Annots"), PDFArray);
  if (!arr) return [];
  const out: string[] = [];
  for (let i = 0; i < arr.size(); i++) {
    const v = arr.lookup(i, PDFDict)?.lookup(PDFName.of("Subj"));
    out.push(v instanceof PDFString ? v.decodeText() : "");
  }
  return out;
}

test("⚠⚠ a markup with NO subject exports its Revu TOOL NAME, not empty", async () => {
  const out = await exportAnnotatedPdf(
    await blank(),
    [stub("rectangle"), stub("area"), stub("callout", { content: "x", leaders: [[{ x: 20, y: 20 }]] })],
    { markupOutput: "annotations" },
  );
  assert.deepEqual(await subjectsOf(out), ["Rectangle", "Area Measurement", "Callout"]);
});

test("⚠⚠ the USER's subject always wins — a tool name must never overwrite it", async () => {
  // /Subj is an editable column. Replacing what someone typed would be a worse
  // bug than the one this fixes.
  const out = await exportAnnotatedPdf(await blank(), [stub("rectangle", { subject: "Door schedule" })], {
    markupOutput: "annotations",
  });
  assert.deepEqual(await subjectsOf(out), ["Door schedule"]);
  assert.equal(interopSubject(stub("area", { subject: "Slab" })), "Slab");
});

test("⚠⚠ the table is NOT the census by frequency — the three that would be wrong", () => {
  // Measured on the fixture, our types collapse several Revu tools, so the most
  // FREQUENT /Subj for a type is often another tool's name:
  //   callout  "Cloud+"×4 vs "Callout"×1
  //   length   "Dimension"×2 vs "Length Measurement"×1
  //   pen      "Highlight"×1 vs "Pen"×1
  // Picking by frequency would name a new callout "Cloud+". Pinned by name so a
  // future "let's just use the census" rewrite fails here rather than shipping.
  assert.equal(INTEROP_SUBJECT.callout, "Callout", "a callout is not a Cloud+");
  assert.equal(INTEROP_SUBJECT.length, "Length Measurement", "a length is not a Dimension");
  assert.equal(INTEROP_SUBJECT.pen, "Pen", "a pen is not a Highlight");
});

test("⚠ types with no fixture representative are ABSENT, not guessed", () => {
  // §10: we do not invent Revu's names. These keep today's empty /Subj until a
  // fixture proves what Revu calls them.
  for (const t of ["redaction", "symbol", "image"] as const) {
    assert.equal(INTEROP_SUBJECT[t], undefined, `${t} has no measured Revu name and must not be guessed`);
    assert.equal(interopSubject(stub(t)), "", `${t} must fall back to an empty /Subj`);
  }
});

test("⚠ every mapped name is one the FIXTURE actually contains", { skip: NO_BB }, async () => {
  // The names are Revu's, so each must appear in Revu's own file — a typo'd
  // "Text box" would be a tool identity Revu does not recognise, and nothing
  // else would catch it.
  const { readFileSync } = await import("node:fs");
  const text = Buffer.from(readFileSync(BB_TEST)).toString("latin1");
  const missing = Object.entries(INTEROP_SUBJECT).filter(([, name]) => !text.includes(name!));
  assert.deepEqual(missing.map(([t]) => t), [], "these names do not appear in the fixture at all");
  assert.ok(Object.keys(INTEROP_SUBJECT).length >= 16, "the table shrank — is that deliberate?");
});

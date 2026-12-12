import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFArray, PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { fileURLToPath } from "node:url";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import type { Markup } from "../scene/markup.ts";
import { CHARLES, SAMPLE } from "../testing/fixtures.ts";
import { saveTaggedCopy, type TagOptions } from "./tagDocument.ts";
import { drawingDoc, exact } from "./tagFixture.ts";

/**
 * `spec.md` §34.6.5 — ⚠⚠ **THE SECOND INSTRUMENT.** `tagDocument.test.ts` walks the tree
 * this module wrote with this module's idea of what a tree is, and §34.3's report is this
 * app's own checker; all three would share a misunderstanding. veraPDF (the PDF
 * Association's validator) reading the written bytes does not.
 *
 * ⚠ veraPDF is a Java program on the HOST (`brew install verapdf`; on the Mac since
 * 2026-09-17). Where it is absent every test here SKIPS with that reason — counted by the
 * skip census, never a pass. ⚠⚠ **On 2026-10-02 the Linux host does not have it, so this
 * file's verdicts are the MAC'S ALONE**; "green on both hosts" for this module means the
 * fixture-free file ran on both and this one ran on one.
 */

const VERAPDF = [process.env.VERAPDF, "verapdf", "/opt/homebrew/bin/verapdf", "/usr/local/bin/verapdf", "/usr/bin/verapdf"].find(
  (bin) => bin && spawnSync(bin, ["--version"], { encoding: "utf8" }).status === 0,
);
const NO_VERAPDF = VERAPDF ? undefined : "veraPDF is not installed on this host (brew install verapdf)";
const NO_CHARLES = NO_VERAPDF ?? (existsSync(CHARLES) ? undefined : "fixture absent: the Charles Drive architectural set");

/** veraPDF's PDF/UA-1 verdict: compliant, and each failed rule as `clause-test`. */
function validate(bytes: Uint8Array): { compliant: boolean; failed: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "amed-ua-"));
  try {
    const file = join(dir, "doc.pdf");
    writeFileSync(file, bytes);
    const r = spawnSync(VERAPDF!, ["--flavour", "ua1", "--format", "xml", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const xml = r.stdout;
    const verdict = /isCompliant="(true|false)"/.exec(xml);
    // ⚠ No verdict in the output is a FAILURE of the instrument, never a pass.
    assert.ok(verdict, `veraPDF produced no verdict (exit ${r.status}): ${(r.stderr || xml).slice(0, 300)}`);
    const failed = [...xml.matchAll(/clause="([^"]+)" testNumber="(\d+)" status="failed"/g)].map((m) => `${m[1]}-${m[2]}`).sort();
    return { compliant: verdict[1] === "true", failed };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const OPTS: TagOptions = { lang: "en-US", title: "Architectural set" };
async function copyOf(src: ArrayBuffer, opts: Partial<TagOptions> = {}) {
  const r = await saveTaggedCopy(src, { ...OPTS, ...opts });
  assert.ok(r.ok, "not refused");
  return r.copy;
}

test("⚠ the CONTROL: veraPDF does not pass the document before it is tagged — a validator that passes everything proves nothing", { skip: NO_VERAPDF }, async () => {
  const before = validate(new Uint8Array(await drawingDoc({ text: true, annotations: true, title: "Architectural set" })));
  assert.equal(before.compliant, false);
  assert.ok(before.failed.length > 3, `it fails many rules untagged: ${before.failed.join(" ")}`);
});

test("⚠⚠⚠ veraPDF: a tagged copy — linework, embedded text, markups, links, labelled fields — is COMPLIANT PDF/UA-1", { skip: NO_VERAPDF }, async () => {
  const copy = await copyOf(await drawingDoc({ text: true, annotations: true, widgets: "labelled" }), {
    pageLabels: ["A-001", "A-101", "A-102"],
    sheetDescriptions: ["Site plan (north up) — the building and both entrances", null, "Grundriss Erdgeschoß"],
  });
  assert.equal(copy.claimsPdfUa, true, `this build made the claim: ${copy.withheld.join(" | ")}`);
  const v = validate(copy.bytes);
  assert.deepEqual(v.failed, [], "and the validator finds nothing against it");
  assert.equal(v.compliant, true);
});

test("⚠⚠ veraPDF: a markup with NO comment is announced from its element — its /Contents did not have to be written", { skip: NO_VERAPDF }, async () => {
  const copy = await copyOf(await drawingDoc({ annotations: true }));
  /* The premise, read from the written file: two markups there really have no /Contents. */
  const doc = await PDFDocument.load(copy.bytes, { updateMetadata: false });
  const annots = doc.context.lookup(doc.getPages()[1].node.get(PDFName.of("Annots")), PDFArray).asArray().map((r) => doc.context.lookup(r, PDFDict));
  const silent = annots.filter((a) => a.get(PDFName.of("Subtype"))?.toString() === "/Square" && !a.has(PDFName.of("Contents")));
  assert.equal(silent.length, 2);
  assert.deepEqual(validate(copy.bytes), { compliant: true, failed: [] });
});

test("⚠⚠ veraPDF: with a font NOT embedded the copy fails that rule and the missing claim — and NOTHING ELSE", { skip: NO_VERAPDF }, async () => {
  const copy = await copyOf(exact(new Uint8Array(readFileSync(SAMPLE))));
  assert.equal(copy.claimsPdfUa, false, "this build knew, and did not claim");
  const v = validate(copy.bytes);
  assert.deepEqual(v.failed, ["5-1", "7.21.4.1-1"], "5-1 is the withheld claim itself; 7.21.4.1-1 is the font");
});

test("⚠⚠ veraPDF: unlabelled form fields fail THEIR rule and the missing claim — and nothing else", { skip: NO_VERAPDF }, async () => {
  const copy = await copyOf(await drawingDoc({ widgets: "unlabelled" }));
  assert.equal(copy.claimsPdfUa, false);
  assert.deepEqual(validate(copy.bytes).failed, ["5-1", "7.18.1-3"]);
});

test("⚠⚠⚠ veraPDF AGREES with the withholding: content already marked an artifact, now inside the Figure, is a real violation", { skip: NO_VERAPDF }, async () => {
  const copy = await copyOf(await drawingDoc({ rawPage1: "/Artifact BMC 0 0 5 5 re f EMC" }));
  assert.equal(copy.claimsPdfUa, false);
  const v = validate(copy.bytes);
  assert.equal(v.compliant, false);
  assert.ok(v.failed.some((f) => f.startsWith("7.1-")), `the artifact rule is among them: ${v.failed.join(" ")}`);
  /* ⚠ §34.3's report does NOT look for this (`ua.artifactOrContent` is in its not-checked
     list), so without the writer's own count this file would have been handed the claim. */
});

test("⚠⚠⚠ veraPDF: a REAL 21-sheet architectural set, tagged, is COMPLIANT PDF/UA-1", { skip: NO_CHARLES }, async () => {
  const copy = await copyOf(exact(new Uint8Array(readFileSync(CHARLES))));
  assert.equal(copy.report.pages, 21);
  assert.equal(copy.claimsPdfUa, true, copy.withheld.join(" | "));
  assert.deepEqual(validate(copy.bytes), { compliant: true, failed: [] });
});

/* ── the path the dialog really takes: THIS APP'S OWN export, then tagged ── */

const LIB = new Uint8Array(readFileSync(fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))));
const base = { page: 0, layerId: null, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0, subject: "s" };
const MARKUPS = [
  { ...base, id: "t", type: "text", x: 40, y: 600, width: 220, height: 40, content: "Verify wall Ω →", fontFamily: "Liberation Sans", fontSize: 14, textColor: "#000000", lineHeight: 1.2, bold: false, italic: false, underline: false, align: "left" },
  { ...base, id: "r", type: "rectangle", x: 100, y: 300, width: 120, height: 80, fillColor: "#ffeb3b", fillOpacity: 0.4, comment: "Check this bay" },
  { ...base, id: "l", type: "length", x1: 100, y1: 200, x2: 300, y2: 200 },
  { ...base, id: "c", type: "polygon", lineStyle: "cloud", points: [{ x: 350, y: 350 }, { x: 500, y: 350 }, { x: 500, y: 450 }, { x: 350, y: 450 }] },
  { ...base, id: "n", type: "note", x: 60, y: 60, width: 40, height: 40, content: "Field note" },
  { ...base, id: "co", type: "callout", x: 300, y: 600, width: 160, height: 40, content: "See detail 4", fontFamily: "Liberation Sans", fontSize: 12, textColor: "#000000", lineHeight: 1.2, bold: false, italic: false, underline: false, align: "left", leaderEnd: "none", dashScale: 1, noStroke: false, leaders: [[{ page: 0, x: 250, y: 560 }]] },
] as unknown as Markup[];

for (const mode of ["annotations", "content"] as const) {
  test(`⚠⚠⚠ veraPDF: THIS APP'S OWN export (markups as ${mode}), tagged, fails only the font and the withheld claim`, { skip: NO_VERAPDF }, async () => {
    const src = readFileSync(SAMPLE);
    const exported = await exportAnnotatedPdf(src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength) as ArrayBuffer, MARKUPS, {
      markupOutput: mode,
      fonts: { lookup: async (f) => (f === "Liberation Sans" ? { bytes: LIB, index: 0 } : null) },
    });
    const copy = await copyOf(exact(exported));
    if (mode === "annotations") assert.equal(copy.report.annotations, MARKUPS.length, "the control: every markup IS an annotation in the export, and each was tagged");
    else assert.equal(copy.report.annotations, 0, "the control: baked into the page, nothing left to be an annotation");
    assert.equal(copy.claimsPdfUa, false);
    /* ⚠ sample.pdf draws with Helvetica, not embedded — the same two rules as the bare file,
       so nothing this app's exporter writes adds a violation of its own. */
    assert.deepEqual(validate(copy.bytes).failed, ["5-1", "7.21.4.1-1"]);
  });
}

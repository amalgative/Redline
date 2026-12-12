import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { convertToPdfA3b } from "./convertPdfA.ts";
import type { PdfaFontSource } from "./pdfaFonts.ts";
import type { Markup } from "../scene/markup.ts";
import { MULTIPAGE_ARCHD, SAMPLE } from "../testing/fixtures.ts";
import { PDFName } from "pdf-lib";
import { cidDocWithoutProgram, findCffFont, simpleFontDoc } from "./pdfaFixture.ts";

/**
 * `spec.md` §58.1.3 — ⚠⚠ THE SECOND INSTRUMENT. Our own checks passing prove nothing
 * about conformance; veraPDF (the PDF Association's validator) reading the written
 * bytes does.
 *
 * ⚠ veraPDF is a Java program on the HOST (`brew install verapdf`; owner-approved on
 * the Mac 2026-09-17). Where it is absent every test here SKIPS with that reason —
 * counted by the skip census, never a pass.
 */

const VERAPDF = [process.env.VERAPDF, "verapdf", "/opt/homebrew/bin/verapdf", "/usr/local/bin/verapdf", "/usr/bin/verapdf"].find(
  (bin) => bin && spawnSync(bin, ["--version"], { encoding: "utf8" }).status === 0,
);
const NO_VERAPDF = VERAPDF ? undefined : "veraPDF is not installed on this host (brew install verapdf)";

/** veraPDF's verdict on a file: compliant, and the rules that failed. */
function validate(bytes: Uint8Array, flavour: "3b" | "2b"): { compliant: boolean; failed: string[] } {
  const dir = mkdtempSync(join(tmpdir(), "amed-pdfa-"));
  try {
    const file = join(dir, "doc.pdf");
    writeFileSync(file, bytes);
    const r = spawnSync(VERAPDF!, ["--flavour", flavour, "--format", "xml", file], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const xml = r.stdout;
    const verdict = /isCompliant="(true|false)"/.exec(xml);
    // ⚠ No verdict in the output is a FAILURE of the instrument, never a pass.
    assert.ok(verdict, `veraPDF produced no verdict (exit ${r.status}): ${(r.stderr || xml).slice(0, 300)}`);
    const failed = [...xml.matchAll(/clause="([^"]+)" testNumber="(\d+)" status="failed"/g)].map((m) => `${m[1]}-${m[2]}`);
    return { compliant: verdict[1] === "true", failed };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const font = (name: string) =>
  new Uint8Array(readFileSync(fileURLToPath(new URL(`../../../node_modules/pdfjs-dist/standard_fonts/${name}`, import.meta.url))));
const LIB = font("LiberationSans-Regular.ttf");
const LIB_B = font("LiberationSans-Bold.ttf");
/**
 * A computer with Liberation Sans and without Helvetica, where the user answers
 * "yes" to Liberation Sans for Helvetica. ⚠ Liberation Sans itself is EXACT — which
 * is what a non-embedded CID font needs, since no lookalike can stand in for one.
 */
const fonts: PdfaFontSource = {
  exact: async (n) => (n.family === "Liberation Sans" ? { bytes: n.bold ? LIB_B : LIB, index: 0 } : null),
  lookalikes: () => ["Liberation Sans"],
  face: async (_f, b) => ({ bytes: b ? LIB_B : LIB, index: 0 }),
};
const OPTS = { producer: "Amalgative Redline test", nowMs: Date.UTC(2026, 8, 17, 12), fonts, approved: { Helvetica: "Liberation Sans", "Helvetica-Bold": "Liberation Sans" } };

const base = { page: 0, layerId: null, strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0, subject: "s" };
const MARKUPS = [
  { ...base, id: "t", type: "text", x: 40, y: 600, width: 220, height: 40, content: "Verify wall Ω →", fontFamily: "Liberation Sans", fontSize: 14, textColor: "#000000", lineHeight: 1.2, bold: false, italic: false, underline: false, align: "left" },
  { ...base, id: "r", type: "rectangle", x: 100, y: 300, width: 120, height: 80, fillColor: "#ffeb3b", fillOpacity: 0.4 },
  { ...base, id: "l", type: "length", x1: 100, y1: 200, x2: 300, y2: 200 },
  { ...base, id: "c", type: "cloud", points: [{ x: 350, y: 350 }, { x: 500, y: 350 }, { x: 500, y: 450 }, { x: 350, y: 450 }] },
] as unknown as Markup[];

const read = (p: string) => new Uint8Array(readFileSync(p));
async function withMarkups(mode: "content" | "annotations") {
  const src = readFileSync(SAMPLE);
  return exportAnnotatedPdf(src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength), MARKUPS, {
    markupOutput: mode,
    fonts: { lookup: async (f) => (f === "Liberation Sans" ? { bytes: LIB, index: 0 } : null) },
  });
}

const CASES: [string, () => Promise<Uint8Array>][] = [
  ["sample.pdf", async () => read(SAMPLE)],
  ["multipage-archd.pdf", async () => read(MULTIPAGE_ARCHD)],
  ["sample.pdf + markups, flattened", () => withMarkups("content")],
  ["sample.pdf + markups, as annotations", () => withMarkups("annotations")],
  // §58.1.1's widened fonts (2026-09-17): each shape v1 refused.
  ["a /Differences font", () => simpleFontDoc((d) => d.context.obj({ Type: "Encoding", BaseEncoding: "WinAnsiEncoding", Differences: [65, PDFName.of("Aring"), PDFName.of("uni00E9")] }), [0x41, 0x42, 0x43, 0x44])],
  ["a MacRoman font", () => simpleFontDoc(() => PDFName.of("MacRomanEncoding"), [0x4d, 0x8a, 0x6e])],
  ["a built-in StandardEncoding font", () => simpleFontDoc(() => null, [0x49, 0x27, 0x6d])],
  ["a non-embedded CID font", () => cidDocWithoutProgram(LIB, false)],
];

for (const [name, make] of CASES) {
  test(`⚠⚠⚠ veraPDF: ${name} converts to a COMPLIANT PDF/A-3b — and did not conform before`, { skip: NO_VERAPDF }, async () => {
    const input = await make();
    const before = validate(input, "3b");
    assert.equal(before.compliant, false, "CONTROL: the input does not already conform");
    assert.ok(before.failed.length > 0, "…and veraPDF names why");
    const out = await convertToPdfA3b(input, OPTS);
    assert.equal(out.status, "converted", JSON.stringify(out).slice(0, 300));
    if (out.status !== "converted") return;
    const after = validate(out.bytes, "3b");
    assert.deepEqual(after.failed, [], "no rule fails");
    assert.equal(after.compliant, true);
  });
}

const CFF = findCffFont();
/** Both are needed: a CFF font on this host, and veraPDF to judge the result. */
const NO_CFF_VALIDATION = NO_VERAPDF ?? (CFF ? undefined : "no Latin OpenType-CFF font on this host (none ships with macOS)");

test("⚠⚠ veraPDF: a font embedded from an OpenType-CFF program converts to a COMPLIANT PDF/A-3b", { skip: NO_CFF_VALIDATION }, async () => {
  const program = new Uint8Array(readFileSync(CFF!));
  const input = await simpleFontDoc(() => PDFName.of("WinAnsiEncoding"), [0x50, 0x6c, 0x61, 0x6e]);
  const out = await convertToPdfA3b(input, { ...OPTS, fonts: { exact: async () => ({ bytes: program, index: 0 }), lookalikes: () => [], face: async () => null } });
  assert.equal(out.status, "converted", JSON.stringify(out).slice(0, 300));
  if (out.status !== "converted") return;
  const after = validate(out.bytes, "3b");
  assert.deepEqual(after.failed, [], `no rule fails (${CFF})`);
});

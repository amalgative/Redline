/**
 * PROBE — the canvas-vs-bake matrix.
 *
 * For every markup type × style property: does the CANVAS read it, and does the
 * BAKE read it? A property read by the canvas and not the bake is a divergence
 * — the thing that looks right on screen and is wrong in the file.
 *
 * Read by neither is "inapplicable" (arrowHead on a rectangle) and is dropped.
 * Read by the bake and not the canvas is reported separately — that direction
 * has never been looked for and is just as much a drift.
 */
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "../../src/engine/export/exportPdf.ts";
import type { Markup } from "../../src/engine/scene/markup.ts";
import { draw } from "./probe-canvas.ts";

const d0 = await PDFDocument.create();
d0.addPage([400, 300]);
const bb = await d0.save();
const BLANK = bb.buffer.slice(bb.byteOffset, bb.byteOffset + bb.byteLength) as ArrayBuffer;

const fmt = (v: unknown): string =>
  JSON.stringify(v, (_k, val) => (typeof val === "number" && !Number.isInteger(val) ? +val.toFixed(4) : val)) ?? String(v);

/**
 * ⚠⚠ **Which output path is swept, and why it matters that it is BOTH.**
 *
 * `markupOutput` defaults to `"annotations"`, so the `/AP` appearance streams
 * are what Revu and Acrobat actually read — and until 2026-07-30 this sweep only
 * ever ran the `"content"` path. Both go through the same `drawMarkup`, so most
 * findings transfer; what does NOT transfer is anything `pdfAnnots.ts` adds or
 * drops around it (`/Contents`, `/IC`, `/CA`, the per-annotation dict), and
 * `buildAppearance`'s own degrade-to-nothing path, which `ROADMAP.md` records as
 * unreported.
 *
 * ⚠ In annotations mode the ink lives in each annotation's `/AP` stream, which
 * the PAGE operator list does not include — so the annotation dictionaries are
 * read too. Comparing only the page ops there would report every markup as
 * honouring nothing, which looks like a catastrophic finding and is an empty
 * page.
 */
const MODE = (process.argv[2] as "content" | "annotations") ?? "content";

const PROBE_UNITS = {
  system: "imperial" as const,
  imperialUnit: "feet-inches" as const,
  metricUnit: "millimeter" as const,
  fractionalPrecision: 16 as const,
  decimalPlaces: 2,
  showUnits: true,
};

const PROBE_CALIBRATION = {
  regions: [],
  default: { scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, unit: "foot" as const },
  pages: {},
};

async function bake(m: Markup): Promise<string> {
  /**
   * ⚠⚠ THE OPTIONS OBJECT, NOT NINETEEN POSITIONAL ARGUMENTS.
   * `exportAnnotatedPdf` used to take them positionally and this call still
   * passed them that way long after the signature changed — so `"content"`
   * arrived as nothing, the export fell back to its `"annotations"` default,
   * the page content came back EMPTY, and the probe measured the appearance
   * stream's own box instead. Every one of the ten types then reported a
   * uniform Δ49pt against a bake anchored at [1,1]: a confident, completely
   * wrong table, printed for as long as it took anyone to run it again.
   *
   * ⚠ TypeScript could not catch it. The extra arguments are simply ignored,
   * and the third — `[]` where an `ExportOptions` belongs — is assignable.
   * This is the README's own warning about `probe-bake.ts` ("a half-maintained
   * tool that prints confident output is worse than no tool") arriving in the
   * one probe that survived it.
   */
  const measureOpts =
    MEASURED.has(m.type)
      ? { units: PROBE_UNITS, calibration: PROBE_CALIBRATION }
      : {};
  const out = await exportAnnotatedPdf(BLANK.slice(0), [m], { markupOutput: MODE, ...measureOpts });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const ops = await page.getOperatorList();
  const parts = ops.fnArray.map((f: number, i: number) => `${f}(${fmt(ops.argsArray[i])})`);
  if (MODE === "annotations") {
    for (const a of await page.getAnnotations({ intent: "display" })) {
      // ⚠ Everything except the id-ish fields, which move per run.
      const { id, ...rest } = a as Record<string, unknown>;
      void id;
      parts.push(`ANNOT ${fmt(rest)}`);
    }
    // Include each annotation's /AP /N Form XObject stream so appearance-only
    // differences (e.g. labelColor, labelBg, labelSize, labelDx, dash arrays)
    // are measured in annotations mode rather than ignored by page.getOperatorList().
    const loaded = await PDFDocument.load(out);
    const loadedPage = loaded.getPages()[0];
    const annotsRef = loadedPage?.node.get(PDFName.of("Annots"));
    const annots = loaded.context.lookupMaybe(annotsRef, PDFArray);
    if (annots) {
      for (let i = 0; i < annots.size(); i++) {
        const annot = loaded.context.lookupMaybe(annots.get(i), PDFDict);
        const ap = annot ? loaded.context.lookupMaybe(annot.get(PDFName.of("AP")), PDFDict) : undefined;
        const n = ap ? loaded.context.lookup(ap.get(PDFName.of("N"))) : undefined;
        if (n instanceof PDFRawStream) {
          parts.push(`AP ${Buffer.from(decodePDFRawStream(n).decode()).toString("latin1")}`);
        }
      }
    }
  }
  // ⚠⚠ **Resolve the font, do not erase it.** Normalising `g_d<N>_f<n>` away was
  // needed for determinism (pdf.js's doc index is a process-wide counter — probe
  // bug #2), but it also erased every genuine FONT change: Helvetica and
  // HelveticaOblique have identical metrics, so switching them moves nothing in
  // the operator list except the resource name. That made the sweep blind to
  // `italic`, and it kept reporting it as canvas-only for `text` and `callout`
  // AFTER the bake had been fixed to honour it. Substituting the resolved
  // BaseFont name fixes both at once.
  const resolved = parts.join("\n").replace(/g_d\d+_f\d+/g, (h) => {
    const f = (page as unknown as { commonObjs: { has(k: string): boolean; get(k: string): { name?: string } } }).commonObjs;
    return (f.has(h) && f.get(h)?.name) || "font";
  });
  await doc.loadingTask.destroy();
  return resolved;
}

const STYLE = {
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null as string | null, fillOpacity: 1, lineStyle: "solid",
  author: "p", createdAt: 0, subject: "p",
};

const TEXT = {
  content: "Sample text that is long enough to wrap onto several lines in this box",
  fontFamily: "Helvetica", fontSize: 12, textColor: "#000000",
  bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2,
};

const SHAPES: Record<string, Record<string, unknown>> = {
  rectangle: { type: "rectangle", x: 50, y: 50, width: 120, height: 80 },
  highlight: { type: "highlight", x: 50, y: 50, width: 120, height: 80 },
  ellipse: { type: "ellipse", cx: 120, cy: 120, rx: 60, ry: 40, angle: 0 },
  line: { type: "line", x1: 50, y1: 50, x2: 200, y2: 160 },
  arrow: { type: "arrow", x1: 50, y1: 50, x2: 200, y2: 160 },
  polyline: { type: "polyline", points: [{ x: 50, y: 50 }, { x: 120, y: 130 }, { x: 200, y: 60 }] },
  polygon: { type: "polygon", points: [{ x: 50, y: 50 }, { x: 160, y: 60 }, { x: 120, y: 160 }] },
  pen: { type: "pen", points: [{ x: 50, y: 50 }, { x: 90, y: 90 }, { x: 140, y: 70 }] },
  arc: { type: "arc", x1: 50, y1: 50, x2: 200, y2: 160, mx: 100, my: 150 },
  text: { type: "text", x: 50, y: 50, width: 160, height: 90, ...TEXT },
  callout: { type: "callout", x: 60, y: 60, width: 140, height: 60, leaders: [[{ x: 250, y: 220 }]], ...TEXT },
  note: { type: "note", x: 80, y: 80, width: 24, height: 24, content: "note body" },
  length: { type: "length", x1: 50, y1: 50, x2: 200, y2: 160 },
  lengthdim: { type: "lengthdim", x1: 50, y1: 50, x2: 200, y2: 160, offset: 24 },
  polylength: { type: "polylength", points: [{ x: 50, y: 50 }, { x: 120, y: 130 }, { x: 200, y: 60 }], closed: false, showSegmentLabels: true },
  area: { type: "area", points: [{ x: 50, y: 50 }, { x: 190, y: 60 }, { x: 150, y: 190 }] },
  count: { type: "count", x: 120, y: 120 },
  // ⚠ The four types the sweep did NOT cover until 2026-07-30. Their absence was
  // NAMED in the README's "not covered" list rather than quietly dropped, which
  // is the only reason it was easy to close.
  image: {
    type: "image", x: 50, y: 50, width: 120, height: 80,
    // A 1x1 red PNG — the smallest thing `embedImages` will accept. The sweep
    // asks which STYLE properties reach the page, so the pixels are irrelevant
    // and a real file would only make the fixture fragile.
    src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  },
  redaction: { type: "redaction", x: 50, y: 50, width: 120, height: 80, overlayText: "REDACTED" },
  flag: { type: "flag", x: 50, y: 50, width: 90, height: 30, label: "A" },
  symbol: { type: "symbol", symbolId: "keynote", x: 50, y: 50, width: 44, height: 52, label: "7" },
};

/** Measurement types must be given their label, or the canvas draws none and
 *  every label* property reads as "unused" on BOTH sides — a false clean. */
const MEASURED = new Set(["length", "lengthdim", "polylength", "area", "count"]);
const optsFor = (m: Record<string, unknown>): Record<string, unknown> => {
  const type = String(m.type);
  if (!MEASURED.has(type)) return {};
  return {
    ...(m.showTotalLabel === false ? {} : { measureLabel: "12'-6\"" }),
    ...(type === "polylength" && m.showSegmentLabels ? { segmentLabels: ["6'-0\"", "6'-6\""] } : {}),
    countIndex: 3,
  };
};

/**
 * ⚠⚠ **Properties that exist on SOME types only.** Sweeping one on a type whose
 * interface does not declare it invents a divergence: the model can never hold
 * that combination, so whichever side happens to read the stray field "wins".
 * `vAlign` is the worked example — it is declared on `TextMarkup` and NOT on
 * `CalloutMarkup`, and the sweep reported `callout vAlign` as a bake-only
 * finding for several commits purely because this file set it. That is probe
 * bug #5 (malformed fixtures) inverted: an EXTRA field rather than a missing
 * one, and it is the harder direction to notice because nothing throws.
 */
const TYPE_ONLY: Record<string, string[]> = {
  vAlign: ["text"],
  // `label` exists on flag and symbol; `arrowHead` only on arrow and callout
  // leaders. Neither is in VARY today, but the map is where they would go.
  bold: ["text", "callout"],
  italic: ["text", "callout"],
  underline: ["text", "callout"],
  align: ["text", "callout"],
  fontSize: ["text", "callout"],
  fontFamily: ["text", "callout"],
  textColor: ["text", "callout"],
  lineHeight: ["text", "callout"],
  // `rotation` is written by `setMarkupRotation` onto ANY markup with no type
  // gating, so it is deliberately absent here — it really does apply to all.
};

const VARY: [string, unknown, unknown][] = [
  ["strokeColor", "#000000", "#ff0000"],
  ["strokeWidth", 2, 9],
  ["strokeOpacity", 1, 0.35],
  ["fillColor", null, "#00ff00"],
  ["fillOpacity", 1, 0.4],
  ["lineStyle", "solid", "dashed"],
  ["dashScale", 1, 4],
  ["noStroke", false, true],
  ["arrowHead", "arrow", "open"],
  ["leaderColor", "#000000", "#0000ff"],
  ["labelSize", 11, 22],
  ["tickStyle", "tick", "dot"],
  ["dimEnd", "arrow", "tick"],
  ["labelColor", "#000000", "#ff00ff"],
  ["labelBg", "#000000", "#ffff00"],
  ["labelBgOpacity", 1, 0.3],
  ["labelPos", "on", "above"],
  ["labelComment", "", "NOTE"],
  ["labelCommentPos", "after", "below"],
  ["labelRotate", false, true],
  ["labelDx", 0, 30],
  ["labelDy", 0, 30],
  ["labelGap", false, true],
  ["showSegmentLabels", false, true],
  ["showTotalLabel", true, false],
  ["rotation", 0, 0.5],
  ["bold", false, true],
  ["italic", false, true],
  ["underline", false, true],
  ["align", "left", "center"],
  ["vAlign", "top", "middle"],
  ["fontSize", 12, 22],
  ["textColor", "#000000", "#ff0000"],
  ["lineHeight", 1.2, 2.4],
  ["fontFamily", "Helvetica", "Courier"],
];

// ── Determinism, both sides, before anything is believed ─────────────────
const bad: string[] = [];
for (const [type, geo] of Object.entries(SHAPES)) {
  const m = { id: "m", page: 0, layerId: null, ...STYLE, ...geo } as unknown as Markup;
  const o = optsFor(m as unknown as Record<string, unknown>);
  const c1 = draw(m, o);
  if (c1.startsWith("THREW")) bad.push(`canvas-threw:${type} — ${c1}`);
  else if (c1 !== draw(m, o)) bad.push(`canvas-nondet:${type}`);
  else if (!c1.trim()) bad.push(`canvas-drew-nothing:${type}`);
  const b1 = await bake(m);
  if (b1 !== (await bake(m))) bad.push(`bake-nondet:${type}`);
}
if (bad.length) {
  console.log("⚠ NOT TRUSTWORTHY:\n  " + bad.join("\n  "));
  process.exit(1);
}
console.log(`determinism (${MODE}): OK on both sides; the canvas throws for no type and draws something for every type\n`);

// ── The matrix ───────────────────────────────────────────────────────────
const canvasOnly: Record<string, string[]> = {};
const bakeOnly: Record<string, string[]> = {};
for (const [type, geo] of Object.entries(SHAPES)) {
  for (const [prop, lo, hi] of VARY) {
    if (TYPE_ONLY[prop] && !TYPE_ONLY[prop].includes(type)) continue;
    const base = { id: "m", page: 0, layerId: null, ...STYLE, ...geo } as Record<string, unknown>;
    const A = { ...base, [prop]: lo } as unknown as Markup;
    const B = { ...base, [prop]: hi } as unknown as Markup;
    const cRead = draw(A, optsFor(A as unknown as Record<string, unknown>)) !== draw(B, optsFor(B as unknown as Record<string, unknown>));
    const bRead = (await bake(A)) !== (await bake(B));
    if (cRead && !bRead) (canvasOnly[type] ??= []).push(prop);
    if (!cRead && bRead) (bakeOnly[type] ??= []).push(prop);
  }
}

console.log("=== ⚠ CANVAS HONOURS IT, THE BAKE DOES NOT (right on screen, wrong in the file) ===");
for (const [t, p] of Object.entries(canvasOnly)) console.log(`${t.padEnd(12)} ${p.join(" ")}`);
console.log("\n=== the other direction: the BAKE reads it and the canvas does not ===");
for (const [t, p] of Object.entries(bakeOnly)) console.log(`${t.padEnd(12)} ${p.join(" ")}`);

/**
 * ⚠⚠ **NO SILENT CAPS.** This run swept ONE output mode. The gate runs only
 * `content`, so a reader who sees this tool pass in `npm test` must be able to
 * tell — from the tool's own output, not from a commit message — that the
 * half Revu and Acrobat actually read was not swept.
 */
console.log(
  `\n▶ COVERAGE OF THIS RUN: markupOutput="${MODE}" only.` +
    (MODE === "content"
      ? '\n⚠ The "annotations" mode is NOT swept here and is NOT in the gate — that is\n' +
        "  the path carrying the /AP appearance streams, which is what Revu and Acrobat\n" +
        "  read. Anything `pdfAnnots.ts` adds or drops around `drawMarkup` is therefore\n" +
        "  unmeasured by this run. Sweep it explicitly:\n" +
        "    node --import tsx --import ./scripts/test-hooks.mjs tools/bake-audit/probe-matrix.ts annotations"
      : "\n▶ This is the /AP path. The gate does NOT run this mode; you ran it by hand."),
);

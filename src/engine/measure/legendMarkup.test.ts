import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { LegendMarkup, Markup } from "../scene/markup.ts";
import type { ScaleCalibration } from "./calibration.ts";
import { UnitsSchema } from "../settings/schema.ts";
import { layoutLegendInBox, legendScopeMarkups, resolveLegend } from "./legendMarkup.ts";
import { resolveAssemblies } from "./assemblies.ts";
import { toolPresetSubject, toolSetLegendSubjects } from "../toolbox/toolbox.ts";
import { exportAnnotatedPdf, readMarkupsPayload } from "../export/exportPdf.ts";
import { renderDiff, renderMarkup } from "../testing/canvasHarness.ts";

/**
 * §141 / §1814 — the PLACED legend (owner, 2026-10-02). What is stored is where it sits and
 * what it totals; its ROWS are recomputed from the drawing every time — never stored.
 */

const BASE = { layerId: null, strokeColor: "#e53935", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0 };
const len = (id: string, page: number, subject: string, x2: number): Markup => ({ ...BASE, id, page, subject, type: "length", x1: 0, y1: 0, x2, y2: 0 }) as never;
const note = (id: string, page: number): Markup => ({ ...BASE, id, page, subject: "Note", type: "note", x: 10, y: 10, width: 20, height: 20, content: "x" }) as never;
const legend = (extra: Partial<LegendMarkup> = {}): LegendMarkup =>
  ({ ...BASE, id: "L", page: 0, subject: "Legend", type: "legend", x: 300, y: 400, width: 200, height: 120, scope: "page", title: "Legend", measurementsOnly: false, maxRows: 20, ...extra }) as never;
const FEET = (perPt: number): ScaleCalibration => ({ scaleX: perPt, scaleY: perPt, isAnisotropic: false, unit: "foot" });
const UNITS = UnitsSchema.parse({ system: "imperial", imperialUnit: "feet", decimalPlaces: 1, showUnits: true });

const ALL: Markup[] = [len("a", 0, "Walls", 100), len("b", 0, "Walls", 50), len("c", 1, "Walls", 100), note("n", 0), len("d", 1, "Pipe", 10), legend()];

test("scope: THIS sheet, EVERY sheet, or the tool set's subjects — and never another legend", () => {
  const ids = (m: LegendMarkup) => legendScopeMarkups(m, ALL).map((x) => x.id).sort();
  assert.deepEqual(ids(legend({ scope: "page" })), ["a", "b", "n"]);
  assert.deepEqual(ids(legend({ scope: "document" })), ["a", "b", "c", "d", "n"]);
  assert.deepEqual(ids(legend({ scope: "toolset", toolSubjects: ["Pipe"] })), ["d"], "the set's subjects, on every page");
  const hidden = ALL.map((m) => (m.id === "a" ? ({ ...m, hidden: true } as Markup) : m));
  assert.ok(!legendScopeMarkups(legend({ scope: "page" }), hidden).some((m) => m.id === "a"), "hidden markups are not counted");
});

test("⚠⚠ each markup is measured at ITS OWN page's scale — a document legend spans sheets", () => {
  // Page 0 at 0.1 ft/pt, page 1 at 0.2 ft/pt: Walls = (100+50)·0.1 + 100·0.2 = 35 ft.
  const cal = (p: number) => (p === 0 ? FEET(0.1) : FEET(0.2));
  const walls = resolveLegend(legend({ scope: "document" }), ALL, cal, UNITS).rows.find((r) => r.subject === "Walls");
  assert.equal(walls?.count, 3);
  assert.match(walls?.total ?? "", /^35(\.0)?/, `total ${walls?.total}`);
  // ⛔ The control: with ONE calibration for all (the old signature) it would read 25 or 50.
});

test("⚠ a page in METRES and a page in FEET are summed in ONE unit, not added raw", () => {
  const cal = (p: number): ScaleCalibration => (p === 0 ? FEET(0.1) : { scaleX: 0.0254, scaleY: 0.0254, isAnisotropic: false, unit: "meter" as never });
  const walls = resolveLegend(legend({ scope: "document" }), ALL, cal, UNITS).rows.find((r) => r.subject === "Walls");
  // 15 ft on page 0, plus 100 pt × 0.0254 m = 2.54 m = 8.333 ft on page 1 → 23.3 ft.
  assert.match(walls?.total ?? "", /^23'-4"/, `total ${walls?.total} — 23.33 ft, architectural`);
});

test("⚠ no units: the rows still count, and NO total is printed in a guessed system", () => {
  const rows = resolveLegend(legend({ scope: "document" }), ALL, () => FEET(0.1), null).rows;
  assert.equal(rows.find((r) => r.subject === "Walls")?.count, 3);
  assert.ok(rows.every((r) => r.total === null));
});

test("takeoffs only, and the row cap — clamped, because it arrives from files too", () => {
  const only = resolveLegend(legend({ scope: "page", measurementsOnly: true }), ALL, () => FEET(0.1), UNITS);
  assert.ok(!only.rows.some((r) => r.subject === "Note"));
  const capped = resolveLegend(legend({ scope: "document", maxRows: 1 }), ALL, () => FEET(0.1), UNITS);
  assert.equal(capped.rows.length, 1);
  assert.equal(capped.hiddenRows, 2, "announced, never silently dropped");
  for (const bad of [Number.NaN, 0, -3, 1e9]) {
    const r = resolveLegend(legend({ scope: "document", maxRows: bad }), ALL, () => FEET(0.1), UNITS);
    assert.ok(r.rows.length >= 1 && r.rows.length <= 60, `maxRows ${bad} → ${r.rows.length}`);
  }
});

test("⚠⚠ the layout FITS its box — every line inside it, at any size; a degenerate box draws nothing NaN", () => {
  const leg = resolveLegend(legend({ scope: "document" }), ALL, () => FEET(0.1), UNITS);
  const measure = (t: string, s: number) => t.length * s * 0.55;
  for (const box of [{ x: 0, y: 0, width: 200, height: 120 }, { x: 50, y: 50, width: 60, height: 30 }, { x: 0, y: 0, width: 800, height: 600 }]) {
    const ops = layoutLegendInBox(leg, "Legend", box, measure);
    for (const op of ops) {
      if (op.kind !== "text") continue;
      assert.ok(op.x >= box.x - 1e-6 && op.x + measure(op.text, op.size) <= box.x + box.width + 1e-6, `text inside ${JSON.stringify(box)}`);
      assert.ok(op.y >= box.y - 1e-6 && op.y + op.size <= box.y + box.height + 1e-6, `baseline inside ${JSON.stringify(box)}`);
    }
  }
  const bigger = layoutLegendInBox(leg, "Legend", { x: 0, y: 0, width: 400, height: 240 }, measure).find((o) => o.kind === "text")!;
  const smaller = layoutLegendInBox(leg, "Legend", { x: 0, y: 0, width: 200, height: 120 }, measure).find((o) => o.kind === "text")!;
  assert.ok(bigger.kind === "text" && smaller.kind === "text" && bigger.size > smaller.size, "resizing SCALES it");
  for (const op of layoutLegendInBox(leg, "Legend", { x: 0, y: 0, width: 0, height: Number.NaN }, measure)) {
    for (const v of Object.values(op)) if (typeof v === "number" && op.kind !== "frame") assert.ok(Number.isFinite(v), JSON.stringify(op));
  }
});

test("§1814 — a tool set's legend counts the subjects its tools TAG, and only those", () => {
  const tools = [
    { id: "1", name: "Wall run", baseTool: "length", style: {}, subject: "Walls" },
    { id: "2", name: "Pipe", baseTool: "length", style: {}, label: "P" },
    // ⚠ A rectangle tool WITH a subject: the schema allows it, and `applyTool` still does not
    // tag its markups with it — so neither may the legend count it.
    { id: "3", name: "Red box", baseTool: "rectangle", style: {}, subject: "Boxes" },
    { id: "4", name: "Wall run 2", baseTool: "length", style: {}, subject: "Walls" },
    { id: "5", name: "Plain length", baseTool: "length", style: {} },
  ] as never[];
  assert.equal(toolPresetSubject(tools[2]), null, "a rectangle tool's markups carry the base default every rectangle shares");
  assert.equal(toolPresetSubject(tools[4]), null, "a measurement tool with no preset tags nothing of its own");
  assert.deepEqual(toolSetLegendSubjects(tools), ["Walls", "Pipe"], "each once; a preset with no subject tags its NAME (applyTool's rule)");
});

/* ── the export ── */

/** ⚠ `reordered` takes the export's REBUILD path, which writes the payload from a second call. */
const REORDERED = [
  { id: "p1", source: "self", sourceIndex: 1, rotate: 0 },
  { id: "p0", source: "self", sourceIndex: 0, rotate: 0 },
];
async function exported(markups: Markup[], markupOutput: "content" | "annotations", reordered = false): Promise<Uint8Array> {
  const src = await PDFDocument.create();
  src.addPage([612, 792]);
  src.addPage([612, 792]);
  const sb = await src.save();
  return exportAnnotatedPdf(sb.buffer.slice(sb.byteOffset, sb.byteOffset + sb.byteLength) as ArrayBuffer, markups, {
    markupOutput,
    ...(reordered ? { pageModel: REORDERED as never } : {}),
    calibration: { regions: [], default: FEET(0.1), pages: {} },
    legendCtx: { calibration: FEET(0.1), units: UNITS },
  });
}
async function pageText(bytes: Uint8Array): Promise<string> {
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const tc = await (await d.getPage(1)).getTextContent();
  await d.loadingTask.destroy();
  return tc.items.map((it) => ("str" in it ? it.str : "")).join("|");
}
async function appearanceText(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Annots")), PDFArray);
  let all = "";
  for (const r of annots.asArray()) {
    const a = doc.context.lookup(r, PDFDict);
    const ap = a.lookup(PDFName.of("AP"));
    const n = ap instanceof PDFDict ? doc.context.lookup(ap.get(PDFName.of("N"))) : undefined;
    // The appearance is a form whose drawing lives in a nested XObject — collect every stream.
    const visit = (o: unknown, seen = new Set<unknown>()) => {
      if (!o || seen.has(o)) return;
      seen.add(o);
      if (o instanceof PDFRawStream) {
        const txt = new TextDecoder("latin1").decode(decodePDFRawStream(o).decode());
        all += txt.replace(/<([0-9A-Fa-f]+)> Tj/g, (_m, h: string) => Buffer.from(h, "hex").toString("latin1"));
        const res = o.dict.lookup(PDFName.of("Resources"));
        const xo = res instanceof PDFDict ? res.lookup(PDFName.of("XObject")) : undefined;
        if (xo instanceof PDFDict) for (const [, v] of xo.entries()) visit(doc.context.lookup(v), seen);
      }
    };
    visit(n);
  }
  return all;
}

test("⚠⚠⚠ the FLATTENED page carries the rows, counted from the drawing", async () => {
  const text = await pageText(await exported(ALL, "content"));
  assert.match(text, /Walls\s+2/, `page text: ${text}`);
  assert.match(text, /Legend/);
});

test("⚠⚠ the default save (annotations): the legend's appearance carries the same rows", async () => {
  const ap = await appearanceText(await exported(ALL, "annotations"));
  assert.match(ap, /Walls  2/, "a viewer that draws appearances shows the rows");
});

test("⚠⚠⚠ the rows are NEVER stored: the project payload holds the legend's settings and no rows — in BOTH save modes", async () => {
  // ⚠ Both modes: the flatten and the annotation save write the payload from two different calls.
  for (const [mode, reordered] of [["annotations", false], ["content", false], ["annotations", true]] as const) {
    const bytes = await exported(ALL, mode, reordered);
    const payload = await readMarkupsPayload(bytes);
    const saved = payload?.markups.find((m) => m.id === "L") as unknown as Record<string, unknown> | undefined;
    assert.ok(saved, `${mode}: the control — the legend IS in the payload`);
    assert.equal("resolvedLegend" in saved!, false, `${mode}: ⛔ a stored row beside a live one is the failure this area guards against`);
    assert.equal(saved!.scope, "page");
    assert.equal(saved!.title, "Legend");
  }
});

test("⚠⚠ LIVE between saves: change the drawing, save again, and the legend changed with it", async () => {
  const more = [...ALL, len("e", 0, "Walls", 10), len("f", 0, "Doors", 10)];
  const text = await pageText(await exported(more, "content"));
  assert.match(text, /Walls\s+3/, `page text: ${text}`);
  assert.match(text, /Doors\s+1/);
});

/* ── the canvas ── */

test("on screen: the box draws, with its rows; without rows it still draws and says so", () => {
  const leg = resolveLegend(legend(), ALL, () => FEET(0.1), UNITS);
  const opts = { width: 612, height: 792, pageHeight: 792 };
  const withRows = renderMarkup(legend(), { ...opts, draw: { legend: leg } });
  assert.ok(withRows.inkNear(400, 515, 0) || withRows.inkCount() > 500, "the legend inks its box");
  assert.ok(withRows.inkNear(301, 450, 1), "the frame's left edge");
  const empty = renderMarkup(legend(), opts);
  assert.ok(empty.inkCount() > 0, "a legend with no rows still shows its box — it does not vanish");
  assert.ok(renderDiff(legend(), legend(), { ...opts, draw: { legend: leg } }).inkCount() === 0, "the control: deterministic");
});

test("resolveLegend appends live assembly BOM summary rows when assemblies are supplied", () => {
  const slab = {
    ...BASE,
    id: "slab-1",
    page: 0,
    subject: "SOG",
    type: "area",
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
      { x: 0, y: 100 },
    ],
    depth: 0.5,
    assemblyId: "concrete-slab",
  } as unknown as Markup;
  const leg = resolveLegend(
    legend({ scope: "page" }),
    [slab, legend()],
    () => FEET(0.1),
    UNITS,
    resolveAssemblies(),
  );
  assert.ok(leg.rows.some((r) => r.subject === "SOG"));
  assert.ok(leg.rows.some((r) => r.subject.includes("Concrete Slab") && r.total?.includes("CY")));
});

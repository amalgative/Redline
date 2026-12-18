import type { Markup } from "../scene/markup";
import type { ScaleCalibration } from "./calibration";
import { UnitsSchema, type Units } from "../settings/schema";
import { buildLegend, type Legend, type LegendRow } from "./legend";
import { evaluateAssemblyForMarkup, type TakeoffAssembly } from "./assemblies";

/**
 * **A legend as a PLACED MARKUP** — §141 *"dynamic legends (live summary tables on page)"* and
 * §1814 *"Legend: Creates a Markups Legend specific to the tools in the tool set."*
 *
 * ## ⚠⚠ The owner's decision, and what it reverses
 *
 * `legendPlace.ts` argued for a legend as CONFIGURATION — positioned by a 3×3 anchor, one per
 * document, drawn at export — because a markup type must cross every whitelist in the
 * codebase and each is a place it can silently stop working. The owner chose the markup
 * (2026-10-02: a legend is a placed markup — drag, select, resize, more than one). The
 * configured legend stays as it was; this is a second, placed kind beside it.
 *
 * ## ⚠⚠ What is STORED and what is NOT
 *
 * - **Stored:** where it sits (its box), what it totals (its scope), its title, whether it
 *   lists takeoffs only, how many rows it may show. For a TOOL-SET legend, a SNAPSHOT of that
 *   set's subjects and name — the owner's snapshot rule (copied into each markup that uses it), so the
 *   legend reads the same on a colleague's machine, which has no copy of your tool sets.
 * - **NEVER stored: the rows.** They are recomputed from the scene on every draw, on screen and
 *   at export, by the same `buildLegend` as everything else — `legendPlace.ts`'s rule, and the
 *   reason the feature is called *dynamic*. A stored total beside a live one is the failure this
 *   whole area guards against. `resolvedLegend` exists only on an export's working copy and is
 *   never written to the project payload (`exportPdf.ts`).
 */

export type LegendMarkupScope =
  /** The sheet it sits on. */
  | "page"
  /** Every page — for a summary sheet. */
  | "document"
  /** §1814 — the markups made with one tool set's tools, matched by SUBJECT on every page. */
  | "toolset";

export interface LegendMarkupFields {
  type: "legend";
  /** The box, canonical points, y-up; `y` is the BOTTOM edge. */
  x: number;
  y: number;
  width: number;
  height: number;
  scope: LegendMarkupScope;
  /** Heading above the rows. Empty hides it. */
  title: string;
  measurementsOnly: boolean;
  maxRows: number;
  /** §1814 — the tool set's subjects when it was placed (a snapshot). Only for `toolset`. */
  toolSubjects?: string[];
  /** §1814 — the tool set's name when it was placed. Only for `toolset`. */
  toolSetName?: string;
}

/** The size a legend is placed at before anyone resizes it. */
export const DEFAULT_LEGEND_BOX = { width: 200, height: 120 } as const;
export const MAX_LEGEND_ROWS = 60;

/** The markups a legend totals — never another legend, which measures nothing and would count itself. */
export function legendScopeMarkups(m: Markup & LegendMarkupFields, all: readonly Markup[]): Markup[] {
  const pool = all.filter((x) => x.type !== "legend" && !(x as { hidden?: boolean }).hidden);
  if (m.scope === "page") return pool.filter((x) => x.page === m.page);
  if (m.scope === "toolset") {
    const subjects = new Set(m.toolSubjects ?? []);
    return pool.filter((x) => subjects.has(x.subject ?? ""));
  }
  return pool;
}

/**
 * The legend's rows, live. Each markup is measured with ITS OWN page's calibration (`calFor`) —
 * a document or tool-set legend spans sheets drawn at different scales.
 * ⚠ `null` units: no totals rather than totals in a guessed system.
 */
export function resolveLegend(
  m: Markup & LegendMarkupFields,
  all: readonly Markup[],
  calFor: (page: number) => ScaleCalibration | undefined,
  units: Units | null,
  assemblies?: readonly TakeoffAssembly[],
): Legend {
  const scoped = legendScopeMarkups(m, all);
  // ⚠ Clamped: `maxRows` arrives from files too, and NaN or 1e9 would be a legend of every row or none.
  const maxRows = Math.max(1, Math.min(MAX_LEGEND_ROWS, Math.floor(m.maxRows) || 20));
  if (!units) {
    // ⚠ `legendPlace.ts`'s rule — no units, no totals: counts are facts, a total in a guessed
    // unit system is not. The rows still list what is there.
    const counted = buildLegend(scoped, undefined, UnitsSchema.parse({}), { measurementsOnly: m.measurementsOnly, maxRows });
    return { rows: counted.rows.map((r) => ({ ...r, total: null })), hiddenRows: counted.hiddenRows };
  }
  const hasAssignedAssembly =
    Boolean(assemblies?.length) && scoped.some((item) => Boolean(item.assemblyId));
  if (!hasAssignedAssembly) {
    return buildLegend(scoped, (x) => calFor(x.page), units, { measurementsOnly: m.measurementsOnly, maxRows });
  }

  const base = buildLegend(scoped, (x) => calFor(x.page), units, {
    measurementsOnly: m.measurementsOnly,
    maxRows: Number.MAX_SAFE_INTEGER,
  });
  const byAsmId = new Map(assemblies!.map((a) => [a.id, a]));
  const agg = new Map<
    string,
    { label: string; unit: string; color: string; quantity: number; cost: number; markupIds: Set<string> }
  >();
  for (const item of scoped) {
    if (!item.assemblyId) continue;
    const asm = byAsmId.get(item.assemblyId);
    if (!asm) continue;
    const pCal = calFor(item.page);
    const lines = evaluateAssemblyForMarkup(
      asm,
      item,
      pCal ? { default: pCal, pages: {}, regions: [] } : null,
    );
    for (const line of lines) {
      const key = `${line.assemblyId}::${line.componentId}`;
      const existing = agg.get(key);
      if (!existing) {
        agg.set(key, {
          label: `${line.assemblyName}: ${line.componentName}`,
          unit: line.unit,
          color: item.strokeColor,
          quantity: line.quantity,
          cost: line.totalCost ?? 0,
          markupIds: new Set([item.id]),
        });
      } else {
        existing.quantity = Number((existing.quantity + line.quantity).toFixed(4));
        existing.cost = Number((existing.cost + (line.totalCost ?? 0)).toFixed(2));
        existing.markupIds.add(item.id);
      }
    }
  }
  const asmRows: LegendRow[] = [...agg.values()].map((entry) => ({
    subject: entry.label,
    color: entry.color,
    count: entry.markupIds.size,
    total:
      entry.cost > 0
        ? `${entry.quantity} ${entry.unit} ($${entry.cost.toFixed(2)})`
        : `${entry.quantity} ${entry.unit}`,
  }));
  const combined = [...base.rows, ...asmRows];
  return {
    rows: combined.slice(0, maxRows),
    hiddenRows: Math.max(0, combined.length - maxRows),
  };
}

/** One thing to draw, in canonical space (y-up). Text `y` is the BASELINE. */
export type LegendDrawOp =
  | { kind: "frame"; x: number; y: number; width: number; height: number }
  | { kind: "swatch"; x: number; y: number; size: number; color: string }
  | { kind: "text"; x: number; y: number; size: number; text: string; muted: boolean; bold: boolean };

/**
 * The legend laid out to FIT its box — ONE layout the canvas and the PDF writer both draw.
 *
 * ⚠⚠ Resizing scales it: the content is laid out at a nominal size, then scaled by the smaller
 * of the box's two ratios, so a legend never spills out of the box someone sized it to.
 * ⚠ `measure` is injected (a canvas context on screen, an embedded font at export) — the box
 * is sized by what each will actually draw with, `layoutLegend`'s rule.
 */
export function layoutLegendInBox(
  legend: Legend,
  title: string,
  box: { x: number; y: number; width: number; height: number },
  measure: (text: string, size: number) => number,
): LegendDrawOp[] {
  // ⚠ A box from a hand-edited file may hold NaN or a negative size: drawn as a point, never as NaN.
  const fin = (v: number) => (Number.isFinite(v) ? v : 0);
  box = { x: fin(box.x), y: fin(box.y), width: Math.max(0, fin(box.width)), height: Math.max(0, fin(box.height)) };
  const ops: LegendDrawOp[] = [{ kind: "frame", x: box.x, y: box.y, width: box.width, height: box.height }];
  const NOMINAL = 10;
  const lines: { text: string; row?: LegendRow; muted: boolean; bold: boolean }[] = [];
  const heading = typeof title === "string" ? title.trim() : "";
  if (heading) lines.push({ text: heading, muted: false, bold: true });
  for (const r of legend.rows) lines.push({ text: `${r.subject || "(no subject)"}  ${r.count}${r.total ? `   ${r.total}` : ""}`, row: r, muted: false, bold: false });
  if (legend.hiddenRows > 0) lines.push({ text: `+${legend.hiddenRows} more`, muted: true, bold: false });
  if (!legend.rows.length) lines.push({ text: "No markups in scope", muted: true, bold: false });

  const pad = NOMINAL * 0.8;
  const rowH = NOMINAL * 1.5;
  const sw = NOMINAL;
  let textW = 0;
  for (const l of lines) textW = Math.max(textW, measure(l.text, NOMINAL) + (l.row ? sw + pad : 0));
  const natW = textW + pad * 2;
  const natH = pad * 2 + rowH * lines.length;
  const fit = Math.min(box.width / natW, box.height / natH);
  // ⚠ A zero or NaN box (a hand-edited file) would make every size NaN and draw nothing silently.
  const k = Number.isFinite(fit) ? Math.max(0.05, fit) : 0.05;

  let baseline = box.y + box.height - (pad + NOMINAL) * k;
  for (const l of lines) {
    let x = box.x + pad * k;
    if (l.row) {
      ops.push({ kind: "swatch", x, y: baseline, size: sw * k, color: l.row.color });
      x += (sw + pad) * k;
    }
    ops.push({ kind: "text", x, y: baseline, size: NOMINAL * k, text: l.text, muted: l.muted, bold: l.bold });
    baseline -= rowH * k;
  }
  return ops;
}

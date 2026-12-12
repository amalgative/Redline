import type { Legend, LegendRow } from "./legend";
import type { StampAnchor } from "../batch/batch";

/**
 * Placing a Dynamic Legend on the page (Feature_list.md §141).
 *
 * *"dynamic legends (live summary tables **on page**)"*
 *
 * ## Why this is CONFIGURATION, not a markup type
 *
 * ⚠ The obvious build is a `legend` markup with geometry and selection — and it
 * is the wrong one. A markup type has to cross every whitelist in this codebase
 * (the patch schema, XFDF emit AND parse, the PDF bake, `shiftMarkup`,
 * `getTool`, the renderer, and now the conductor), and each of those is a place
 * where a legend can silently stop working while every gate stays green.
 *
 * **Headers & Footers already solved this exact problem** (§267-271): they are
 * configuration drawn at export, so they stay live and editable and cross no
 * whitelists at all. A legend is the same shape of thing — a derived summary
 * positioned on the sheet, not an object someone draws. So it is modelled the
 * same way, and this module is the direct sibling of `engine/headers/headers.ts`.
 *
 * ⚠ **The cost, stated rather than hidden:** a configured legend cannot be
 * dragged, selected or resized like a markup. It is positioned by anchor and
 * margin, exactly as a stamp or a header is.
 *
 * ▶ **2026-10-02: the owner chose the markup as well** ("Legend as a placed markup" — drag,
 * select, resize, more than one). It is `measure/legendMarkup.ts`, a second kind BESIDE this
 * one, not a replacement: this configured legend still stamps every sheet of a set from one
 * setting, which a placed markup per sheet cannot. The whitelists this note warned about were
 * crossed one by one, each with a test (`legendMarkup.test.ts`, the type lists, the sweeps).
 *
 * ## Live, not a snapshot
 *
 * ⚠ The rows are NOT stored. They are recomputed from the scene whenever the
 * legend is drawn — on screen and at export — by the same `buildLegend` the view
 * aid uses. A stored total sitting beside a live one is the failure this whole
 * area guards against, and "dynamic" in the feature's own name is the reason.
 */

/** What a legend totals over. */
export type LegendScope =
  /** Just the sheet it is drawn on — what belongs on a drawing. */
  | "page"
  /** Every page, the same numbers on each — for a summary sheet. */
  | "document";

export interface LegendConfig {
  enabled: boolean;
  /** 3×3 placement, the same vocabulary Batch Apply Stamp uses. */
  anchor: StampAnchor;
  /** Distance from the page edge, in points. */
  margin: number;
  scope: LegendScope;
  /** Heading above the rows. Empty hides it. */
  title: string;
  /** Drop rows whose markups measure nothing, leaving a pure takeoff legend. */
  measurementsOnly: boolean;
  /** Cap on rows drawn; the remainder is announced, never silently dropped. */
  maxRows: number;
  fontSize: number;
}

export const DEFAULT_LEGEND_CONFIG: LegendConfig = {
  enabled: false,
  anchor: "topRight",
  margin: 24,
  scope: "page",
  title: "Legend",
  measurementsOnly: false,
  maxRows: 20,
  fontSize: 9,
};

/**
 * Nothing to draw?
 *
 * ⚠ Mirrors `isEmptyHeaderFooter`, and exists for the same reason: the export
 * path must be able to skip the work entirely rather than stamping an empty box
 * on every sheet of a set.
 */
export function isEmptyLegend(cfg: LegendConfig | null | undefined): boolean {
  return !cfg || !cfg.enabled;
}

/** Laid-out geometry, in canonical points. */
export interface LegendBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rowHeight: number;
  padding: number;
  swatch: number;
  /** Rows that fit, and the count that did not. */
  rows: LegendRow[];
  hiddenRows: number;
}

/**
 * Where the legend lands on a page of the given size, and how big it is.
 *
 * `measureText` is injected so this stays pure: the caller supplies whatever can
 * measure in its own world (a canvas context on screen, an embedded font at
 * export). ⚠ Without that the two would size the box differently and the
 * exported legend would clip text the screen showed in full.
 *
 * ⚠ Canonical space is **Y-UP** (HANDOFF trap 3): `y` is the box's BOTTOM edge,
 * and "top" anchors are the greater y. Reading it as screen coordinates puts
 * every legend at the wrong end of the sheet — the same mistake Batch Apply
 * Stamp's anchors carry a warning about.
 */
export function layoutLegend(
  legend: Legend,
  cfg: LegendConfig,
  page: { width: number; height: number },
  measureText: (text: string, fontSize: number) => number,
): LegendBox | null {
  const rows = legend.rows.slice(0, Math.max(0, cfg.maxRows));
  const hiddenRows = legend.hiddenRows + (legend.rows.length - rows.length);
  if (!rows.length) return null;

  const fs = cfg.fontSize;
  const padding = fs * 0.8;
  const rowHeight = fs * 1.5;
  const swatch = fs;

  let textW = cfg.title ? measureText(cfg.title, fs) : 0;
  for (const r of rows) {
    const w =
      measureText(`${r.subject}  ${r.count}`, fs) +
      (r.total ? measureText(`   ${r.total}`, fs) : 0);
    if (w > textW) textW = w;
  }
  if (hiddenRows > 0) {
    const w = measureText(`+${hiddenRows} more`, fs);
    if (w > textW) textW = w;
  }

  const width = textW + padding * 3 + swatch;
  const lines = rows.length + (cfg.title ? 1 : 0) + (hiddenRows > 0 ? 1 : 0);
  const height = padding * 2 + rowHeight * lines;

  const m = cfg.margin;
  const left = m;
  const centreX = (page.width - width) / 2;
  const right = page.width - m - width;
  // ⚠ Y-UP: "top" is the GREATER y.
  const top = page.height - m - height;
  const middleY = (page.height - height) / 2;
  const bottom = m;

  const at: Record<StampAnchor, { x: number; y: number }> = {
    topLeft: { x: left, y: top },
    topCenter: { x: centreX, y: top },
    topRight: { x: right, y: top },
    midLeft: { x: left, y: middleY },
    center: { x: centreX, y: middleY },
    midRight: { x: right, y: middleY },
    bottomLeft: { x: left, y: bottom },
    bottomCenter: { x: centreX, y: bottom },
    bottomRight: { x: right, y: bottom },
  };
  const pos = at[cfg.anchor] ?? at.topRight;

  return {
    x: pos.x,
    y: pos.y,
    width,
    height,
    rowHeight,
    padding,
    swatch,
    rows,
    hiddenRows,
  };
}

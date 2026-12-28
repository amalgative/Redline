/**
 * Symbol library — composite AEC / MEP stamps (keynotes, elevation marks, detail
 * bubbles, electrical + plumbing glyphs). Each symbol is a list of NORMALISED
 * drawing ops in a [0,1]×[0,1] box, y-DOWN (0 = top), so one definition renders
 * to the canvas (viewport + Toolbox swatch) and bakes to PDF from the same data.
 *
 * A `label` op draws the markup's editable text (a keynote number, an elevation
 * value); a `text` op is fixed glyph text baked into the symbol (e.g. "S" for a
 * switch). Radii are a fraction of the box's short side so circles stay round.
 */

import { registerSymbolLookup } from "./symbolLookup";

export type SymGroup =
  | "callout"
  | "structural"
  | "architectural"
  | "civil"
  | "mechanical"
  | "fire"
  | "electrical"
  | "plumbing"
  | "technology"
  | "landscape"
  | "accessibility"
  | "stamp"
  | "dynamic"
  | "legal";

export interface SymLine {
  k: "line";
  x1: number; y1: number; x2: number; y2: number;
}
export interface SymEllipse {
  k: "ellipse";
  cx: number; cy: number;
  /** Radii as a fraction of box width / height (so the oval scales with the box). */
  rx: number; ry: number;
  fill?: boolean;
  noStroke?: boolean;
}
export interface SymPoly {
  k: "poly";
  pts: [number, number][];
  close?: boolean;
  /** Fill the shape (with fillColor if given, else the stroke colour). */
  fill?: boolean;
  /** Draw no outline (fill only). */
  noStroke?: boolean;
}
export interface SymCircle {
  k: "circle";
  cx: number; cy: number; r: number;
  fill?: boolean;
  noStroke?: boolean;
}
export interface SymText {
  k: "text";
  x: number; y: number;
  s: string;
  /** Font size as a fraction of the box height. */
  size: number;
  bold?: boolean;
}
export interface SymLabel {
  k: "label";
  x: number; y: number;
  size: number;
  bold?: boolean;
  /** Render the editable label as stacked lines, split on "/" (or newline) — e.g.
   *  a room tag "OFFICE / 101" draws "OFFICE" over "101". Lines centre on (x, y). */
  stack?: boolean;
  /** Read only one slash-separated part of the label (`0` = before `/`, `1` = after `/`),
   *  e.g. detail callouts `"1 / A-101"` drawing detail # above sheet reference. */
  part?: 0 | 1;
}
export type SymOp = SymLine | SymEllipse | SymPoly | SymCircle | SymText | SymLabel;

export interface SymbolDef {
  id: string;
  name: string;
  group: SymGroup;
  /** Suggested default placement size in canonical points (square unless set). */
  size?: { w: number; h: number };
  /** The symbol shows the markup's editable label (keynote #, elevation value). */
  hasLabel?: boolean;
  /** Seed value for that label when the symbol is first placed. */
  defaultLabel?: string;
  /** Automatically advance the label after each placement (keynotes, tags, grids). */
  autoIncrement?: boolean;
  /** For slash-separated labels (`"1 / A-101"`, `"OFFICE / 101"`), which half advances. */
  incrementPart?: "first" | "last";
  /** Short placeholder/hint shown in the Stamp Collection pre-placement label input. */
  labelHint?: string;
  /** Default stroke colour for the Toolbox tool that places this symbol. */
  color?: string;
  ops: SymOp[];
}

/** Extract a slash-separated segment (`0` or `1`) from a compound stamp label. */
export function labelPart(s: string, part: 0 | 1): string {
  const parts = s.split(/\s*\/\s*/);
  return (parts[part] ?? "").trim();
}

/** Sample a circular arc into a polyline (degrees, box-normalised, y-down). */
function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, segs = 14): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i <= segs; i++) {
    const a = ((a0 + (a1 - a0) * (i / segs)) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/** A scalloped "revision cloud" / plan-canopy outline around [x0,y0]-[x1,y1]:
 *  semicircular bumps bulging outward along each edge (box-normalised, y-down). */
function cloudPts(x0: number, y0: number, x1: number, y1: number, nbx = 3, nby = 2): [number, number][] {
  const pts: [number, number][] = [];
  const bump = (cx: number, cy: number, r: number, a0: number, a1: number) => {
    for (let i = 0; i <= 5; i++) {
      const a = ((a0 + (a1 - a0) * (i / 5)) * Math.PI) / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  };
  const rx = (x1 - x0) / (nbx * 2);
  const ry = (y1 - y0) / (nby * 2);
  for (let k = 0; k < nbx; k++) bump(x0 + rx * (2 * k + 1), y0, rx, 180, 360); // top ↑
  for (let k = 0; k < nby; k++) bump(x1, y0 + ry * (2 * k + 1), ry, 270, 450); // right →
  for (let k = nbx - 1; k >= 0; k--) bump(x0 + rx * (2 * k + 1), y1, rx, 0, 180); // bottom ↓
  for (let k = nby - 1; k >= 0; k--) bump(x0, y0 + ry * (2 * k + 1), ry, 90, 270); // left ←
  return pts;
}

const RED = "#e53935";
/** Neutral "ink" for MEP glyphs — dark for the placed markup (black on paper);
 *  the Toolbox swatch renders these in the theme's text colour instead so they
 *  stay legible on a dark panel. Symbols with an explicit `color` (red callouts,
 *  stamps) keep it everywhere. */
export const SYMBOL_INK = "#1a1a1a";
const INK = SYMBOL_INK;

// ── AEC callout symbols ──────────────────────────────────────────────────────
const CALLOUTS: SymbolDef[] = [
  {
    id: "keynote", name: "Keynote", group: "callout", color: RED, hasLabel: true, defaultLabel: "1",
    autoIncrement: true, labelHint: "Keynote #",
    // A numbered circle (sheet keynote). Hexagons are reserved for fenestration /
    // assembly tags in AEC sets.
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.42 },
      { k: "label", x: 0.5, y: 0.52, size: 0.42, bold: true },
    ],
  },
  {
    id: "detail-bubble", name: "Detail Callout", group: "callout", color: RED, hasLabel: true,
    defaultLabel: "1 / A-101", autoIncrement: true, incrementPart: "first", labelHint: "Detail / Sheet",
    size: { w: 44, h: 52 },
    // FHES/Mahlum detail callout: the detail number in a circle stacked over an
    // oval "callout view" tag that carries the editable sheet reference.
    ops: [
      { k: "circle", cx: 0.5, cy: 0.32, r: 0.28 },
      { k: "label", x: 0.5, y: 0.34, size: 0.3, bold: true, part: 0 },
      { k: "ellipse", cx: 0.5, cy: 0.8, rx: 0.46, ry: 0.16 },
      { k: "label", x: 0.5, y: 0.81, size: 0.17, bold: true, part: 1 },
    ],
  },
  {
    id: "elevation", name: "Elevation Mark", group: "callout", color: RED, hasLabel: true, defaultLabel: "100'-0\"",
    labelHint: "Elevation",
    ops: [
      { k: "line", x1: 0.0, y1: 0.4, x2: 1.0, y2: 0.4 },
      { k: "poly", pts: [[0.36, 0.4], [0.64, 0.4], [0.5, 0.62]], close: true, fill: true },
      { k: "label", x: 0.5, y: 0.2, size: 0.24, bold: true },
    ],
  },
  {
    id: "section-mark", name: "Section Mark", group: "callout", color: RED, hasLabel: true, defaultLabel: "A",
    autoIncrement: true, labelHint: "Section", size: { w: 40, h: 52 },
    // FHES/Mahlum section mark: a circle (section number) with a solid triangular
    // tail showing the cut/view direction.
    ops: [
      { k: "circle", cx: 0.5, cy: 0.36, r: 0.3 },
      { k: "label", x: 0.5, y: 0.38, size: 0.3, bold: true },
      { k: "poly", pts: [[0.34, 0.62], [0.66, 0.62], [0.5, 0.98]], close: true, fill: true },
    ],
  },
  {
    id: "interior-elevation", name: "Interior Elevation", group: "callout", color: RED, hasLabel: true, defaultLabel: "1",
    autoIncrement: true, labelHint: "Elevation #",
    // 4-way interior elevation reference: a diamond with an arrowhead toward each
    // wall and the sheet/detail number centred.
    ops: [
      { k: "poly", pts: [[0.5, 0.18], [0.82, 0.5], [0.5, 0.82], [0.18, 0.5]], close: true },
      { k: "poly", pts: [[0.5, 0.0], [0.4, 0.16], [0.6, 0.16]], close: true, fill: true },
      { k: "poly", pts: [[1.0, 0.5], [0.84, 0.4], [0.84, 0.6]], close: true, fill: true },
      { k: "poly", pts: [[0.5, 1.0], [0.4, 0.84], [0.6, 0.84]], close: true, fill: true },
      { k: "poly", pts: [[0.0, 0.5], [0.16, 0.4], [0.16, 0.6]], close: true, fill: true },
      { k: "label", x: 0.5, y: 0.54, size: 0.26, bold: true },
    ],
  },
  {
    id: "north-arrow", name: "North Arrow", group: "callout", color: INK,
    ops: [
      { k: "line", x1: 0.5, y1: 0.98, x2: 0.5, y2: 0.22 },
      { k: "poly", pts: [[0.38, 0.34], [0.62, 0.34], [0.5, 0.08]], close: true, fill: true },
      { k: "text", x: 0.78, y: 0.24, s: "N", size: 0.26, bold: true },
    ],
  },
  {
    id: "revision-tag", name: "Revision Tag", group: "callout", color: RED, hasLabel: true, defaultLabel: "1",
    labelHint: "Rev #",
    ops: [{ k: "poly", pts: [[0.5, 0.08], [0.92, 0.9], [0.08, 0.9]], close: true }, { k: "label", x: 0.5, y: 0.66, size: 0.32, bold: true }],
  },
  {
    id: "keyed-note", name: "Keyed Note", group: "callout", color: RED, hasLabel: true, defaultLabel: "1",
    autoIncrement: true, labelHint: "Note #",
    // Hexagon keyed note — distinct from the round sheet keynote.
    ops: [
      { k: "poly", pts: [[0.5, 0.06], [0.9, 0.3], [0.9, 0.7], [0.5, 0.94], [0.1, 0.7], [0.1, 0.3]], close: true },
      { k: "label", x: 0.5, y: 0.57, size: 0.4, bold: true },
    ],
  },
  {
    id: "match-line", name: "Match Line", group: "callout", color: RED, size: { w: 132, h: 26 },
    // A heavy match line with its label above it.
    ops: [
      { k: "line", x1: 0.02, y1: 0.66, x2: 0.98, y2: 0.66 },
      { k: "text", x: 0.5, y: 0.32, s: "MATCH LINE", size: 0.4, bold: true },
    ],
  },
  {
    id: "revision-cloud", name: "Revision Cloud", group: "callout", color: RED, hasLabel: true, defaultLabel: "1",
    labelHint: "Rev #", size: { w: 60, h: 48 },
    // A scalloped revision cloud carrying the revision number, with a delta tag.
    ops: [
      { k: "poly", pts: cloudPts(0.1, 0.12, 0.9, 0.72), close: true },
      { k: "label", x: 0.5, y: 0.42, size: 0.26, bold: true },
      { k: "poly", pts: [[0.4, 0.82], [0.6, 0.82], [0.5, 0.99]], close: true, fill: true },
    ],
  },
];

// ── Structural symbols ───────────────────────────────────────────────────────
const STRUCTURAL: SymbolDef[] = [
  {
    id: "grid-bubble", name: "Grid Bubble", group: "structural", hasLabel: true, defaultLabel: "A",
    autoIncrement: true, labelHint: "Grid",
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.44 }, { k: "label", x: 0.5, y: 0.52, size: 0.44, bold: true }],
  },
  {
    id: "column", name: "Column", group: "structural",
    ops: [{ k: "poly", pts: [[0.3, 0.3], [0.7, 0.3], [0.7, 0.7], [0.3, 0.7]], close: true, fill: true }],
  },
  {
    id: "wide-flange", name: "Wide Flange", group: "structural",
    ops: [
      { k: "line", x1: 0.25, y1: 0.22, x2: 0.75, y2: 0.22 },
      { k: "line", x1: 0.25, y1: 0.78, x2: 0.75, y2: 0.78 },
      { k: "line", x1: 0.5, y1: 0.22, x2: 0.5, y2: 0.78 },
    ],
  },
  {
    id: "wall-tag", name: "Wall Tag", group: "structural", hasLabel: true, defaultLabel: "W1",
    autoIncrement: true, labelHint: "Wall type", size: { w: 48, h: 32 },
    ops: [
      { k: "ellipse", cx: 0.5, cy: 0.5, rx: 0.46, ry: 0.42 },
      { k: "label", x: 0.5, y: 0.56, size: 0.42, bold: true },
    ],
  },
  {
    id: "rebar", name: "Rebar Callout", group: "structural", hasLabel: true, defaultLabel: "#5", labelHint: "Bar size",
    ops: [
      { k: "circle", cx: 0.3, cy: 0.5, r: 0.14, fill: true },
      { k: "label", x: 0.66, y: 0.56, size: 0.32, bold: true },
    ],
  },
  {
    id: "weld", name: "Weld Symbol", group: "structural", size: { w: 56, h: 40 },
    // AWS fillet-weld symbol: a reference line, arrow leader, and the fillet triangle.
    ops: [
      { k: "line", x1: 0.1, y1: 0.5, x2: 0.9, y2: 0.5 },
      { k: "line", x1: 0.1, y1: 0.5, x2: 0.02, y2: 0.8 },
      { k: "poly", pts: [[0.5, 0.5], [0.63, 0.5], [0.5, 0.22]], close: true, fill: true },
    ],
  },
  {
    id: "section-cut", name: "Section Cut", group: "structural", size: { w: 44, h: 56 },
    // A cut line with two arrowed flags showing the view direction.
    ops: [
      { k: "line", x1: 0.5, y1: 0.08, x2: 0.5, y2: 0.92 },
      { k: "line", x1: 0.5, y1: 0.2, x2: 0.76, y2: 0.2 },
      { k: "poly", pts: [[0.76, 0.13], [0.92, 0.2], [0.76, 0.27]], close: true, fill: true },
      { k: "line", x1: 0.5, y1: 0.8, x2: 0.76, y2: 0.8 },
      { k: "poly", pts: [[0.76, 0.73], [0.92, 0.8], [0.76, 0.87]], close: true, fill: true },
    ],
  },
];

// ── Architectural symbols ────────────────────────────────────────────────────
const ARCHITECTURAL: SymbolDef[] = [
  {
    id: "door", name: "Door", group: "architectural", size: { w: 44, h: 44 },
    ops: [
      { k: "line", x1: 0.15, y1: 0.85, x2: 0.15, y2: 0.15 },
      { k: "poly", pts: arcPts(0.15, 0.85, 0.7, -90, 0) },
    ],
  },
  {
    id: "double-door", name: "Double Door", group: "architectural", size: { w: 60, h: 40 },
    ops: [
      { k: "line", x1: 0.02, y1: 0.85, x2: 0.02, y2: 0.25 },
      { k: "poly", pts: arcPts(0.02, 0.85, 0.6, -90, 0) },
      { k: "line", x1: 0.98, y1: 0.85, x2: 0.98, y2: 0.25 },
      { k: "poly", pts: arcPts(0.98, 0.85, 0.6, -90, -180) },
    ],
  },
  {
    id: "window", name: "Window", group: "architectural", size: { w: 52, h: 22 },
    ops: [
      { k: "poly", pts: [[0.03, 0.32], [0.97, 0.32], [0.97, 0.68], [0.03, 0.68]], close: true },
      { k: "line", x1: 0.03, y1: 0.5, x2: 0.97, y2: 0.5 },
    ],
  },
  {
    id: "room-tag", name: "Room Tag", group: "architectural", color: RED, hasLabel: true, defaultLabel: "OFFICE / 101",
    autoIncrement: true, incrementPart: "last", labelHint: "Name / Number", size: { w: 60, h: 40 },
    // Stacked room tag: room name over number (edit as "NAME / 000"), split by a
    // rule — the FHES/Mahlum room-tag style.
    ops: [
      { k: "label", x: 0.5, y: 0.5, size: 0.3, bold: true, stack: true },
      { k: "line", x1: 0.16, y1: 0.5, x2: 0.84, y2: 0.5 },
    ],
  },
  {
    id: "door-tag", name: "Door Tag", group: "architectural", hasLabel: true, defaultLabel: "101",
    autoIncrement: true, labelHint: "Door #",
    // A diamond door number tag.
    ops: [
      { k: "poly", pts: [[0.5, 0.06], [0.94, 0.5], [0.5, 0.94], [0.06, 0.5]], close: true },
      { k: "label", x: 0.5, y: 0.57, size: 0.3, bold: true },
    ],
  },
  {
    id: "window-tag", name: "Window Tag", group: "architectural", hasLabel: true, defaultLabel: "A",
    autoIncrement: true, labelHint: "Window type",
    // A hexagon window-type tag.
    ops: [
      { k: "poly", pts: [[0.5, 0.06], [0.9, 0.3], [0.9, 0.7], [0.5, 0.94], [0.1, 0.7], [0.1, 0.3]], close: true },
      { k: "label", x: 0.5, y: 0.57, size: 0.36, bold: true },
    ],
  },
  {
    id: "stair", name: "Stair", group: "architectural", size: { w: 40, h: 52 },
    // Treads with an up-direction arrow.
    ops: [
      { k: "poly", pts: [[0.14, 0.08], [0.86, 0.08], [0.86, 0.92], [0.14, 0.92]], close: true },
      { k: "line", x1: 0.14, y1: 0.28, x2: 0.86, y2: 0.28 },
      { k: "line", x1: 0.14, y1: 0.44, x2: 0.86, y2: 0.44 },
      { k: "line", x1: 0.14, y1: 0.6, x2: 0.86, y2: 0.6 },
      { k: "line", x1: 0.14, y1: 0.76, x2: 0.86, y2: 0.76 },
      { k: "line", x1: 0.5, y1: 0.88, x2: 0.5, y2: 0.2 },
      { k: "poly", pts: [[0.4, 0.3], [0.6, 0.3], [0.5, 0.12]], close: true, fill: true },
    ],
  },
  {
    id: "elevator", name: "Elevator", group: "architectural", size: { w: 44, h: 44 },
    ops: [
      { k: "poly", pts: [[0.14, 0.14], [0.86, 0.14], [0.86, 0.86], [0.14, 0.86]], close: true },
      { k: "line", x1: 0.14, y1: 0.14, x2: 0.86, y2: 0.86 },
      { k: "line", x1: 0.86, y1: 0.14, x2: 0.14, y2: 0.86 },
    ],
  },
  {
    id: "casework", name: "Casework", group: "architectural", size: { w: 56, h: 32 },
    // Base cabinet run (rectangle with a diagonal).
    ops: [
      { k: "poly", pts: [[0.06, 0.2], [0.94, 0.2], [0.94, 0.8], [0.06, 0.8]], close: true },
      { k: "line", x1: 0.06, y1: 0.2, x2: 0.94, y2: 0.8 },
    ],
  },
];

// ── Electrical symbols ───────────────────────────────────────────────────────
const ELECTRICAL: SymbolDef[] = [
  {
    id: "receptacle", name: "Duplex Receptacle", group: "electrical", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.42 },
      { k: "line", x1: 0.42, y1: 0.32, x2: 0.42, y2: 0.68 },
      { k: "line", x1: 0.58, y1: 0.32, x2: 0.58, y2: 0.68 },
    ],
  },
  {
    id: "gfci", name: "GFCI Receptacle", group: "electrical", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.42 },
      { k: "line", x1: 0.42, y1: 0.34, x2: 0.42, y2: 0.62 },
      { k: "line", x1: 0.58, y1: 0.34, x2: 0.58, y2: 0.62 },
      { k: "text", x: 0.5, y: 0.8, s: "GFI", size: 0.2 },
    ],
  },
  {
    id: "switch", name: "Switch", group: "electrical", color: INK,
    ops: [{ k: "text", x: 0.5, y: 0.5, s: "S", size: 0.7, bold: true }],
  },
  {
    id: "switch-3way", name: "3-Way Switch", group: "electrical", color: INK,
    ops: [{ k: "text", x: 0.5, y: 0.5, s: "S", size: 0.7, bold: true }, { k: "text", x: 0.74, y: 0.72, s: "3", size: 0.34 }],
  },
  {
    id: "ceiling-light", name: "Ceiling Light", group: "electrical", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.42 },
      { k: "line", x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8 },
      { k: "line", x1: 0.8, y1: 0.2, x2: 0.2, y2: 0.8 },
    ],
  },
  {
    id: "recessed-light", name: "Recessed Light", group: "electrical", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.42 },
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.18 },
      { k: "line", x1: 0.5, y1: 0.08, x2: 0.5, y2: 0.92 },
      { k: "line", x1: 0.08, y1: 0.5, x2: 0.92, y2: 0.5 },
    ],
  },
  {
    id: "smoke-detector", name: "Smoke Detector", group: "electrical", color: INK,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.44 }, { k: "text", x: 0.5, y: 0.5, s: "SD", size: 0.34, bold: true }],
  },
  {
    id: "electrical-panel", name: "Electrical Panel", group: "electrical", color: INK,
    ops: [
      { k: "poly", pts: [[0.14, 0.14], [0.86, 0.14], [0.86, 0.86], [0.14, 0.86]], close: true },
      { k: "line", x1: 0.14, y1: 0.86, x2: 0.86, y2: 0.14 },
    ],
  },
  {
    id: "junction-box", name: "Junction Box", group: "electrical", color: INK,
    ops: [
      { k: "poly", pts: [[0.24, 0.24], [0.76, 0.24], [0.76, 0.76], [0.24, 0.76]], close: true },
      { k: "text", x: 0.5, y: 0.56, s: "J", size: 0.42, bold: true },
    ],
  },
  {
    id: "data-outlet", name: "Data Outlet", group: "electrical", color: INK,
    // Triangle comms/data outlet.
    ops: [
      { k: "poly", pts: [[0.5, 0.2], [0.86, 0.8], [0.14, 0.8]], close: true },
      { k: "text", x: 0.5, y: 0.66, s: "D", size: 0.28, bold: true },
    ],
  },
  {
    id: "motor", name: "Motor", group: "electrical", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.42 },
      { k: "text", x: 0.5, y: 0.56, s: "M", size: 0.5, bold: true },
    ],
  },
];

// ── Technology / AV / low-voltage device symbols ─────────────────────────────
const TECHNOLOGY: SymbolDef[] = [
  {
    id: "security-camera", name: "Security Camera", group: "technology", color: INK, size: { w: 48, h: 36 },
    // Camera body + lens with a field-of-view.
    ops: [
      { k: "poly", pts: [[0.12, 0.36], [0.5, 0.36], [0.5, 0.64], [0.12, 0.64]], close: true },
      { k: "circle", cx: 0.56, cy: 0.5, r: 0.1, fill: true },
      { k: "line", x1: 0.62, y1: 0.44, x2: 0.94, y2: 0.28 },
      { k: "line", x1: 0.62, y1: 0.56, x2: 0.94, y2: 0.72 },
    ],
  },
  {
    id: "card-reader", name: "Card Reader", group: "technology", color: INK, size: { w: 32, h: 44 },
    ops: [
      { k: "poly", pts: [[0.28, 0.12], [0.72, 0.12], [0.72, 0.88], [0.28, 0.88]], close: true },
      { k: "line", x1: 0.36, y1: 0.28, x2: 0.64, y2: 0.28 },
      { k: "text", x: 0.5, y: 0.62, s: "CR", size: 0.24, bold: true },
    ],
  },
  {
    id: "motion-detector", name: "Motion Detector", group: "technology", color: INK,
    // A ceiling PIR: half-dome with a coverage fan.
    ops: [
      { k: "poly", pts: [...arcPts(0.5, 0.7, 0.36, 180, 360), [0.14, 0.7]], close: true },
      { k: "line", x1: 0.5, y1: 0.7, x2: 0.32, y2: 0.42 },
      { k: "line", x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.38 },
      { k: "line", x1: 0.5, y1: 0.7, x2: 0.68, y2: 0.42 },
    ],
  },
  {
    id: "wireless-ap", name: "Wireless AP", group: "technology", color: INK,
    // Access point: a node radiating two signal arcs.
    ops: [
      { k: "circle", cx: 0.5, cy: 0.72, r: 0.08, fill: true },
      { k: "poly", pts: arcPts(0.5, 0.72, 0.26, 200, 340) },
      { k: "poly", pts: arcPts(0.5, 0.72, 0.42, 210, 330) },
    ],
  },
  {
    id: "av-speaker", name: "Speaker", group: "technology", color: INK, size: { w: 44, h: 40 },
    ops: [
      { k: "poly", pts: [[0.16, 0.4], [0.32, 0.4], [0.32, 0.6], [0.16, 0.6]], close: true },
      { k: "poly", pts: [[0.32, 0.5], [0.58, 0.26], [0.58, 0.74]], close: true },
      { k: "poly", pts: arcPts(0.58, 0.5, 0.2, 300, 60) },
    ],
  },
  {
    id: "av-display", name: "Display", group: "technology", color: INK, size: { w: 48, h: 40 },
    // Wall-mounted monitor / TV.
    ops: [
      { k: "poly", pts: [[0.12, 0.14], [0.88, 0.14], [0.88, 0.66], [0.12, 0.66]], close: true },
      { k: "line", x1: 0.5, y1: 0.66, x2: 0.5, y2: 0.82 },
      { k: "line", x1: 0.32, y1: 0.82, x2: 0.68, y2: 0.82 },
    ],
  },
];

// ── Plumbing symbols ─────────────────────────────────────────────────────────
const PLUMBING: SymbolDef[] = [
  {
    id: "floor-drain", name: "Floor Drain", group: "plumbing", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.44 },
      { k: "line", x1: 0.5, y1: 0.1, x2: 0.5, y2: 0.9 },
      { k: "line", x1: 0.1, y1: 0.5, x2: 0.9, y2: 0.5 },
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.12, fill: true },
    ],
  },
  {
    id: "cleanout", name: "Cleanout", group: "plumbing", color: INK,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.44 }, { k: "text", x: 0.5, y: 0.5, s: "CO", size: 0.32, bold: true }],
  },
  {
    id: "gate-valve", name: "Gate Valve", group: "plumbing", color: INK,
    ops: [
      { k: "poly", pts: [[0.1, 0.18], [0.1, 0.82], [0.5, 0.5]], close: true },
      { k: "poly", pts: [[0.9, 0.18], [0.9, 0.82], [0.5, 0.5]], close: true },
    ],
  },
  {
    id: "check-valve", name: "Check Valve", group: "plumbing", color: INK,
    ops: [
      { k: "poly", pts: [[0.12, 0.2], [0.12, 0.8], [0.62, 0.5]], close: true },
      { k: "line", x1: 0.62, y1: 0.16, x2: 0.62, y2: 0.84 },
    ],
  },
  {
    id: "water-closet", name: "Water Closet", group: "plumbing", color: INK, size: { w: 44, h: 56 },
    ops: [
      { k: "poly", pts: [[0.28, 0.06], [0.72, 0.06], [0.72, 0.26], [0.28, 0.26]], close: true },
      { k: "circle", cx: 0.5, cy: 0.62, r: 0.34 },
    ],
  },
  {
    id: "lavatory", name: "Lavatory", group: "plumbing", color: INK, size: { w: 56, h: 44 },
    ops: [
      { k: "poly", pts: [[0.1, 0.12], [0.9, 0.12], [0.9, 0.88], [0.1, 0.88]], close: true },
      { k: "circle", cx: 0.5, cy: 0.56, r: 0.26 },
      { k: "circle", cx: 0.5, cy: 0.56, r: 0.06, fill: true },
    ],
  },
  {
    id: "shower-drain", name: "Shower Drain", group: "plumbing", color: INK,
    ops: [
      { k: "poly", pts: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]], close: true },
      { k: "line", x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9 },
      { k: "line", x1: 0.9, y1: 0.1, x2: 0.1, y2: 0.9 },
    ],
  },
  {
    id: "hose-bibb", name: "Hose Bibb", group: "plumbing", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.56, r: 0.3 },
      { k: "line", x1: 0.5, y1: 0.26, x2: 0.5, y2: 0.06 },
      { k: "line", x1: 0.3, y1: 0.06, x2: 0.7, y2: 0.06 },
      { k: "text", x: 0.5, y: 0.58, s: "HB", size: 0.24, bold: true },
    ],
  },
];

// ── Accessibility symbols ────────────────────────────────────────────────────
const ADA = "#1e88e5";
const ACCESSIBILITY: SymbolDef[] = [
  {
    id: "ada-accessible", name: "Accessible", group: "accessibility", color: ADA,
    // Stylised ISA wheelchair glyph: head, torso, arm, leg + wheel.
    ops: [
      { k: "circle", cx: 0.42, cy: 0.18, r: 0.09, fill: true },
      { k: "line", x1: 0.44, y1: 0.28, x2: 0.5, y2: 0.56 },
      { k: "line", x1: 0.48, y1: 0.42, x2: 0.74, y2: 0.46 },
      { k: "line", x1: 0.5, y1: 0.56, x2: 0.72, y2: 0.82 },
      { k: "circle", cx: 0.5, cy: 0.62, r: 0.3 },
    ],
  },
  {
    id: "area-of-refuge", name: "Area of Refuge", group: "accessibility", color: ADA, size: { w: 44, h: 44 },
    ops: [
      { k: "poly", pts: [[0.12, 0.12], [0.88, 0.12], [0.88, 0.88], [0.12, 0.88]], close: true },
      { k: "text", x: 0.5, y: 0.56, s: "AOR", size: 0.28, bold: true },
    ],
  },
  {
    id: "restroom", name: "Restroom", group: "accessibility", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.42 },
      { k: "text", x: 0.5, y: 0.56, s: "WC", size: 0.34, bold: true },
    ],
  },
];

// ── Civil / site symbols ─────────────────────────────────────────────────────
const CIVIL: SymbolDef[] = [
  {
    id: "contour", name: "Contour Line", group: "civil", color: INK, hasLabel: true, defaultLabel: "100",
    ops: [
      { k: "poly", pts: [[0.04, 0.66], [0.24, 0.5], [0.44, 0.58], [0.62, 0.42], [0.82, 0.5], [0.96, 0.36]] },
      { k: "label", x: 0.5, y: 0.86, size: 0.22, bold: true },
    ],
  },
  {
    id: "spot-elevation", name: "Spot Elevation", group: "civil", color: INK, hasLabel: true, defaultLabel: "100.00",
    ops: [
      { k: "line", x1: 0.4, y1: 0.2, x2: 0.6, y2: 0.4 },
      { k: "line", x1: 0.6, y1: 0.2, x2: 0.4, y2: 0.4 },
      { k: "label", x: 0.5, y: 0.68, size: 0.24, bold: true },
    ],
  },
  {
    id: "catch-basin", name: "Catch Basin", group: "civil", color: INK,
    ops: [
      { k: "poly", pts: [[0.14, 0.14], [0.86, 0.14], [0.86, 0.86], [0.14, 0.86]], close: true },
      { k: "line", x1: 0.26, y1: 0.26, x2: 0.74, y2: 0.26 },
      { k: "line", x1: 0.26, y1: 0.74, x2: 0.74, y2: 0.74 },
      { k: "text", x: 0.5, y: 0.55, s: "CB", size: 0.3, bold: true },
    ],
  },
  {
    id: "manhole", name: "Manhole", group: "civil", color: INK,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.44 }, { k: "text", x: 0.5, y: 0.55, s: "MH", size: 0.3, bold: true }],
  },
  {
    id: "benchmark", name: "Benchmark", group: "civil", color: INK, hasLabel: true, defaultLabel: "BM-1",
    autoIncrement: true, labelHint: "Benchmark",
    ops: [
      { k: "poly", pts: [[0.5, 0.16], [0.68, 0.5], [0.32, 0.5]], close: true, fill: true },
      { k: "line", x1: 0.2, y1: 0.5, x2: 0.8, y2: 0.5 },
      { k: "label", x: 0.5, y: 0.76, size: 0.22, bold: true },
    ],
  },
];

// ── Landscape / site symbols ─────────────────────────────────────────────────
const PLANT = "#2e7d32";
const LANDSCAPE: SymbolDef[] = [
  {
    id: "tree", name: "Tree", group: "landscape", color: PLANT,
    // Scalloped canopy with a trunk dot.
    ops: [
      { k: "poly", pts: cloudPts(0.08, 0.08, 0.92, 0.92, 4, 4), close: true },
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.06, fill: true },
    ],
  },
  {
    id: "shrub", name: "Shrub", group: "landscape", color: PLANT,
    // A cluster of three planting blobs.
    ops: [
      { k: "circle", cx: 0.34, cy: 0.6, r: 0.24 },
      { k: "circle", cx: 0.62, cy: 0.44, r: 0.22 },
      { k: "circle", cx: 0.66, cy: 0.7, r: 0.2 },
    ],
  },
  {
    id: "light-pole", name: "Site Light", group: "landscape", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.3 },
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.06, fill: true },
      { k: "line", x1: 0.5, y1: 0.2, x2: 0.5, y2: 0.06 },
      { k: "line", x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.94 },
      { k: "line", x1: 0.2, y1: 0.5, x2: 0.06, y2: 0.5 },
      { k: "line", x1: 0.8, y1: 0.5, x2: 0.94, y2: 0.5 },
    ],
  },
  {
    id: "site-sign", name: "Site Sign", group: "landscape", color: INK, size: { w: 36, h: 48 },
    ops: [
      { k: "poly", pts: [[0.18, 0.08], [0.82, 0.08], [0.82, 0.4], [0.18, 0.4]], close: true },
      { k: "line", x1: 0.5, y1: 0.4, x2: 0.5, y2: 0.94 },
    ],
  },
  {
    id: "bollard", name: "Bollard", group: "landscape", color: INK,
    ops: [
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.34 },
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.16, fill: true },
    ],
  },
];

// ── Mechanical / HVAC symbols ────────────────────────────────────────────────
const MECHANICAL: SymbolDef[] = [
  {
    id: "supply-diffuser", name: "Supply Diffuser", group: "mechanical", color: INK,
    // A 4-way throw diffuser: outer square, corner throws, centre neck.
    ops: [
      { k: "poly", pts: [[0.12, 0.12], [0.88, 0.12], [0.88, 0.88], [0.12, 0.88]], close: true },
      { k: "line", x1: 0.12, y1: 0.12, x2: 0.4, y2: 0.4 },
      { k: "line", x1: 0.88, y1: 0.12, x2: 0.6, y2: 0.4 },
      { k: "line", x1: 0.12, y1: 0.88, x2: 0.4, y2: 0.6 },
      { k: "line", x1: 0.88, y1: 0.88, x2: 0.6, y2: 0.6 },
      { k: "poly", pts: [[0.4, 0.4], [0.6, 0.4], [0.6, 0.6], [0.4, 0.6]], close: true },
    ],
  },
  {
    id: "return-grille", name: "Return Grille", group: "mechanical", color: INK,
    ops: [
      { k: "poly", pts: [[0.12, 0.18], [0.88, 0.18], [0.88, 0.82], [0.12, 0.82]], close: true },
      { k: "line", x1: 0.12, y1: 0.34, x2: 0.88, y2: 0.34 },
      { k: "line", x1: 0.12, y1: 0.5, x2: 0.88, y2: 0.5 },
      { k: "line", x1: 0.12, y1: 0.66, x2: 0.88, y2: 0.66 },
    ],
  },
  {
    id: "linear-diffuser", name: "Linear Diffuser", group: "mechanical", color: INK, size: { w: 72, h: 28 },
    ops: [
      { k: "poly", pts: [[0.03, 0.2], [0.97, 0.2], [0.97, 0.8], [0.03, 0.8]], close: true },
      { k: "line", x1: 0.03, y1: 0.5, x2: 0.97, y2: 0.5 },
    ],
  },
  {
    id: "volume-damper", name: "Volume Damper", group: "mechanical", color: INK,
    // Two duct walls with a diagonal blade + operator.
    ops: [
      { k: "line", x1: 0.08, y1: 0.26, x2: 0.92, y2: 0.26 },
      { k: "line", x1: 0.08, y1: 0.74, x2: 0.92, y2: 0.74 },
      { k: "line", x1: 0.32, y1: 0.74, x2: 0.68, y2: 0.26 },
      { k: "circle", cx: 0.5, cy: 0.5, r: 0.08 },
    ],
  },
  {
    id: "thermostat", name: "Thermostat", group: "mechanical", color: INK,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.42 }, { k: "text", x: 0.5, y: 0.56, s: "T", size: 0.5, bold: true }],
  },
  {
    id: "exhaust-fan", name: "Exhaust Fan", group: "mechanical", color: INK,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.42 }, { k: "text", x: 0.5, y: 0.55, s: "EF", size: 0.34, bold: true }],
  },
  {
    id: "equipment-tag", name: "Equipment Tag", group: "mechanical", color: INK, hasLabel: true, defaultLabel: "RTU-1",
    autoIncrement: true, labelHint: "Equipment ID", size: { w: 56, h: 44 },
    ops: [
      { k: "poly", pts: [[0.18, 0.1], [0.82, 0.1], [0.98, 0.5], [0.82, 0.9], [0.18, 0.9], [0.02, 0.5]], close: true },
      { k: "label", x: 0.5, y: 0.56, size: 0.28, bold: true },
    ],
  },
];

// ── Fire-protection symbols ──────────────────────────────────────────────────
const FIRE: SymbolDef[] = [
  {
    id: "sprinkler", name: "Sprinkler Head", group: "fire", color: RED,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.42 }, { k: "circle", cx: 0.5, cy: 0.5, r: 0.12, fill: true }],
  },
  {
    id: "pull-station", name: "Fire Alarm Pull", group: "fire", color: RED,
    ops: [
      { k: "poly", pts: [[0.16, 0.16], [0.84, 0.16], [0.84, 0.84], [0.16, 0.84]], close: true },
      { k: "text", x: 0.5, y: 0.56, s: "F", size: 0.5, bold: true },
    ],
  },
  {
    id: "heat-detector", name: "Heat Detector", group: "fire", color: RED,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.44 }, { k: "text", x: 0.5, y: 0.55, s: "HD", size: 0.32, bold: true }],
  },
  {
    id: "extinguisher", name: "Fire Extinguisher", group: "fire", color: RED,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.44 }, { k: "text", x: 0.5, y: 0.55, s: "FE", size: 0.32, bold: true }],
  },
  {
    id: "horn-strobe", name: "Horn / Strobe", group: "fire", color: RED,
    ops: [
      { k: "poly", pts: [[0.16, 0.2], [0.84, 0.2], [0.84, 0.8], [0.16, 0.8]], close: true },
      { k: "text", x: 0.5, y: 0.57, s: "HS", size: 0.34, bold: true },
    ],
  },
  {
    id: "fire-exit", name: "Exit Sign", group: "fire", color: RED, size: { w: 60, h: 32 },
    ops: [
      { k: "poly", pts: [[0.06, 0.16], [0.94, 0.16], [0.94, 0.84], [0.06, 0.84]], close: true },
      { k: "text", x: 0.5, y: 0.58, s: "EXIT", size: 0.4, bold: true },
    ],
  },
  {
    id: "fire-hydrant", name: "Fire Hydrant", group: "fire", color: RED,
    ops: [{ k: "circle", cx: 0.5, cy: 0.5, r: 0.42 }, { k: "text", x: 0.5, y: 0.55, s: "FH", size: 0.32, bold: true }],
  },
];

// ── Review + legal stamps ────────────────────────────────────────────────────
/** A boxed text stamp (APPROVED, DRAFT, …) — a border + centred label. Width in
 *  canonical pts scales for longer text; height is fixed. */
function boxStamp(id: string, text: string, group: SymGroup, w = 132): SymbolDef {
  return {
    id: `${group}-${id}`, name: text, group, color: RED, size: { w, h: 40 },
    ops: [
      { k: "poly", pts: [[0.03, 0.14], [0.97, 0.14], [0.97, 0.86], [0.03, 0.86]], close: true },
      { k: "text", x: 0.5, y: 0.5, s: text, size: 0.32, bold: true },
    ],
  };
}
const STAMPS: SymbolDef[] = [
  boxStamp("approved", "APPROVED", "stamp"),
  boxStamp("approved-as-noted", "APPROVED AS NOTED", "stamp", 184),
  boxStamp("reviewed", "REVIEWED", "stamp"),
  boxStamp("revise-resubmit", "REVISE & RESUBMIT", "stamp", 190),
  boxStamp("rejected", "REJECTED", "stamp"),
  boxStamp("for-review", "FOR REVIEW", "stamp"),
  boxStamp("as-built", "AS-BUILT", "stamp"),
  boxStamp("nfc", "NOT FOR CONSTRUCTION", "stamp", 214),
  boxStamp("void", "VOID", "stamp", 88),
];
// ── Dynamic stamps (variable substitution at placement) ──────────────────────
/** A boxed dynamic stamp: a border + an editable label seeded with token text
 *  that resolves at placement — {date}/{time}/{datetime}/{user}/{file}/{page}/
 *  {bates}. An optional fixed caption sits above the resolved value. */
function dynStamp(id: string, name: string, template: string, w = 132, caption?: string): SymbolDef {
  const ops: SymOp[] = [
    { k: "poly", pts: [[0.03, 0.14], [0.97, 0.14], [0.97, 0.86], [0.03, 0.86]], close: true },
  ];
  if (caption) {
    ops.push({ k: "text", x: 0.5, y: 0.36, s: caption, size: 0.24, bold: true });
    ops.push({ k: "label", x: 0.5, y: 0.7, size: 0.22 });
  } else {
    ops.push({ k: "label", x: 0.5, y: 0.56, size: 0.3, bold: true });
  }
  return {
    id: `dyn-${id}`, name, group: "dynamic", color: RED, hasLabel: true,
    defaultLabel: template, size: { w, h: caption ? 48 : 36 }, ops,
  };
}
const DYNAMIC: SymbolDef[] = [
  dynStamp("date", "Date", "{date}", 108),
  dynStamp("datetime", "Date & Time", "{datetime}", 168),
  dynStamp("user", "User", "{user}", 120),
  dynStamp("page", "Page", "Page {page}", 96),
  dynStamp("file", "Filename", "{file}", 180),
  dynStamp("pageof", "Page X of Y", "Page {page} of {pages}", 132),
  dynStamp("approved", "Approved (By & Date)", "{user} · {date}", 168, "APPROVED"),
  dynStamp("reviewed", "Reviewed", "{user} · {date}", 168, "REVIEWED"),
  dynStamp("received", "Received", "{date}", 132, "RECEIVED"),
  dynStamp("checked", "Checked By", "{user}, {title}", 184, "CHECKED BY"),
  dynStamp("initials", "Initials & Date", "{initials} · {date}", 120),
  dynStamp("count", "Numbered Counter", "{count}", 64),
  dynStamp("alpha", "Letter Counter", "{alpha}", 64),
  dynStamp("bates", "Bates Number", "{bates}", 132),
  dynStamp("rev", "Revision", "Rev {rev} · {date}", 156),
  dynStamp("sheet", "Sheet Number", "{sheet}", 108),
  dynStamp("sheetrev", "Sheet & Revision", "{sheet} · Rev {rev}", 168, "ISSUED"),
];

const LEGAL: SymbolDef[] = [
  boxStamp("draft", "DRAFT", "legal", 96),
  boxStamp("confidential", "CONFIDENTIAL", "legal", 168),
  boxStamp("preliminary", "PRELIMINARY", "legal", 160),
  boxStamp("copy", "COPY", "legal", 88),
  boxStamp("original", "ORIGINAL", "legal", 132),
];

export const SYMBOLS: SymbolDef[] = [
  ...CALLOUTS, ...STRUCTURAL, ...ARCHITECTURAL, ...CIVIL, ...LANDSCAPE, ...MECHANICAL,
  ...FIRE, ...ELECTRICAL, ...PLUMBING, ...TECHNOLOGY, ...ACCESSIBILITY, ...STAMPS, ...DYNAMIC, ...LEGAL,
];

const BY_ID = new Map(SYMBOLS.map((s) => [s.id, s]));
export const getSymbol = (id: string): SymbolDef | undefined => BY_ID.get(id);
registerSymbolLookup(getSymbol);

export const SYMBOL_GROUPS: { group: SymGroup; label: string }[] = [
  { group: "callout", label: "Callouts" },
  { group: "structural", label: "Structural" },
  { group: "architectural", label: "Architectural" },
  { group: "civil", label: "Civil / Site" },
  { group: "landscape", label: "Landscape" },
  { group: "mechanical", label: "Mechanical / HVAC" },
  { group: "fire", label: "Fire Protection" },
  { group: "electrical", label: "Electrical" },
  { group: "plumbing", label: "Plumbing" },
  { group: "technology", label: "Technology / AV" },
  { group: "accessibility", label: "Accessibility" },
  { group: "stamp", label: "Review Stamps" },
  { group: "dynamic", label: "Dynamic Stamps" },
  { group: "legal", label: "Legal" },
];

/** Default placement size (canonical pts) for a symbol. */
export function symbolSize(def: SymbolDef): { w: number; h: number } {
  return def.size ?? { w: 40, h: 40 };
}

export interface SymbolDrawOpts {
  strokeColor: string;
  lineWidth: number;
  strokeOpacity?: number;
  fillColor?: string | null;
  fillOpacity?: number;
  label?: string;
}

/**
 * Draw a symbol's ops into a screen-space box (top-left origin, y-down). Shared
 * by the viewport renderer and the Toolbox swatch so both read identically.
 */
export function drawSymbolCanvas(
  ctx: CanvasRenderingContext2D,
  def: SymbolDef,
  box: { x: number; y: number; w: number; h: number },
  opts: SymbolDrawOpts,
): void {
  const { x, y, w, h } = box;
  const rad = Math.min(w, h);
  const mx = (nx: number) => x + nx * w;
  const my = (ny: number) => y + ny * h;
  const stroke = opts.strokeColor;
  const fillCol = opts.fillColor || stroke;
  const so = opts.strokeOpacity ?? 1;
  const fo = opts.fillOpacity ?? 1;

  ctx.save();
  ctx.setLineDash([]);
  ctx.lineWidth = opts.lineWidth;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  for (const op of def.ops) {
    if (op.k === "line") {
      ctx.globalAlpha = so;
      ctx.strokeStyle = stroke;
      ctx.beginPath();
      ctx.moveTo(mx(op.x1), my(op.y1));
      ctx.lineTo(mx(op.x2), my(op.y2));
      ctx.stroke();
    } else if (op.k === "poly") {
      ctx.beginPath();
      op.pts.forEach(([px, py], i) => (i ? ctx.lineTo(mx(px), my(py)) : ctx.moveTo(mx(px), my(py))));
      if (op.close) ctx.closePath();
      if (op.fill) {
        ctx.globalAlpha = fo;
        ctx.fillStyle = fillCol;
        ctx.fill();
      }
      if (!op.noStroke) {
        ctx.globalAlpha = so;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
    } else if (op.k === "circle" || op.k === "ellipse") {
      ctx.beginPath();
      if (op.k === "circle") ctx.ellipse(mx(op.cx), my(op.cy), op.r * rad, op.r * rad, 0, 0, Math.PI * 2);
      else ctx.ellipse(mx(op.cx), my(op.cy), op.rx * w, op.ry * h, 0, 0, Math.PI * 2);
      if (op.fill) {
        ctx.globalAlpha = fo;
        ctx.fillStyle = fillCol;
        ctx.fill();
      }
      if (!op.noStroke) {
        ctx.globalAlpha = so;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      }
    } else {
      // text | label
      const raw = op.k === "label" ? (opts.label ?? "") : op.s;
      const s = op.k === "label" && op.part !== undefined ? labelPart(raw, op.part) : raw;
      if (!s) continue;
      ctx.globalAlpha = so;
      ctx.fillStyle = stroke;
      ctx.font = `${op.bold ? "700" : "400"} ${op.size * h}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      // Stacked labels (room tags): split "OFFICE / 101" into centred lines.
      if (op.k === "label" && op.stack) {
        const lines = s.split(/\s*\/\s*|\n/).filter((l) => l.length);
        const lh = op.size * h * 1.15;
        const y0 = my(op.y) - (lh * (lines.length - 1)) / 2;
        lines.forEach((ln, i) => ctx.fillText(ln, mx(op.x), y0 + i * lh));
      } else {
        ctx.fillText(s, mx(op.x), my(op.y));
      }
    }
  }
  ctx.restore();
}

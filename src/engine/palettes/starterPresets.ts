import { normalizePattern, type HatchPatternSet } from "./hatchSets";
import { normalizeStyle, type LineStyleSet } from "./lineStyleSets";

export const AEC_LINE_STYLE_SET_ID = "aec-starter-lines";
export const AEC_HATCH_SET_ID = "aec-starter-hatches";

const rawLineStyles = [
  {
    id: "aec-gas",
    name: "Gas (—G—)",
    elements: [
      { kind: "line" as const, id: "g1", dash: [18, 12], width: 1.5, offset: 0 },
      { kind: "text" as const, id: "g2", text: "G", size: 7, interval: 30, offset: 0 },
    ],
  },
  {
    id: "aec-water",
    name: "Domestic Water (—W—)",
    elements: [
      { kind: "line" as const, id: "w1", dash: [20, 12], width: 1.5, offset: 0 },
      { kind: "text" as const, id: "w2", text: "W", size: 7, interval: 32, offset: 0 },
    ],
  },
  {
    id: "aec-sanitary",
    name: "Sanitary (—SAN—)",
    elements: [
      { kind: "line" as const, id: "s1", dash: [20, 18], width: 1.5, offset: 0 },
      { kind: "text" as const, id: "s2", text: "SAN", size: 6.5, interval: 38, offset: 0 },
    ],
  },
  {
    id: "aec-electric",
    name: "Electrical (—E—)",
    elements: [
      { kind: "line" as const, id: "e1", dash: [16, 12], width: 1.5, offset: 0 },
      { kind: "text" as const, id: "e2", text: "E", size: 7, interval: 28, offset: 0 },
    ],
  },
  {
    id: "aec-fence",
    name: "Fence (—X—)",
    elements: [
      { kind: "line" as const, id: "f1", dash: [], width: 1, offset: 0 },
      {
        kind: "vector" as const,
        id: "f2",
        points: [[-3, -3], [3, 3]],
        interval: 22,
        offset: 0,
        closed: false,
      },
      {
        kind: "vector" as const,
        id: "f3",
        points: [[-3, 3], [3, -3]],
        interval: 22,
        offset: 0,
        closed: false,
      },
    ],
  },
  {
    id: "aec-property",
    name: "Property Line (— · · —)",
    elements: [
      { kind: "line" as const, id: "p1", dash: [24, 4, 2, 4, 2, 4], width: 1.5, offset: 0 },
    ],
  },
];

const rawHatches = [
  {
    id: "aec-concrete",
    name: "Concrete (Aggregate)",
    families: [
      { angle: 45, origin: [0, 0] as [number, number], delta: [0, 18] as [number, number], dash: [2, 14] },
      { angle: 135, origin: [6, 3] as [number, number], delta: [0, 18] as [number, number], dash: [2, 16] },
      { angle: 0, origin: [3, 9] as [number, number], delta: [0, 20] as [number, number], dash: [4, 20] },
    ],
  },
  {
    id: "aec-earth",
    name: "Earth",
    families: [
      { angle: 0, origin: [0, 0] as [number, number], delta: [14, 14] as [number, number], dash: [8, 8] },
      { angle: 0, origin: [0, 3] as [number, number], delta: [14, 14] as [number, number], dash: [8, 8] },
      { angle: 90, origin: [10, 4] as [number, number], delta: [14, 14] as [number, number], dash: [8, 8] },
      { angle: 90, origin: [13, 4] as [number, number], delta: [14, 14] as [number, number], dash: [8, 8] },
    ],
  },
  {
    id: "aec-cmu",
    name: "CMU Block",
    families: [
      { angle: 0, origin: [0, 0] as [number, number], delta: [0, 8] as [number, number], dash: [] },
      { angle: 90, origin: [0, 0] as [number, number], delta: [8, 16] as [number, number], dash: [8, 8] },
    ],
  },
  {
    id: "aec-steel-dbl",
    name: "Steel 45° Double",
    families: [
      { angle: 45, origin: [0, 0] as [number, number], delta: [0, 12] as [number, number], dash: [] },
      { angle: 45, origin: [0, 3] as [number, number], delta: [0, 12] as [number, number], dash: [] },
    ],
  },
  {
    id: "aec-insulation",
    name: "Rigid Insulation",
    families: [
      { angle: 45, origin: [0, 0] as [number, number], delta: [0, 10] as [number, number], dash: [] },
      { angle: 135, origin: [0, 0] as [number, number], delta: [0, 10] as [number, number], dash: [] },
    ],
  },
  {
    id: "aec-gravel",
    name: "Gravel",
    families: [
      { angle: 30, origin: [0, 0] as [number, number], delta: [10, 12] as [number, number], dash: [4, 10] },
      { angle: 150, origin: [4, 2] as [number, number], delta: [10, 12] as [number, number], dash: [4, 12] },
      { angle: 90, origin: [2, 6] as [number, number], delta: [12, 14] as [number, number], dash: [3, 13] },
    ],
  },
];

export const BUILTIN_AEC_LINE_STYLE_SET: LineStyleSet = {
  id: AEC_LINE_STYLE_SET_ID,
  name: "AEC Utilities & Site",
  styles: rawLineStyles.flatMap((s) => {
    const n = normalizeStyle(s);
    return n ? [n] : [];
  }),
};

export const BUILTIN_AEC_HATCH_SET: HatchPatternSet = {
  id: AEC_HATCH_SET_ID,
  name: "AEC Materials",
  patterns: rawHatches.flatMap((p) => {
    const n = normalizePattern(p);
    return n ? [n] : [];
  }),
};

/** Idempotently append the built-in AEC line style starter set without overwriting user edits. */
export function mergeStarterLineStyleSets(existing: readonly LineStyleSet[]): LineStyleSet[] {
  if (existing.some((s) => s.id === AEC_LINE_STYLE_SET_ID)) return [...existing];
  return [...existing, BUILTIN_AEC_LINE_STYLE_SET];
}

/** Idempotently append the built-in AEC hatch starter set without overwriting user edits. */
export function mergeStarterHatchSets(existing: readonly HatchPatternSet[]): HatchPatternSet[] {
  if (existing.some((s) => s.id === AEC_HATCH_SET_ID)) return [...existing];
  return [...existing, BUILTIN_AEC_HATCH_SET];
}

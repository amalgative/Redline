export interface Sync2DInput {
  xPt: number;
  yPt: number;
  pageW: number;
  pageH: number;
  sheetLabel?: string;
  spaceName?: string;
  modelBox: { min: [number, number, number]; max: [number, number, number] };
  storeys: readonly { id: string; name: string; elevation: number }[];
}

export interface Sync3DTarget {
  target: [number, number, number];
  storeyId?: string;
  cutElevation?: number;
}

/**
 * Map a 2D PDF canonical point (Y-up) onto a 3D BIM model bounding box and
 * heuristically pick the matching storey cut plane from the sheet label or space name.
 */
export function map2DPointTo3DTarget(input: Sync2DInput): Sync3DTarget {
  const { xPt, yPt, pageW, pageH, modelBox, storeys } = input;
  const u = pageW > 0 ? Math.max(0, Math.min(1, xPt / pageW)) : 0.5;
  const v = pageH > 0 ? Math.max(0, Math.min(1, yPt / pageH)) : 0.5;

  const x = modelBox.min[0] + u * (modelBox.max[0] - modelBox.min[0]);
  // PDF Y-up maps toward -Z in Three.js Y-up right-handed plan view.
  const z = modelBox.max[2] - v * (modelBox.max[2] - modelBox.min[2]);

  const hint = `${input.sheetLabel ?? ""} ${input.spaceName ?? ""}`.toLowerCase();
  let matched: { id: string; name: string; elevation: number } | undefined;

  if (storeys.length > 0 && hint.trim()) {
    matched = storeys.find((s) => hint.includes(s.name.toLowerCase()));
    if (!matched) {
      const levelNum = hint.match(/\b(?:level|lvl|fl|floor|l)\s*[-.]?\s*(\d{1,2})\b/i)?.[1];
      if (levelNum) {
        matched = storeys.find((s) => new RegExp(`\\b${levelNum}\\b`).test(s.name));
      }
    }
    if (!matched && /roof/i.test(hint)) {
      matched = storeys.find((s) => /roof/i.test(s.name)) ?? storeys[storeys.length - 1];
    }
  }

  const ordered = [...storeys].sort((a, b) => a.elevation - b.elevation);
  let cutElevation: number | undefined;
  let y = (modelBox.min[1] + modelBox.max[1]) / 2;

  if (matched) {
    const idx = ordered.findIndex((s) => s.id === matched!.id);
    const next = idx >= 0 && idx + 1 < ordered.length ? ordered[idx + 1]! : undefined;
    const height = next ? Math.max(1, next.elevation - matched.elevation) : 3;
    cutElevation = matched.elevation + Math.min(2.6, Math.max(0.5, height * 0.85));
    y = matched.elevation + Math.min(1.5, height * 0.5);
  }

  return {
    target: [x, y, z],
    ...(matched ? { storeyId: matched.id } : {}),
    ...(cutElevation !== undefined ? { cutElevation } : {}),
  };
}

import { boxSize, type Box3 } from "./camera";

export type ProjectionMode = "perspective" | "orthographic";
export type Point3 = [number, number, number];

export interface Measurement3D {
  a: Point3;
  b: Point3;
  distance: number;
  dx: number;
  dy: number;
  dz: number;
}

export interface SectionState {
  xEnabled: boolean;
  xPct: number;
  yEnabled: boolean;
  yPct: number;
  zEnabled: boolean;
  zPct: number;
}

export interface SavedViewpoint {
  id: string;
  name: string;
  orbit: { theta: number; phi: number; distance: number };
  target: Point3;
  projection?: ProjectionMode;
  section?: SectionState;
}

export interface Model3DEntry {
  viewpoints: SavedViewpoint[];
  section: SectionState;
  projection: ProjectionMode;
}

export type Model3DPersistedState = Record<string, Model3DEntry>;

export const DEFAULT_SECTION_STATE: SectionState = {
  xEnabled: false,
  xPct: 100,
  yEnabled: false,
  yPct: 100,
  zEnabled: false,
  zPct: 100,
};

/**
 * Compute the Three.js Plane constant for a `Vector3(-1|0|0, ...)` clip plane
 * cutting at `pct` in `[0, 100]` between `[min, max]`.
 * Leaves a tiny positive epsilon when `pct >= 100` so the outer surface stays unclipped.
 */
export function sectionPlaneConstant(min: number, max: number, pct: number): number {
  const clamped = Math.max(0, Math.min(100, pct));
  const span = Math.max(0.0001, max - min);
  const pos = min + (span * clamped) / 100;
  return clamped >= 99.9 ? pos + 1e-4 : pos;
}

/** Format axis-aligned bounding-box dimensions (`W × H × D`) for display in the Model panel. */
export function formatBoxDimensions(box: Box3): string {
  const [w, h, d] = boxSize(box);
  const fmt = (n: number) => Math.max(0, n).toFixed(2);
  return `${fmt(w)} × ${fmt(h)} × ${fmt(d)}`;
}

/** Match an orthographic camera frustum's vertical span to perspective FOV at the target orbit distance. */
export function orthoFrustumForDistance(
  distance: number,
  fovDeg: number,
  aspect: number,
): { left: number; right: number; top: number; bottom: number } {
  const safeDist = Math.max(1e-4, distance);
  const safeAspect = Math.max(1e-4, aspect);
  const halfH = Math.max(1e-4, safeDist * Math.tan((fovDeg * Math.PI) / 360));
  const halfW = halfH * safeAspect;
  return { left: -halfW, right: halfW, top: halfH, bottom: -halfH };
}

/** Compute Euclidean distance and axis deltas between two 3D points. */
export function measurePoints3D(a: Point3, b: Point3): Measurement3D {
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  const dz = Math.abs(b[2] - a[2]);
  const distance = Math.hypot(dx, dy, dz);
  return { a: [...a], b: [...b], distance, dx, dy, dz };
}

/** Format a 3D point-to-point measurement readout. */
export function formatDistance3D(m: Measurement3D): string {
  return `${m.distance.toFixed(3)} (ΔX ${m.dx.toFixed(2)}, ΔY ${m.dy.toFixed(2)}, ΔZ ${m.dz.toFixed(2)})`;
}

function finiteNum(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function readPoint3(raw: unknown): Point3 | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const x = finiteNum(raw[0]);
  const y = finiteNum(raw[1]);
  const z = finiteNum(raw[2]);
  return x !== null && y !== null && z !== null ? [x, y, z] : null;
}

function readSection(raw: unknown): SectionState | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const pct = (v: unknown, def: number) => {
    const n = finiteNum(v);
    return n === null ? def : Math.max(0, Math.min(100, n));
  };
  return {
    xEnabled: Boolean(o.xEnabled),
    xPct: pct(o.xPct, 100),
    yEnabled: Boolean(o.yEnabled),
    yPct: pct(o.yPct, 100),
    zEnabled: Boolean(o.zEnabled),
    zPct: pct(o.zPct, 100),
  };
}

/** Validate serialized 3D viewpoints, section cuts, and camera mode from a PDF/sidecar payload. */
export function sanitizeModel3DState(raw: unknown): Model3DPersistedState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Model3DPersistedState = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !val || typeof val !== "object" || Array.isArray(val)) continue;
    const entry = val as Record<string, unknown>;
    const rawVps = Array.isArray(entry.viewpoints) ? entry.viewpoints : [];
    const viewpoints: SavedViewpoint[] = [];
    for (const item of rawVps) {
      if (!item || typeof item !== "object") continue;
      const vp = item as Record<string, unknown>;
      const orbitRaw = vp.orbit as Record<string, unknown> | undefined;
      const theta = finiteNum(orbitRaw?.theta);
      const phi = finiteNum(orbitRaw?.phi);
      const distance = finiteNum(orbitRaw?.distance);
      const target = readPoint3(vp.target);
      if (
        typeof vp.id === "string" &&
        typeof vp.name === "string" &&
        theta !== null &&
        phi !== null &&
        distance !== null &&
        distance > 0 &&
        target
      ) {
        const proj =
          vp.projection === "orthographic" || vp.projection === "perspective"
            ? vp.projection
            : undefined;
        const sec = readSection(vp.section);
        viewpoints.push({
          id: vp.id,
          name: vp.name,
          orbit: { theta, phi, distance },
          target,
          ...(proj ? { projection: proj } : {}),
          ...(sec ? { section: sec } : {}),
        });
      }
    }
    const section = readSection(entry.section) ?? DEFAULT_SECTION_STATE;
    const projection: ProjectionMode =
      entry.projection === "orthographic" ? "orthographic" : "perspective";
    const hasCustomSection =
      section.xEnabled ||
      section.yEnabled ||
      section.zEnabled ||
      section.xPct !== 100 ||
      section.yPct !== 100 ||
      section.zPct !== 100;
    if (viewpoints.length > 0 || hasCustomSection || projection !== "perspective") {
      out[key] = { viewpoints, section, projection };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

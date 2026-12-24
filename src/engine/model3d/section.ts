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
  xFlip?: boolean;
  yEnabled: boolean;
  yPct: number;
  yFlip?: boolean;
  zEnabled: boolean;
  zPct: number;
  zFlip?: boolean;
  /** Optional 6-plane Section Box mode (`0..100` percentage bounds along X/Y/Z). */
  boxEnabled?: boolean;
  minXPct?: number;
  maxXPct?: number;
  minYPct?: number;
  maxYPct?: number;
  minZPct?: number;
  maxZPct?: number;
}

export interface SavedViewpoint {
  id: string;
  name: string;
  orbit: { theta: number; phi: number; distance: number };
  target: Point3;
  projection?: ProjectionMode;
  section?: SectionState;
}

export interface Model3DSheetLink {
  id: string;
  label: string;
  page: number;
  sheetLabel?: string;
  nodeId?: string;
  viewpointId?: string;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface Model3DPinComment {
  id: string;
  author: string;
  date: string;
  text: string;
}

export interface Model3DPin {
  id: string;
  title: string;
  notes?: string;
  status: "open" | "resolved";
  pos: Point3;
  cameraDirection?: Point3;
  cameraFov?: number;
  elementId?: string;
  elementName?: string;
  linkedMarkupId?: string;
  linkedPage?: number;
  viewpointId?: string;
  snapshotDataUrl?: string;
  createdAt: number;
  author?: string;
  priority?: string;
  assignedTo?: string;
  comments?: Model3DPinComment[];
}

export type PersistedClashStatus = "open" | "approved" | "resolved";

export interface Model3DEntry {
  viewpoints: SavedViewpoint[];
  section: SectionState;
  projection: ProjectionMode;
  sheetLinks?: Model3DSheetLink[];
  pins?: Model3DPin[];
  clashStatuses?: Record<string, PersistedClashStatus>;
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

/**
 * Compute all active clipping planes (`normal` + `constant` in Three.js Plane convention
 * `normal · p + constant >= 0` stays visible) from single-axis cuts and/or the 6-plane Section Box.
 */
export function sectionBoxPlanes(
  box: Box3,
  s: SectionState,
): { normal: Point3; constant: number }[] {
  const planes: { normal: Point3; constant: number }[] = [];
  if (s.xEnabled) {
    const c = sectionPlaneConstant(box.min[0], box.max[0], s.xPct);
    planes.push(s.xFlip ? { normal: [1, 0, 0], constant: -c } : { normal: [-1, 0, 0], constant: c });
  }
  if (s.yEnabled) {
    const c = sectionPlaneConstant(box.min[1], box.max[1], s.yPct);
    planes.push(s.yFlip ? { normal: [0, 1, 0], constant: -c } : { normal: [0, -1, 0], constant: c });
  }
  if (s.zEnabled) {
    const c = sectionPlaneConstant(box.min[2], box.max[2], s.zPct);
    planes.push(s.zFlip ? { normal: [0, 0, 1], constant: -c } : { normal: [0, 0, -1], constant: c });
  }
  if (s.boxEnabled) {
    const pct = (v: number | undefined, def: number) => Math.max(0, Math.min(100, v ?? def));
    const minX = pct(s.minXPct, 0);
    const maxX = Math.max(minX + 1, pct(s.maxXPct, 100));
    const minY = pct(s.minYPct, 0);
    const maxY = Math.max(minY + 1, pct(s.maxYPct, 100));
    const minZ = pct(s.minZPct, 0);
    const maxZ = Math.max(minZ + 1, pct(s.maxZPct, 100));
    const lerp = (a: number, b: number, p: number) => a + (Math.max(1e-4, b - a) * p) / 100;
    if (minX > 0.1) planes.push({ normal: [1, 0, 0], constant: -lerp(box.min[0], box.max[0], minX) });
    if (maxX < 99.9) planes.push({ normal: [-1, 0, 0], constant: lerp(box.min[0], box.max[0], maxX) });
    if (minY > 0.1) planes.push({ normal: [0, 1, 0], constant: -lerp(box.min[1], box.max[1], minY) });
    if (maxY < 99.9) planes.push({ normal: [0, -1, 0], constant: lerp(box.min[1], box.max[1], maxY) });
    if (minZ > 0.1) planes.push({ normal: [0, 0, 1], constant: -lerp(box.min[2], box.max[2], minZ) });
    if (maxZ < 99.9) planes.push({ normal: [0, 0, -1], constant: lerp(box.min[2], box.max[2], maxZ) });
  }
  return planes;
}

export type SectionPresetId = "plan" | "ns" | "ew" | "cutaway" | "reset";

/**
 * Returns a ready-to-apply SectionState + recommended camera view for common
 * architectural section presets (`plan`, `ns`, `ew`, `cutaway`, `reset`).
 */
export function applySectionPreset(
  preset: SectionPresetId,
  opts?: { storeyRatio?: number },
): { section: SectionState; view: "top" | "right" | "front" | "iso" } {
  const clampPct = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  if (preset === "plan") {
    const yPct = opts?.storeyRatio !== undefined ? clampPct(opts.storeyRatio * 100) : 50;
    return { section: { ...DEFAULT_SECTION_STATE, yEnabled: true, yPct }, view: "top" };
  }
  if (preset === "ns") {
    return { section: { ...DEFAULT_SECTION_STATE, xEnabled: true, xPct: 50 }, view: "right" };
  }
  if (preset === "ew") {
    return { section: { ...DEFAULT_SECTION_STATE, zEnabled: true, zPct: 50 }, view: "front" };
  }
  if (preset === "cutaway") {
    return {
      section: {
        ...DEFAULT_SECTION_STATE,
        xEnabled: true,
        xPct: 65,
        yEnabled: true,
        yPct: 75,
        zEnabled: true,
        zPct: 65,
      },
      view: "iso",
    };
  }
  return { section: { ...DEFAULT_SECTION_STATE }, view: "iso" };
}

/** Formats a section slider's cut coordinate in model units (e.g. `4.20 m`). */
export function formatSectionCutCoord(
  pct: number,
  min: number,
  max: number,
  unitLabel?: string,
): string {
  const clamped = Math.max(0, Math.min(100, pct));
  const val = min + ((max - min) * clamped) / 100;
  return unitLabel ? `${val.toFixed(2)} ${unitLabel}` : val.toFixed(2);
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
export function formatDistance3D(m: Measurement3D, unitLabel?: string): string {
  const u = unitLabel?.trim() ? ` ${unitLabel.trim()}` : "";
  return `${m.distance.toFixed(3)}${u} (ΔX ${m.dx.toFixed(2)}${u}, ΔY ${m.dy.toFixed(2)}${u}, ΔZ ${m.dz.toFixed(2)}${u})`;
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
    ...(o.xFlip ? { xFlip: true } : {}),
    yEnabled: Boolean(o.yEnabled),
    yPct: pct(o.yPct, 100),
    ...(o.yFlip ? { yFlip: true } : {}),
    zEnabled: Boolean(o.zEnabled),
    zPct: pct(o.zPct, 100),
    ...(o.zFlip ? { zFlip: true } : {}),
    ...(o.boxEnabled !== undefined ? { boxEnabled: Boolean(o.boxEnabled) } : {}),
    ...(finiteNum(o.minXPct) !== null ? { minXPct: pct(o.minXPct, 0) } : {}),
    ...(finiteNum(o.maxXPct) !== null ? { maxXPct: pct(o.maxXPct, 100) } : {}),
    ...(finiteNum(o.minYPct) !== null ? { minYPct: pct(o.minYPct, 0) } : {}),
    ...(finiteNum(o.maxYPct) !== null ? { maxYPct: pct(o.maxYPct, 100) } : {}),
    ...(finiteNum(o.minZPct) !== null ? { minZPct: pct(o.minZPct, 0) } : {}),
    ...(finiteNum(o.maxZPct) !== null ? { maxZPct: pct(o.maxZPct, 100) } : {}),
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
    const sheetLinks: Model3DSheetLink[] = [];
    const rawLinks = Array.isArray(entry.sheetLinks) ? entry.sheetLinks : [];
    for (const item of rawLinks) {
      if (!item || typeof item !== "object") continue;
      const sl = item as Record<string, unknown>;
      const pageNum = finiteNum(sl.page);
      if (typeof sl.id !== "string" || typeof sl.label !== "string" || pageNum === null || pageNum < 0) continue;
      let rect: Model3DSheetLink["rect"];
      if (sl.rect && typeof sl.rect === "object") {
        const rr = sl.rect as Record<string, unknown>;
        const x = finiteNum(rr.x);
        const y = finiteNum(rr.y);
        const w = finiteNum(rr.width);
        const h = finiteNum(rr.height);
        if (x !== null && y !== null && w !== null && h !== null && w > 0 && h > 0) {
          rect = { x, y, width: w, height: h };
        }
      }
      sheetLinks.push({
        id: sl.id,
        label: sl.label,
        page: Math.floor(pageNum),
        ...(typeof sl.sheetLabel === "string" && sl.sheetLabel ? { sheetLabel: sl.sheetLabel } : {}),
        ...(typeof sl.nodeId === "string" && sl.nodeId ? { nodeId: sl.nodeId } : {}),
        ...(typeof sl.viewpointId === "string" && sl.viewpointId ? { viewpointId: sl.viewpointId } : {}),
        ...(rect ? { rect } : {}),
      });
    }
    const pins: Model3DPin[] = [];
    const rawPins = Array.isArray(entry.pins) ? entry.pins : [];
    for (const item of rawPins) {
      if (!item || typeof item !== "object") continue;
      const p = item as Record<string, unknown>;
      const pos = readPoint3(p.pos);
      if (typeof p.id !== "string" || typeof p.title !== "string" || !p.title.trim() || !pos) continue;
      const status: "open" | "resolved" = p.status === "resolved" ? "resolved" : "open";
      const linkedPage = finiteNum(p.linkedPage);
      const createdAt = finiteNum(p.createdAt) ?? Date.now();
      const comments: Model3DPinComment[] = [];
      if (Array.isArray(p.comments)) {
        for (const rc of p.comments) {
          if (!rc || typeof rc !== "object") continue;
          const co = rc as Record<string, unknown>;
          if (typeof co.text !== "string" || !co.text.trim()) continue;
          comments.push({
            id: typeof co.id === "string" && co.id ? co.id : `c-${comments.length + 1}`,
            author: typeof co.author === "string" && co.author ? co.author : "Reviewer",
            date: typeof co.date === "string" && co.date ? co.date : new Date(createdAt).toISOString(),
            text: co.text,
          });
        }
      }
      pins.push({
        id: p.id,
        title: p.title,
        status,
        pos,
        createdAt,
        ...(typeof p.notes === "string" && p.notes ? { notes: p.notes } : {}),
        ...(typeof p.elementId === "string" && p.elementId ? { elementId: p.elementId } : {}),
        ...(typeof p.elementName === "string" && p.elementName ? { elementName: p.elementName } : {}),
        ...(typeof p.linkedMarkupId === "string" && p.linkedMarkupId ? { linkedMarkupId: p.linkedMarkupId } : {}),
        ...(linkedPage !== null && linkedPage >= 0 ? { linkedPage: Math.floor(linkedPage) } : {}),
        ...(typeof p.viewpointId === "string" && p.viewpointId ? { viewpointId: p.viewpointId } : {}),
        ...(typeof p.snapshotDataUrl === "string" && p.snapshotDataUrl.startsWith("data:image/") ? { snapshotDataUrl: p.snapshotDataUrl } : {}),
        ...(typeof p.author === "string" && p.author ? { author: p.author } : {}),
        ...(typeof p.priority === "string" && p.priority ? { priority: p.priority } : {}),
        ...(typeof p.assignedTo === "string" && p.assignedTo ? { assignedTo: p.assignedTo } : {}),
        ...(Array.isArray(p.cameraDirection) &&
        p.cameraDirection.length === 3 &&
        p.cameraDirection.every((n) => typeof n === "number" && Number.isFinite(n))
          ? { cameraDirection: [p.cameraDirection[0], p.cameraDirection[1], p.cameraDirection[2]] as Point3 }
          : {}),
        ...(typeof p.cameraFov === "number" && Number.isFinite(p.cameraFov) && p.cameraFov > 0 && p.cameraFov < 180
          ? { cameraFov: p.cameraFov }
          : {}),
        ...(comments.length > 0 ? { comments } : {}),
      });
    }
    const clashStatuses: Record<string, PersistedClashStatus> = {};
    if (entry.clashStatuses && typeof entry.clashStatuses === "object") {
      for (const [ck, cv] of Object.entries(entry.clashStatuses as Record<string, unknown>)) {
        if (ck && (cv === "open" || cv === "approved" || cv === "resolved")) {
          clashStatuses[ck] = cv;
        }
      }
    }
    const hasClashStatuses = Object.keys(clashStatuses).length > 0;
    const section = readSection(entry.section) ?? DEFAULT_SECTION_STATE;
    const projection: ProjectionMode =
      entry.projection === "orthographic" ? "orthographic" : "perspective";
    const hasCustomSection =
      section.xEnabled ||
      section.yEnabled ||
      section.zEnabled ||
      Boolean(section.boxEnabled) ||
      section.xPct !== 100 ||
      section.yPct !== 100 ||
      section.zPct !== 100;
    if (viewpoints.length > 0 || sheetLinks.length > 0 || pins.length > 0 || hasClashStatuses || hasCustomSection || projection !== "perspective") {
      out[key] = {
        viewpoints,
        section,
        projection,
        ...(sheetLinks.length > 0 ? { sheetLinks } : {}),
        ...(pins.length > 0 ? { pins } : {}),
        ...(hasClashStatuses ? { clashStatuses } : {}),
      };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

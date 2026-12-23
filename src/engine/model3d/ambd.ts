import type { IfcMeshPart, IfcStoreyInfo } from "./ifcGeometry";
import type { BimNode } from "./tree";

interface AmbdPoint2 {
  x?: number;
  y?: number;
}

interface AmbdLocation {
  kind?: string;
  start?: AmbdPoint2;
  end?: AmbdPoint2;
  center?: AmbdPoint2;
  radius?: number;
  startAngle?: number;
  endAngle?: number;
  points?: AmbdPoint2[];
  outer?: AmbdPoint2[];
  loops?: AmbdPoint2[][];
  closed?: boolean;
  position?: AmbdPoint2;
  x?: number;
  y?: number;
}

interface AmbdLevel {
  id: string;
  name?: string;
  elevation?: number;
}

interface AmbdType {
  id: string;
  name?: string;
  category?: string;
  parameters?: Record<string, unknown> | unknown[];
  values?: Record<string, unknown>;
}

interface AmbdGrid {
  id: string;
  name?: string;
  start?: AmbdPoint2;
  end?: AmbdPoint2;
}

export type AmbdHostRef = string | { kind?: string; id?: string };

export interface AmbdElement {
  id: string;
  name?: string;
  category: string;
  typeId?: string;
  host?: AmbdHostRef;
  level?: string;
  location?: AmbdLocation;
  parameters?: Record<string, unknown>;
  phase?: string;
  phaseCreated?: string;
  quantityLinks?: unknown[];
}

export interface AmbdSheetRaw {
  id?: string;
  number?: string;
  name?: string;
  titleblockId?: string;
  viewports?: Array<{ id?: string; viewId?: string; showTitle?: boolean }>;
}

export interface AmbdTitleblockRaw {
  id?: string;
  name?: string;
  size?: string;
}

export interface AmbdViewRaw {
  id?: string;
  name?: string;
  kind?: string;
  type?: string;
  level?: string;
  underlayLevelId?: string;
  elevationDirection?: "north" | "south" | "east" | "west";
  pocheStyle?: string;
  cropBox?: { minX: number; minY: number; maxX: number; maxY: number };
  sectionCut?: { start: { x: number; y: number }; end: { x: number; y: number }; depth?: number; flip?: boolean };
  viewRange?: { topMm?: number; cutPlaneMm?: number; bottomMm?: number; viewDepthMm?: number };
}

export interface AmbdSectionViewSummary {
  id: string;
  name: string;
  axis: "x" | "z";
  cutCoordM: number;
  flip: boolean;
}

export interface AmbdWorksetRaw {
  id?: string;
  name?: string;
  discipline?: string;
  owner?: string;
  color?: string;
  levelIds?: string[];
  zone?: string;
  elementIds?: string[];
  lockedBy?: string;
}

export interface AmbdCdSheetSummary {
  id: string;
  number: string;
  name: string;
  paperSize?: string;
  viewportCount: number;
  viewNames: string[];
}

export interface AmbdWorksetSummary {
  id: string;
  name: string;
  discipline: string;
  owner: string;
  lockedBy?: string;
  elementCount: number;
}

export interface AmbdRawDocument {
  version?: number;
  name?: string;
  project?: {
    name?: string;
    number?: string;
    cutPocheDefault?: "none" | "solid" | "hatch";
    sharedCoordinates?: { trueNorthDeg?: number; crsName?: string; [k: string]: unknown };
    boundaryRule?: unknown;
    stairRuleSet?: unknown;
  };
  levels?: AmbdLevel[];
  grids?: AmbdGrid[];
  types?: AmbdType[];
  elements?: AmbdElement[];
  phases?: { id?: string; name?: string }[];
  quantityLinks?: unknown[];
  sheets?: AmbdSheetRaw[];
  titleblocks?: AmbdTitleblockRaw[];
  views?: AmbdViewRaw[];
  revisions?: unknown[];
  worksets?: AmbdWorksetRaw[];
  federatedLinks?: unknown[];
  areaProgramTargets?: unknown[];
  spec?: unknown;
}

export interface AmbdReadResult {
  ok: true;
  projectName: string;
  version: number;
  line: string;
  roots: BimNode[];
  parts: IfcMeshPart[];
  storeys: IfcStoreyInfo[];
  unitLabel: string;
  warnings: string[];
  cdSheets?: AmbdCdSheetSummary[];
  worksets?: AmbdWorksetSummary[];
  sectionViews?: AmbdSectionViewSummary[];
  specItemCount?: number;
}

export interface AmbdReadError {
  ok: false;
  reason: string;
}

const utf8Dec = new TextDecoder("utf-8", { fatal: false });

const CATEGORY_TO_IFC: Record<string, string> = {
  wall: "IfcWall",
  curtainwall: "IfcCurtainWall",
  floor: "IfcSlab",
  roof: "IfcRoof",
  ceiling: "IfcCovering",
  column: "IfcColumn",
  beam: "IfcBeam",
  brace: "IfcMember",
  foundation: "IfcFooting",
  door: "IfcDoor",
  window: "IfcWindow",
  opening: "IfcOpeningElement",
  stair: "IfcStair",
  ramp: "IfcRamp",
  railing: "IfcRailing",
  room: "IfcSpace",
  rooftrim: "IfcRoof",
  genericmodel: "IfcBuildingElementProxy",
  mass: "IfcBuildingElementProxy",
  duct: "IfcDuctSegment",
  pipe: "IfcPipeSegment",
};

const CATEGORY_COLOR: Record<string, [number, number, number]> = {
  wall: [0.85, 0.84, 0.80],
  curtainwall: [0.55, 0.78, 0.90],
  floor: [0.72, 0.74, 0.76],
  roof: [0.58, 0.42, 0.36],
  ceiling: [0.92, 0.92, 0.90],
  column: [0.68, 0.70, 0.74],
  beam: [0.62, 0.66, 0.72],
  brace: [0.60, 0.65, 0.72],
  foundation: [0.52, 0.54, 0.56],
  door: [0.62, 0.44, 0.28],
  window: [0.56, 0.80, 0.94],
  stair: [0.76, 0.70, 0.60],
  ramp: [0.76, 0.72, 0.64],
  railing: [0.46, 0.50, 0.56],
  room: [0.70, 0.84, 0.76],
  duct: [0.35, 0.68, 0.82],
  pipe: [0.28, 0.62, 0.52],
};

function categoryIfcType(cat: string): string {
  const k = cat.trim().toLowerCase();
  return CATEGORY_TO_IFC[k] || "IfcBuildingElementProxy";
}

function hostIdOf(host?: AmbdHostRef): string | undefined {
  if (!host) return undefined;
  if (typeof host === "string") return host || undefined;
  if (typeof host === "object" && typeof host.id === "string" && host.id) {
    if (!host.kind || host.kind === "element") return host.id;
  }
  return undefined;
}

function typeValueMap(type?: AmbdType): Record<string, unknown> | undefined {
  if (!type) return undefined;
  const legacy =
    type.parameters && !Array.isArray(type.parameters) && typeof type.parameters === "object"
      ? type.parameters
      : undefined;
  const vals = type.values && typeof type.values === "object" ? type.values : undefined;
  if (legacy && vals) return { ...legacy, ...vals };
  return vals ?? legacy;
}

interface AmbdLayerSpec {
  material?: string;
  thickness?: number;
  function?: string;
  priority?: number;
  specItemId?: string;
}

function parseLayers(raw: unknown): AmbdLayerSpec[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: AmbdLayerSpec[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    out.push({
      material: typeof rec.material === "string" ? rec.material : undefined,
      thickness: typeof rec.thickness === "number" && Number.isFinite(rec.thickness) ? rec.thickness : undefined,
      function: typeof rec.function === "string" ? rec.function : undefined,
      priority: typeof rec.priority === "number" && Number.isFinite(rec.priority) ? rec.priority : undefined,
      specItemId: typeof rec.specItemId === "string" && rec.specItemId.trim() ? rec.specItemId.trim() : undefined,
    });
  }
  return out;
}

function parseHexColor(val: unknown): [number, number, number] | null {
  if (typeof val !== "string") return null;
  const m = val.trim().match(/^#([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function materialColorForKeyword(hint: string): { color: [number, number, number]; opacity?: number } | null {
  const s = hint.toLowerCase();
  if (/glass|glaz|curtain/.test(s)) return { color: [0.56, 0.80, 0.94], opacity: 0.42 };
  if (/wood|timber|oak|cedar|pine|mahogany|door/.test(s)) return { color: [0.65, 0.47, 0.30] };
  if (/steel|metal|iron|alum|chrom/.test(s)) return { color: [0.58, 0.63, 0.69] };
  if (/brick|masonry|terracotta/.test(s)) return { color: [0.72, 0.38, 0.30] };
  if (/concrete|cmu|slab|footing|stone/.test(s)) return { color: [0.68, 0.70, 0.72] };
  if (/gypsum|drywall|plaster|gwb|stucco/.test(s)) return { color: [0.92, 0.91, 0.87] };
  if (/roof|slate|shingle/.test(s)) return { color: [0.34, 0.37, 0.41] };
  return null;
}

function categoryColor(
  cat: string,
  elParams?: Record<string, unknown>,
  typeVals?: Record<string, unknown>,
  typeName?: string,
  layers?: readonly AmbdLayerSpec[],
): { color: [number, number, number]; opacity: number } {
  const k = cat.trim().toLowerCase();
  const baseOpacity = k === "window" || k === "curtainwall" || k === "room" || k === "mass" ? 0.48 : 1;
  const hex = parseHexColor(elParams?.color) ?? parseHexColor(typeVals?.color);
  if (hex) return { color: hex, opacity: baseOpacity };

  const matStr =
    (typeof elParams?.material === "string" && elParams.material) ||
    (typeof typeVals?.material === "string" && typeVals.material) ||
    layers?.find((l) => l.material)?.material ||
    typeName ||
    "";
  const matMatch = matStr ? materialColorForKeyword(matStr) : null;
  if (matMatch) {
    return { color: matMatch.color, opacity: matMatch.opacity ?? baseOpacity };
  }
  const color = CATEGORY_COLOR[k] ?? [0.76, 0.78, 0.82];
  return { color, opacity: k === "mass" ? 0.45 : baseOpacity };
}

/** Detect an Amalgative Draft native `.ambd` BIM document by filename or JSON structure. */
export function looksLikeAmbd(bytes: Uint8Array, label?: string): boolean {
  if (label && /\.ambd$/i.test(label.trim())) return true;
  if (bytes.length < 16 || bytes.length > 64 * 1024 * 1024) return false;
  const head = utf8Dec.decode(bytes.subarray(0, Math.min(2048, bytes.length))).trimStart();
  if (!head.startsWith("{")) return false;
  return head.includes('"levels"') && head.includes('"elements"');
}

function numParam(
  elParams: Record<string, unknown> | undefined,
  typeParams: Record<string, unknown> | undefined,
  keys: readonly string[],
  fallback: number,
): number {
  for (const k of keys) {
    const ev = elParams?.[k];
    if (typeof ev === "number" && Number.isFinite(ev) && ev > 0) return ev;
    const tv = typeParams?.[k];
    if (typeof tv === "number" && Number.isFinite(tv) && tv > 0) return tv;
  }
  return fallback;
}

function appendTri(
  positions: number[],
  normals: number[],
  indices: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): void {
  const ux = b[0] - a[0];
  const uy = b[1] - a[1];
  const uz = b[2] - a[2];
  const vx = c[0] - a[0];
  const vy = c[1] - a[1];
  const vz = c[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return;
  nx /= len;
  ny /= len;
  nz /= len;
  const base = positions.length / 3;
  positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
  normals.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
  indices.push(base, base + 1, base + 2);
}

function appendQuad(
  positions: number[],
  normals: number[],
  indices: number[],
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
  d: [number, number, number],
): void {
  appendTri(positions, normals, indices, a, b, c);
  appendTri(positions, normals, indices, a, c, d);
}

/** Build an extruded 3D prism mesh in Y-up meters around a plan segment `(ax, ay) -> (bx, by)` (mm). */
function buildSegmentMesh(
  axMm: number,
  ayMm: number,
  bxMm: number,
  byMm: number,
  widthMm: number,
  baseY: number,
  topY: number,
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
  const ax = axMm / 1000;
  const az = -ayMm / 1000;
  const bx = bxMm / 1000;
  const bz = -byMm / 1000;
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-5) return null;
  const hw = Math.max(0.02, widthMm / 2000);
  const px = (-dz / len) * hw;
  const pz = (dx / len) * hw;

  const p0: [number, number, number] = [ax + px, baseY, az + pz];
  const p1: [number, number, number] = [bx + px, baseY, bz + pz];
  const p2: [number, number, number] = [bx - px, baseY, bz - pz];
  const p3: [number, number, number] = [ax - px, baseY, az - pz];
  const q0: [number, number, number] = [p0[0], topY, p0[2]];
  const q1: [number, number, number] = [p1[0], topY, p1[2]];
  const q2: [number, number, number] = [p2[0], topY, p2[2]];
  const q3: [number, number, number] = [p3[0], topY, p3[2]];

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  // Bottom, Top, and 4 side faces
  appendQuad(positions, normals, indices, p0, p3, p2, p1);
  appendQuad(positions, normals, indices, q0, q1, q2, q3);
  appendQuad(positions, normals, indices, p0, p1, q1, q0);
  appendQuad(positions, normals, indices, p1, p2, q2, q1);
  appendQuad(positions, normals, indices, p2, p3, q3, q2);
  appendQuad(positions, normals, indices, p3, p0, q0, q3);

  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
  };
}

function buildPolygonMesh(
  ptsMm: readonly AmbdPoint2[],
  baseY: number,
  topY: number,
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
  const clean: [number, number][] = [];
  for (const p of ptsMm) {
    if (typeof p.x !== "number" || typeof p.y !== "number") continue;
    const xm = p.x / 1000;
    const zm = -p.y / 1000;
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(prev[0] - xm, prev[1] - zm) > 1e-5) clean.push([xm, zm]);
  }
  if (clean.length >= 2) {
    const first = clean[0]!;
    const last = clean[clean.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-5) clean.pop();
  }
  if (clean.length < 3) return null;

  // Ensure CCW winding in (x, z) so signed area > 0 for clean outward winding
  let area2 = 0;
  for (let i = 0; i < clean.length; i++) {
    const a = clean[i]!;
    const b = clean[(i + 1) % clean.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 < 0) clean.reverse();

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  // Ear-clip triangles for 2D plan polygon
  const remaining = clean.map((_, idx) => idx);
  const tris: [number, number, number][] = [];
  let guard = 0;
  const cross2 = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) =>
    (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const ptInTri = (px: number, pz: number, a: [number, number], b: [number, number], c: [number, number]) => {
    const c1 = cross2(a[0], a[1], b[0], b[1], px, pz);
    const c2 = cross2(b[0], b[1], c[0], c[1], px, pz);
    const c3 = cross2(c[0], c[1], a[0], a[1], px, pz);
    return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
  };
  while (remaining.length > 3 && guard < 4096) {
    guard++;
    let clipped = false;
    for (let i = 0; i < remaining.length; i++) {
      const i0 = remaining[(i - 1 + remaining.length) % remaining.length]!;
      const i1 = remaining[i]!;
      const i2 = remaining[(i + 1) % remaining.length]!;
      const a = clean[i0]!;
      const b = clean[i1]!;
      const c = clean[i2]!;
      if (cross2(a[0], a[1], b[0], b[1], c[0], c[1]) <= 1e-9) continue;
      let containsOther = false;
      for (const j of remaining) {
        if (j === i0 || j === i1 || j === i2) continue;
        const p = clean[j]!;
        if (ptInTri(p[0], p[1], a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;
      tris.push([i0, i1, i2]);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (remaining.length === 3) tris.push([remaining[0]!, remaining[1]!, remaining[2]!]);
  if (tris.length === 0) {
    for (let i = 1; i < clean.length - 1; i++) tris.push([0, i, i + 1]);
  }

  for (const [i0, i1, i2] of tris) {
    const a = clean[i0]!;
    const b = clean[i1]!;
    const c = clean[i2]!;
    // Bottom face (-Y), Top face (+Y)
    appendTri(positions, normals, indices, [a[0], baseY, a[1]], [b[0], baseY, b[1]], [c[0], baseY, c[1]]);
    appendTri(positions, normals, indices, [a[0], topY, a[1]], [c[0], topY, c[1]], [b[0], topY, b[1]]);
  }
  for (let i = 0; i < clean.length; i++) {
    const a = clean[i]!;
    const b = clean[(i + 1) % clean.length]!;
    appendQuad(
      positions,
      normals,
      indices,
      [a[0], baseY, a[1]],
      [b[0], baseY, b[1]],
      [b[0], topY, b[1]],
      [a[0], topY, a[1]],
    );
  }
  return positions.length > 0
    ? { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) }
    : null;
}

function mergeMeshBuffers(
  chunks: readonly { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[],
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
  if (chunks.length === 0) return null;
  if (chunks.length === 1) return chunks[0]!;
  let posTotal = 0;
  let idxTotal = 0;
  for (const c of chunks) {
    posTotal += c.positions.length;
    idxTotal += c.indices.length;
  }
  const positions = new Float32Array(posTotal);
  const normals = new Float32Array(posTotal);
  const indices = new Uint32Array(idxTotal);
  let pOff = 0;
  let iOff = 0;
  for (const c of chunks) {
    const vBase = pOff / 3;
    positions.set(c.positions, pOff);
    normals.set(c.normals, pOff);
    for (let i = 0; i < c.indices.length; i++) indices[iOff + i] = vBase + c.indices[i]!;
    pOff += c.positions.length;
    iOff += c.indices.length;
  }
  return { positions, normals, indices };
}

function polygonAreaMeters2(ptsMm: readonly AmbdPoint2[]): number {
  if (ptsMm.length < 3) return 0;
  let s = 0;
  for (let i = 0; i < ptsMm.length; i++) {
    const a = ptsMm[i]!;
    const b = ptsMm[(i + 1) % ptsMm.length]!;
    s += ((a.x ?? 0) / 1000) * ((b.y ?? 0) / 1000) - ((b.x ?? 0) / 1000) * ((a.y ?? 0) / 1000);
  }
  return Math.abs(s) / 2;
}

function intersectGridLines(gA?: AmbdGrid, gB?: AmbdGrid): { x: number; y: number } | null {
  if (!gA?.start || !gA?.end || !gB?.start || !gB?.end) return null;
  const x1 = gA.start.x ?? 0;
  const y1 = gA.start.y ?? 0;
  const x2 = gA.end.x ?? 0;
  const y2 = gA.end.y ?? 0;
  const x3 = gB.start.x ?? 0;
  const y3 = gB.start.y ?? 0;
  const x4 = gB.end.x ?? 0;
  const y4 = gB.end.y ?? 0;
  const denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(denom) < 1e-6) return null;
  const px = ((x1 * y2 - y1 * x2) * (x3 - x4) - (x1 - x2) * (x3 * y4 - y3 * x4)) / denom;
  const py = ((x1 * y2 - y1 * x2) * (y3 - y4) - (y1 - y2) * (x3 * y4 - y3 * x4)) / denom;
  return { x: px, y: py };
}

function buildTubeMesh(
  axMm: number,
  ayMm: number,
  bxMm: number,
  byMm: number,
  diameterMm: number,
  centerY: number,
  sides = 10,
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
  const ax = axMm / 1000;
  const az = -ayMm / 1000;
  const bx = bxMm / 1000;
  const bz = -byMm / 1000;
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-5) return null;
  const r = Math.max(0.02, diameterMm / 2000);
  const px = -dz / len;
  const pz = dx / len;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const ringA: [number, number, number][] = [];
  const ringB: [number, number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const ang = (i * 2 * Math.PI) / sides;
    const u = Math.cos(ang) * r;
    const v = Math.sin(ang) * r;
    ringA.push([ax + px * u, centerY + v, az + pz * u]);
    ringB.push([bx + px * u, centerY + v, bz + pz * u]);
  }
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    appendQuad(positions, normals, indices, ringA[i]!, ringB[i]!, ringB[j]!, ringA[j]!);
  }
  const cA: [number, number, number] = [ax, centerY, az];
  const cB: [number, number, number] = [bx, centerY, bz];
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides;
    appendTri(positions, normals, indices, cA, ringA[j]!, ringA[i]!);
    appendTri(positions, normals, indices, cB, ringB[i]!, ringB[j]!);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}

function buildPitchedRoofMesh(
  ptsMm: readonly AmbdPoint2[],
  baseY: number,
  thicknessM: number,
  riseM: number,
): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } | null {
  const clean: [number, number][] = [];
  for (const p of ptsMm) {
    if (typeof p.x !== "number" || typeof p.y !== "number") continue;
    const xm = p.x / 1000;
    const zm = -p.y / 1000;
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(prev[0] - xm, prev[1] - zm) > 1e-5) clean.push([xm, zm]);
  }
  if (clean.length >= 2) {
    const f = clean[0]!;
    const l = clean[clean.length - 1]!;
    if (Math.hypot(f[0] - l[0], f[1] - l[1]) < 1e-5) clean.pop();
  }
  if (clean.length < 3) return null;
  let area2 = 0;
  for (let i = 0; i < clean.length; i++) {
    const a = clean[i]!;
    const b = clean[(i + 1) % clean.length]!;
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 < 0) clean.reverse();

  let cx = 0;
  let cz = 0;
  for (const [x, z] of clean) {
    cx += x;
    cz += z;
  }
  cx /= clean.length;
  cz /= clean.length;

  const eaveTopY = baseY + Math.max(0.05, thicknessM);
  const apexY = eaveTopY + Math.max(0.15, riseM);
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const a = clean[i]!;
    const b = clean[(i + 1) % clean.length]!;
    appendQuad(positions, normals, indices, [a[0], baseY, a[1]], [b[0], baseY, b[1]], [b[0], eaveTopY, b[1]], [a[0], eaveTopY, a[1]]);
    appendTri(positions, normals, indices, [a[0], eaveTopY, a[1]], [b[0], eaveTopY, b[1]], [cx, apexY, cz]);
    appendTri(positions, normals, indices, [cx, baseY, cz], [b[0], baseY, b[1]], [a[0], baseY, a[1]]);
  }
  return positions.length > 0
    ? { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) }
    : null;
}

interface WallOpeningSpan {
  startMm: number;
  endMm: number;
  openBaseY: number;
  openTopY: number;
}

/** Parse and tessellate an Amalgative Draft `.ambd` BIM document into a spatial tree and 3D meshes. */
export function readAmbd(bytes: Uint8Array): AmbdReadResult | AmbdReadError {
  let raw: AmbdRawDocument;
  try {
    raw = JSON.parse(utf8Dec.decode(bytes)) as AmbdRawDocument;
  } catch (e) {
    return { ok: false, reason: `Invalid Draft BIM (.ambd) JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.elements)) {
    return { ok: false, reason: "Draft BIM (.ambd) file does not contain an elements array." };
  }

  const version = typeof raw.version === "number" ? raw.version : 1;
  const projectName = raw.project?.name || raw.name || "Draft BIM Model";
  const warnings: string[] = [];

  const levels = Array.isArray(raw.levels) ? raw.levels : [];
  const levelById = new Map<string, { id: string; name: string; elevM: number }>();
  const storeys: IfcStoreyInfo[] = [];
  for (const lv of levels) {
    const id = String(lv.id || "level-0");
    const name = String(lv.name || id);
    const elevM = (typeof lv.elevation === "number" ? lv.elevation : 0) / 1000;
    const nodeId = `ambd:level:${id}`;
    levelById.set(id, { id, name, elevM });
    storeys.push({ nodeId, label: name, elevation: elevM });
  }
  storeys.sort((a, b) => a.elevation - b.elevation);

  const gridByKey = new Map<string, AmbdGrid>();
  const gridsList: AmbdGrid[] = Array.isArray(raw.grids)
    ? raw.grids
    : raw.grids && typeof raw.grids === "object"
      ? Object.values(raw.grids as Record<string, AmbdGrid>)
      : [];
  for (const g of gridsList) {
    if (!g) continue;
    if (g.id) gridByKey.set(String(g.id), g);
    if (g.name) gridByKey.set(String(g.name), g);
  }

  const typeMap = new Map<string, AmbdType>();
  const typesList: AmbdType[] = Array.isArray(raw.types)
    ? raw.types
    : raw.types && typeof raw.types === "object"
      ? Object.values(raw.types as Record<string, AmbdType>)
      : [];
  for (const t of typesList) {
    if (t && t.id) typeMap.set(String(t.id), t);
  }
  const elById = new Map<string, AmbdElement>();
  for (const el of raw.elements) {
    if (el && el.id) elById.set(String(el.id), el);
  }

  // Pre-index hosted doors/windows/openings against straight host walls so we can punch wall voids cleanly.
  const wallOpenings = new Map<string, WallOpeningSpan[]>();
  for (const el of raw.elements) {
    if (!el || typeof el.id !== "string") continue;
    const k = String(el.category || "").trim().toLowerCase();
    if (k !== "door" && k !== "window" && k !== "opening") continue;
    const hId = hostIdOf(el.host);
    if (!hId) continue;
    const hostWall = elById.get(hId);
    if (!hostWall?.location?.start || !hostWall?.location?.end) continue;
    const wallLenMm = Math.hypot(
      (hostWall.location.end.x ?? 0) - (hostWall.location.start.x ?? 0),
      (hostWall.location.end.y ?? 0) - (hostWall.location.start.y ?? 0),
    );
    if (wallLenMm < 20) continue;
    const tVals = typeValueMap(el.typeId ? typeMap.get(el.typeId) : undefined);
    const widthMm = numParam(el.parameters, tVals, ["width", "length"], k === "window" ? 1200 : 900);
    const heightMm = numParam(el.parameters, tVals, ["height", "unconnectedHeight"], k === "window" ? 1200 : 2100);
    const sillMm = numParam(el.parameters, tVals, ["sillHeight", "baseOffset", "offset"], k === "window" ? 900 : 0);
    const distMm =
      typeof el.parameters?.distance === "number" && Number.isFinite(el.parameters.distance)
        ? el.parameters.distance
        : wallLenMm / 2;
    const hostLvlId = el.level || hostWall.level;
    const hostElevM = (hostLvlId ? levelById.get(hostLvlId)?.elevM : undefined) ?? 0;
    const startMm = Math.max(0, Math.min(wallLenMm, distMm - widthMm / 2));
    const endMm = Math.max(startMm, Math.min(wallLenMm, distMm + widthMm / 2));
    if (endMm - startMm > 10) {
      const list = wallOpenings.get(hostWall.id) ?? [];
      list.push({
        startMm,
        endMm,
        openBaseY: hostElevM + Math.max(0, sillMm) / 1000,
        openTopY: hostElevM + (Math.max(0, sillMm) + heightMm) / 1000,
      });
      wallOpenings.set(hostWall.id, list);
    }
  }

  const levelNodes = new Map<string, BimNode>();
  const ensureLevelNode = (levelId?: string): BimNode => {
    const key = levelId && levelById.has(levelId) ? levelId : "__unassigned__";
    const existing = levelNodes.get(key);
    if (existing) return existing;
    const info = levelById.get(key);
    const node: BimNode = {
      id: info ? `ambd:level:${info.id}` : "ambd:level:unassigned",
      label: info ? `${info.name} (${info.elevM.toFixed(2)} m)` : "Unassigned Level",
      ifcType: "IfcBuildingStorey",
      children: [],
      properties: info ? { Elevation: Number(info.elevM.toFixed(3)), LevelId: info.id } : {},
      extraKeysDropped: 0,
    };
    levelNodes.set(key, node);
    return node;
  };

  const parts: IfcMeshPart[] = [];

  for (const el of raw.elements) {
    if (!el || typeof el.id !== "string") continue;
    const cat = String(el.category || "genericModel");
    const catKey = cat.trim().toLowerCase();
    const type = el.typeId ? typeMap.get(el.typeId) : undefined;
    const typeVals = typeValueMap(type);
    const layers = parseLayers(el.parameters?.layers ?? typeVals?.layers);
    const layerSumMm = layers.reduce((acc, l) => acc + (l.thickness && l.thickness > 0 ? l.thickness : 0), 0);
    const hId = hostIdOf(el.host);
    const host = hId ? elById.get(hId) : undefined;
    const lvlId = el.level || host?.level;
    const levelInfo = lvlId ? levelById.get(lvlId) : undefined;
    const defaultOffset = catKey === "window" ? 900 : catKey === "ceiling" ? 2400 : catKey === "beam" || catKey === "duct" || catKey === "pipe" ? 2600 : 0;
    const baseOffsetMm = numParam(el.parameters, typeVals, ["baseOffset", "sillHeight", "elevation", "offset"], defaultOffset);
    const heightMm = numParam(
      el.parameters,
      typeVals,
      ["height", "unconnectedHeight", "depth", "ceilingThickness", "sectionDepth"],
      catKey === "floor" || catKey === "roof"
        ? layerSumMm > 0 ? layerSumMm : 250
        : catKey === "ceiling"
          ? 100
          : catKey === "foundation"
            ? 400
            : catKey === "beam"
              ? 250
              : catKey === "window"
                ? 1200
                : catKey === "door" || catKey === "opening"
                  ? 2100
                  : catKey === "railing"
                    ? 1050
                    : 3000,
    );
    const rawThickFallback = catKey === "wall" ? (layerSumMm > 0 ? layerSumMm : 200) : catKey === "beam" ? 150 : catKey === "curtainwall" ? 45 : 350;
    const thicknessMm = numParam(el.parameters, typeVals, ["thickness", "width", "sectionWidth", "diameter"], rawThickFallback);
    const levelElev = levelInfo?.elevM ?? 0;
    let baseY = levelElev + (baseOffsetMm >= 0 ? baseOffsetMm : 0) / 1000;
    let topY = baseY + Math.max(0.05, heightMm / 1000);
    if (catKey === "floor" && String(el.parameters?.slabAlignment ?? typeVals?.slabAlignment ?? "") === "top") {
      topY = levelElev + (baseOffsetMm >= 0 ? baseOffsetMm : 0) / 1000;
      baseY = topY - Math.max(0.05, heightMm / 1000);
    } else if (catKey === "foundation") {
      topY = levelElev;
      baseY = levelElev - Math.max(0.1, heightMm / 1000);
    }

    const loc = el.location;
    const chunks: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[] = [];
    const extraParts: { chunks: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[]; color: [number, number, number]; opacity: number; suffix: string }[] = [];
    let lengthM = 0;
    let areaM2 = 0;

    if (catKey === "opening" && host) {
      // Bare architectural opening punches its host wall without rendering an opaque solid box.
      areaM2 = (numParam(el.parameters, typeVals, ["width", "length"], 900) / 1000) * (heightMm / 1000);
    } else if ((catKey === "door" || catKey === "window") && host?.location?.start && host?.location?.end) {
      const hsx = host.location.start.x ?? 0;
      const hsy = host.location.start.y ?? 0;
      const hex = host.location.end.x ?? 0;
      const hey = host.location.end.y ?? 0;
      const hdx = hex - hsx;
      const hdy = hey - hsy;
      const wallLenMm = Math.hypot(hdx, hdy);
      if (wallLenMm > 20) {
        const ux = hdx / wallLenMm;
        const uy = hdy / wallLenMm;
        const nx = -uy;
        const ny = ux;
        const distMm =
          typeof el.parameters?.distance === "number" && Number.isFinite(el.parameters.distance)
            ? el.parameters.distance
            : wallLenMm / 2;
        const wMm = numParam(el.parameters, typeVals, ["width", "length"], catKey === "window" ? 1200 : 900);
        const cx = hsx + ux * distMm;
        const cy = hsy + uy * distMm;
        const x0 = cx - ux * (wMm / 2);
        const y0 = cy - uy * (wMm / 2);
        const x1 = cx + ux * (wMm / 2);
        const y1 = cy + uy * (wMm / 2);
        const flipHand = el.parameters?.flipHand === true;
        const flipFacing = el.parameters?.flipFacing === true;
        const frameW = 55;
        const frameDepth = Math.max(85, thicknessMm * 0.6);

        if (catKey === "window") {
          const glassMm = Math.max(20, thicknessMm * 0.16);
          const m = buildSegmentMesh(x0 + ux * frameW, y0 + uy * frameW, x1 - ux * frameW, y1 - uy * frameW, glassMm, baseY + 0.04, Math.max(baseY + 0.08, topY - 0.04));
          if (m) chunks.push(m);
          const frameChunks: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[] = [];
          const fLeft = buildSegmentMesh(x0, y0, x0 + ux * frameW, y0 + uy * frameW, frameDepth, baseY, topY);
          const fRight = buildSegmentMesh(x1 - ux * frameW, y1 - uy * frameW, x1, y1, frameDepth, baseY, topY);
          const fHead = buildSegmentMesh(x0, y0, x1, y1, frameDepth, Math.max(baseY, topY - 0.055), topY);
          const fSill = buildSegmentMesh(x0 + nx * 18, y0 + ny * 18, x1 + nx * 18, y1 + ny * 18, frameDepth + 45, baseY, baseY + 0.055);
          if (fLeft) frameChunks.push(fLeft);
          if (fRight) frameChunks.push(fRight);
          if (fHead) frameChunks.push(fHead);
          if (fSill) frameChunks.push(fSill);
          if (wMm >= 1000) {
            const mull = buildSegmentMesh(cx - ux * 22, cy - uy * 22, cx + ux * 22, cy + uy * 22, frameDepth * 0.72, baseY + 0.04, topY - 0.04);
            if (mull) frameChunks.push(mull);
          }
          if (heightMm >= 1400) {
            const trY = baseY + (topY - baseY) * 0.68;
            const tr = buildSegmentMesh(x0 + ux * frameW, y0 + uy * frameW, x1 - ux * frameW, y1 - uy * frameW, frameDepth * 0.72, trY - 0.022, trY + 0.022);
            if (tr) frameChunks.push(tr);
          }
          if (frameChunks.length) {
            extraParts.push({ chunks: frameChunks, color: [0.34, 0.36, 0.40], opacity: 1, suffix: "Frame" });
          }
        } else {
          const leafMm = Math.max(42, thicknessMm * 0.28);
          const faceOffset = (flipFacing ? -1 : 1) * Math.min(20, thicknessMm * 0.12);
          const lx0 = x0 + ux * frameW + nx * faceOffset;
          const ly0 = y0 + uy * frameW + ny * faceOffset;
          const lx1 = x1 - ux * frameW + nx * faceOffset;
          const ly1 = y1 - uy * frameW + ny * faceOffset;
          const leaf = buildSegmentMesh(lx0, ly0, lx1, ly1, leafMm, baseY + 0.014, Math.max(baseY + 0.05, topY - 0.05));
          if (leaf) chunks.push(leaf);

          const frameChunks: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[] = [];
          const fLeft = buildSegmentMesh(x0, y0, x0 + ux * frameW, y0 + uy * frameW, frameDepth, baseY, topY);
          const fRight = buildSegmentMesh(x1 - ux * frameW, y1 - uy * frameW, x1, y1, frameDepth, baseY, topY);
          const fHead = buildSegmentMesh(x0, y0, x1, y1, frameDepth, Math.max(baseY, topY - 0.055), topY);
          const thresh = buildSegmentMesh(x0, y0, x1, y1, frameDepth + 20, baseY, baseY + 0.014);
          if (fLeft) frameChunks.push(fLeft);
          if (fRight) frameChunks.push(fRight);
          if (fHead) frameChunks.push(fHead);
          if (thresh) frameChunks.push(thresh);
          if (frameChunks.length) {
            extraParts.push({ chunks: frameChunks, color: [0.30, 0.31, 0.34], opacity: 1, suffix: "Frame" });
          }

          const latchOffset = flipHand ? frameW + 70 : wMm - frameW - 70;
          const hx = x0 + ux * latchOffset + nx * faceOffset;
          const hy = y0 + uy * latchOffset + ny * faceOffset;
          const hz = baseY + Math.min(1.0, (topY - baseY) * 0.48);
          const handleChunks: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[] = [];
          const hExt = buildSegmentMesh(hx - ux * 45 + nx * (leafMm * 0.65), hy - uy * 45 + ny * (leafMm * 0.65), hx + ux * 45 + nx * (leafMm * 0.65), hy + uy * 45 + ny * (leafMm * 0.65), 22, hz - 0.015, hz + 0.015);
          const hInt = buildSegmentMesh(hx - ux * 45 - nx * (leafMm * 0.65), hy - uy * 45 - ny * (leafMm * 0.65), hx + ux * 45 - nx * (leafMm * 0.65), hy + uy * 45 - ny * (leafMm * 0.65), 22, hz - 0.015, hz + 0.015);
          if (hExt) handleChunks.push(hExt);
          if (hInt) handleChunks.push(hInt);
          if (handleChunks.length) {
            extraParts.push({ chunks: handleChunks, color: [0.76, 0.78, 0.80], opacity: 1, suffix: "Hardware" });
          }
        }
        areaM2 = (wMm / 1000) * (heightMm / 1000);
      }
    } else if (loc?.start && loc?.end) {
      const sx = loc.start.x ?? 0;
      const sy = loc.start.y ?? 0;
      const ex = loc.end.x ?? 0;
      const ey = loc.end.y ?? 0;
      const segDx = ex - sx;
      const segDy = ey - sy;
      const segLenMm = Math.hypot(segDx, segDy);
      lengthM = segLenMm / 1000;
      areaM2 = lengthM * (heightMm / 1000);

      const openings = catKey === "wall" ? wallOpenings.get(el.id) : undefined;
      if (openings && openings.length > 0 && segLenMm > 20) {
        const ux = segDx / segLenMm;
        const uy = segDy / segLenMm;
        const sorted = [...openings].sort((a, b) => a.startMm - b.startMm);
        let cursor = 0;
        for (const op of sorted) {
          const s = Math.max(cursor, op.startMm);
          const e = Math.max(s, op.endMm);
          if (s - cursor > 5) {
            const m = buildSegmentMesh(sx + ux * cursor, sy + uy * cursor, sx + ux * s, sy + uy * s, thicknessMm, baseY, topY);
            if (m) chunks.push(m);
          }
          if (e - s > 5) {
            if (op.openBaseY > baseY + 0.01) {
              const sill = buildSegmentMesh(sx + ux * s, sy + uy * s, sx + ux * e, sy + uy * e, thicknessMm, baseY, Math.min(topY, op.openBaseY));
              if (sill) chunks.push(sill);
            }
            if (topY > op.openTopY + 0.01) {
              const header = buildSegmentMesh(sx + ux * s, sy + uy * s, sx + ux * e, sy + uy * e, thicknessMm, Math.max(baseY, op.openTopY), topY);
              if (header) chunks.push(header);
            }
          }
          cursor = Math.max(cursor, e);
        }
        if (segLenMm - cursor > 5) {
          const m = buildSegmentMesh(sx + ux * cursor, sy + uy * cursor, ex, ey, thicknessMm, baseY, topY);
          if (m) chunks.push(m);
        }
      } else if (catKey === "pipe" || (catKey === "duct" && (el.parameters?.diameter || typeVals?.diameter))) {
        const diamMm = numParam(el.parameters, typeVals, ["diameter", "width"], catKey === "pipe" ? 120 : 350);
        const m = buildTubeMesh(sx, sy, ex, ey, diamMm, (baseY + topY) / 2);
        if (m) chunks.push(m);
      } else if (catKey === "stair" && segLenMm > 100) {
        const wMm = numParam(el.parameters, typeVals, ["width", "thickness"], 1200);
        const steps = Math.max(3, Math.min(18, Math.round(numParam(el.parameters, typeVals, ["riserCount", "steps"], 8))));
        const riseStep = (topY - baseY) / steps;
        for (let i = 0; i < steps; i++) {
          const t0 = i / steps;
          const t1 = (i + 1) / steps;
          const stepM = buildSegmentMesh(sx + segDx * t0, sy + segDy * t0, sx + segDx * t1, sy + segDy * t1, wMm, baseY, baseY + riseStep * (i + 1));
          if (stepM) chunks.push(stepM);
        }
      } else if (catKey === "railing" && segLenMm > 20) {
        const rail = buildSegmentMesh(sx, sy, ex, ey, 50, Math.max(baseY, topY - 0.06), topY);
        if (rail) chunks.push(rail);
        const postCount = Math.max(2, Math.min(20, Math.round(segLenMm / 1200) + 1));
        for (let i = 0; i < postCount; i++) {
          const t = i / (postCount - 1);
          const px = sx + segDx * t;
          const py = sy + segDy * t;
          const post = buildSegmentMesh(px - 25, py, px + 25, py, 50, baseY, topY - 0.05);
          if (post) chunks.push(post);
        }
      } else if (catKey === "curtainwall" && segLenMm > 50) {
        const panel = buildSegmentMesh(sx, sy, ex, ey, 35, baseY, topY);
        if (panel) chunks.push(panel);
        const mulChunks: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[] = [];
        const gridUMm = numParam(el.parameters, typeVals, ["gridU", "mullionSpacing"], 1500);
        const panels = Math.max(2, Math.min(24, Math.round(segLenMm / gridUMm)));
        for (let i = 0; i <= panels; i++) {
          const t = i / panels;
          const px = sx + segDx * t;
          const py = sy + segDy * t;
          const mul = buildSegmentMesh(px - 30, py, px + 30, py, 75, baseY, topY);
          if (mul) mulChunks.push(mul);
        }
        const transom = buildSegmentMesh(sx, sy, ex, ey, 75, topY - 0.06, topY);
        if (transom) mulChunks.push(transom);
        if (mulChunks.length) {
          extraParts.push({ chunks: mulChunks, color: [0.32, 0.36, 0.42], opacity: 1, suffix: "Mullions" });
        }
      } else {
        const m = buildSegmentMesh(sx, sy, ex, ey, thicknessMm, baseY, topY);
        if (m) chunks.push(m);
        // Draft 0.9.19 multi-layer wall finish veneers (extSkin / intSkin, 4 mm).
        if (catKey === "wall" && layers.length >= 2 && segLenMm > 20) {
          const extMat = layers[0]?.material;
          const intMat = layers[layers.length - 1]?.material;
          if (extMat && intMat && extMat !== intMat) {
            const nx = -segDy / segLenMm;
            const ny = segDx / segLenMm;
            const off = thicknessMm / 2 + 2;
            const extCol = materialColorForKeyword(extMat)?.color;
            const intCol = materialColorForKeyword(intMat)?.color;
            if (extCol) {
              const extMesh = buildSegmentMesh(sx + nx * off, sy + ny * off, ex + nx * off, ey + ny * off, 4, baseY, topY);
              if (extMesh) extraParts.push({ chunks: [extMesh], color: extCol, opacity: 1, suffix: "ExtFinish" });
            }
            if (intCol) {
              const intMesh = buildSegmentMesh(sx - nx * off, sy - ny * off, ex - nx * off, ey - ny * off, 4, baseY, topY);
              if (intMesh) extraParts.push({ chunks: [intMesh], color: intCol, opacity: 1, suffix: "IntFinish" });
            }
          }
        }
      }
    } else if (loc?.kind === "arc" && loc.center && typeof loc.radius === "number") {
      const steps = 12;
      const a0 = loc.startAngle ?? 0;
      const a1 = loc.endAngle ?? Math.PI;
      const r = loc.radius;
      const cx = loc.center.x ?? 0;
      const cy = loc.center.y ?? 0;
      for (let i = 0; i < steps; i++) {
        const t0 = a0 + ((a1 - a0) * i) / steps;
        const t1 = a0 + ((a1 - a0) * (i + 1)) / steps;
        const ax = cx + Math.cos(t0) * r;
        const ay = cy + Math.sin(t0) * r;
        const bx = cx + Math.cos(t1) * r;
        const by = cy + Math.sin(t1) * r;
        const m = buildSegmentMesh(ax, ay, bx, by, thicknessMm, baseY, topY);
        if (m) chunks.push(m);
        lengthM += Math.hypot(bx - ax, by - ay) / 1000;
      }
      areaM2 = lengthM * (heightMm / 1000);
    } else if (loc?.kind === "boundary" || (Array.isArray(loc?.outer) && loc.outer.length >= 3) || Array.isArray(loc?.loops)) {
      const pts = loc?.points ?? loc?.outer ?? loc?.loops?.[0] ?? [];
      const rawSlope = typeof el.parameters?.slope === "number" ? el.parameters.slope : typeof typeVals?.slope === "number" ? typeVals.slope : 0;
      const rawRiseMm = typeof el.parameters?.rise === "number" ? el.parameters.rise : typeof typeVals?.rise === "number" ? typeVals.rise : 0;
      if (catKey === "roof" && (rawSlope > 0 || rawRiseMm > 0)) {
        const xs = pts.map((p) => (p.x ?? 0) / 1000);
        const ys = pts.map((p) => (p.y ?? 0) / 1000);
        const halfSpan = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2;
        const riseM = rawRiseMm > 0 ? rawRiseMm / 1000 : Math.max(0.4, halfSpan * Math.tan(Math.min(1.1, rawSlope)));
        const m = buildPitchedRoofMesh(pts, baseY, topY - baseY, riseM);
        if (m) chunks.push(m);
      } else {
        const m = buildPolygonMesh(pts, baseY, topY);
        if (m) chunks.push(m);
      }
      areaM2 = polygonAreaMeters2(pts);
    } else if (Array.isArray(loc?.points) && loc.points.length >= 2) {
      for (let i = 0; i < loc.points.length - 1; i++) {
        const a = loc.points[i]!;
        const b = loc.points[i + 1]!;
        const m =
          catKey === "pipe"
            ? buildTubeMesh(a.x ?? 0, a.y ?? 0, b.x ?? 0, b.y ?? 0, numParam(el.parameters, typeVals, ["diameter", "width"], 120), (baseY + topY) / 2)
            : buildSegmentMesh(a.x ?? 0, a.y ?? 0, b.x ?? 0, b.y ?? 0, thicknessMm, baseY, topY);
        if (m) chunks.push(m);
        lengthM += Math.hypot((b.x ?? 0) - (a.x ?? 0), (b.y ?? 0) - (a.y ?? 0)) / 1000;
      }
      if (loc.closed && loc.points.length >= 3) {
        const a = loc.points[loc.points.length - 1]!;
        const b = loc.points[0]!;
        const m = buildSegmentMesh(a.x ?? 0, a.y ?? 0, b.x ?? 0, b.y ?? 0, thicknessMm, baseY, topY);
        if (m) chunks.push(m);
        lengthM += Math.hypot((b.x ?? 0) - (a.x ?? 0), (b.y ?? 0) - (a.y ?? 0)) / 1000;
      }
      areaM2 = lengthM * (heightMm / 1000);
    } else {
      // Point / grid-intersection column / fallback box
      const gridPt =
        catKey === "column" && typeof el.parameters?.gridA === "string" && typeof el.parameters?.gridB === "string"
          ? intersectGridLines(gridByKey.get(el.parameters.gridA), gridByKey.get(el.parameters.gridB))
          : null;
      const pt = loc?.position ?? (typeof loc?.x === "number" ? { x: loc.x, y: loc.y ?? 0 } : gridPt ?? host?.location?.start) ?? { x: 0, y: 0 };
      const px = pt.x ?? 0;
      const py = pt.y ?? 0;
      const wMm = numParam(el.parameters, typeVals, ["width", "sectionWidth", "length"], catKey === "column" ? 300 : 900);
      const dMm = catKey === "column" ? numParam(el.parameters, typeVals, ["sectionDepth", "depth", "thickness"], wMm) : thicknessMm;
      const m = buildSegmentMesh(px - wMm / 2, py, px + wMm / 2, py, dMm, baseY, topY);
      if (m) chunks.push(m);
      areaM2 = (wMm / 1000) * (heightMm / 1000);
    }

    const merged = mergeMeshBuffers(chunks);
    const ifcType = categoryIfcType(cat);
    const label = el.name || type?.name || `${cat} (${el.id})`;
    const { color, opacity } = categoryColor(cat, el.parameters, typeVals, type?.name, layers);
    const phase = el.phase || el.phaseCreated || (typeof el.parameters?.phase === "string" ? el.parameters.phase : "");

    const resolvedSpecItemId =
      (typeof el.parameters?.specItemId === "string" && el.parameters.specItemId.trim()) ||
      (typeof typeVals?.specItemId === "string" && typeVals.specItemId.trim()) ||
      layers.find((l) => l.specItemId)?.specItemId ||
      "";
    const uValue = typeof typeVals?.uValue === "number" && Number.isFinite(typeVals.uValue) ? typeVals.uValue : undefined;
    const rValue = typeof typeVals?.rValue === "number" && Number.isFinite(typeVals.rValue) ? typeVals.rValue : undefined;
    const fireRatingHours = typeof typeVals?.fireRatingHours === "number" && Number.isFinite(typeVals.fireRatingHours) ? typeVals.fireRatingHours : undefined;
    const props: Record<string, string | number | boolean> = {
      Category: cat,
      ...(type?.name ? { ObjectType: type.name } : {}),
      ...(levelInfo ? { Level: levelInfo.name } : {}),
      ...(phase ? { Phase: phase } : {}),
      ...(lengthM > 0 ? { Length: Number(lengthM.toFixed(3)) } : {}),
      ...(areaM2 > 0 ? { Area: Number(areaM2.toFixed(3)) } : {}),
      Height: Number((heightMm / 1000).toFixed(3)),
      ...(uValue !== undefined ? { uValue } : {}),
      ...(rValue !== undefined ? { rValue } : {}),
      ...(fireRatingHours !== undefined ? { fireRatingHours } : {}),
      ...(resolvedSpecItemId ? { SpecItemId: resolvedSpecItemId } : {}),
    };
    const memberWorkset = raw.worksets?.find(
      (ws) => Array.isArray(ws.elementIds) && ws.elementIds.includes(el.id),
    );
    if (memberWorkset?.name) {
      props.Workset = memberWorkset.name;
      if (memberWorkset.owner) props.WorksetOwner = memberWorkset.owner;
      if (memberWorkset.lockedBy) props.LockedBy = memberWorkset.lockedBy;
    }
    for (const [pk, pv] of Object.entries(el.parameters ?? {})) {
      if (typeof pv === "string" || typeof pv === "number" || typeof pv === "boolean") {
        props[pk] = pv;
      }
    }

    const node: BimNode = {
      id: el.id,
      label,
      ifcType,
      children: [],
      properties: props,
      extraKeysDropped: 0,
    };
    ensureLevelNode(lvlId).children.push(node);

    if (merged) {
      parts.push({
        nodeId: el.id,
        ifcType,
        name: label,
        positions: merged.positions,
        normals: merged.normals,
        indices: merged.indices,
        color,
        opacity,
      });
    }
    for (const ep of extraParts) {
      const m = mergeMeshBuffers(ep.chunks);
      if (m) {
        parts.push({
          nodeId: el.id,
          ifcType,
          name: `${label} — ${ep.suffix}`,
          positions: m.positions,
          normals: m.normals,
          indices: m.indices,
          color: ep.color,
          opacity: ep.opacity,
        });
      }
    }
  }

  const tbById = new Map<string, AmbdTitleblockRaw>();
  for (const tb of raw.titleblocks ?? []) {
    if (tb.id) tbById.set(tb.id, tb);
  }
  const viewById = new Map<string, AmbdViewRaw>();
  for (const v of raw.views ?? []) {
    if (v.id) viewById.set(v.id, v);
  }
  const cdSheets: AmbdCdSheetSummary[] = (raw.sheets ?? [])
    .filter((s) => s.number || s.name)
    .map((s, idx) => {
      const vps = Array.isArray(s.viewports) ? s.viewports : [];
      const viewNames = vps
        .map((vp) => (vp.viewId ? viewById.get(vp.viewId)?.name : undefined))
        .filter((n): n is string => Boolean(n));
      const tb = s.titleblockId ? tbById.get(s.titleblockId) : undefined;
      return {
        id: s.id ?? `sheet-${idx}`,
        number: s.number ?? "",
        name: s.name ?? "",
        ...(tb?.size ? { paperSize: tb.size } : {}),
        viewportCount: vps.length,
        viewNames,
      };
    })
    .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));

  const worksets: AmbdWorksetSummary[] = (raw.worksets ?? [])
    .filter((w) => w.name || w.id)
    .map((w, idx) => ({
      id: w.id ?? `ws-${idx}`,
      name: w.name ?? w.id ?? `Workset ${idx + 1}`,
      discipline: w.discipline ?? "General",
      owner: w.owner ?? "",
      ...(w.lockedBy ? { lockedBy: w.lockedBy } : {}),
      elementCount: Array.isArray(w.elementIds) ? w.elementIds.length : 0,
    }));

  const sectionViews: AmbdSectionViewSummary[] = [];
  for (const v of raw.views ?? []) {
    const sc = v.sectionCut;
    if (!sc?.start || !sc?.end || !v.id) continue;
    const dx = Math.abs((sc.end.x ?? 0) - (sc.start.x ?? 0));
    const dy = Math.abs((sc.end.y ?? 0) - (sc.start.y ?? 0));
    const axis: "x" | "z" = dx >= dy ? "z" : "x";
    const cutCoordM = axis === "z"
      ? Number((((sc.start.y ?? 0) + (sc.end.y ?? 0)) / 2000).toFixed(3))
      : Number((((sc.start.x ?? 0) + (sc.end.x ?? 0)) / 2000).toFixed(3));
    sectionViews.push({
      id: v.id,
      name: v.name || `Section ${sectionViews.length + 1}`,
      axis,
      cutCoordM,
      flip: Boolean(sc.flip),
    });
  }
  const specItemCount =
    raw.spec && typeof raw.spec === "object" && Array.isArray((raw.spec as { items?: unknown[] }).items)
      ? (raw.spec as { items: unknown[] }).items.length
      : 0;

  const rootChildren = [...levelNodes.values()].sort((a, b) => {
    const ea = typeof a.properties.Elevation === "number" ? a.properties.Elevation : Number.POSITIVE_INFINITY;
    const eb = typeof b.properties.Elevation === "number" ? b.properties.Elevation : Number.POSITIVE_INFINITY;
    return ea !== eb ? ea - eb : a.label.localeCompare(b.label);
  });
  const root: BimNode = {
    id: "ambd:project",
    label: projectName,
    ifcType: "IfcProject",
    children: rootChildren,
    properties: {
      Format: `Amalgative Draft BIM v${version}`,
      Elements: raw.elements.length,
      Levels: levels.length,
      ...(cdSheets.length > 0 ? { Sheets: cdSheets.length } : {}),
      ...(raw.views?.length ? { Views: raw.views.length } : {}),
      ...(worksets.length > 0 ? { Worksets: worksets.length } : {}),
      ...(specItemCount > 0 ? { SpecItems: specItemCount } : {}),
      ...(raw.project?.cutPocheDefault ? { CutPoche: raw.project.cutPocheDefault } : {}),
      ...(typeof raw.project?.sharedCoordinates?.trueNorthDeg === "number" ? { TrueNorthDeg: raw.project.sharedCoordinates.trueNorthDeg } : {}),
    },
    extraKeysDropped: 0,
  };

  if (parts.length === 0) {
    warnings.push("No geometric locations found in .ambd elements; showing metadata tree only.");
  }

  return {
    ok: true,
    projectName,
    version,
    line: `Draft BIM v${version} · ${raw.elements.length} element${raw.elements.length === 1 ? "" : "s"} · ${levels.length} level${levels.length === 1 ? "" : "s"}`,
    roots: [root],
    parts,
    storeys,
    unitLabel: "m",
    warnings,
    ...(cdSheets.length > 0 ? { cdSheets } : {}),
    ...(worksets.length > 0 ? { worksets } : {}),
    ...(sectionViews.length > 0 ? { sectionViews } : {}),
    ...(specItemCount > 0 ? { specItemCount } : {}),
  };
}

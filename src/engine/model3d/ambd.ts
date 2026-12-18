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
  parameters?: Record<string, unknown>;
}

export interface AmbdElement {
  id: string;
  name?: string;
  category: string;
  typeId?: string;
  host?: string;
  level?: string;
  location?: AmbdLocation;
  parameters?: Record<string, unknown>;
  phase?: string;
  phaseCreated?: string;
  quantityLinks?: unknown[];
}

export interface AmbdRawDocument {
  version?: number;
  name?: string;
  project?: { name?: string; number?: string };
  levels?: AmbdLevel[];
  types?: AmbdType[];
  elements?: AmbdElement[];
  phases?: { id?: string; name?: string }[];
  quantityLinks?: unknown[];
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

function categoryColor(cat: string): { color: [number, number, number]; opacity: number } {
  const k = cat.trim().toLowerCase();
  const color = CATEGORY_COLOR[k] ?? [0.76, 0.78, 0.82];
  const opacity = k === "window" || k === "curtainwall" || k === "room" || k === "mass" ? 0.52 : 1;
  return { color, opacity };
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

  const typeMap = new Map<string, AmbdType>();
  for (const t of raw.types ?? []) {
    if (t && t.id) typeMap.set(String(t.id), t);
  }
  const elById = new Map<string, AmbdElement>();
  for (const el of raw.elements) {
    if (el && el.id) elById.set(String(el.id), el);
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
    const host = el.host ? elById.get(el.host) : undefined;
    const lvlId = el.level || host?.level;
    const levelInfo = lvlId ? levelById.get(lvlId) : undefined;
    const baseOffsetMm = numParam(el.parameters, undefined, ["baseOffset", "sillHeight", "offset"], catKey === "window" ? 900 : 0);
    const heightMm = numParam(
      el.parameters,
      type?.parameters,
      ["height", "unconnectedHeight", "depth"],
      catKey === "floor" || catKey === "ceiling" || catKey === "roof"
        ? 250
        : catKey === "window"
          ? 1200
          : catKey === "door"
            ? 2100
            : catKey === "railing"
              ? 1050
              : 3000,
    );
    const thicknessMm = numParam(el.parameters, type?.parameters, ["thickness", "width"], catKey === "wall" ? 200 : 350);
    const baseY = (levelInfo?.elevM ?? 0) + (baseOffsetMm >= 0 ? baseOffsetMm : 0) / 1000;
    const topY = baseY + Math.max(0.05, heightMm / 1000);

    const loc = el.location;
    const chunks: { positions: Float32Array; normals: Float32Array; indices: Uint32Array }[] = [];
    let lengthM = 0;
    let areaM2 = 0;

    if (loc?.start && loc?.end) {
      const m = buildSegmentMesh(
        loc.start.x ?? 0,
        loc.start.y ?? 0,
        loc.end.x ?? 0,
        loc.end.y ?? 0,
        thicknessMm,
        baseY,
        topY,
      );
      if (m) chunks.push(m);
      lengthM = Math.hypot((loc.end.x ?? 0) - (loc.start.x ?? 0), (loc.end.y ?? 0) - (loc.start.y ?? 0)) / 1000;
      areaM2 = lengthM * (heightMm / 1000);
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
      const m = buildPolygonMesh(pts, baseY, topY);
      if (m) chunks.push(m);
      areaM2 = polygonAreaMeters2(pts);
    } else if (Array.isArray(loc?.points) && loc.points.length >= 2) {
      for (let i = 0; i < loc.points.length - 1; i++) {
        const a = loc.points[i]!;
        const b = loc.points[i + 1]!;
        const m = buildSegmentMesh(a.x ?? 0, a.y ?? 0, b.x ?? 0, b.y ?? 0, thicknessMm, baseY, topY);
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
      // Point / hosted / generic element box fallback
      const pt = loc?.position ?? (typeof loc?.x === "number" ? { x: loc.x, y: loc.y ?? 0 } : host?.location?.start) ?? { x: 0, y: 0 };
      const px = pt.x ?? 0;
      const py = pt.y ?? 0;
      const wMm = numParam(el.parameters, type?.parameters, ["width", "length"], 900);
      const m = buildSegmentMesh(px - wMm / 2, py, px + wMm / 2, py, thicknessMm, baseY, topY);
      if (m) chunks.push(m);
      areaM2 = (wMm / 1000) * (heightMm / 1000);
    }

    const merged = mergeMeshBuffers(chunks);
    const ifcType = categoryIfcType(cat);
    const label = el.name || type?.name || `${cat} (${el.id})`;
    const { color, opacity } = categoryColor(cat);
    const phase = el.phase || el.phaseCreated || (typeof el.parameters?.phase === "string" ? el.parameters.phase : "");

    const props: Record<string, string | number | boolean> = {
      Category: cat,
      ...(type?.name ? { ObjectType: type.name } : {}),
      ...(levelInfo ? { Level: levelInfo.name } : {}),
      ...(phase ? { Phase: phase } : {}),
      ...(lengthM > 0 ? { Length: Number(lengthM.toFixed(3)) } : {}),
      ...(areaM2 > 0 ? { Area: Number(areaM2.toFixed(3)) } : {}),
      Height: Number((heightMm / 1000).toFixed(3)),
    };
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
  }

  const rootChildren = [...levelNodes.values()].sort((a, b) => a.label.localeCompare(b.label));
  const root: BimNode = {
    id: "ambd:project",
    label: projectName,
    ifcType: "IfcProject",
    children: rootChildren,
    properties: {
      Format: `Amalgative Draft BIM v${version}`,
      Elements: raw.elements.length,
      Levels: levels.length,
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
  };
}

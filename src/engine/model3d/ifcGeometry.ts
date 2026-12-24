/**
 * Pure-TypeScript IFC (ISO 10303-21 STEP) 3D geometry tessellator.
 *
 * Kept strictly separate from metadata-only `readIfc()` (`ifc.ts`) so
 * spatial/property parsing tests remain isolated from geometry extraction.
 * Converts IFC Z-up coordinates into Three.js Y-up space (`(x, y, z) -> (x, z, -y)`),
 * resolves placements, extrusions, B-reps, tessellated face sets, mapped items,
 * half-space clipping booleans, opening voids, and surface styles.
 */

import type { Box3 } from "./camera";
import { refOf, refsOf, readStep, scalarOf, stringOf, type StepEntity, type StepFile, type StepValue } from "./step";

export interface IfcMeshPart {
  nodeId: string;
  ifcType: string;
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  color: [number, number, number];
  opacity: number;
}

export interface IfcStoreyInfo {
  nodeId: string;
  label: string;
  elevation: number;
}

export interface IfcGeometryResult {
  parts: IfcMeshPart[];
  storeys: IfcStoreyInfo[];
  lengthUnitScale: number;
  lengthUnitLabel: string;
  bbox: Box3 | null;
}

type Vec3 = [number, number, number];
type Vec2 = [number, number];
// Column-major 4x4 affine matrix (16 numbers).
type Mat4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

interface RawMesh {
  positions: number[];
  indices: number[];
}

/* ── Math helpers ─────────────────────────────────────────────────────────── */

const IDENT4: Mat4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

function mul4(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16) as Mat4;
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r]! * b[c * 4 + 0]! +
        a[1 * 4 + r]! * b[c * 4 + 1]! +
        a[2 * 4 + r]! * b[c * 4 + 2]! +
        a[3 * 4 + r]! * b[c * 4 + 3]!;
    }
  }
  return out;
}

function xformPt(m: Mat4, x: number, y: number, z: number): Vec3 {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function norm3(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 0, 1];
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function scale3(v: Vec3, s: number): Vec3 {
  return [v[0] * s, v[1] * s, v[2] * s];
}

/* ── STEP entity helpers ──────────────────────────────────────────────────── */

function getEnt(file: StepFile, val: StepValue | undefined): StepEntity | null {
  const id = refOf(val);
  return id !== null ? file.entities.get(id) ?? null : null;
}

function numVal(v: StepValue | undefined): number | null {
  const s = scalarOf(v);
  return typeof s === "number" && Number.isFinite(s) ? s : null;
}

function readNumList(v: StepValue | undefined): number[] {
  if (!v || v.kind !== "list") return [];
  const out: number[] = [];
  for (const item of v.items) {
    const n = numVal(item);
    if (n !== null) out.push(n);
  }
  return out;
}

function readPt(file: StepFile, v: StepValue | undefined): Vec3 {
  const ent = getEnt(file, v);
  if (!ent) return [0, 0, 0];
  const nums = readNumList(ent.attrs[0]);
  return [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0];
}

function readDir(file: StepFile, v: StepValue | undefined, fallback: Vec3): Vec3 {
  const ent = getEnt(file, v);
  if (!ent) return fallback;
  const nums = readNumList(ent.attrs[0]);
  return norm3([nums[0] ?? fallback[0], nums[1] ?? fallback[1], nums[2] ?? fallback[2]]);
}

function readAxis2Placement3D(file: StepFile, v: StepValue | undefined): Mat4 {
  const ent = getEnt(file, v);
  if (!ent) return IDENT4;
  if (ent.type === "IFCAXIS2PLACEMENT2D") {
    const loc = readPt(file, ent.attrs[0]);
    const dir = readDir(file, ent.attrs[1], [1, 0, 0]);
    const x: Vec3 = norm3([dir[0], dir[1], 0]);
    const y: Vec3 = [-x[1], x[0], 0];
    return [
      x[0], x[1], 0, 0,
      y[0], y[1], 0, 0,
      0, 0, 1, 0,
      loc[0], loc[1], 0, 1,
    ];
  }
  const loc = readPt(file, ent.attrs[0]);
  const z = readDir(file, ent.attrs[1], [0, 0, 1]);
  let x = readDir(file, ent.attrs[2], [1, 0, 0]);
  // Orthonormalize X against Z cleanly per IFC spec.
  x = sub3(x, scale3(z, dot3(x, z)));
  if (Math.hypot(x[0], x[1], x[2]) < 1e-8) {
    x = Math.abs(z[2]) < 0.9 ? norm3(cross3([0, 0, 1], z)) : norm3(cross3([0, 1, 0], z));
  } else {
    x = norm3(x);
  }
  const y = norm3(cross3(z, x));
  return [
    x[0], x[1], x[2], 0,
    y[0], y[1], y[2], 0,
    z[0], z[1], z[2], 0,
    loc[0], loc[1], loc[2], 1,
  ];
}

function readCartesianTransform3D(file: StepFile, ent: StepEntity): Mat4 {
  const loc = readPt(file, ent.attrs[2]);
  const z = readDir(file, ent.attrs[4], [0, 0, 1]);
  let x = readDir(file, ent.attrs[0], [1, 0, 0]);
  x = sub3(x, scale3(z, dot3(x, z)));
  x = Math.hypot(x[0], x[1], x[2]) < 1e-8 ? [1, 0, 0] : norm3(x);
  let y = readDir(file, ent.attrs[1], cross3(z, x));
  y = sub3(y, scale3(z, dot3(y, z)));
  y = Math.hypot(y[0], y[1], y[2]) < 1e-8 ? norm3(cross3(z, x)) : norm3(y);
  const sx = numVal(ent.attrs[3]) ?? 1;
  const sy = numVal(ent.attrs[5]) ?? sx;
  const sz = numVal(ent.attrs[6]) ?? sx;
  return [
    x[0] * sx, x[1] * sx, x[2] * sx, 0,
    y[0] * sy, y[1] * sy, y[2] * sy, 0,
    z[0] * sz, z[1] * sz, z[2] * sz, 0,
    loc[0], loc[1], loc[2], 1,
  ];
}

function resolvePlacement(file: StepFile, placementId: number, cache: Map<number, Mat4>, seen = new Set<number>()): Mat4 {
  const cached = cache.get(placementId);
  if (cached) return cached;
  if (seen.has(placementId)) return IDENT4;
  seen.add(placementId);
  const ent = file.entities.get(placementId);
  if (!ent) return IDENT4;
  const relTo = refOf(ent.attrs[0]);
  const local = readAxis2Placement3D(file, ent.attrs[1]);
  const mat = relTo !== null ? mul4(resolvePlacement(file, relTo, cache, seen), local) : local;
  cache.set(placementId, mat);
  return mat;
}

/* ── Units ────────────────────────────────────────────────────────────────── */

const SI_PREFIX_SCALE: Record<string, number> = {
  EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10,
  DECI: 0.1, CENTI: 0.01, MILLI: 0.001, MICRO: 1e-6, NANO: 1e-9,
};

function resolveLengthUnits(file: StepFile): { scale: number; label: string } {
  for (const ent of file.entities.values()) {
    if (ent.type !== "IFCPROJECT") continue;
    const ua = getEnt(file, ent.attrs[8]);
    if (!ua) break;
    for (const uid of refsOf(ua.attrs[0])) {
      const u = file.entities.get(uid);
      if (!u) continue;
      if (u.type === "IFCSIUNIT" && scalarOf(u.attrs[1]) === "LENGTHUNIT") {
        const prefix = typeof scalarOf(u.attrs[2]) === "string" ? (scalarOf(u.attrs[2]) as string) : "";
        const scale = prefix && prefix in SI_PREFIX_SCALE ? SI_PREFIX_SCALE[prefix]! : 1;
        const label = prefix === "MILLI" ? "mm" : prefix === "CENTI" ? "cm" : "m";
        return { scale, label };
      }
      if (u.type === "IFCCONVERSIONBASEDUNIT" && scalarOf(u.attrs[1]) === "LENGTHUNIT") {
        const name = (stringOf(u.attrs[2]) ?? "").toUpperCase();
        if (name.includes("FOOT") || name.includes("FEET")) return { scale: 0.3048, label: "ft" };
        if (name.includes("INCH")) return { scale: 0.0254, label: "in" };
        if (name.includes("YARD")) return { scale: 0.9144, label: "yd" };
      }
    }
  }
  return { scale: 1, label: "m" };
}

/* ── 2D Ear-Clipping Triangulation ────────────────────────────────────────── */

function polyArea2D(pts: readonly Vec2[]): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    a += pts[j]![0] * pts[i]![1] - pts[i]![0] * pts[j]![1];
  }
  return a / 2;
}

function pointInTri2D(p: Vec2, a: Vec2, b: Vec2, c: Vec2): boolean {
  const c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  const c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
  const c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

function dedupeLoop2D(loop: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of loop) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > 1e-7) out.push([p[0], p[1]]);
  }
  if (out.length > 2) {
    const f = out[0]!;
    const l = out[out.length - 1]!;
    if (Math.hypot(f[0] - l[0], f[1] - l[1]) <= 1e-7) out.pop();
  }
  return out;
}

/** Merge outer loop + holes via horizontal bridges into a single CCW polygon, then ear-clip. */
function triangulate2D(outerRaw: readonly Vec2[], holesRaw: readonly (readonly Vec2[])[] = []): { pts: Vec2[]; tris: number[] } {
  let poly = dedupeLoop2D(outerRaw);
  if (poly.length < 3) return { pts: [], tris: [] };
  if (polyArea2D(poly) < 0) poly = poly.slice().reverse();

  // Bridge each hole into `poly` at its rightmost vertex.
  for (const hRaw of holesRaw) {
    let hole = dedupeLoop2D(hRaw);
    if (hole.length < 3) continue;
    if (polyArea2D(hole) > 0) hole = hole.slice().reverse();
    let hMaxIdx = 0;
    for (let i = 1; i < hole.length; i++) {
      if (hole[i]![0] > hole[hMaxIdx]![0]) hMaxIdx = i;
    }
    const hx = hole[hMaxIdx]![0];
    const hy = hole[hMaxIdx]![1];
    // Find nearest visible vertex/edge intersection to the right on outer poly.
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const dx = poly[i]![0] - hx;
      const dy = poly[i]![1] - hy;
      const d = dx >= -1e-6 ? Math.hypot(dx, dy) : 1e9 + Math.hypot(dx, dy);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    const rotatedHole = [...hole.slice(hMaxIdx), ...hole.slice(0, hMaxIdx), hole[hMaxIdx]!];
    poly = [...poly.slice(0, bestIdx + 1), ...rotatedHole, poly[bestIdx]!, ...poly.slice(bestIdx + 1)];
  }

  const n = poly.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  const tris: number[] = [];
  let guard = n * n + 16;

  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = idx.length;
    for (let i = 0; i < m; i++) {
      const ia = idx[(i - 1 + m) % m]!;
      const ib = idx[i]!;
      const ic = idx[(i + 1) % m]!;
      const a = poly[ia]!;
      const b = poly[ib]!;
      const c = poly[ic]!;
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-10) continue;
      let contains = false;
      for (let k = 0; k < m; k++) {
        const ik = idx[k]!;
        if (ik === ia || ik === ib || ik === ic) continue;
        if (pointInTri2D(poly[ik]!, a, b, c)) {
          contains = true;
          break;
        }
      }
      if (!contains) {
        tris.push(ia, ib, ic);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) break;
  }
  if (idx.length === 3) tris.push(idx[0]!, idx[1]!, idx[2]!);
  return { pts: poly, tris };
}

/* ── Profile & Curve extraction ───────────────────────────────────────────── */

function readPts2D(file: StepFile, listVal: StepValue | undefined): Vec2[] {
  const pts: Vec2[] = [];
  for (const id of refsOf(listVal)) {
    const p = file.entities.get(id);
    if (!p) continue;
    const nums = readNumList(p.attrs[0]);
    pts.push([nums[0] ?? 0, nums[1] ?? 0]);
  }
  return pts;
}

function readCurve2D(file: StepFile, val: StepValue | undefined, depth = 0): Vec2[] {
  if (depth > 6) return [];
  const ent = getEnt(file, val);
  if (!ent) return [];
  if (ent.type === "IFCPOLYLINE") return readPts2D(file, ent.attrs[0]);
  if (ent.type === "IFCCIRCLE") {
    const mat = readAxis2Placement3D(file, ent.attrs[0]);
    const r = numVal(ent.attrs[1]) ?? 1;
    const segs = 24;
    const pts: Vec2[] = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const p = xformPt(mat, r * Math.cos(a), r * Math.sin(a), 0);
      pts.push([p[0], p[1]]);
    }
    return pts;
  }
  if (ent.type === "IFCINDEXEDPOLYCURVE") {
    const listEnt = getEnt(file, ent.attrs[0]);
    if (!listEnt || !listEnt.attrs[0] || listEnt.attrs[0].kind !== "list") return [];
    const coords = listEnt.attrs[0].items.map((row) => {
      const nums = readNumList(row);
      return [nums[0] ?? 0, nums[1] ?? 0] as Vec2;
    });
    const segsVal = ent.attrs[1];
    if (!segsVal || segsVal.kind !== "list" || segsVal.items.length === 0) return coords;
    const out: Vec2[] = [];
    for (const seg of segsVal.items) {
      if (seg.kind !== "typed") continue;
      const arr = seg.items[0]?.kind === "list" ? readNumList(seg.items[0]) : [];
      if (seg.type === "IFCARCINDEX" && arr.length >= 3) {
        const a = coords[arr[0]! - 1];
        const b = coords[arr[1]! - 1];
        const c = coords[arr[2]! - 1];
        if (a && b && c) {
          const sampled = sampleArc3D([a[0], a[1], 0], [b[0], b[1], 0], [c[0], c[1], 0], 8);
          for (const p of sampled) out.push([p[0], p[1]]);
        }
        continue;
      }
      for (const idx1 of arr) {
        const pt = coords[idx1 - 1];
        if (pt) out.push(pt);
      }
    }
    return out.length >= 3 ? out : coords;
  }
  if (ent.type === "IFCCOMPOSITECURVE") {
    const out: Vec2[] = [];
    for (const sid of refsOf(ent.attrs[0])) {
      const seg = file.entities.get(sid);
      if (!seg) continue;
      out.push(...readCurve2D(file, seg.attrs[2], depth + 1));
    }
    return out;
  }
  if (ent.type === "IFCTRIMMEDCURVE") {
    return readCurve2D(file, ent.attrs[0], depth + 1);
  }
  return [];
}

function sampleArc3D(p0: Vec3, p1: Vec3, p2: Vec3, segs = 12): Vec3[] {
  const v1 = sub3(p1, p0);
  const v2 = sub3(p2, p0);
  const cross = cross3(v1, v2);
  if (Math.hypot(cross[0], cross[1], cross[2]) < 1e-8) {
    return [p0, p1, p2];
  }
  const n = norm3(cross);
  const e1 = norm3(v1);
  const e2 = norm3(cross3(n, e1));
  const a = dot3(v1, e1);
  const bx = dot3(v2, e1);
  const by = dot3(v2, e2);
  if (Math.abs(by) < 1e-8) return [p0, p1, p2];
  const cx = a * 0.5;
  const cy = (bx * bx + by * by - a * bx) / (2 * by);
  const center = add3(p0, add3(scale3(e1, cx), scale3(e2, cy)));
  const r = Math.hypot(cx, cy);
  if (!Number.isFinite(r) || r < 1e-7) return [p0, p1, p2];

  const angleOf = (p: Vec3) => {
    const d = sub3(p, center);
    return Math.atan2(dot3(d, e2), dot3(d, e1));
  };
  const normAngle = (ang: number) => {
    let x = ang % (Math.PI * 2);
    if (x < 0) x += Math.PI * 2;
    return x;
  };
  const a0 = angleOf(p0);
  const a1 = angleOf(p1);
  const a2 = angleOf(p2);
  const ccw1 = normAngle(a1 - a0);
  const ccw2 = normAngle(a2 - a0);
  const delta = ccw1 <= ccw2 ? ccw2 : -(Math.PI * 2 - ccw2);

  const out: Vec3[] = [];
  for (let i = 0; i <= segs; i++) {
    const th = a0 + (delta * i) / segs;
    out.push(add3(center, add3(scale3(e1, r * Math.cos(th)), scale3(e2, r * Math.sin(th)))));
  }
  return out;
}

function dedupePts3D(pts: readonly Vec3[]): Vec3[] {
  const out: Vec3[] = [];
  for (const p of pts) {
    const prev = out[out.length - 1];
    if (
      !prev ||
      Math.abs(p[0] - prev[0]) > 1e-6 ||
      Math.abs(p[1] - prev[1]) > 1e-6 ||
      Math.abs(p[2] - prev[2]) > 1e-6
    ) {
      out.push(p);
    }
  }
  return out;
}

function readCurve3D(file: StepFile, val: StepValue | undefined, depth = 0): Vec3[] {
  if (depth > 6) return [];
  const ent = getEnt(file, val);
  if (!ent) return [];
  if (ent.type === "IFCPOLYLINE") {
    return dedupePts3D(refsOf(ent.attrs[0]).map((pid) => readPt(file, { kind: "ref", id: pid })));
  }
  if (ent.type === "IFCINDEXEDPOLYCURVE") {
    const coords = readPointList3D(file, ent.attrs[0]);
    if (coords.length === 0) return [];
    const segsVal = ent.attrs[1];
    if (!segsVal || segsVal.kind !== "list" || segsVal.items.length === 0) {
      return dedupePts3D(coords);
    }
    const out: Vec3[] = [];
    for (const seg of segsVal.items) {
      if (seg.kind !== "typed") continue;
      const arr = seg.items[0]?.kind === "list" ? readNumList(seg.items[0]) : [];
      if (seg.type === "IFCARCINDEX" && arr.length >= 3) {
        const a = coords[arr[0]! - 1];
        const b = coords[arr[1]! - 1];
        const c = coords[arr[2]! - 1];
        if (a && b && c) out.push(...sampleArc3D(a, b, c, 10));
      } else {
        for (const idx1 of arr) {
          const pt = coords[idx1 - 1];
          if (pt) out.push(pt);
        }
      }
    }
    return dedupePts3D(out.length >= 2 ? out : coords);
  }
  if (ent.type === "IFCCOMPOSITECURVE") {
    const out: Vec3[] = [];
    for (const sid of refsOf(ent.attrs[0])) {
      const seg = file.entities.get(sid);
      if (!seg) continue;
      const senseRaw = String(scalarOf(seg.attrs[1]) ?? "TRUE").toUpperCase();
      const sameSense = senseRaw !== "F" && senseRaw !== "FALSE";
      const pts = readCurve3D(file, seg.attrs[2], depth + 1);
      out.push(...(sameSense ? pts : pts.slice().reverse()));
    }
    return dedupePts3D(out);
  }
  if (ent.type === "IFCTRIMMEDCURVE") {
    const basis = getEnt(file, ent.attrs[0]);
    const readParam = (v: StepValue | undefined): number | null => {
      if (!v) return null;
      if (v.kind === "typed") return numVal(v.items[0]);
      if (v.kind === "list") {
        for (const item of v.items) {
          const p = readParam(item);
          if (p !== null) return p;
        }
        return null;
      }
      return numVal(v);
    };
    const t1 = readParam(ent.attrs[1]);
    const t2 = readParam(ent.attrs[2]);
    if (basis?.type === "IFCLINE" && t1 !== null && t2 !== null) {
      const p0 = readPt(file, basis.attrs[0]);
      const vecEnt = getEnt(file, basis.attrs[1]);
      const dir = vecEnt ? readDir(file, vecEnt.attrs[0], [1, 0, 0]) : [1, 0, 0] as Vec3;
      const mag = vecEnt ? (numVal(vecEnt.attrs[1]) ?? 1) : 1;
      const step = scale3(dir, mag);
      return [add3(p0, scale3(step, t1)), add3(p0, scale3(step, t2))];
    }
    if (basis?.type === "IFCCIRCLE" && t1 !== null && t2 !== null) {
      const mat = readAxis2Placement3D(file, basis.attrs[0]);
      const r = numVal(basis.attrs[1]) ?? 1;
      const segs = 14;
      const pts: Vec3[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = t1 + ((t2 - t1) * i) / segs;
        pts.push(xformPt(mat, r * Math.cos(a), r * Math.sin(a), 0));
      }
      return dedupePts3D(pts);
    }
    return readCurve3D(file, ent.attrs[0], depth + 1);
  }
  if (ent.type === "IFCCIRCLE") {
    const mat = readAxis2Placement3D(file, ent.attrs[0]);
    const r = numVal(ent.attrs[1]) ?? 1;
    const segs = 24;
    const pts: Vec3[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      pts.push(xformPt(mat, r * Math.cos(a), r * Math.sin(a), 0));
    }
    return pts;
  }
  return [];
}

function rectLoop(w: number, h: number): Vec2[] {
  const hw = w / 2;
  const hh = h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
}

function circleLoop(r: number, segs = 24): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}

function apply2DPlacement(pts: readonly Vec2[], mat: Mat4): Vec2[] {
  return pts.map(([x, y]) => {
    const p = xformPt(mat, x, y, 0);
    return [p[0], p[1]];
  });
}

function readProfile(file: StepFile, val: StepValue | undefined): { outer: Vec2[]; holes: Vec2[][] } | null {
  const ent = getEnt(file, val);
  if (!ent) return null;
  const t = ent.type;
  if (t === "IFCRECTANGLEPROFILEDEF" || t === "IFCROUNDEDRECTANGLEPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const xDim = numVal(ent.attrs[3]) ?? 1;
    const yDim = numVal(ent.attrs[4]) ?? 1;
    return { outer: apply2DPlacement(rectLoop(xDim, yDim), pos), holes: [] };
  }
  if (t === "IFCRECTANGLEHOLLOWPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const xDim = numVal(ent.attrs[3]) ?? 1;
    const yDim = numVal(ent.attrs[4]) ?? 1;
    const wt = numVal(ent.attrs[5]) ?? 0.1;
    const iw = Math.max(1e-4, xDim - 2 * wt);
    const ih = Math.max(1e-4, yDim - 2 * wt);
    return { outer: apply2DPlacement(rectLoop(xDim, yDim), pos), holes: [apply2DPlacement(rectLoop(iw, ih), pos)] };
  }
  if (t === "IFCCIRCLEPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const r = numVal(ent.attrs[3]) ?? 0.5;
    return { outer: apply2DPlacement(circleLoop(r), pos), holes: [] };
  }
  if (t === "IFCCIRCLEHOLLOWPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const r = numVal(ent.attrs[3]) ?? 0.5;
    const wt = numVal(ent.attrs[4]) ?? 0.05;
    const ir = Math.max(1e-4, r - wt);
    return { outer: apply2DPlacement(circleLoop(r), pos), holes: [apply2DPlacement(circleLoop(ir), pos)] };
  }
  if (t === "IFCISHAPEPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const w = numVal(ent.attrs[3]) ?? 0.2;
    const d = numVal(ent.attrs[4]) ?? 0.3;
    const tw = (numVal(ent.attrs[5]) ?? 0.02) / 2;
    const tf = numVal(ent.attrs[6]) ?? 0.03;
    const hw = w / 2;
    const hd = d / 2;
    const pts: Vec2[] = [
      [-hw, -hd], [hw, -hd], [hw, -hd + tf], [tw, -hd + tf],
      [tw, hd - tf], [hw, hd - tf], [hw, hd], [-hw, hd],
      [-hw, hd - tf], [-tw, hd - tf], [-tw, -hd + tf], [-hw, -hd + tf],
    ];
    return { outer: apply2DPlacement(pts, pos), holes: [] };
  }
  if (t === "IFCLSHAPEPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const d = numVal(ent.attrs[3]) ?? 0.2;
    const w = numVal(ent.attrs[4]) ?? d;
    const th = numVal(ent.attrs[5]) ?? 0.02;
    const hw = w / 2;
    const hd = d / 2;
    const pts: Vec2[] = [
      [-hw, -hd], [hw, -hd], [hw, -hd + th], [-hw + th, -hd + th], [-hw + th, hd], [-hw, hd],
    ];
    return { outer: apply2DPlacement(pts, pos), holes: [] };
  }
  if (t === "IFCTSHAPEPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const d = numVal(ent.attrs[3]) ?? 0.2;
    const w = numVal(ent.attrs[4]) ?? 0.2;
    const tw = (numVal(ent.attrs[5]) ?? 0.02) / 2;
    const tf = numVal(ent.attrs[6]) ?? 0.02;
    const hw = w / 2;
    const hd = d / 2;
    const pts: Vec2[] = [
      [-tw, -hd], [tw, -hd], [tw, hd - tf], [hw, hd - tf],
      [hw, hd], [-hw, hd], [-hw, hd - tf], [-tw, hd - tf],
    ];
    return { outer: apply2DPlacement(pts, pos), holes: [] };
  }
  if (t === "IFCUSHAPEPROFILEDEF") {
    const pos = readAxis2Placement3D(file, ent.attrs[2]);
    const d = numVal(ent.attrs[3]) ?? 0.2;
    const w = numVal(ent.attrs[4]) ?? 0.1;
    const tw = numVal(ent.attrs[5]) ?? 0.015;
    const tf = numVal(ent.attrs[6]) ?? 0.02;
    const hw = w / 2;
    const hd = d / 2;
    const pts: Vec2[] = [
      [-hw, -hd], [hw, -hd], [hw, -hd + tf], [-hw + tw, -hd + tf],
      [-hw + tw, hd - tf], [hw, hd - tf], [hw, hd], [-hw, hd],
    ];
    return { outer: apply2DPlacement(pts, pos), holes: [] };
  }
  if (t === "IFCARBITRARYCLOSEDPROFILEDEF") {
    const outer = readCurve2D(file, ent.attrs[2]);
    return outer.length >= 3 ? { outer, holes: [] } : null;
  }
  if (t === "IFCARBITRARYPROFILEDEFWITHVOIDS") {
    const outer = readCurve2D(file, ent.attrs[2]);
    if (outer.length < 3) return null;
    const holes: Vec2[][] = [];
    for (const item of ent.attrs[3]?.kind === "list" ? ent.attrs[3].items : []) {
      const h = readCurve2D(file, item);
      if (h.length >= 3) holes.push(h);
    }
    return { outer, holes };
  }
  return null;
}

/* ── Solid tessellation ───────────────────────────────────────────────────── */

function emptyRaw(): RawMesh {
  return { positions: [], indices: [] };
}

function appendRaw(dst: RawMesh, src: RawMesh, xf?: Mat4): void {
  const base = dst.positions.length / 3;
  for (let i = 0; i < src.positions.length; i += 3) {
    const p = xf ? xformPt(xf, src.positions[i]!, src.positions[i + 1]!, src.positions[i + 2]!) : [src.positions[i]!, src.positions[i + 1]!, src.positions[i + 2]!];
    dst.positions.push(p[0], p[1], p[2]);
  }
  for (const idx of src.indices) dst.indices.push(base + idx);
}

function tessellateExtrudedAreaSolid(file: StepFile, ent: StepEntity): RawMesh | null {
  const profile = readProfile(file, ent.attrs[0]);
  if (!profile) return null;
  const posMat = readAxis2Placement3D(file, ent.attrs[1]);
  const dir = readDir(file, ent.attrs[2], [0, 0, 1]);
  const depth = numVal(ent.attrs[3]) ?? 0;
  if (depth <= 1e-7) return null;

  const cap = triangulate2D(profile.outer, profile.holes);
  if (cap.pts.length < 3 || cap.tris.length === 0) return null;

  const out = emptyRaw();
  const nPts = cap.pts.length;
  // Bottom cap (z = 0 in profile coords), flipped winding so outward normal faces -dir.
  for (const p of cap.pts) {
    const wp = xformPt(posMat, p[0], p[1], 0);
    out.positions.push(wp[0], wp[1], wp[2]);
  }
  for (let i = 0; i < cap.tris.length; i += 3) {
    out.indices.push(cap.tris[i]!, cap.tris[i + 2]!, cap.tris[i + 1]!);
  }
  // Top cap shifted along dir * depth.
  const dv = scale3(dir, depth);
  for (const p of cap.pts) {
    const wp = xformPt(posMat, p[0] + dv[0], p[1] + dv[1], dv[2]);
    out.positions.push(wp[0], wp[1], wp[2]);
  }
  for (let i = 0; i < cap.tris.length; i += 3) {
    out.indices.push(nPts + cap.tris[i]!, nPts + cap.tris[i + 1]!, nPts + cap.tris[i + 2]!);
  }

  // Side walls for outer loop and holes.
  const loops = [dedupeLoop2D(profile.outer), ...profile.holes.map(dedupeLoop2D)];
  for (let li = 0; li < loops.length; li++) {
    let loop = loops[li]!;
    if (loop.length < 3) continue;
    const area = polyArea2D(loop);
    if ((li === 0 && area < 0) || (li > 0 && area > 0)) loop = loop.slice().reverse();
    const base = out.positions.length / 3;
    for (const p of loop) {
      const bPt = xformPt(posMat, p[0], p[1], 0);
      const tPt = xformPt(posMat, p[0] + dv[0], p[1] + dv[1], dv[2]);
      out.positions.push(bPt[0], bPt[1], bPt[2], tPt[0], tPt[1], tPt[2]);
    }
    for (let i = 0; i < loop.length; i++) {
      const next = (i + 1) % loop.length;
      const b0 = base + i * 2;
      const t0 = b0 + 1;
      const b1 = base + next * 2;
      const t1 = b1 + 1;
      out.indices.push(b0, b1, t1, b0, t1, t0);
    }
  }
  return out;
}

/** Project planar 3D face rings into local 2D frame and triangulate. */
function addPlanarFace3D(out: RawMesh, loops3D: readonly (readonly Vec3[])[]): void {
  const outer = loops3D[0];
  if (!outer || outer.length < 3) return;
  // Newell normal for robust orientation.
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i]!;
    const b = outer[(i + 1) % outer.length]!;
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  const n = norm3([nx, ny, nz]);
  const origin = outer[0]!;
  const u = norm3(sub3(outer[1]!, origin));
  const v = norm3(cross3(n, u));
  const to2D = (ring: readonly Vec3[]): Vec2[] =>
    ring.map((p) => {
      const d = sub3(p, origin);
      return [dot3(d, u), dot3(d, v)];
    });
  const res = triangulate2D(to2D(outer), loops3D.slice(1).map(to2D));
  if (res.pts.length < 3 || res.tris.length === 0) return;
  const base = out.positions.length / 3;
  for (const [x2, y2] of res.pts) {
    const p3 = add3(origin, add3(scale3(u, x2), scale3(v, y2)));
    out.positions.push(p3[0], p3[1], p3[2]);
  }
  for (const idx of res.tris) out.indices.push(base + idx);
}

function tessellateFaceSetEntities(file: StepFile, faceIds: readonly number[]): RawMesh {
  const out = emptyRaw();
  for (const fid of faceIds) {
    const face = file.entities.get(fid);
    if (!face) continue;
    let outerRing: Vec3[] = [];
    const innerRings: Vec3[][] = [];
    for (const bid of refsOf(face.attrs[0])) {
      const b = file.entities.get(bid);
      if (!b) continue;
      const loopEnt = getEnt(file, b.attrs[0]);
      if (!loopEnt) continue;
      let pts = refsOf(loopEnt.attrs[0]).map((pid) => readPt(file, { kind: "ref", id: pid }));
      if (pts.length < 3) continue;
      const orientRaw = String(scalarOf(b.attrs[1]) ?? "TRUE").toUpperCase();
      const orient = orientRaw !== "F" && orientRaw !== "FALSE";
      if (!orient) pts = pts.slice().reverse();
      if (b.type === "IFCFACEOUTERBOUND" || outerRing.length === 0) {
        if (outerRing.length > 0) innerRings.push(outerRing);
        outerRing = pts;
      } else {
        innerRings.push(pts);
      }
    }
    if (outerRing.length >= 3) addPlanarFace3D(out, [outerRing, ...innerRings]);
  }
  return out;
}

function readPointList3D(file: StepFile, val: StepValue | undefined): Vec3[] {
  const ent = getEnt(file, val);
  if (!ent || ent.attrs[0]?.kind !== "list") return [];
  return ent.attrs[0].items.map((row) => {
    const n = readNumList(row);
    return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0] as Vec3;
  });
}

function tessellateTriangulatedFaceSet(file: StepFile, ent: StepEntity): RawMesh | null {
  const pts = readPointList3D(file, ent.attrs[0]);
  if (pts.length === 0) return null;
  const pnList = readNumList(ent.attrs[4]);
  const out = emptyRaw();
  for (const p of pts) out.positions.push(p[0], p[1], p[2]);
  const idxRows = ent.attrs[3];
  if (!idxRows || idxRows.kind !== "list") return null;
  for (const row of idxRows.items) {
    const tri = readNumList(row);
    if (tri.length < 3) continue;
    const mapIdx = (oneBased: number) => (pnList.length ? (pnList[oneBased - 1] ?? 1) - 1 : oneBased - 1);
    const a = mapIdx(tri[0]!);
    const b = mapIdx(tri[1]!);
    const c = mapIdx(tri[2]!);
    if (a >= 0 && b >= 0 && c >= 0 && a < pts.length && b < pts.length && c < pts.length) {
      out.indices.push(a, b, c);
    }
  }
  return out.indices.length > 0 ? out : null;
}

function tessellatePolygonalFaceSet(file: StepFile, ent: StepEntity): RawMesh | null {
  const pts = readPointList3D(file, ent.attrs[0]);
  if (pts.length === 0) return null;
  const pnList = readNumList(ent.attrs[3]);
  const mapPt = (oneBased: number): Vec3 | null => {
    const idx = pnList.length ? (pnList[oneBased - 1] ?? 1) - 1 : oneBased - 1;
    return idx >= 0 && idx < pts.length ? pts[idx]! : null;
  };
  const out = emptyRaw();
  for (const fid of refsOf(ent.attrs[2])) {
    const f = file.entities.get(fid);
    if (!f) continue;
    const outer: Vec3[] = [];
    for (const id1 of readNumList(f.attrs[0])) {
      const p = mapPt(id1);
      if (p) outer.push(p);
    }
    if (outer.length < 3) continue;
    const holes: Vec3[][] = [];
    if (f.attrs[1]?.kind === "list") {
      for (const hRow of f.attrs[1].items) {
        const ring: Vec3[] = [];
        for (const id1 of readNumList(hRow)) {
          const p = mapPt(id1);
          if (p) ring.push(p);
        }
        if (ring.length >= 3) holes.push(ring);
      }
    }
    addPlanarFace3D(out, [outer, ...holes]);
  }
  return out.indices.length > 0 ? out : null;
}

/* ── Half-space mesh clipping & box void CSG ──────────────────────────────── */

/** Signed distance to keep boundary: point is KEPT iff `sd <= 0`. */
function signedDistToKeepBoundary(p: Vec3, p0: Vec3, n: Vec3, agreement: boolean): number {
  const d = dot3(sub3(p, p0), n);
  return agreement ? d : -d;
}

function pushSegUnique(segs: [Vec3, Vec3][], a: Vec3, b: Vec3): void {
  if (Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 1e-6) {
    segs.push([a, b]);
  }
}

/**
 * Partition `mesh` against half-space `(p0, n, agreement)`:
 * returns `{ outside, inside }` where `outside` satisfies `(p ∉ halfspace)` and `inside` satisfies `(p ∈ halfspace)`.
 * Caps cut cross-sections with ear-clipped polygons.
 */
function splitMeshByHalfSpace(
  mesh: RawMesh,
  p0: Vec3,
  n: Vec3,
  agreement: boolean,
): { outside: RawMesh; inside: RawMesh } {
  const outside = emptyRaw();
  const inside = emptyRaw();
  const cutSegsOut: [Vec3, Vec3][] = [];
  const cutSegsIn: [Vec3, Vec3][] = [];
  const eps = 1e-7;

  const getV = (i: number): Vec3 => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!];
  const pushTri = (dst: RawMesh, a: Vec3, b: Vec3, c: Vec3) => {
    const base = dst.positions.length / 3;
    dst.positions.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    dst.indices.push(base, base + 1, base + 2);
  };
  const lerp = (a: Vec3, b: Vec3, sa: number, sb: number): Vec3 => {
    const t = sa / (sa - sb);
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };

  for (let i = 0; i < mesh.indices.length; i += 3) {
    const verts: Vec3[] = [getV(mesh.indices[i]!), getV(mesh.indices[i + 1]!), getV(mesh.indices[i + 2]!)];
    const sd = verts.map((v) => signedDistToKeepBoundary(v, p0, n, agreement));
    // Vertex is in `outside` if sd <= eps; in `inside` if sd >= -eps.
    const outPoly: Vec3[] = [];
    const inPoly: Vec3[] = [];
    const crossings: Vec3[] = [];

    for (let k = 0; k < 3; k++) {
      const a = verts[k]!;
      const b = verts[(k + 1) % 3]!;
      const sa = sd[k]!;
      const sb = sd[(k + 1) % 3]!;
      if (sa <= eps) outPoly.push(a);
      if (sa >= -eps) inPoly.push(a);
      if ((sa < -eps && sb > eps) || (sa > eps && sb < -eps)) {
        const x = lerp(a, b, sa, sb);
        outPoly.push(x);
        inPoly.push(x);
        crossings.push(x);
      }
    }

    if (outPoly.length >= 3) {
      for (let t = 1; t + 1 < outPoly.length; t++) pushTri(outside, outPoly[0]!, outPoly[t]!, outPoly[t + 1]!);
    }
    if (inPoly.length >= 3) {
      for (let t = 1; t + 1 < inPoly.length; t++) pushTri(inside, inPoly[0]!, inPoly[t]!, inPoly[t + 1]!);
    }
    if (crossings.length === 2) {
      pushSegUnique(cutSegsOut, crossings[0]!, crossings[1]!);
      pushSegUnique(cutSegsIn, crossings[1]!, crossings[0]!);
    }
  }

  // Reconstruct planar caps from boundary cut segments.
  const capNormalOut = agreement ? n : scale3(n, -1);
  capBoundarySegments(outside, cutSegsOut, p0, capNormalOut);
  capBoundarySegments(inside, cutSegsIn, p0, scale3(capNormalOut, -1));

  return { outside, inside };
}

function capBoundarySegments(dst: RawMesh, segs: [Vec3, Vec3][], p0: Vec3, outwardNormal: Vec3): void {
  if (segs.length < 3) return;
  const keyOf = (p: Vec3) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;
  const unused = segs.map((s) => [...s] as [Vec3, Vec3]);
  const loops: Vec3[][] = [];

  while (unused.length > 0) {
    const first = unused.shift()!;
    const loop: Vec3[] = [first[0], first[1]];
    let guard = segs.length + 4;
    while (guard-- > 0) {
      const tailKey = keyOf(loop[loop.length - 1]!);
      if (tailKey === keyOf(loop[0]!)) {
        loop.pop();
        break;
      }
      const nextIdx = unused.findIndex((s) => keyOf(s[0]) === tailKey || keyOf(s[1]) === tailKey);
      if (nextIdx < 0) break;
      const seg = unused.splice(nextIdx, 1)[0]!;
      loop.push(keyOf(seg[0]) === tailKey ? seg[1] : seg[0]);
    }
    if (loop.length >= 3) loops.push(loop);
  }
  if (loops.length === 0) return;

  const u = Math.abs(outwardNormal[2]) < 0.9 ? norm3(cross3([0, 0, 1], outwardNormal)) : norm3(cross3([0, 1, 0], outwardNormal));
  const v = norm3(cross3(outwardNormal, u));
  const to2D = (ring: readonly Vec3[]): Vec2[] =>
    ring.map((p) => {
      const d = sub3(p, p0);
      return [dot3(d, u), dot3(d, v)];
    });
  // Sort largest area loop first as outer cap boundary; inner smaller loops act as holes if any.
  const ranked = loops
    .map((ring) => ({ ring, area: Math.abs(polyArea2D(to2D(ring))) }))
    .sort((a, b) => b.area - a.area);
  const res = triangulate2D(to2D(ranked[0]!.ring), ranked.slice(1).map((r) => to2D(r.ring)));
  if (res.pts.length < 3 || res.tris.length === 0) return;
  const base = dst.positions.length / 3;
  for (const [x2, y2] of res.pts) {
    const p3 = add3(p0, add3(scale3(u, x2), scale3(v, y2)));
    dst.positions.push(p3[0], p3[1], p3[2]);
  }
  for (const i of res.tris) dst.indices.push(base + i);
}

/** Subtract an axis-aligned world-space box `[min, max]` from `mesh` sequentially by its 6 faces. */
function subtractBoxFromMesh(mesh: RawMesh, min: Vec3, max: Vec3): RawMesh {
  const planes: { p0: Vec3; n: Vec3; agreement: boolean }[] = [
    { p0: [min[0], 0, 0], n: [1, 0, 0], agreement: true },   // inside box: x >= minX -> outside is x <= minX
    { p0: [max[0], 0, 0], n: [1, 0, 0], agreement: false },  // inside box: x <= maxX -> outside is x >= maxX
    { p0: [0, min[1], 0], n: [0, 1, 0], agreement: true },
    { p0: [0, max[1], 0], n: [0, 1, 0], agreement: false },
    { p0: [0, 0, min[2]], n: [0, 0, 1], agreement: true },
    { p0: [0, 0, max[2]], n: [0, 0, 1], agreement: false },
  ];
  const kept = emptyRaw();
  let rem = mesh;
  for (const pl of planes) {
    if (rem.indices.length === 0) break;
    const { outside, inside } = splitMeshByHalfSpace(rem, pl.p0, pl.n, pl.agreement);
    if (outside.indices.length > 0) appendRaw(kept, outside);
    rem = inside;
  }
  return kept;
}

/* ── Styling & Colors ─────────────────────────────────────────────────────── */

const CATEGORY_COLORS: Record<string, { color: [number, number, number]; opacity: number }> = {
  IFCWALL: { color: [0.85, 0.85, 0.83], opacity: 1 },
  IFCWALLSTANDARDCASE: { color: [0.85, 0.85, 0.83], opacity: 1 },
  IFCSLAB: { color: [0.72, 0.74, 0.77], opacity: 1 },
  IFCROOF: { color: [0.68, 0.38, 0.32], opacity: 1 },
  IFCCOLUMN: { color: [0.48, 0.56, 0.66], opacity: 1 },
  IFCBEAM: { color: [0.48, 0.56, 0.66], opacity: 1 },
  IFCDOOR: { color: [0.64, 0.44, 0.28], opacity: 1 },
  IFCWINDOW: { color: [0.52, 0.78, 0.94], opacity: 0.48 },
  IFCCURTAINWALL: { color: [0.52, 0.78, 0.94], opacity: 0.55 },
  IFCSTAIR: { color: [0.62, 0.62, 0.64], opacity: 1 },
  IFCRAILING: { color: [0.35, 0.39, 0.44], opacity: 1 },
  IFCFURNITURE: { color: [0.72, 0.58, 0.42], opacity: 1 },
  IFCFURNISHINGELEMENT: { color: [0.72, 0.58, 0.42], opacity: 1 },
  IFCPLATE: { color: [0.52, 0.78, 0.94], opacity: 0.6 },
  IFCMEMBER: { color: [0.52, 0.56, 0.60], opacity: 1 },
  IFCDUCTSEGMENT: { color: [0.42, 0.72, 0.56], opacity: 1 },
  IFCDUCTFITTING: { color: [0.36, 0.66, 0.50], opacity: 1 },
  IFCPIPESEGMENT: { color: [0.28, 0.60, 0.82], opacity: 1 },
  IFCPIPEFITTING: { color: [0.22, 0.52, 0.74], opacity: 1 },
  IFCFLOWSEGMENT: { color: [0.28, 0.60, 0.82], opacity: 1 },
  IFCFLOWFITTING: { color: [0.22, 0.52, 0.74], opacity: 1 },
  IFCFLOWTERMINAL: { color: [0.82, 0.56, 0.24], opacity: 1 },
  IFCFLOWCONTROLLER: { color: [0.76, 0.34, 0.34], opacity: 1 },
  IFCCABLECARRIERSEGMENT: { color: [0.72, 0.64, 0.28], opacity: 1 },
  IFCCABLECARRIERFITTING: { color: [0.64, 0.56, 0.24], opacity: 1 },
  IFCVALVE: { color: [0.76, 0.34, 0.34], opacity: 1 },
  IFCPUMP: { color: [0.66, 0.38, 0.66], opacity: 1 },
  IFCFAN: { color: [0.38, 0.68, 0.64], opacity: 1 },
};

function buildStyledItemColorMap(file: StepFile): Map<number, { color: [number, number, number]; opacity: number }> {
  const out = new Map<number, { color: [number, number, number]; opacity: number }>();
  const extractSurfaceStyle = (ent: StepEntity): { color: [number, number, number]; opacity: number } | null => {
    if (ent.type === "IFCSURFACESTYLE") {
      for (const sid of refsOf(ent.attrs[2])) {
        const sub = file.entities.get(sid);
        if (!sub) continue;
        if (sub.type === "IFCSURFACESTYLERENDERING" || sub.type === "IFCSURFACESTYLESHADING") {
          const rgbEnt = getEnt(file, sub.attrs[0]);
          if (rgbEnt && rgbEnt.type === "IFCCOLOURRGB") {
            const r = numVal(rgbEnt.attrs[1]) ?? 0.75;
            const g = numVal(rgbEnt.attrs[2]) ?? 0.75;
            const b = numVal(rgbEnt.attrs[3]) ?? 0.75;
            const transp = numVal(sub.attrs[1]) ?? 0;
            return { color: [r, g, b], opacity: Math.max(0.1, Math.min(1, 1 - transp)) };
          }
        }
      }
    }
    return null;
  };

  for (const ent of file.entities.values()) {
    if (ent.type !== "IFCSTYLEDITEM") continue;
    const itemId = refOf(ent.attrs[0]);
    if (itemId === null) continue;
    for (const styleRef of refsOf(ent.attrs[1])) {
      const styleEnt = file.entities.get(styleRef);
      if (!styleEnt) continue;
      let resolved = extractSurfaceStyle(styleEnt);
      if (!resolved && styleEnt.type === "IFCPRESENTATIONSTYLEASSIGNMENT") {
        for (const subId of refsOf(styleEnt.attrs[0])) {
          const sub = file.entities.get(subId);
          if (sub) resolved = extractSurfaceStyle(sub);
          if (resolved) break;
        }
      }
      if (resolved) {
        out.set(itemId, resolved);
        break;
      }
    }
  }
  return out;
}

/* ── Recursive Representation Item Walker ─────────────────────────────────── */

function rotatePointAroundAxis(p: Vec3, origin: Vec3, axisUnit: Vec3, angleRad: number): Vec3 {
  const rel = sub3(p, origin);
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const kCrossV = cross3(axisUnit, rel);
  const kDotV = dot3(axisUnit, rel);
  const rot: Vec3 = [
    rel[0] * c + kCrossV[0] * s + axisUnit[0] * kDotV * (1 - c),
    rel[1] * c + kCrossV[1] * s + axisUnit[1] * kDotV * (1 - c),
    rel[2] * c + kCrossV[2] * s + axisUnit[2] * kDotV * (1 - c),
  ];
  return add3(origin, rot);
}

function tessellateSweptDiskSolid(file: StepFile, ent: StepEntity): RawMesh | null {
  const rawPts = readCurve3D(file, ent.attrs[0]);
  if (rawPts.length < 2) return null;
  const radius = numVal(ent.attrs[1]) ?? 0;
  if (!(radius > 1e-6)) return null;

  // Subset path if StartParam / EndParam are unit-interval fractions.
  let pts = rawPts;
  const startParam = numVal(ent.attrs[3]);
  const endParam = numVal(ent.attrs[4]);
  if (startParam !== null && endParam !== null && endParam > startParam && startParam >= 0 && endParam <= 1.001 && rawPts.length >= 2) {
    const segCount = rawPts.length - 1;
    const i0 = Math.max(0, Math.min(segCount - 1, Math.floor(startParam * segCount)));
    const i1 = Math.max(i0 + 1, Math.min(segCount, Math.ceil(endParam * segCount)));
    pts = rawPts.slice(i0, i1 + 1);
  }
  if (pts.length < 2) return null;

  const segs = 14;
  const out = emptyRaw();
  const frames: { t: Vec3; n: Vec3; b: Vec3 }[] = [];

  for (let i = 0; i < pts.length; i++) {
    let t: Vec3;
    if (i === 0) {
      t = norm3(sub3(pts[1]!, pts[0]!));
    } else if (i === pts.length - 1) {
      t = norm3(sub3(pts[i]!, pts[i - 1]!));
    } else {
      const tPrev = norm3(sub3(pts[i]!, pts[i - 1]!));
      const tNext = norm3(sub3(pts[i + 1]!, pts[i]!));
      const sum = add3(tPrev, tNext);
      t = Math.hypot(sum[0], sum[1], sum[2]) > 1e-7 ? norm3(sum) : tNext;
    }

    let n: Vec3;
    if (i === 0) {
      const ref: Vec3 = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      n = norm3(cross3(t, ref));
    } else {
      const prevN = frames[i - 1]!.n;
      const proj = sub3(prevN, scale3(t, dot3(prevN, t)));
      if (Math.hypot(proj[0], proj[1], proj[2]) > 1e-7) {
        n = norm3(proj);
      } else {
        const ref: Vec3 = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        n = norm3(cross3(t, ref));
      }
    }
    const b = norm3(cross3(t, n));
    frames.push({ t, n, b });
  }

  for (let i = 0; i < pts.length; i++) {
    const c = pts[i]!;
    const { n, b } = frames[i]!;
    for (let j = 0; j < segs; j++) {
      const th = (j / segs) * Math.PI * 2;
      const dir = add3(scale3(n, Math.cos(th)), scale3(b, Math.sin(th)));
      const p = add3(c, scale3(dir, radius));
      out.positions.push(p[0], p[1], p[2]);
    }
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const rowA = i * segs;
    const rowB = (i + 1) * segs;
    for (let j = 0; j < segs; j++) {
      const jn = (j + 1) % segs;
      out.indices.push(rowA + j, rowA + jn, rowB + jn, rowA + j, rowB + jn, rowB + j);
    }
  }

  // End caps at start and end rings.
  const startCenterIdx = out.positions.length / 3;
  out.positions.push(pts[0]![0], pts[0]![1], pts[0]![2]);
  const endCenterIdx = out.positions.length / 3;
  const lastPt = pts[pts.length - 1]!;
  out.positions.push(lastPt[0], lastPt[1], lastPt[2]);
  const endBase = (pts.length - 1) * segs;
  for (let j = 0; j < segs; j++) {
    const jn = (j + 1) % segs;
    out.indices.push(startCenterIdx, jn, j);
    out.indices.push(endCenterIdx, endBase + j, endBase + jn);
  }
  return out;
}

function tessellateRevolvedAreaSolid(file: StepFile, ent: StepEntity): RawMesh | null {
  const profile = readProfile(file, ent.attrs[0]);
  if (!profile) return null;
  const posMat = readAxis2Placement3D(file, ent.attrs[1]);
  const axEnt = getEnt(file, ent.attrs[2]);
  const axOrigin = axEnt ? readPt(file, axEnt.attrs[0]) : ([0, 0, 0] as Vec3);
  const axDir = axEnt ? readDir(file, axEnt.attrs[1], [0, 1, 0]) : ([0, 1, 0] as Vec3);
  const rawAngle = numVal(ent.attrs[3]) ?? Math.PI * 2;
  if (Math.abs(rawAngle) < 1e-6) return null;
  const angle = Math.abs(rawAngle) > Math.PI * 2 + 1e-4 ? (rawAngle * Math.PI) / 180 : rawAngle;
  const closed = Math.abs(Math.abs(angle) - Math.PI * 2) < 1e-3;
  const steps = Math.max(8, Math.min(36, Math.ceil((Math.abs(angle) / (Math.PI * 2)) * 24)));

  const out = emptyRaw();
  const loops = [dedupeLoop2D(profile.outer), ...profile.holes.map(dedupeLoop2D)];
  for (let li = 0; li < loops.length; li++) {
    let loop = loops[li]!;
    if (loop.length < 3) continue;
    const area = polyArea2D(loop);
    if ((li === 0 && area < 0) || (li > 0 && area > 0)) loop = loop.slice().reverse();
    const ringCount = steps + 1;
    const base = out.positions.length / 3;
    for (let s = 0; s <= steps; s++) {
      const th = (angle * s) / steps;
      for (const p2 of loop) {
        const rp = rotatePointAroundAxis([p2[0], p2[1], 0], axOrigin, axDir, th);
        const wp = xformPt(posMat, rp[0], rp[1], rp[2]);
        out.positions.push(wp[0], wp[1], wp[2]);
      }
    }
    const stride = loop.length;
    for (let s = 0; s < steps; s++) {
      const r0 = base + s * stride;
      const r1 = base + (s + 1) * stride;
      for (let i = 0; i < stride; i++) {
        const j = (i + 1) % stride;
        out.indices.push(r0 + i, r0 + j, r1 + j, r0 + i, r1 + j, r1 + i);
      }
    }
    void ringCount;
  }

  if (!closed) {
    const cap = triangulate2D(profile.outer, profile.holes);
    if (cap.pts.length >= 3 && cap.tris.length > 0) {
      const b0 = out.positions.length / 3;
      for (const p2 of cap.pts) {
        const wp = xformPt(posMat, p2[0], p2[1], 0);
        out.positions.push(wp[0], wp[1], wp[2]);
      }
      for (let i = 0; i < cap.tris.length; i += 3) {
        out.indices.push(b0 + cap.tris[i]!, b0 + cap.tris[i + 2]!, b0 + cap.tris[i + 1]!);
      }
      const b1 = out.positions.length / 3;
      for (const p2 of cap.pts) {
        const rp = rotatePointAroundAxis([p2[0], p2[1], 0], axOrigin, axDir, angle);
        const wp = xformPt(posMat, rp[0], rp[1], rp[2]);
        out.positions.push(wp[0], wp[1], wp[2]);
      }
      for (let i = 0; i < cap.tris.length; i += 3) {
        out.indices.push(b1 + cap.tris[i]!, b1 + cap.tris[i + 1]!, b1 + cap.tris[i + 2]!);
      }
    }
  }
  return out.indices.length > 0 ? out : null;
}

function tessellateItem(
  file: StepFile,
  itemId: number,
  colorMap: Map<number, { color: [number, number, number]; opacity: number }>,
  inheritedMat: Mat4,
  depth = 0,
): { mesh: RawMesh; styledColor?: { color: [number, number, number]; opacity: number } } | null {
  if (depth > 8) return null;
  const ent = file.entities.get(itemId);
  if (!ent) return null;
  const ownColor = colorMap.get(itemId);

  let local: RawMesh | null = null;
  if (ent.type === "IFCEXTRUDEDAREASOLID") {
    local = tessellateExtrudedAreaSolid(file, ent);
  } else if (ent.type === "IFCSWEPTDISKSOLID" || ent.type === "IFCSWEPTDISKSOLIDPOLYGONAL") {
    local = tessellateSweptDiskSolid(file, ent);
  } else if (ent.type === "IFCREVOLVEDAREASOLID") {
    local = tessellateRevolvedAreaSolid(file, ent);
  } else if (ent.type === "IFCFACETEDBREP") {
    const shell = getEnt(file, ent.attrs[0]);
    if (shell) local = tessellateFaceSetEntities(file, refsOf(shell.attrs[0]));
  } else if (ent.type === "IFCSHELLBASEDSURFACEMODEL" || ent.type === "IFCFACEBASEDSURFACEMODEL") {
    const acc = emptyRaw();
    for (const sid of refsOf(ent.attrs[0])) {
      const s = file.entities.get(sid);
      if (s) appendRaw(acc, tessellateFaceSetEntities(file, refsOf(s.attrs[0])));
    }
    local = acc.indices.length ? acc : null;
  } else if (ent.type === "IFCTRIANGULATEDFACESET") {
    local = tessellateTriangulatedFaceSet(file, ent);
  } else if (ent.type === "IFCPOLYGONALFACESET") {
    local = tessellatePolygonalFaceSet(file, ent);
  } else if (ent.type === "IFCBOUNDINGBOX") {
    const c = readPt(file, ent.attrs[0]);
    const xd = numVal(ent.attrs[1]) ?? 0;
    const yd = numVal(ent.attrs[2]) ?? 0;
    const zd = numVal(ent.attrs[3]) ?? 0;
    if (xd > 0 && yd > 0 && zd > 0) {
      const min = c;
      const max: Vec3 = [c[0] + xd, c[1] + yd, c[2] + zd];
      const p: Vec3[] = [
        [min[0], min[1], min[2]], [max[0], min[1], min[2]], [max[0], max[1], min[2]], [min[0], max[1], min[2]],
        [min[0], min[1], max[2]], [max[0], min[1], max[2]], [max[0], max[1], max[2]], [min[0], max[1], max[2]],
      ];
      local = {
        positions: p.flatMap((v) => v),
        indices: [
          0, 2, 1, 0, 3, 2,
          4, 5, 6, 4, 6, 7,
          0, 1, 5, 0, 5, 4,
          2, 3, 7, 2, 7, 6,
          0, 4, 7, 0, 7, 3,
          1, 2, 6, 1, 6, 5,
        ],
      };
    }
  } else if (ent.type === "IFCBOOLEANCLIPPINGRESULT" || ent.type === "IFCBOOLEANRESULT") {
    const op = scalarOf(ent.attrs[0]);
    const firstId = refOf(ent.attrs[1]);
    const secondEnt = getEnt(file, ent.attrs[2]);
    if (firstId !== null) {
      const firstRes = tessellateItem(file, firstId, colorMap, IDENT4, depth + 1);
      if (firstRes) {
        if (op === "DIFFERENCE" && secondEnt && (secondEnt.type === "IFCHALFSPACESOLID" || secondEnt.type === "IFCPOLYGONALBOUNDEDHALFSPACE")) {
          const planeEnt = getEnt(file, secondEnt.attrs[0]);
          const agreeRaw = String(scalarOf(secondEnt.attrs[1]) ?? "TRUE").toUpperCase();
          const agree = agreeRaw !== "F" && agreeRaw !== "FALSE";
          if (planeEnt && planeEnt.type === "IFCPLANE") {
            const pMat = readAxis2Placement3D(file, planeEnt.attrs[0]);
            const p0: Vec3 = [pMat[12], pMat[13], pMat[14]];
            const n = norm3([pMat[8], pMat[9], pMat[10]]);
            local = splitMeshByHalfSpace(firstRes.mesh, p0, n, agree).outside;
          } else {
            local = firstRes.mesh;
          }
        } else {
          local = firstRes.mesh;
        }
        const out = emptyRaw();
        appendRaw(out, local, inheritedMat);
        return { mesh: out, styledColor: ownColor ?? firstRes.styledColor };
      }
    }
  } else if (ent.type === "IFCMAPPEDITEM") {
    const mapEnt = getEnt(file, ent.attrs[0]);
    const tgtEnt = getEnt(file, ent.attrs[1]);
    if (mapEnt) {
      const originMat = readAxis2Placement3D(file, mapEnt.attrs[0]);
      const targetMat = tgtEnt ? readCartesianTransform3D(file, tgtEnt) : IDENT4;
      const repEnt = getEnt(file, mapEnt.attrs[1]);
      if (repEnt) {
        const combined = mul4(inheritedMat, mul4(targetMat, originMat));
        const acc = emptyRaw();
        let foundColor = ownColor;
        for (const subId of refsOf(repEnt.attrs[3])) {
          const sub = tessellateItem(file, subId, colorMap, combined, depth + 1);
          if (sub) {
            appendRaw(acc, sub.mesh);
            if (!foundColor && sub.styledColor) foundColor = sub.styledColor;
          }
        }
        if (acc.indices.length > 0) return { mesh: acc, styledColor: foundColor };
      }
    }
  }

  if (!local || local.indices.length === 0) return null;
  const transformed = emptyRaw();
  appendRaw(transformed, local, inheritedMat);
  return { mesh: transformed, styledColor: ownColor };
}

function collectProductWorldMesh(
  file: StepFile,
  product: StepEntity,
  placementCache: Map<number, Mat4>,
  colorMap: Map<number, { color: [number, number, number]; opacity: number }>,
): { mesh: RawMesh; color: [number, number, number]; opacity: number } | null {
  const shapeEnt = getEnt(file, product.attrs[6]);
  if (!shapeEnt) return null;
  const placementId = refOf(product.attrs[5]);
  const worldMat = placementId !== null ? resolvePlacement(file, placementId, placementCache) : IDENT4;

  const repIds = refsOf(shapeEnt.attrs[2]);
  const preferred: StepEntity[] = [];
  const fallback: StepEntity[] = [];
  for (const rid of repIds) {
    const rep = file.entities.get(rid);
    if (!rep) continue;
    const idLabel = (stringOf(rep.attrs[1]) ?? "").toLowerCase();
    const repType = (stringOf(rep.attrs[2]) ?? "").toLowerCase();
    if (idLabel === "axis" || repType === "curve2d" || repType === "geometriccurveSet") continue;
    if (idLabel === "body" || idLabel === "facetation") preferred.push(rep);
    else fallback.push(rep);
  }
  const chosenReps = preferred.length > 0 ? preferred : fallback;
  if (chosenReps.length === 0) return null;

  const mesh = emptyRaw();
  let styledColor: { color: [number, number, number]; opacity: number } | undefined;
  for (const rep of chosenReps) {
    for (const itemId of refsOf(rep.attrs[3])) {
      const res = tessellateItem(file, itemId, colorMap, worldMat);
      if (res) {
        appendRaw(mesh, res.mesh);
        if (!styledColor && res.styledColor) styledColor = res.styledColor;
      }
    }
  }
  if (mesh.indices.length === 0) return null;

  const cat = CATEGORY_COLORS[product.type] ?? { color: [0.76, 0.78, 0.80] as [number, number, number], opacity: 1 };
  return {
    mesh,
    color: styledColor?.color ?? cat.color,
    opacity: styledColor?.opacity ?? cat.opacity,
  };
}

function meshBBox(m: RawMesh): { min: Vec3; max: Vec3 } | null {
  if (m.positions.length < 3) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < m.positions.length; i += 3) {
    const x = m.positions[i]!;
    const y = m.positions[i + 1]!;
    const z = m.positions[i + 2]!;
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
  return Number.isFinite(min[0]) ? { min, max } : null;
}

/** Convert IFC Z-up coordinates in `raw` to Three.js Y-up scaled meters `(x, z, -y)` + compute normals. */
function finalizeToThreePart(
  raw: RawMesh,
  unitScale: number,
  nodeId: string,
  ifcType: string,
  name: string,
  color: [number, number, number],
  opacity: number,
): { part: IfcMeshPart; min: Vec3; max: Vec3 } | null {
  if (raw.indices.length === 0 || raw.positions.length === 0) return null;
  const triCount = Math.floor(raw.indices.length / 3);
  const posArr = new Float32Array(triCount * 9);
  const normArr = new Float32Array(triCount * 9);
  const idxArr = new Uint32Array(triCount * 3);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];

  const toYUp = (i: number): Vec3 => {
    const ix = raw.positions[i * 3]! * unitScale;
    const iy = raw.positions[i * 3 + 1]! * unitScale;
    const iz = raw.positions[i * 3 + 2]! * unitScale;
    return [ix, iz, -iy];
  };

  let validTris = 0;
  for (let t = 0; t < triCount; t++) {
    const a = toYUp(raw.indices[t * 3]!);
    const b = toYUp(raw.indices[t * 3 + 1]!);
    const c = toYUp(raw.indices[t * 3 + 2]!);
    const ab = sub3(b, a);
    const ac = sub3(c, a);
    const fn = cross3(ab, ac);
    const area2 = Math.hypot(fn[0], fn[1], fn[2]);
    if (area2 < 1e-12 || !Number.isFinite(area2)) continue;
    const n: Vec3 = [fn[0] / area2, fn[1] / area2, fn[2] / area2];

    const base = validTris * 3;
    const verts = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const p = verts[k]!;
      const o = (base + k) * 3;
      posArr[o] = p[0];
      posArr[o + 1] = p[1];
      posArr[o + 2] = p[2];
      normArr[o] = n[0];
      normArr[o + 1] = n[1];
      normArr[o + 2] = n[2];
      idxArr[base + k] = base + k;
      if (p[0] < min[0]) min[0] = p[0];
      if (p[1] < min[1]) min[1] = p[1];
      if (p[2] < min[2]) min[2] = p[2];
      if (p[0] > max[0]) max[0] = p[0];
      if (p[1] > max[1]) max[1] = p[1];
      if (p[2] > max[2]) max[2] = p[2];
    }
    validTris++;
  }
  if (validTris === 0) return null;

  return {
    part: {
      nodeId,
      ifcType,
      name,
      positions: validTris === triCount ? posArr : posArr.subarray(0, validTris * 9),
      normals: validTris === triCount ? normArr : normArr.subarray(0, validTris * 9),
      indices: validTris === triCount ? idxArr : idxArr.subarray(0, validTris * 3),
      color,
      opacity,
    },
    min,
    max,
  };
}

const MEP_SYSTEM_RGB: Record<string, [number, number, number]> = {
  supply_air: [2 / 255, 132 / 255, 199 / 255],
  return_air: [14 / 255, 165 / 255, 233 / 255],
  cold_water: [37 / 255, 99 / 255, 235 / 255],
  hot_water: [220 / 255, 38 / 255, 38 / 255],
  sanitary: [22 / 255, 163 / 255, 74 / 255],
  conduit: [217 / 255, 119 / 255, 6 / 255],
};

function buildMepSystemColorMap(file: StepFile): Map<number, [number, number, number]> {
  const out = new Map<number, [number, number, number]>();
  for (const ent of file.entities.values()) {
    if (ent.type !== "IFCRELDEFINESBYPROPERTIES") continue;
    let sysKey = "";
    for (const pid of refsOf(ent.attrs[5])) {
      const pset = file.entities.get(pid);
      if (!pset || pset.type !== "IFCPROPERTYSET") continue;
      if (stringOf(pset.attrs[2]) !== "Pset_AmalgativeMep") continue;
      for (const propId of refsOf(pset.attrs[4])) {
        const prop = file.entities.get(propId);
        if (!prop || prop.type !== "IFCPROPERTYSINGLEVALUE") continue;
        if (stringOf(prop.attrs[0]) !== "System") continue;
        const v = prop.attrs[2];
        const raw = v?.kind === "typed" ? stringOf(v.items[0]) : stringOf(v);
        if (raw) sysKey = raw.trim().toLowerCase();
        break;
      }
      if (sysKey) break;
    }
    const rgb = MEP_SYSTEM_RGB[sysKey];
    if (!rgb) continue;
    for (const elemId of refsOf(ent.attrs[4])) {
      out.set(elemId, rgb);
    }
  }
  return out;
}

/** Extract renderable 3D triangle meshes and storey elevations from an IFC STEP byte buffer. */
export function extractIfcMeshes(bytes: Uint8Array): IfcGeometryResult {
  const step = readStep(bytes);
  if (!step.ok) {
    return { parts: [], storeys: [], lengthUnitScale: 1, lengthUnitLabel: "m", bbox: null };
  }
  const file = step.file;
  const { scale: lengthUnitScale, label: lengthUnitLabel } = resolveLengthUnits(file);
  const placementCache = new Map<number, Mat4>();
  const colorMap = buildStyledItemColorMap(file);
  const mepColorMap = buildMepSystemColorMap(file);

  // Map opening voids -> host element ids via IfcRelVoidsElement(attrs[4] RelatingBuildingElement, attrs[5] RelatedOpeningElement).
  const openingsByHost = new Map<number, number[]>();
  const openingIds = new Set<number>();
  for (const ent of file.entities.values()) {
    if (ent.type !== "IFCRELVOIDSELEMENT") continue;
    const hostId = refOf(ent.attrs[4]);
    const openId = refOf(ent.attrs[5]);
    if (hostId !== null && openId !== null) {
      openingIds.add(openId);
      const list = openingsByHost.get(hostId) ?? [];
      list.push(openId);
      openingsByHost.set(hostId, list);
    }
  }

  // Extract storey elevations (IfcBuildingStorey attrs[9] Elevation).
  const storeys: IfcStoreyInfo[] = [];
  for (const ent of file.entities.values()) {
    if (ent.type !== "IFCBUILDINGSTOREY") continue;
    const label = stringOf(ent.attrs[2]) ?? `Storey #${ent.id}`;
    const elev = (numVal(ent.attrs[9]) ?? 0) * lengthUnitScale;
    storeys.push({ nodeId: `ifc:${ent.id}`, label, elevation: elev });
  }
  storeys.sort((a, b) => a.elevation - b.elevation);

  const parts: IfcMeshPart[] = [];
  const gMin: Vec3 = [Infinity, Infinity, Infinity];
  const gMax: Vec3 = [-Infinity, -Infinity, -Infinity];

  for (const ent of file.entities.values()) {
    if (!ent.type.startsWith("IFC")) continue;
    // Skip non-product/non-geometry structural containers & hidden void elements.
    if (
      ent.type === "IFCOPENINGELEMENT" ||
      ent.type === "IFCRELVOIDSELEMENT" ||
      ent.type === "IFCRELFILLSELEMENT" ||
      ent.type === "IFCRELAGGREGATES" ||
      ent.type === "IFCRELCONTAINEDINSPATIALSTRUCTURE" ||
      ent.type === "IFCPROJECT" ||
      ent.type === "IFCSITE" ||
      ent.type === "IFCBUILDING" ||
      ent.type === "IFCBUILDINGSTOREY" ||
      openingIds.has(ent.id)
    ) {
      continue;
    }
    if (ent.attrs.length < 7) continue;
    const collected = collectProductWorldMesh(file, ent, placementCache, colorMap);
    if (!collected) continue;

    let mesh = collected.mesh;
    const hostOpenings = openingsByHost.get(ent.id);
    if (hostOpenings) {
      for (const oid of hostOpenings) {
        const oEnt = file.entities.get(oid);
        if (!oEnt) continue;
        const oMesh = collectProductWorldMesh(file, oEnt, placementCache, colorMap);
        if (!oMesh) continue;
        const ob = meshBBox(oMesh.mesh);
        if (ob) mesh = subtractBoxFromMesh(mesh, ob.min, ob.max);
      }
    }

    const name = stringOf(ent.attrs[2]) ?? ent.type;
    const partColor = mepColorMap.get(ent.id) ?? collected.color;
    const fin = finalizeToThreePart(mesh, lengthUnitScale, `ifc:${ent.id}`, ent.type, name, partColor, collected.opacity);
    if (!fin) continue;
    parts.push(fin.part);
    for (let k = 0; k < 3; k++) {
      if (fin.min[k]! < gMin[k]!) gMin[k] = fin.min[k]!;
      if (fin.max[k]! > gMax[k]!) gMax[k] = fin.max[k]!;
    }
  }

  return {
    parts,
    storeys,
    lengthUnitScale,
    lengthUnitLabel,
    bbox: parts.length > 0 ? { min: gMin, max: gMax } : null,
  };
}

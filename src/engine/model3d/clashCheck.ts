import type { IfcMeshPart } from "./ifcGeometry";
import type { Model3DPin, Point3 } from "./section";

export type ClashDiscipline = "Architectural" | "Structural" | "MEP" | "Other";
export type ClashStatus = "open" | "approved" | "resolved";
export type ClashPairKey = "MEP:Structural" | "MEP:Architectural" | "Structural:Architectural";

export const ALL_CLASH_PAIRS: readonly ClashPairKey[] = [
  "MEP:Structural",
  "MEP:Architectural",
  "Structural:Architectural",
];

/** Canonical sorted key for a cross-discipline clash pair. */
export function clashPairKey(a: ClashDiscipline, b: ClashDiscipline): ClashPairKey | null {
  if (a === "Other" || b === "Other" || a === b) return null;
  const [d1, d2] = [a, b].sort();
  if (d1 === "MEP" && d2 === "Structural") return "MEP:Structural";
  if (d1 === "Architectural" && d2 === "MEP") return "MEP:Architectural";
  if (d1 === "Architectural" && d2 === "Structural") return "Structural:Architectural";
  return null;
}

export interface ClashGroup {
  key: string;
  label: string;
  pair: string;
  items: BimClash[];
  openCount: number;
  approvedCount: number;
  resolvedCount: number;
}

export interface BimClash {
  id: string;
  aNodeId: string;
  aName: string;
  aDiscipline: ClashDiscipline;
  bNodeId: string;
  bName: string;
  bDiscipline: ClashDiscipline;
  point: Point3;
  overlapVolume: number;
}

interface AabbPart {
  part: IfcMeshPart;
  discipline: ClashDiscipline;
  min: Point3;
  max: Point3;
}

/** Classify an IFC entity type or Draft BIM category name into coordination discipline. */
export function classifyClashDiscipline(ifcTypeOrCategory: string, name = ""): ClashDiscipline {
  const s = `${ifcTypeOrCategory} ${name}`.toLowerCase();
  if (
    s.includes("beam") ||
    s.includes("column") ||
    s.includes("slab") ||
    s.includes("footing") ||
    s.includes("foundation") ||
    s.includes("member") ||
    s.includes("brace") ||
    s.includes("truss") ||
    s.includes("pile")
  ) {
    return "Structural";
  }
  if (
    s.includes("duct") ||
    s.includes("pipe") ||
    s.includes("flow") ||
    s.includes("cable") ||
    s.includes("conduit") ||
    s.includes("distribution") ||
    s.includes("hvac") ||
    s.includes("sprinkler") ||
    s.includes("mep") ||
    s.includes("sanitary") ||
    s.includes("hydronic") ||
    s.includes("supply_air") ||
    s.includes("return_air") ||
    s.includes("cold_water") ||
    s.includes("hot_water")
  ) {
    return "MEP";
  }
  if (
    s.includes("wall") ||
    s.includes("door") ||
    s.includes("window") ||
    s.includes("roof") ||
    s.includes("stair") ||
    s.includes("ramp") ||
    s.includes("railing") ||
    s.includes("curtain") ||
    s.includes("covering") ||
    s.includes("ceiling") ||
    s.includes("floor")
  ) {
    return "Architectural";
  }
  return "Other";
}

function computePartAabb(part: IfcMeshPart): { min: Point3; max: Point3 } | null {
  const pos = part.positions;
  if (pos.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!;
    const y = pos[i + 1]!;
    const z = pos[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/**
 * Run cross-discipline AABB clash detection across tessellated BIM mesh parts.
 * Defaults to requiring genuine 3D penetration (`clearance = -0.005` m, ~5 mm tolerance) so touching surfaces do not false-positive.
 */
export function runBimClashCheck(
  parts: readonly IfcMeshPart[],
  opts: {
    clearance?: number;
    maxClashes?: number;
    minOverlapVolume?: number;
    allowedPairs?: readonly ClashPairKey[];
  } = {},
): BimClash[] {
  const clearance = opts.clearance ?? -0.005;
  const maxClashes = opts.maxClashes ?? 100;
  const minVol = opts.minOverlapVolume ?? 1e-6;
  const allowedSet = opts.allowedPairs ? new Set<ClashPairKey>(opts.allowedPairs) : null;

  const boxes: AabbPart[] = [];
  for (const part of parts) {
    const discipline = classifyClashDiscipline(part.ifcType, part.name);
    if (discipline === "Other") continue;
    const box = computePartAabb(part);
    if (!box) continue;
    boxes.push({ part, discipline, min: box.min, max: box.max });
  }

  const seenPairs = new Set<string>();
  const clashes: BimClash[] = [];

  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i]!;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]!;
      if (a.part.nodeId === b.part.nodeId) continue;
      if (a.discipline === b.discipline) continue;
      if (allowedSet) {
        const pk = clashPairKey(a.discipline, b.discipline);
        if (!pk || !allowedSet.has(pk)) continue;
      }

      const ox = Math.min(a.max[0], b.max[0]) + clearance - (Math.max(a.min[0], b.min[0]) - clearance);
      const oy = Math.min(a.max[1], b.max[1]) + clearance - (Math.max(a.min[1], b.min[1]) - clearance);
      const oz = Math.min(a.max[2], b.max[2]) + clearance - (Math.max(a.min[2], b.min[2]) - clearance);
      if (ox <= 0 || oy <= 0 || oz <= 0) continue;

      const vol = ox * oy * oz;
      if (vol < minVol) continue;

      const pairKey = a.part.nodeId < b.part.nodeId
        ? `${a.part.nodeId}::${b.part.nodeId}`
        : `${b.part.nodeId}::${a.part.nodeId}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const ixMin = Math.max(a.min[0], b.min[0]);
      const ixMax = Math.min(a.max[0], b.max[0]);
      const iyMin = Math.max(a.min[1], b.min[1]);
      const iyMax = Math.min(a.max[1], b.max[1]);
      const izMin = Math.max(a.min[2], b.min[2]);
      const izMax = Math.min(a.max[2], b.max[2]);

      clashes.push({
        id: `clash-${pairKey}`,
        aNodeId: a.part.nodeId,
        aName: a.part.name,
        aDiscipline: a.discipline,
        bNodeId: b.part.nodeId,
        bName: b.part.name,
        bDiscipline: b.discipline,
        point: [(ixMin + ixMax) / 2, (iyMin + iyMax) / 2, (izMin + izMax) / 2],
        overlapVolume: vol,
      });
    }
  }

  clashes.sort((x, y) => y.overlapVolume - x.overlapVolume);
  return clashes.slice(0, maxClashes);
}

/** Convert newly detected cross-discipline clashes into navigable 3D Issue Pins, skipping duplicates. */
export function clashesToPins(
  clashes: readonly BimClash[],
  existingPins: readonly Model3DPin[],
  author = "Clash Check",
): Model3DPin[] {
  const existingIds = new Set(existingPins.map((p) => p.id));
  const now = Date.now();
  const out: Model3DPin[] = [];
  for (const c of clashes) {
    if (existingIds.has(c.id)) continue;
    out.push({
      id: c.id,
      title: `Clash (${c.aDiscipline} vs ${c.bDiscipline}): ${c.aName} × ${c.bName}`,
      notes: `Intersection volume: ${c.overlapVolume.toFixed(4)} m³`,
      status: "open",
      pos: c.point,
      elementId: c.aNodeId,
      elementName: `${c.aName} / ${c.bName}`,
      createdAt: now,
      author,
    });
  }
  return out;
}

/** Group clashes by sorted discipline pair with live Open / Approved / Resolved counts. */
export function groupBimClashes(
  clashes: readonly BimClash[],
  statuses?: Readonly<Record<string, ClashStatus>>,
): ClashGroup[] {
  const map = new Map<string, ClashGroup>();
  for (const c of clashes) {
    const [d1, d2] = [c.aDiscipline, c.bDiscipline].sort();
    const pair = `${d1} vs ${d2}`;
    let g = map.get(pair);
    if (!g) {
      g = { key: pair, label: pair, pair, items: [], openCount: 0, approvedCount: 0, resolvedCount: 0 };
      map.set(pair, g);
    }
    g.items.push(c);
    const st = statuses?.[c.id] ?? "open";
    if (st === "resolved") g.resolvedCount++;
    else if (st === "approved") g.approvedCount++;
    else g.openCount++;
  }
  return [...map.values()].sort((a, b) => b.openCount - a.openCount || a.pair.localeCompare(b.pair));
}

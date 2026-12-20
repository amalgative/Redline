import type { IfcMeshPart, IfcStoreyInfo } from "./ifcGeometry";
import { flattenNodes, type BimNode } from "./tree";
import type { Point3 } from "./section";

export interface BimRoomInfo {
  nodeId: string;
  name: string;
  storey?: string;
  center: Point3;
  size: Point3;
  areaSqM: number;
  volumeCuM: number;
  heightM: number;
}

function numericProp(node: BimNode | undefined, keys: readonly string[]): number | undefined {
  if (!node) return undefined;
  for (const k of keys) {
    const v = node.properties[k];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
    if (typeof v === "string") {
      const m = v.match(/(\d+(?:\.\d+)?)/);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > 0) return n;
      }
    }
  }
  return undefined;
}

function partBounds(positions: Float32Array): { min: Point3; max: Point3 } | null {
  if (positions.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) return null;
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

/**
 * Extract 3D BIM rooms (`IfcSpace` / `.ambd` rooms, falling back to `IfcBuildingStorey`
 * entries when a model has no explicit room meshes) with computed area, height, and volume.
 */
export function extractBimRooms(
  parts: readonly IfcMeshPart[],
  roots: readonly BimNode[],
  storeys: readonly IfcStoreyInfo[],
): BimRoomInfo[] {
  const byNode = new Map<string, BimNode>();
  for (const { node } of flattenNodes(roots)) byNode.set(node.id, node);

  const spaceParts = parts.filter((p) => p.ifcType === "IfcSpace" || p.ifcType === "IfcZone");
  const out: BimRoomInfo[] = [];

  for (const p of spaceParts) {
    const b = partBounds(p.positions);
    if (!b) continue;
    const node = byNode.get(p.nodeId);
    const sx = Math.max(0.01, b.max[0] - b.min[0]);
    const sy = Math.max(0.01, b.max[1] - b.min[1]);
    const sz = Math.max(0.01, b.max[2] - b.min[2]);
    // Standard Y-up viewer geometry: X × Z is plan area, Y is height.
    const propArea = numericProp(node, ["Area", "NetFloorArea", "GrossFloorArea"]);
    const propHeight = numericProp(node, ["Height", "UnboundedHeight", "ClearHeight"]);
    const areaSqM = Math.round((propArea ?? sx * sz) * 100) / 100;
    const heightM = Math.round((propHeight ?? sy) * 100) / 100;
    const volumeCuM = Math.round(areaSqM * heightM * 100) / 100;
    const storey = typeof node?.properties.Level === "string" ? node.properties.Level : undefined;
    out.push({
      nodeId: p.nodeId,
      name: p.name || node?.label || p.nodeId,
      ...(storey ? { storey } : {}),
      center: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2],
      size: [sx, sy, sz],
      areaSqM,
      heightM,
      volumeCuM,
    });
  }

  if (out.length === 0 && storeys.length > 0) {
    for (const st of storeys) {
      out.push({
        nodeId: st.nodeId,
        name: st.label,
        storey: st.label,
        center: [0, st.elevation, 0],
        size: [0, 3, 0],
        areaSqM: 0,
        heightM: 3,
        volumeCuM: 0,
      });
    }
  }

  return out;
}

/** Case-insensitive exact or substring match between a 2D Space name and a 3D BIM room. */
export function matchSpaceToBimRoom(spaceName: string, rooms: readonly BimRoomInfo[]): BimRoomInfo | null {
  const q = spaceName.trim().toLowerCase();
  if (!q || rooms.length === 0) return null;
  const exact = rooms.find((r) => r.name.trim().toLowerCase() === q);
  if (exact) return exact;
  return (
    rooms.find((r) => {
      const rn = r.name.trim().toLowerCase();
      return rn.includes(q) || q.includes(rn);
    }) ?? null
  );
}

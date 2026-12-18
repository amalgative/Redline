import { newId, type CountMarkup } from "../scene/markup";
import { flattenNodes, type BimNode } from "./tree";

export interface BimTakeoffGroup {
  key: string;
  ifcType: string;
  name: string;
  material: string;
  count: number;
  totalLength: number;
  totalArea: number;
  totalVolume: number;
  unitLength: string;
  nodeIds: string[];
}

const SPATIAL_OR_VOID_TYPES = new Set([
  "IFCPROJECT",
  "IFCSITE",
  "IFCBUILDING",
  "IFCBUILDINGSTOREY",
  "IFCSPACE",
  "IFCOPENINGELEMENT",
]);

function readPropNumber(props: Record<string, string | number | boolean>, keys: readonly string[]): number {
  for (const key of keys) {
    for (const [k, v] of Object.entries(props)) {
      if (k.toLowerCase().endsWith(key.toLowerCase()) || k.toLowerCase() === key.toLowerCase()) {
        const n = typeof v === "number" ? v : Number(String(v).trim());
        if (Number.isFinite(n) && n > 0) return n;
      }
    }
  }
  return 0;
}

function readPropString(props: Record<string, string | number | boolean>, keys: readonly string[]): string {
  for (const key of keys) {
    for (const [k, v] of Object.entries(props)) {
      if (k.toLowerCase() === key.toLowerCase() || k.toLowerCase().endsWith(`.${key.toLowerCase()}`)) {
        const s = String(v).trim();
        if (s) return s;
      }
    }
  }
  return "";
}

function normalizeElementName(label: string, props: Record<string, string | number | boolean>, ifcType: string): string {
  const objType = readPropString(props, ["ObjectType", "Type", "Family and Type", "Reference"]);
  if (objType) return objType;
  const cleaned = label.replace(/:?\s*#\d+$/, "").replace(/\s*\[\d+\]$/, "").trim();
  return cleaned || ifcType || "BIM Element";
}

function collectSubtreeIds(roots: readonly BimNode[], seedIds: readonly string[]): Set<string> {
  const seed = new Set(seedIds);
  const out = new Set<string>();
  const walk = (node: BimNode, ancestorMatched: boolean) => {
    const hit = ancestorMatched || seed.has(node.id);
    if (hit) out.add(node.id);
    for (const ch of node.children) walk(ch, hit);
  };
  for (const r of roots) walk(r, false);
  return out;
}

/**
 * Aggregate BIM tree nodes by `(ifcType, name, material)` into takeoff quantity groups.
 */
export function extractBimTakeoffItems(
  roots: readonly BimNode[],
  opts?: { selectedIds?: readonly string[]; unitLabel?: string },
): BimTakeoffGroup[] {
  const filterSet = opts?.selectedIds && opts.selectedIds.length > 0 ? collectSubtreeIds(roots, opts.selectedIds) : null;
  const unitLength = opts?.unitLabel?.trim() || "m";
  const flat = flattenNodes(roots);
  const groups = new Map<string, BimTakeoffGroup>();

  for (const { node } of flat) {
    if (filterSet && !filterSet.has(node.id)) continue;
    const typeUpper = (node.ifcType ?? "").toUpperCase();
    if (typeUpper && SPATIAL_OR_VOID_TYPES.has(typeUpper)) continue;
    // Skip container nodes that only wrap child spatial items unless explicitly selected.
    if (!typeUpper && node.children.length > 0 && !filterSet?.has(node.id)) continue;
    if (typeUpper === "" && Object.keys(node.properties).length === 0 && node.children.length > 0) continue;

    const ifcType = node.ifcType || readPropString(node.properties, ["IfcType", "Category"]) || "BIMElement";
    const material = readPropString(node.properties, ["Material", "Materials", "Structural Material"]);
    const name = normalizeElementName(node.label, node.properties, ifcType);
    const length = readPropNumber(node.properties, ["NetLength", "GrossLength", "Length", "NominalLength"]);
    const area = readPropNumber(node.properties, ["NetSideArea", "GrossSideArea", "NetArea", "GrossArea", "OuterSurfaceArea", "Area"]);
    const volume = readPropNumber(node.properties, ["NetVolume", "GrossVolume", "Volume"]);

    const key = `${ifcType}::${name}::${material}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
      existing.totalLength += length;
      existing.totalArea += area;
      existing.totalVolume += volume;
      existing.nodeIds.push(node.id);
    } else {
      groups.set(key, {
        key,
        ifcType,
        name,
        material,
        count: 1,
        totalLength: length,
        totalArea: area,
        totalVolume: volume,
        unitLength,
        nodeIds: [node.id],
      });
    }
  }

  return [...groups.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/**
 * Convert aggregated BIM takeoff groups into `CountMarkup` items ready for the Markups List.
 */
export function buildTakeoffMarkupsFromBim(
  items: readonly BimTakeoffGroup[],
  opts: { page: number; layerId: string | null; author: string; baseX?: number; baseY?: number },
): CountMarkup[] {
  const baseX = opts.baseX ?? 48;
  const baseY = opts.baseY ?? 680;
  const created = Date.now();
  return items.map((item, idx) => {
    const parts: string[] = [`BIM Type: ${item.ifcType}`, `Qty: ${item.count}`];
    if (item.material) parts.push(`Material: ${item.material}`);
    if (item.totalLength > 0) parts.push(`Length: ${item.totalLength.toFixed(2)} ${item.unitLength}`);
    if (item.totalArea > 0) parts.push(`Area: ${item.totalArea.toFixed(2)} ${item.unitLength}²`);
    if (item.totalVolume > 0) parts.push(`Volume: ${item.totalVolume.toFixed(3)} ${item.unitLength}³`);
    return {
      id: newId(),
      type: "count",
      page: opts.page,
      layerId: opts.layerId,
      author: opts.author,
      createdAt: created,
      subject: `BIM: ${item.name}`,
      label: `${item.name} (${item.count})`,
      comments: parts.join(" · "),
      strokeColor: "#0f766e",
      fillColor: "#0f766e",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 1,
      lineStyle: "solid",
      countStyle: "square",
      ...(item.nodeIds[0] ? { bimElementId: item.nodeIds[0] } : {}),
      x: baseX + (idx % 6) * 28,
      y: Math.max(48, baseY - Math.floor(idx / 6) * 28),
    };
  });
}

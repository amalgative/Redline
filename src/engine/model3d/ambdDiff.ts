import { newId, type Markup, type NoteMarkup } from "../scene/markup";
import type { AmbdElement, AmbdRawDocument } from "./ambd";
import type { IfcMeshPart } from "./ifcGeometry";

export type AmbdDiffFilter = "all" | "added" | "modified" | "removed";

export interface AmbdDiffItem {
  kind: "added" | "removed" | "modified";
  id: string;
  label: string;
  category: string;
  detail: string;
  pos2d?: { x: number; y: number };
}

export interface AmbdDiffResult {
  baseName: string;
  compareName: string;
  added: AmbdDiffItem[];
  removed: AmbdDiffItem[];
  modified: AmbdDiffItem[];
  unchangedCount: number;
  summaryLine: string;
}

const utf8 = new TextDecoder("utf-8", { fatal: false });

function parseAmbdJson(bytes: Uint8Array): AmbdRawDocument | null {
  try {
    const parsed = JSON.parse(utf8.decode(bytes)) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    const raw = parsed as AmbdRawDocument;
    if (!Array.isArray(raw.elements)) return null;
    return raw;
  } catch {
    return null;
  }
}

function elementPos2d(el: AmbdElement): { x: number; y: number } | undefined {
  const loc = el.location;
  if (!loc) return undefined;
  if (loc.position && typeof loc.position.x === "number" && typeof loc.position.y === "number") {
    return { x: loc.position.x, y: loc.position.y };
  }
  if (loc.start && typeof loc.start.x === "number" && typeof loc.start.y === "number") {
    return { x: loc.start.x, y: loc.start.y };
  }
  if (typeof loc.x === "number" && typeof loc.y === "number") {
    return { x: loc.x, y: loc.y };
  }
  if (Array.isArray(loc.points) && loc.points.length > 0) {
    const p = loc.points[0]!;
    if (typeof p.x === "number" && typeof p.y === "number") return { x: p.x, y: p.y };
  }
  return undefined;
}

function levelNameMap(doc: AmbdRawDocument): Map<string, string> {
  const map = new Map<string, string>();
  for (const lvl of doc.levels ?? []) {
    map.set(lvl.id, lvl.name || lvl.id);
  }
  return map;
}

function changedFields(a: AmbdElement, b: AmbdElement): string[] {
  const diffs: string[] = [];
  if ((a.name ?? "") !== (b.name ?? "")) diffs.push("name");
  if ((a.category ?? "") !== (b.category ?? "")) diffs.push("category");
  if ((a.level ?? "") !== (b.level ?? "")) diffs.push("level");
  if ((a.typeId ?? "") !== (b.typeId ?? "")) diffs.push("type");
  if (JSON.stringify(a.location ?? null) !== JSON.stringify(b.location ?? null)) diffs.push("geometry");
  if (JSON.stringify(a.parameters ?? null) !== JSON.stringify(b.parameters ?? null)) diffs.push("parameters");
  return diffs;
}

/**
 * Diff two Draft BIM `.ambd` revisions by element ID, reporting added, removed,
 * and modified elements along with geometry/property delta descriptions.
 */
export function diffAmbdModels(
  baseBytes: Uint8Array,
  compareBytes: Uint8Array,
  baseLabel = "Current BIM",
  compareLabel = "Revised BIM",
): AmbdDiffResult | null {
  const baseDoc = parseAmbdJson(baseBytes);
  const compDoc = parseAmbdJson(compareBytes);
  if (!baseDoc || !compDoc) return null;

  const baseLevels = levelNameMap(baseDoc);
  const compLevels = levelNameMap(compDoc);
  const baseMap = new Map((baseDoc.elements ?? []).map((e) => [e.id, e]));
  const compMap = new Map((compDoc.elements ?? []).map((e) => [e.id, e]));

  const added: AmbdDiffItem[] = [];
  const removed: AmbdDiffItem[] = [];
  const modified: AmbdDiffItem[] = [];
  let unchangedCount = 0;

  for (const [id, compEl] of compMap) {
    const label = compEl.name || `${compEl.category || "Element"} (${id})`;
    const baseEl = baseMap.get(id);
    if (!baseEl) {
      const lvl = compEl.level ? compLevels.get(compEl.level) ?? compEl.level : "";
      added.push({
        kind: "added",
        id,
        label,
        category: compEl.category || "Element",
        detail: lvl ? `Added ${compEl.category || "Element"} on ${lvl}` : `Added ${compEl.category || "Element"}`,
        pos2d: elementPos2d(compEl),
      });
      continue;
    }
    const fields = changedFields(baseEl, compEl);
    if (fields.length === 0) {
      unchangedCount += 1;
    } else {
      modified.push({
        kind: "modified",
        id,
        label,
        category: compEl.category || baseEl.category || "Element",
        detail: `Modified (${fields.join(", ")})`,
        pos2d: elementPos2d(compEl) ?? elementPos2d(baseEl),
      });
    }
  }

  for (const [id, baseEl] of baseMap) {
    if (compMap.has(id)) continue;
    const label = baseEl.name || `${baseEl.category || "Element"} (${id})`;
    const lvl = baseEl.level ? baseLevels.get(baseEl.level) ?? baseEl.level : "";
    removed.push({
      kind: "removed",
      id,
      label,
      category: baseEl.category || "Element",
      detail: lvl ? `Removed ${baseEl.category || "Element"} from ${lvl}` : `Removed ${baseEl.category || "Element"}`,
      pos2d: elementPos2d(baseEl),
    });
  }

  const baseTitle = baseDoc.name ?? baseDoc.project?.name ?? baseLabel;
  const compTitle = compDoc.name ?? compDoc.project?.name ?? compareLabel;
  const summaryLine =
    `BIM Diff (${baseTitle} → ${compTitle}): ` +
    `${added.length} added · ${modified.length} modified · ${removed.length} removed · ${unchangedCount} unchanged`;

  return {
    baseName: baseTitle,
    compareName: compTitle,
    added,
    removed,
    modified,
    unchangedCount,
    summaryLine,
  };
}

const DIFF_COLOR: Record<AmbdDiffItem["kind"], string> = {
  added: "#16a34a",
  modified: "#f59e0b",
  removed: "#dc2626",
};

const DIFF_RGB: Record<AmbdDiffItem["kind"], [number, number, number]> = {
  added: [0.09, 0.64, 0.29],
  modified: [0.96, 0.62, 0.04],
  removed: [0.86, 0.15, 0.15],
};

/**
 * Build a Three.js node color override map for `.ambd` revision diffs,
 * optionally isolating `added`, `modified`, or `removed` elements.
 */
export function buildAmbdDiffColorMap(
  diff: AmbdDiffResult,
  filter: AmbdDiffFilter = "all",
): Map<string, [number, number, number]> {
  const map = new Map<string, [number, number, number]>();
  if (filter === "all" || filter === "added") {
    for (const item of diff.added) map.set(item.id, DIFF_RGB.added);
  }
  if (filter === "all" || filter === "modified") {
    for (const item of diff.modified) map.set(item.id, DIFF_RGB.modified);
  }
  if (filter === "all" || filter === "removed") {
    for (const item of diff.removed) map.set(item.id, DIFF_RGB.removed);
  }
  return map;
}

/**
 * Merge revised `.ambd` meshes with any elements removed from the baseline so
 * Added, Modified, and Removed geometry render simultaneously in 3D.
 */
export function mergeAmbdDiffMeshes(
  baseParts: readonly IfcMeshPart[],
  compareParts: readonly IfcMeshPart[],
  diff: AmbdDiffResult,
): IfcMeshPart[] {
  const removedIds = new Set(diff.removed.map((r) => r.id));
  const out: IfcMeshPart[] = [...compareParts];
  const seen = new Set(compareParts.map((p) => p.nodeId));
  for (const part of baseParts) {
    if (removedIds.has(part.nodeId) && !seen.has(part.nodeId)) {
      out.push(part);
      seen.add(part.nodeId);
    }
  }
  return out;
}

/**
 * Convert `.ambd` revision diff items into color-coded 2D Note pins fitted
 * onto the target PDF sheet for review coordination.
 */
export function buildPinsFromAmbdDiff(
  diff: AmbdDiffResult,
  opts: {
    page: number;
    pageSize: { width: number; height: number };
    layerId: string | null;
    author: string;
  },
): Markup[] {
  const all = [...diff.added, ...diff.modified, ...diff.removed];
  if (all.length === 0) return [];

  const withPos = all.filter((item) => item.pos2d !== undefined);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const item of withPos) {
    minX = Math.min(minX, item.pos2d!.x);
    maxX = Math.max(maxX, item.pos2d!.x);
    minY = Math.min(minY, item.pos2d!.y);
    maxY = Math.max(maxY, item.pos2d!.y);
  }
  const hasSpatial = withPos.length > 0 && Number.isFinite(minX);
  const spanX = hasSpatial ? Math.max(1, maxX - minX) : 1;
  const spanY = hasSpatial ? Math.max(1, maxY - minY) : 1;

  const margin = 56;
  const usableW = Math.max(60, opts.pageSize.width - margin * 2);
  const usableH = Math.max(60, opts.pageSize.height - margin * 2);
  const now = Date.now();

  return all.map((item, idx): NoteMarkup => {
    const x = item.pos2d && hasSpatial
      ? margin + ((item.pos2d.x - minX) / spanX) * usableW
      : margin + ((idx % 6) * 28);
    const y = item.pos2d && hasSpatial
      ? margin + ((item.pos2d.y - minY) / spanY) * usableH
      : opts.pageSize.height - margin - (Math.floor(idx / 6) * 28);

    return {
      id: newId(),
      type: "note",
      page: opts.page,
      layerId: opts.layerId,
      author: opts.author,
      createdAt: now,
      subject: `BIM ${item.kind.toUpperCase()} — ${item.label}`,
      strokeColor: DIFF_COLOR[item.kind],
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillColor: DIFF_COLOR[item.kind],
      fillOpacity: 1,
      lineStyle: "solid",
      x: Math.max(24, Math.min(opts.pageSize.width - 24, x)),
      y: Math.max(24, Math.min(opts.pageSize.height - 24, y)),
      width: 18,
      height: 18,
      content: `${item.label}: ${item.detail}`,
    };
  });
}

/**
 * Persistent Saved OCG & Markup Layer Presets (`localStorage` + `.amlayers.json`).
 * Matches PDF Optional Content Groups by name (case-insensitive) and discipline prefix
 * rules so a preset works reliably across drawings with different internal OCG IDs.
 */

import { create } from "zustand";
import { newId } from "../engine/scene/markup";
import type { OptionalContentGroup } from "../engine/render/PdfRenderer";

const STORAGE_KEY = "amed.layerPresets.v1";

export interface LayerPreset {
  id: string;
  name: string;
  updatedAt: number;
  builtIn?: boolean;
  /** Exact/case-insensitive OCG layer name -> visibility. */
  ocgVisibility: Record<string, boolean>;
  /** Optional prefix allow-list (built-in discipline presets). */
  includePrefixes?: string[];
  /** Optional substring/prefix hide-list (e.g. Clean Background). */
  excludePrefixes?: string[];
  /** Optional markup layer name -> visibility. */
  markupLayerVisibility?: Record<string, boolean>;
}

export interface LayerPresetPack {
  format: "amalgative-layer-presets";
  version: 1;
  presets: LayerPreset[];
}

export const BUILTIN_LAYER_PRESETS: readonly LayerPreset[] = [
  {
    id: "builtin-all-on",
    name: "All Layers On",
    updatedAt: 0,
    builtIn: true,
    ocgVisibility: {},
  },
  {
    id: "builtin-arch-base",
    name: "Architectural Base",
    updatedAt: 0,
    builtIn: true,
    ocgVisibility: {},
    includePrefixes: ["A-", "G-", "ARCH"],
  },
  {
    id: "builtin-mep-coord",
    name: "MEP Coordination",
    updatedAt: 0,
    builtIn: true,
    ocgVisibility: {},
    includePrefixes: ["M-", "E-", "P-", "FP-", "MECH", "ELEC", "PLUMB"],
  },
  {
    id: "builtin-clean-bg",
    name: "Clean Background",
    updatedAt: 0,
    builtIn: true,
    ocgVisibility: {},
    excludePrefixes: ["ANNO", "DIM", "TEXT", "NOTE", "TAG", "REV"],
  },
];

/** Resolve target visibility for each OCG in a document under `preset`. */
export function resolvePresetOcgVisibility(
  preset: LayerPreset,
  ocgs: readonly OptionalContentGroup[],
): Array<{ id: string; visible: boolean }> {
  if (preset.id === "builtin-all-on") {
    return ocgs.map((g) => ({ id: g.id, visible: true }));
  }
  const exactMap = new Map<string, boolean>();
  for (const [k, v] of Object.entries(preset.ocgVisibility)) {
    exactMap.set(k.trim().toLowerCase(), v);
  }
  const inc = (preset.includePrefixes ?? []).map((p) => p.toUpperCase());
  const exc = (preset.excludePrefixes ?? []).map((p) => p.toUpperCase());

  const out: Array<{ id: string; visible: boolean }> = [];
  for (const g of ocgs) {
    const low = g.name.trim().toLowerCase();
    const up = g.name.trim().toUpperCase();
    if (exactMap.has(low)) {
      out.push({ id: g.id, visible: exactMap.get(low)! });
    } else if (inc.length > 0) {
      out.push({ id: g.id, visible: inc.some((p) => up.startsWith(p) || up.includes(p)) });
    } else if (exc.length > 0) {
      out.push({ id: g.id, visible: !exc.some((p) => up.includes(p)) });
    }
  }
  return out;
}

export function serializeLayerPresetsJson(presets: readonly LayerPreset[]): string {
  const pack: LayerPresetPack = {
    format: "amalgative-layer-presets",
    version: 1,
    presets: presets.filter((p) => !p.builtIn).map((p) => ({ ...p })),
  };
  return JSON.stringify(pack, null, 2);
}

export function parseLayerPresetsJson(raw: string): LayerPreset[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          (parsed as { format?: string }).format === "amalgative-layer-presets" &&
          Array.isArray((parsed as { presets?: unknown }).presets)
        ? (parsed as { presets: unknown[] }).presets
        : null;
    if (!list) return null;
    const out: LayerPreset[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const p = item as Partial<LayerPreset>;
      if (typeof p.name !== "string" || !p.name.trim()) continue;
      const ocgVisibility: Record<string, boolean> = {};
      if (p.ocgVisibility && typeof p.ocgVisibility === "object") {
        for (const [k, v] of Object.entries(p.ocgVisibility)) {
          if (typeof v === "boolean") ocgVisibility[k] = v;
        }
      }
      const markupLayerVisibility: Record<string, boolean> = {};
      if (p.markupLayerVisibility && typeof p.markupLayerVisibility === "object") {
        for (const [k, v] of Object.entries(p.markupLayerVisibility)) {
          if (typeof v === "boolean") markupLayerVisibility[k] = v;
        }
      }
      out.push({
        id: typeof p.id === "string" && p.id ? p.id : newId(),
        name: p.name.trim(),
        updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : Date.now(),
        ocgVisibility,
        ...(Array.isArray(p.includePrefixes) ? { includePrefixes: p.includePrefixes.filter((s): s is string => typeof s === "string") } : {}),
        ...(Array.isArray(p.excludePrefixes) ? { excludePrefixes: p.excludePrefixes.filter((s): s is string => typeof s === "string") } : {}),
        ...(Object.keys(markupLayerVisibility).length > 0 ? { markupLayerVisibility } : {}),
      });
    }
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

function readStored(): LayerPreset[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (parseLayerPresetsJson(raw) ?? []) : [];
  } catch {
    return [];
  }
}

function writeStored(presets: LayerPreset[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, serializeLayerPresetsJson(presets));
  } catch {
    /* ignore storage errors */
  }
}

export interface LayerPresetStoreState {
  presets: LayerPreset[];
  savePreset: (preset: Omit<LayerPreset, "id" | "updatedAt"> & { id?: string }) => LayerPreset;
  deletePreset: (id: string) => void;
  importPresetsJson: (raw: string) => LayerPreset[] | null;
}

export const useLayerPresetStore = create<LayerPresetStoreState>((set, get) => ({
  presets: readStored(),
  savePreset: (input) => {
    const next: LayerPreset = {
      ...input,
      id: input.id ?? `lp-${Date.now().toString(36)}`,
      name: input.name.trim() || "Layer Preset",
      updatedAt: Date.now(),
      builtIn: false,
    };
    const existing = get().presets;
    const idx = existing.findIndex((p) => p.id === next.id || p.name.toLowerCase() === next.name.toLowerCase());
    const merged =
      idx >= 0 ? existing.map((p, i) => (i === idx ? { ...next, id: p.id } : p)) : [next, ...existing];
    writeStored(merged);
    set({ presets: merged });
    return next;
  },
  deletePreset: (id) => {
    const next = get().presets.filter((p) => p.id !== id);
    writeStored(next);
    set({ presets: next });
  },
  importPresetsJson: (raw) => {
    const parsed = parseLayerPresetsJson(raw);
    if (!parsed) return null;
    const merged = [...get().presets];
    for (const p of parsed) {
      const idx = merged.findIndex((x) => x.id === p.id || x.name.toLowerCase() === p.name.toLowerCase());
      if (idx >= 0) merged[idx] = { ...p, id: merged[idx]!.id, builtIn: false };
      else merged.unshift({ ...p, builtIn: false });
    }
    writeStored(merged);
    set({ presets: merged });
    return parsed;
  },
}));

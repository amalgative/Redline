/**
 * Persistent Visual Search Multi-Symbol Count Templates (`localStorage`).
 * Holds portable grayscale symbol patches and per-symbol Auto-Count styling so a saved
 * template works across sheets and sessions without writing binary blobs into `settings`.
 */

import { create } from "zustand";
import { newId, type CountStyle } from "../engine/scene/markup";
import type { Gray } from "../engine/search/visualMatch";

const STORAGE_KEY = "amed.visualTemplates.v1";
const MAX_TEMPLATES = 50;
const MAX_SYMBOLS_PER_TEMPLATE = 24;

export interface VisualTemplateSymbol {
  id: string;
  subject: string;
  label: string;
  color: string;
  countStyle: CountStyle;
  groupAsOne: boolean;
  previewDataUrl: string | null;
  patchWidth: number;
  patchHeight: number;
  patchGrayBase64: string;
  /** Optional Takeoff Assembly ID attached when Auto-Count commits this symbol. */
  assemblyId?: string;
}

export interface VisualCountTemplate {
  id: string;
  name: string;
  updatedAt: number;
  trade?: string;
  symbols: VisualTemplateSymbol[];
}

export interface VisualTemplatePack {
  format: "amalgative-visual-templates";
  version: 1;
  templates: VisualCountTemplate[];
}

function makeSyntheticIconPatch(draw: (x: number, y: number, w: number, h: number) => number): {
  width: number;
  height: number;
  base64: string;
} {
  const size = 24;
  const data = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      data[y * size + x] = Math.max(0, Math.min(255, draw(x, y, size, size)));
    }
  }
  return encodeGrayPatch({ width: size, height: size, data });
}

const CIRCLE_PATCH = makeSyntheticIconPatch((x, y, w) => {
  const d = Math.hypot(x - (w - 1) / 2, y - (w - 1) / 2);
  return Math.abs(d - 8) <= 1.5 ? 20 : 255;
});
const SQUARE_PATCH = makeSyntheticIconPatch((x, y, w) => {
  const onEdge = x >= 4 && x <= w - 5 && y >= 4 && y <= w - 5 && (x <= 5 || x >= w - 6 || y <= 5 || y >= w - 6);
  return onEdge ? 20 : 255;
});
const TRIANGLE_PATCH = makeSyntheticIconPatch((x, y, w) => {
  const cx = (w - 1) / 2;
  const base = y >= 18 && y <= 19 && x >= 4 && x <= 19;
  const left = Math.abs((x - cx) + (y - 4) * 0.54) < 1.2 && y >= 4 && y <= 19;
  const right = Math.abs((x - cx) - (y - 4) * 0.54) < 1.2 && y >= 4 && y <= 19;
  return base || left || right ? 20 : 255;
});
const CROSS_PATCH = makeSyntheticIconPatch((x, y, w) => {
  const d = Math.hypot(x - (w - 1) / 2, y - (w - 1) / 2);
  const ring = Math.abs(d - 8) <= 1.3;
  const cross = (Math.abs(x - 11.5) <= 0.9 || Math.abs(y - 11.5) <= 0.9) && d <= 8.5;
  return ring || cross ? 20 : 255;
});

/** Built-in trade-specific Visual Auto-Count starter packs (`.amvc.json` compatible). */
export const BUILTIN_TRADE_VISUAL_PACKS: readonly VisualCountTemplate[] = [
  {
    id: "trade-electrical",
    name: "Electrical Fixtures",
    trade: "Electrical",
    updatedAt: 0,
    symbols: [
      {
        id: "pack-elec-duplex",
        subject: "Duplex Receptacle",
        label: "E-DR",
        color: "#0ea5e9",
        countStyle: "dot",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: CIRCLE_PATCH.width,
        patchHeight: CIRCLE_PATCH.height,
        patchGrayBase64: CIRCLE_PATCH.base64,
        assemblyId: "wall-interior-metal",
      },
      {
        id: "pack-elec-troffer",
        subject: "2x4 LED Troffer",
        label: "E-LT",
        color: "#eab308",
        countStyle: "square",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: SQUARE_PATCH.width,
        patchHeight: SQUARE_PATCH.height,
        patchGrayBase64: SQUARE_PATCH.base64,
        assemblyId: "act-ceiling",
      },
    ],
  },
  {
    id: "trade-fire-alarm",
    name: "Fire Alarm & Life Safety",
    trade: "Fire Alarm",
    updatedAt: 0,
    symbols: [
      {
        id: "pack-fa-smoke",
        subject: "Smoke Detector",
        label: "FA-SD",
        color: "#ef4444",
        countStyle: "cross",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: CROSS_PATCH.width,
        patchHeight: CROSS_PATCH.height,
        patchGrayBase64: CROSS_PATCH.base64,
        assemblyId: "act-ceiling",
      },
      {
        id: "pack-fa-horn",
        subject: "Horn / Strobe",
        label: "FA-HS",
        color: "#f97316",
        countStyle: "triangle",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: TRIANGLE_PATCH.width,
        patchHeight: TRIANGLE_PATCH.height,
        patchGrayBase64: TRIANGLE_PATCH.base64,
        assemblyId: "wall-interior-metal",
      },
    ],
  },
  {
    id: "trade-plumbing",
    name: "Plumbing Fixtures",
    trade: "Plumbing",
    updatedAt: 0,
    symbols: [
      {
        id: "pack-pl-wc",
        subject: "Water Closet",
        label: "P-WC",
        color: "#14b8a6",
        countStyle: "dot",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: CIRCLE_PATCH.width,
        patchHeight: CIRCLE_PATCH.height,
        patchGrayBase64: CIRCLE_PATCH.base64,
        assemblyId: "concrete-slab",
      },
      {
        id: "pack-pl-drain",
        subject: "Floor Drain",
        label: "P-FD",
        color: "#06b6d4",
        countStyle: "cross",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: CROSS_PATCH.width,
        patchHeight: CROSS_PATCH.height,
        patchGrayBase64: CROSS_PATCH.base64,
        assemblyId: "concrete-slab",
      },
    ],
  },
  {
    id: "trade-doors",
    name: "Doors & Hardware",
    trade: "Doors",
    updatedAt: 0,
    symbols: [
      {
        id: "pack-dr-single",
        subject: "Single Door",
        label: "D-SGL",
        color: "#8b5cf6",
        countStyle: "square",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: SQUARE_PATCH.width,
        patchHeight: SQUARE_PATCH.height,
        patchGrayBase64: SQUARE_PATCH.base64,
        assemblyId: "wall-interior-metal",
      },
      {
        id: "pack-dr-exit",
        subject: "Exit Sign",
        label: "D-EX",
        color: "#10b981",
        countStyle: "triangle",
        groupAsOne: false,
        previewDataUrl: null,
        patchWidth: TRIANGLE_PATCH.width,
        patchHeight: TRIANGLE_PATCH.height,
        patchGrayBase64: TRIANGLE_PATCH.base64,
        assemblyId: "wall-interior-metal",
      },
    ],
  },
];

export function serializeVisualTemplatePack(templates: readonly VisualCountTemplate[]): string {
  const pack: VisualTemplatePack = {
    format: "amalgative-visual-templates",
    version: 1,
    templates: templates.map((t) => ({
      ...t,
      symbols: t.symbols.map((s) => ({ ...s })),
    })),
  };
  return JSON.stringify(pack, null, 2);
}

export function parseVisualTemplatePackJson(raw: string): VisualCountTemplate[] | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          (parsed as { format?: string }).format === "amalgative-visual-templates" &&
          Array.isArray((parsed as { templates?: unknown }).templates)
        ? (parsed as { templates: unknown[] }).templates
        : null;
    if (!list) return null;
    const valid: VisualCountTemplate[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const t = item as Partial<VisualCountTemplate>;
      if (typeof t.name !== "string" || !t.name.trim() || !Array.isArray(t.symbols)) continue;
      const symbols: VisualTemplateSymbol[] = [];
      for (const sym of t.symbols.slice(0, MAX_SYMBOLS_PER_TEMPLATE)) {
        if (!sym || typeof sym !== "object") continue;
        const s = sym as Partial<VisualTemplateSymbol>;
        if (
          typeof s.subject !== "string" ||
          typeof s.patchWidth !== "number" ||
          typeof s.patchHeight !== "number" ||
          typeof s.patchGrayBase64 !== "string"
        ) {
          continue;
        }
        symbols.push({
          id: typeof s.id === "string" && s.id ? s.id : newId(),
          subject: s.subject,
          label: typeof s.label === "string" ? s.label : "",
          color: typeof s.color === "string" ? s.color : "#e5484d",
          countStyle: (s.countStyle as CountStyle) || "dot",
          groupAsOne: Boolean(s.groupAsOne),
          previewDataUrl: typeof s.previewDataUrl === "string" ? s.previewDataUrl : null,
          patchWidth: s.patchWidth,
          patchHeight: s.patchHeight,
          patchGrayBase64: s.patchGrayBase64,
          ...(typeof s.assemblyId === "string" && s.assemblyId ? { assemblyId: s.assemblyId } : {}),
        });
      }
      if (symbols.length > 0) {
        valid.push({
          id: typeof t.id === "string" && t.id ? t.id : newId(),
          name: t.name.trim(),
          updatedAt: typeof t.updatedAt === "number" ? t.updatedAt : Date.now(),
          ...(typeof t.trade === "string" && t.trade ? { trade: t.trade } : {}),
          symbols,
        });
      }
    }
    return valid.length > 0 ? valid : null;
  } catch {
    return null;
  }
}

export interface VisualTemplateState {
  templates: VisualCountTemplate[];
  activeTemplateId: string;
}

export function encodeGrayPatch(gray: Gray): { width: number; height: number; base64: string } {
  const bytes = new Uint8Array(gray.data.length);
  for (let i = 0; i < gray.data.length; i++) {
    bytes[i] = Math.max(0, Math.min(255, Math.round(gray.data[i]!)));
  }
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  const base64 = typeof btoa === "function" ? btoa(bin) : Buffer.from(bytes).toString("base64");
  return { width: gray.width, height: gray.height, base64 };
}

export function decodeGrayPatch(sym: Pick<VisualTemplateSymbol, "patchWidth" | "patchHeight" | "patchGrayBase64">): Gray {
  let bytes: Uint8Array;
  if (typeof atob === "function") {
    const bin = atob(sym.patchGrayBase64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new Uint8Array(Buffer.from(sym.patchGrayBase64, "base64"));
  }
  const expected = Math.max(1, sym.patchWidth * sym.patchHeight);
  const data = new Float32Array(expected);
  const n = Math.min(bytes.length, expected);
  for (let i = 0; i < n; i++) data[i] = bytes[i]!;
  return { width: sym.patchWidth, height: sym.patchHeight, data };
}

function readStored(): VisualCountTemplate[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (t): t is VisualCountTemplate =>
        !!t &&
        typeof t === "object" &&
        typeof (t as VisualCountTemplate).id === "string" &&
        typeof (t as VisualCountTemplate).name === "string" &&
        Array.isArray((t as VisualCountTemplate).symbols),
    );
  } catch {
    return [];
  }
}

function writeStored(templates: VisualCountTemplate[]): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(templates.slice(0, MAX_TEMPLATES)));
  } catch {
    /* ignore storage quota errors */
  }
}

export const useVisualTemplateStore = create<VisualTemplateState>(() => {
  const templates = readStored();
  return {
    templates,
    activeTemplateId: templates[0]?.id ?? "",
  };
});

export function setActiveVisualTemplate(id: string): void {
  useVisualTemplateStore.setState({ activeTemplateId: id });
}

export function saveSymbolToVisualTemplate(
  templateName: string,
  symbol: Omit<VisualTemplateSymbol, "id"> & { id?: string },
  targetTemplateId?: string,
): VisualCountTemplate {
  const trimmedName = templateName.trim() || "Takeoff Symbols";
  const symId = symbol.id ?? newId();
  const nextSym: VisualTemplateSymbol = { ...symbol, id: symId };
  let saved!: VisualCountTemplate;
  useVisualTemplateStore.setState((st) => {
    const idx = targetTemplateId
      ? st.templates.findIndex((t) => t.id === targetTemplateId)
      : st.templates.findIndex((t) => t.name.toLowerCase() === trimmedName.toLowerCase());
    let nextTemplates: VisualCountTemplate[];
    if (idx >= 0) {
      const cur = st.templates[idx]!;
      const existingSymIdx = cur.symbols.findIndex((s) => s.subject.toLowerCase() === nextSym.subject.toLowerCase());
      const symbols =
        existingSymIdx >= 0
          ? cur.symbols.map((s, i) => (i === existingSymIdx ? { ...nextSym, id: s.id } : s))
          : [...cur.symbols, nextSym].slice(0, MAX_SYMBOLS_PER_TEMPLATE);
      saved = { ...cur, name: trimmedName, updatedAt: Date.now(), symbols };
      nextTemplates = st.templates.map((t, i) => (i === idx ? saved : t));
    } else {
      saved = {
        id: newId(),
        name: trimmedName,
        updatedAt: Date.now(),
        symbols: [nextSym],
      };
      nextTemplates = [saved, ...st.templates].slice(0, MAX_TEMPLATES);
    }
    writeStored(nextTemplates);
    return { templates: nextTemplates, activeTemplateId: saved.id };
  });
  return saved;
}

export function removeSymbolFromVisualTemplate(templateId: string, symbolId: string): void {
  useVisualTemplateStore.setState((st) => {
    const nextTemplates = st.templates
      .map((t) =>
        t.id === templateId
          ? { ...t, updatedAt: Date.now(), symbols: t.symbols.filter((s) => s.id !== symbolId) }
          : t,
      )
      .filter((t) => t.symbols.length > 0);
    writeStored(nextTemplates);
    const activeTemplateId = nextTemplates.some((t) => t.id === st.activeTemplateId)
      ? st.activeTemplateId
      : (nextTemplates[0]?.id ?? "");
    return { templates: nextTemplates, activeTemplateId };
  });
}

export function deleteVisualTemplate(templateId: string): void {
  useVisualTemplateStore.setState((st) => {
    const nextTemplates = st.templates.filter((t) => t.id !== templateId);
    writeStored(nextTemplates);
    const activeTemplateId = st.activeTemplateId === templateId ? (nextTemplates[0]?.id ?? "") : st.activeTemplateId;
    return { templates: nextTemplates, activeTemplateId };
  });
}

function mergeTemplates(
  existing: VisualCountTemplate[],
  incoming: readonly VisualCountTemplate[],
): { templates: VisualCountTemplate[]; activeId: string } {
  const next = [...existing];
  let activeId = existing[0]?.id ?? "";
  for (const tpl of incoming) {
    const clone: VisualCountTemplate = {
      ...tpl,
      updatedAt: Date.now(),
      symbols: tpl.symbols.map((s) => ({ ...s })),
    };
    const idx = next.findIndex((t) => t.id === clone.id || t.name.toLowerCase() === clone.name.toLowerCase());
    if (idx >= 0) next[idx] = { ...clone, id: next[idx]!.id };
    else next.unshift(clone);
    activeId = idx >= 0 ? next[idx]!.id : clone.id;
  }
  return { templates: next.slice(0, MAX_TEMPLATES), activeId };
}

export function importVisualTemplatePack(rawJson: string): VisualCountTemplate[] | null {
  const parsed = parseVisualTemplatePackJson(rawJson);
  if (!parsed) return null;
  useVisualTemplateStore.setState((st) => {
    const merged = mergeTemplates(st.templates, parsed);
    writeStored(merged.templates);
    return { templates: merged.templates, activeTemplateId: merged.activeId };
  });
  return parsed;
}

export function loadTradeVisualPack(packId: string): VisualCountTemplate | null {
  const pack = BUILTIN_TRADE_VISUAL_PACKS.find((p) => p.id === packId);
  if (!pack) return null;
  useVisualTemplateStore.setState((st) => {
    const merged = mergeTemplates(st.templates, [pack]);
    writeStored(merged.templates);
    return { templates: merged.templates, activeTemplateId: merged.activeId };
  });
  return pack;
}

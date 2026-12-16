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
}

export interface VisualCountTemplate {
  id: string;
  name: string;
  updatedAt: number;
  symbols: VisualTemplateSymbol[];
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

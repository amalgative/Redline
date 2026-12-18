import { create } from "zustand";
import { upsertRfiLogEntry, type RfiLogEntry, type RfiStatus } from "../engine/flags/rfiLog";

const LS_KEY = "amalgative-rfi-log-v1";

function loadInitial(): RfiLogEntry[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(LS_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is RfiLogEntry => Boolean(x && typeof x === "object" && typeof x.id === "string"))
      : [];
  } catch {
    return [];
  }
}

function persist(entries: readonly RfiLogEntry[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LS_KEY, JSON.stringify(entries.slice(0, 200)));
    }
  } catch {
    /* ignore storage quota failures */
  }
}

interface RfiLogStore {
  entries: RfiLogEntry[];
  upsert: (entry: Omit<RfiLogEntry, "createdAt" | "updatedAt">) => void;
  setStatus: (id: string, status: RfiStatus) => void;
  remove: (id: string) => void;
}

export const useRfiLogStore = create<RfiLogStore>((set) => ({
  entries: loadInitial(),
  upsert: (entry) =>
    set((s) => {
      const entries = upsertRfiLogEntry(s.entries, entry);
      persist(entries);
      return { entries };
    }),
  setStatus: (id, status) =>
    set((s) => {
      const now = Date.now();
      const entries = s.entries.map((e) => (e.id === id ? { ...e, status, updatedAt: now } : e));
      persist(entries);
      return { entries };
    }),
  remove: (id) =>
    set((s) => {
      const entries = s.entries.filter((e) => e.id !== id);
      persist(entries);
      return { entries };
    }),
}));

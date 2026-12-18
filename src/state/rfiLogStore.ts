import { create } from "zustand";
import { upsertRfiLogEntry, type RfiAttachmentInput, type RfiLogEntry, type RfiStatus } from "../engine/flags/rfiLog";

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
  /** In-memory attachment binaries keyed by RFI id (kept outside localStorage quota). */
  attachmentsById: Record<string, RfiAttachmentInput[]>;
  upsert: (entry: Omit<RfiLogEntry, "createdAt" | "updatedAt">) => void;
  setStatus: (id: string, status: RfiStatus) => void;
  setResponseNotes: (id: string, responseNotes: string, respondedBy?: string) => void;
  addAttachments: (id: string, files: readonly RfiAttachmentInput[]) => void;
  removeAttachment: (id: string, fileName: string) => void;
  remove: (id: string) => void;
}

export const useRfiLogStore = create<RfiLogStore>((set) => ({
  entries: loadInitial(),
  attachmentsById: {},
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
  setResponseNotes: (id, responseNotes, respondedBy) =>
    set((s) => {
      const now = Date.now();
      const entries = s.entries.map((e) =>
        e.id === id
          ? { ...e, responseNotes, ...(respondedBy ? { respondedBy } : {}), respondedAt: now, updatedAt: now }
          : e,
      );
      persist(entries);
      return { entries };
    }),
  addAttachments: (id, files) =>
    set((s) => {
      if (!files.length) return s;
      const cur = s.attachmentsById[id] ?? [];
      const merged = [...cur.filter((c) => !files.some((f) => f.name === c.name)), ...files];
      const names = merged.map((f) => f.name);
      const now = Date.now();
      const entries = s.entries.map((e) => (e.id === id ? { ...e, attachmentNames: names, updatedAt: now } : e));
      persist(entries);
      return {
        entries,
        attachmentsById: { ...s.attachmentsById, [id]: merged },
      };
    }),
  removeAttachment: (id, fileName) =>
    set((s) => {
      const cur = s.attachmentsById[id] ?? [];
      const nextFiles = cur.filter((f) => f.name !== fileName);
      const nextMap = { ...s.attachmentsById };
      if (nextFiles.length > 0) nextMap[id] = nextFiles;
      else delete nextMap[id];
      const now = Date.now();
      const entries = s.entries.map((e) =>
        e.id === id ? { ...e, attachmentNames: nextFiles.map((f) => f.name), updatedAt: now } : e,
      );
      persist(entries);
      return { entries, attachmentsById: nextMap };
    }),
  remove: (id) =>
    set((s) => {
      const entries = s.entries.filter((e) => e.id !== id);
      const nextMap = { ...s.attachmentsById };
      delete nextMap[id];
      persist(entries);
      return { entries, attachmentsById: nextMap };
    }),
}));

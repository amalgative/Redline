import { create } from "zustand";

export const DOCUSIGN_HISTORY_KEY = "amalgative-docusign-envelopes";
export const MAX_DOCUSIGN_HISTORY = 50;

export interface DocusignRecipientSummary {
  name: string;
  email: string;
  signInApp?: boolean;
}

export interface DocusignCaptiveSigner {
  index: number;
  email: string;
  name: string;
}

export interface DocusignEnvelopeRecord {
  envelopeId: string;
  fileName: string;
  subject: string;
  environment: "demo" | "production";
  sentAt: number;
  recipients: DocusignRecipientSummary[];
  captives: DocusignCaptiveSigner[];
  lastStatus?: string;
  lastCheckedAt?: number;
}

function getStorage(): Storage | null {
  try {
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function readEnvelopes(): DocusignEnvelopeRecord[] {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(DOCUSIGN_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is DocusignEnvelopeRecord =>
        !!item &&
        typeof item === "object" &&
        typeof item.envelopeId === "string" &&
        typeof item.fileName === "string" &&
        typeof item.subject === "string" &&
        (item.environment === "demo" || item.environment === "production") &&
        typeof item.sentAt === "number" &&
        Array.isArray(item.recipients) &&
        Array.isArray(item.captives),
    );
  } catch {
    return [];
  }
}

function writeEnvelopes(envelopes: DocusignEnvelopeRecord[]): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(DOCUSIGN_HISTORY_KEY, JSON.stringify(envelopes));
  } catch {
    // Best-effort history persistence
  }
}

interface DocusignHistoryState {
  envelopes: DocusignEnvelopeRecord[];
  recordEnvelope: (entry: DocusignEnvelopeRecord) => void;
  updateStatus: (envelopeId: string, lastStatus: string, checkedAt?: number) => void;
  removeEnvelope: (envelopeId: string) => void;
  clearHistory: () => void;
  reloadFromStorage: () => void;
}

export const useDocusignHistoryStore = create<DocusignHistoryState>((set, get) => ({
  envelopes: readEnvelopes(),

  recordEnvelope(entry) {
    const deduped = get().envelopes.filter((e) => e.envelopeId !== entry.envelopeId);
    const next = [entry, ...deduped].slice(0, MAX_DOCUSIGN_HISTORY);
    writeEnvelopes(next);
    set({ envelopes: next });
  },

  updateStatus(envelopeId, lastStatus, checkedAt = Date.now()) {
    const next = get().envelopes.map((e) =>
      e.envelopeId === envelopeId ? { ...e, lastStatus, lastCheckedAt: checkedAt } : e,
    );
    writeEnvelopes(next);
    set({ envelopes: next });
  },

  removeEnvelope(envelopeId) {
    const next = get().envelopes.filter((e) => e.envelopeId !== envelopeId);
    writeEnvelopes(next);
    set({ envelopes: next });
  },

  clearHistory() {
    writeEnvelopes([]);
    set({ envelopes: [] });
  },

  reloadFromStorage() {
    set({ envelopes: readEnvelopes() });
  },
}));

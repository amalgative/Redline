import { create } from "zustand";
import {
  parseSigReqFromChatMessages,
  recordSignerEvent,
  type SignatureRequestEnvelope,
  type SignerAction,
} from "../engine/sign/signatureRequest";
import type { ChatMessage } from "../ipc/huddleProtocol";

const STORAGE_KEY = "amalgative-sig-requests-v1";

function loadInitial(): SignatureRequestEnvelope[] {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is SignatureRequestEnvelope => Boolean(x && typeof x === "object" && typeof x.id === "string"))
      : [];
  } catch {
    return [];
  }
}

function persist(envelopes: readonly SignatureRequestEnvelope[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(envelopes.slice(0, 100)));
    }
  } catch {
    /* ignore storage quota failures */
  }
}

interface SignatureRequestStore {
  envelopes: SignatureRequestEnvelope[];
  addEnvelope: (env: SignatureRequestEnvelope) => void;
  recordEvent: (envId: string, signerId: string, action: SignerAction, note?: string) => void;
  removeEnvelope: (envId: string) => void;
  syncFromChat: (messages: readonly Pick<ChatMessage, "body" | "at">[]) => void;
}

export const useSignatureRequestStore = create<SignatureRequestStore>((set) => ({
  envelopes: loadInitial(),
  addEnvelope: (env) =>
    set((s) => {
      const next = [env, ...s.envelopes.filter((x) => x.id !== env.id)];
      persist(next);
      return { envelopes: next };
    }),
  recordEvent: (envId, signerId, action, note) =>
    set((s) => {
      const next = s.envelopes.map((e) => (e.id === envId ? recordSignerEvent(e, signerId, action, note) : e));
      persist(next);
      return { envelopes: next };
    }),
  removeEnvelope: (envId) =>
    set((s) => {
      const next = s.envelopes.filter((e) => e.id !== envId);
      persist(next);
      return { envelopes: next };
    }),
  syncFromChat: (messages) =>
    set((s) => {
      const incoming = parseSigReqFromChatMessages(messages);
      if (incoming.length === 0) return s;
      const byId = new Map(s.envelopes.map((e) => [e.id, e]));
      for (const item of incoming) {
        const prev = byId.get(item.id);
        if (!prev || item.events.length >= prev.events.length) {
          byId.set(item.id, item);
        }
      }
      const next = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
      persist(next);
      return { envelopes: next };
    }),
}));

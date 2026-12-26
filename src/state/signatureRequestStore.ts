import { create } from "zustand";
import {
  mergeSignatureRequestEnvelopes,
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

const CREDS_KEY = "amalgative-sig-request-creds-v1";

interface ServerCredsMap {
  manageKeys: Record<string, string>;
  signerTokens: Record<string, Record<string, string>>;
  signerUrls: Record<string, Record<string, string>>;
  inboundTokens: Record<string, string>;
}

const emptyCreds = (): ServerCredsMap => ({
  manageKeys: {},
  signerTokens: {},
  signerUrls: {},
  inboundTokens: {},
});

function loadCreds(): ServerCredsMap {
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(CREDS_KEY) : null;
    if (!raw) return emptyCreds();
    const p = JSON.parse(raw) as Partial<ServerCredsMap>;
    return {
      manageKeys: p.manageKeys && typeof p.manageKeys === "object" ? p.manageKeys : {},
      signerTokens: p.signerTokens && typeof p.signerTokens === "object" ? p.signerTokens : {},
      signerUrls: p.signerUrls && typeof p.signerUrls === "object" ? p.signerUrls : {},
      inboundTokens: p.inboundTokens && typeof p.inboundTokens === "object" ? p.inboundTokens : {},
    };
  } catch {
    return emptyCreds();
  }
}

function persistCreds(creds: ServerCredsMap): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(CREDS_KEY, JSON.stringify(creds));
    }
  } catch {
    /* ignore storage quota failures */
  }
}

interface SignatureRequestStore {
  envelopes: SignatureRequestEnvelope[];
  manageKeys: Record<string, string>;
  signerTokens: Record<string, Record<string, string>>;
  signerUrls: Record<string, Record<string, string>>;
  inboundTokens: Record<string, string>;
  addEnvelope: (env: SignatureRequestEnvelope) => void;
  upsertEnvelope: (env: SignatureRequestEnvelope) => void;
  recordEvent: (envId: string, signerId: string, action: SignerAction, note?: string, signedSha256?: string) => void;
  removeEnvelope: (envId: string) => void;
  setServerCredentials: (
    envId: string,
    creds: { manageKey?: string; signerTokens?: Record<string, string>; signerUrls?: Record<string, string> },
  ) => void;
  setInboundSignerToken: (envId: string, token: string) => void;
  clearServerCredentials: (envId: string) => void;
  syncFromChat: (messages: readonly Pick<ChatMessage, "body" | "at">[]) => void;
}

const initialCreds = loadCreds();

export const useSignatureRequestStore = create<SignatureRequestStore>((set) => ({
  envelopes: loadInitial(),
  manageKeys: initialCreds.manageKeys,
  signerTokens: initialCreds.signerTokens,
  signerUrls: initialCreds.signerUrls,
  inboundTokens: initialCreds.inboundTokens,
  addEnvelope: (env) =>
    set((s) => {
      const next = [env, ...s.envelopes.filter((x) => x.id !== env.id)];
      persist(next);
      return { envelopes: next };
    }),
  upsertEnvelope: (env) =>
    set((s) => {
      const prev = s.envelopes.find((x) => x.id === env.id);
      const merged = prev ? mergeSignatureRequestEnvelopes(prev, env) : env;
      const next = [merged, ...s.envelopes.filter((x) => x.id !== env.id)].sort((a, b) => b.createdAt - a.createdAt);
      persist(next);
      return { envelopes: next };
    }),
  recordEvent: (envId, signerId, action, note, signedSha256) =>
    set((s) => {
      const next = s.envelopes.map((e) => (e.id === envId ? recordSignerEvent(e, signerId, action, note, Date.now(), signedSha256) : e));
      persist(next);
      return { envelopes: next };
    }),
  removeEnvelope: (envId) =>
    set((s) => {
      const next = s.envelopes.filter((e) => e.id !== envId);
      persist(next);
      return { envelopes: next };
    }),
  setServerCredentials: (envId, creds) =>
    set((s) => {
      const manageKeys = creds.manageKey ? { ...s.manageKeys, [envId]: creds.manageKey } : s.manageKeys;
      const signerTokens = creds.signerTokens ? { ...s.signerTokens, [envId]: creds.signerTokens } : s.signerTokens;
      const signerUrls = creds.signerUrls ? { ...s.signerUrls, [envId]: creds.signerUrls } : s.signerUrls;
      persistCreds({ manageKeys, signerTokens, signerUrls, inboundTokens: s.inboundTokens });
      return { manageKeys, signerTokens, signerUrls };
    }),
  setInboundSignerToken: (envId, token) =>
    set((s) => {
      const inboundTokens = { ...s.inboundTokens, [envId]: token };
      persistCreds({ manageKeys: s.manageKeys, signerTokens: s.signerTokens, signerUrls: s.signerUrls, inboundTokens });
      return { inboundTokens };
    }),
  clearServerCredentials: (envId) =>
    set((s) => {
      const manageKeys = { ...s.manageKeys };
      const signerTokens = { ...s.signerTokens };
      const signerUrls = { ...s.signerUrls };
      const inboundTokens = { ...s.inboundTokens };
      delete manageKeys[envId];
      delete signerTokens[envId];
      delete signerUrls[envId];
      delete inboundTokens[envId];
      persistCreds({ manageKeys, signerTokens, signerUrls, inboundTokens });
      return { manageKeys, signerTokens, signerUrls, inboundTokens };
    }),
  syncFromChat: (messages) =>
    set((s) => {
      const incoming = parseSigReqFromChatMessages(messages);
      if (incoming.length === 0) return s;
      const byId = new Map(s.envelopes.map((e) => [e.id, e]));
      for (const item of incoming) {
        const prev = byId.get(item.id);
        byId.set(item.id, prev ? mergeSignatureRequestEnvelopes(prev, item) : item);
      }
      const next = [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
      persist(next);
      return { envelopes: next };
    }),
}));

/**
 * Per-server vouched session state (`ams_...` tokens) held in memory and opt-in
 * browser `sessionStorage`. Never persisted in portable `settings/schema.ts`.
 */

import { create } from "zustand";
import { serverBase, type HttpTransport, type Result } from "../ipc/huddleClient";
import {
  fetchServerAuthConfig,
  fetchServerAuthSession,
  fetchServerInfo,
  fetchServerOwnSessions,
  logoutOtherServerSessions,
  logoutServerAuth,
  verifyEmailAuth,
  type ServerAuthConfig,
  type ServerAuthSession,
  type ServerInfo,
  type ServerOwnSession,
} from "../ipc/serverAuthClient";

const SESSIONS_KEY = "amed.serverAuth.sessions.v1";
const PENDING_OIDC_KEY = "amed.serverAuth.pendingOidcServer.v1";

export interface StoredServerSession {
  token: string;
  session: ServerAuthSession;
  updatedAt: number;
}

export interface ServerAuthState {
  infos: Record<string, ServerInfo>;
  configs: Record<string, ServerAuthConfig>;
  sessions: Record<string, StoredServerSession>;
  pendingCallbackToken: string | null;
}

function readPersistedSessions(): Record<string, StoredServerSession> {
  if (typeof sessionStorage === "undefined") return {};
  try {
    const raw = sessionStorage.getItem(SESSIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StoredServerSession>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedSessions(sessions: Record<string, StoredServerSession>): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    if (Object.keys(sessions).length === 0) sessionStorage.removeItem(SESSIONS_KEY);
    else sessionStorage.setItem(SESSIONS_KEY, JSON.stringify(sessions));
  } catch {
    /* ignore storage quota failures */
  }
}

export const useServerAuthStore = create<ServerAuthState>(() => ({
  infos: {},
  configs: {},
  sessions: readPersistedSessions(),
  pendingCallbackToken: null,
}));

export function setPendingOidcServer(server: string): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(PENDING_OIDC_KEY, serverBase(server));
  } catch {
    /* ignore */
  }
}

export function takePendingOidcServer(): string | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    const v = sessionStorage.getItem(PENDING_OIDC_KEY);
    sessionStorage.removeItem(PENDING_OIDC_KEY);
    return v;
  } catch {
    return null;
  }
}

export async function checkServerInfo(
  server: string,
  http?: HttpTransport,
): Promise<Result<ServerInfo>> {
  const key = serverBase(server);
  const res = await fetchServerInfo(key, http);
  if (res.ok) {
    useServerAuthStore.setState((st) => ({
      infos: { ...st.infos, [key]: res.value },
      configs: res.value.auth ? { ...st.configs, [key]: res.value.auth } : st.configs,
    }));
  }
  return res;
}

export async function checkServerAuthConfig(
  server: string,
  http?: HttpTransport,
): Promise<Result<ServerAuthConfig>> {
  const key = serverBase(server);
  const infoRes = await checkServerInfo(key, http);
  if (infoRes.ok && infoRes.value.auth) {
    return { ok: true, value: infoRes.value.auth };
  }
  const res = await fetchServerAuthConfig(key, http);
  if (res.ok) {
    useServerAuthStore.setState((st) => ({
      configs: { ...st.configs, [key]: res.value },
    }));
  }
  return res;
}

export function serverPkiRelayUrl(server: string): string | null {
  if (!server.trim()) return null;
  const key = serverBase(server);
  const info = useServerAuthStore.getState().infos[key];
  return info?.pkiRelay?.enabled ? `${key}/pki` : null;
}

export function discoveredPkiRelayUrl(): string | null {
  const { infos, sessions } = useServerAuthStore.getState();
  let fallback: string | null = null;
  for (const [key, info] of Object.entries(infos)) {
    if (!info?.pkiRelay?.enabled) continue;
    const candidate = `${key}/pki`;
    if (sessions[key]) return candidate;
    if (!fallback) fallback = candidate;
  }
  return fallback;
}

export function resolveWebPkiRelayUrl(explicitUrl: string | undefined): string {
  const explicit = explicitUrl?.trim() ?? "";
  if (explicit) return explicit;
  return discoveredPkiRelayUrl() ?? "";
}

export async function listOwnServerSessions(
  server: string,
  http?: HttpTransport,
): Promise<Result<ServerOwnSession[]>> {
  const key = serverBase(server);
  const token = tokenForServer(key);
  if (!token) {
    return { ok: false, status: 401, reason: "no-session", message: "Not signed in to this server." };
  }
  return fetchServerOwnSessions(key, token, http);
}

export async function signOutOtherServerDevices(
  server: string,
  http?: HttpTransport,
): Promise<Result<{ revoked: number }>> {
  const key = serverBase(server);
  const token = tokenForServer(key);
  if (!token) {
    return { ok: false, status: 401, reason: "no-session", message: "Not signed in to this server." };
  }
  return logoutOtherServerSessions(key, token, http);
}

export async function verifyEmailSignIn(
  server: string,
  challengeId: string,
  email: string,
  code: string,
  http?: HttpTransport,
): Promise<Result<StoredServerSession>> {
  const key = serverBase(server);
  const res = await verifyEmailAuth(key, { challengeId, email, code }, http);
  if (!res.ok) return res;
  const entry: StoredServerSession = {
    token: res.value.token,
    session: res.value.session,
    updatedAt: Date.now(),
  };
  useServerAuthStore.setState((st) => {
    const sessions = { ...st.sessions, [key]: entry };
    writePersistedSessions(sessions);
    return { sessions };
  });
  return { ok: true, value: entry };
}

export async function setServerSessionToken(
  server: string,
  token: string,
  http?: HttpTransport,
): Promise<Result<StoredServerSession>> {
  const key = serverBase(server);
  const trimmed = token.trim();
  const res = await fetchServerAuthSession(key, trimmed, http);
  if (!res.ok) return res;
  const entry: StoredServerSession = {
    token: trimmed,
    session: res.value,
    updatedAt: Date.now(),
  };
  useServerAuthStore.setState((st) => {
    const sessions = { ...st.sessions, [key]: entry };
    writePersistedSessions(sessions);
    return { sessions, pendingCallbackToken: null };
  });
  return { ok: true, value: entry };
}

export async function signOutServerAuth(
  server: string,
  http?: HttpTransport,
): Promise<void> {
  const key = serverBase(server);
  const cur = useServerAuthStore.getState().sessions[key];
  if (cur) {
    await logoutServerAuth(key, cur.token, http).catch(() => {});
  }
  useServerAuthStore.setState((st) => {
    const { [key]: _gone, ...rest } = st.sessions;
    writePersistedSessions(rest);
    return { sessions: rest };
  });
}

export function tokenForServer(server: string): string | null {
  if (!server.trim()) return null;
  const entry = useServerAuthStore.getState().sessions[serverBase(server)];
  if (!entry) return null;
  if (entry.session.revokedAt !== null || entry.session.expiresAt <= Date.now()) return null;
  return entry.token;
}

export function sessionForServer(server: string): ServerAuthSession | null {
  if (!server.trim()) return null;
  const entry = useServerAuthStore.getState().sessions[serverBase(server)];
  if (!entry) return null;
  if (entry.session.revokedAt !== null || entry.session.expiresAt <= Date.now()) return null;
  return entry.session;
}

/**
 * Capture `#token=ams_...` returned by Server OIDC redirect without leaking it into history.
 * If the initiating server origin was recorded in `sessionStorage`, verifies and stores it.
 */
export async function consumeAuthCallbackHash(http?: HttpTransport): Promise<boolean> {
  if (typeof window === "undefined") return false;
  const hash = window.location.hash;
  if (!hash || !hash.includes("token=")) return false;
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token")?.trim();
  if (!token || !token.startsWith("ams_")) return false;
  try {
    const clean = `${window.location.pathname}${window.location.search}`;
    window.history.replaceState(null, "", clean);
  } catch {
    /* ignore */
  }
  const server = takePendingOidcServer();
  if (server) {
    const verified = await setServerSessionToken(server, token, http);
    if (verified.ok) return true;
  }
  useServerAuthStore.setState({ pendingCallbackToken: token });
  return true;
}

import { useSettingsStore } from "../../state/settingsStore";
import type { DirEntry } from "../../ipc/commands";
import {
  listAcc,
  listDropbox,
  listGoogleDrive,
  listOneDrive,
  listProcore,
  readDropbox,
  readGoogleDrive,
  readOneDrive,
  writeDropbox,
  writeGoogleDrive,
  writeOneDrive,
} from "./oauthProviders";
import { listS3, readS3, writeS3 } from "./s3";
import { applyRelayUrl, parentRemotePath, type CloudConnectionConfig, type CloudEntry, type CloudSecret } from "./types";
import { listWebDav, readWebDav, testWebDav, writeWebDav } from "./webdav";

export const CLOUD_PREFIX = "cloud:";

const memorySecrets = new Map<string, CloudSecret>();
const etagCache = new Map<string, string>();
const SESSION_KEY_PREFIX = "amalgative-cloud-secret:";

export function isCloudPath(p: string): boolean {
  return p.startsWith(CLOUD_PREFIX);
}

export function formatCloudPath(connId: string, remotePath: string): string {
  const clean = remotePath.startsWith("/") ? remotePath : `/${remotePath}`;
  return `${CLOUD_PREFIX}${encodeURIComponent(connId)}${clean}`;
}

export function parseCloudPath(uri: string): { connId: string; remotePath: string } | null {
  if (!uri.startsWith(CLOUD_PREFIX)) return null;
  const rest = uri.slice(CLOUD_PREFIX.length);
  const slash = rest.indexOf("/");
  if (slash === -1) {
    return { connId: decodeURIComponent(rest), remotePath: "/" };
  }
  return {
    connId: decodeURIComponent(rest.slice(0, slash)),
    remotePath: rest.slice(slash) || "/",
  };
}

export function cloudDisplayPath(
  uri: string,
  connections: readonly CloudConnectionConfig[],
): string {
  const parsed = parseCloudPath(uri);
  if (!parsed) return uri;
  const conn = connections.find((c) => c.id === parsed.connId);
  const label = conn ? conn.name : parsed.connId;
  return `${label}:${parsed.remotePath}`;
}

export function setCloudSecret(connId: string, secret: CloudSecret | null, persistSession = false): void {
  if (!secret) {
    memorySecrets.delete(connId);
    if (typeof sessionStorage !== "undefined") {
      try { sessionStorage.removeItem(`${SESSION_KEY_PREFIX}${connId}`); } catch { /* ignore */ }
    }
    return;
  }
  memorySecrets.set(connId, secret);
  if (persistSession && typeof sessionStorage !== "undefined") {
    try { sessionStorage.setItem(`${SESSION_KEY_PREFIX}${connId}`, JSON.stringify(secret)); } catch { /* ignore */ }
  }
}

export function getCloudSecret(connId: string): CloudSecret | undefined {
  const cached = memorySecrets.get(connId);
  if (cached) return cached;
  if (typeof sessionStorage !== "undefined") {
    try {
      const raw = sessionStorage.getItem(`${SESSION_KEY_PREFIX}${connId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as CloudSecret;
        memorySecrets.set(connId, parsed);
        return parsed;
      }
    } catch {
      /* ignore */
    }
  }
  return undefined;
}

export function clearMemoryCloudSecrets(): void {
  memorySecrets.clear();
  etagCache.clear();
}

export function getCachedEtag(uri: string): string | undefined {
  return etagCache.get(uri);
}

function findConnection(connId: string, override?: readonly CloudConnectionConfig[]): CloudConnectionConfig {
  const list = override ?? useSettingsStore.getState().settings.cloudConnections ?? [];
  const conn = list.find((c) => c.id === connId);
  if (!conn) throw new Error(`Cloud connection "${connId}" not found.`);
  return conn;
}

export function parentCloudDirectory(uri: string): string | null {
  const parsed = parseCloudPath(uri);
  if (!parsed) return null;
  const parent = parentRemotePath(parsed.remotePath);
  if (!parent) return null;
  return formatCloudPath(parsed.connId, parent);
}

export async function listCloudDirectory(
  uri: string,
  opts?: { connections?: readonly CloudConnectionConfig[]; secret?: CloudSecret; fetchImpl?: typeof fetch },
): Promise<DirEntry[]> {
  const parsed = parseCloudPath(uri);
  if (!parsed) throw new Error(`Invalid cloud URI: ${uri}`);
  const conn = findConnection(parsed.connId, opts?.connections);
  const secret = opts?.secret ?? getCloudSecret(conn.id);
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch;

  let entries: CloudEntry[];
  switch (conn.kind) {
    case "webdav":
      entries = await listWebDav(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "s3":
      entries = await listS3(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "gdrive":
      entries = await listGoogleDrive(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "onedrive":
      entries = await listOneDrive(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "dropbox":
      entries = await listDropbox(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "procore":
      entries = await listProcore(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "acc":
      entries = await listAcc(conn, secret, parsed.remotePath, fetchImpl);
      break;
  }

  return entries.map((e) => ({
    name: e.name,
    path: formatCloudPath(conn.id, e.path),
    isDir: e.isDir,
    size: e.size,
  }));
}

export async function readCloudBytes(
  uri: string,
  opts?: { connections?: readonly CloudConnectionConfig[]; secret?: CloudSecret; fetchImpl?: typeof fetch },
): Promise<ArrayBuffer> {
  const parsed = parseCloudPath(uri);
  if (!parsed) throw new Error(`Invalid cloud URI: ${uri}`);
  const conn = findConnection(parsed.connId, opts?.connections);
  const secret = opts?.secret ?? getCloudSecret(conn.id);
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch;

  let result: { bytes: ArrayBuffer; etag?: string };
  switch (conn.kind) {
    case "webdav":
      result = await readWebDav(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "s3":
      result = await readS3(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "gdrive":
      result = await readGoogleDrive(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "onedrive":
      result = await readOneDrive(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "dropbox":
      result = await readDropbox(conn, secret, parsed.remotePath, fetchImpl);
      break;
    case "procore": {
      const token = secret?.token?.trim();
      if (!token) throw new Error(`Enter a Bearer token for "${conn.name}" first.`);
      const base = (conn.baseUrl || "https://api.procore.com").replace(/\/+$/g, "");
      const fileId = parsed.remotePath.replace(/^\/?(?:file:)?/, "");
      const metaRes = await fetchImpl(
        applyRelayUrl(`${base}/rest/v1.0/files/${encodeURIComponent(fileId)}?project_id=${encodeURIComponent(conn.projectId ?? "")}`, conn.corsRelayUrl),
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!metaRes.ok) throw new Error(`Procore file metadata failed (${metaRes.status})`);
      const meta = (await metaRes.json()) as { file_versions?: { url?: string }[] };
      const dl = meta.file_versions?.[0]?.url;
      if (!dl) throw new Error("No downloadable file version URL returned by Procore.");
      const bin = await fetchImpl(applyRelayUrl(dl, conn.corsRelayUrl));
      if (!bin.ok) throw new Error(`Procore file download failed (${bin.status})`);
      result = { bytes: await bin.arrayBuffer() };
      break;
    }
    case "acc": {
      const token = secret?.token?.trim();
      if (!token) throw new Error(`Enter a Bearer token for "${conn.name}" first.`);
      const base = (conn.baseUrl || "https://developer.api.autodesk.com").replace(/\/+$/g, "");
      const itemId = parsed.remotePath.replace(/^\/+/, "");
      const metaRes = await fetchImpl(
        applyRelayUrl(`${base}/data/v1/projects/${encodeURIComponent(conn.projectId ?? "")}/items/${encodeURIComponent(itemId)}`, conn.corsRelayUrl),
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!metaRes.ok) throw new Error(`Autodesk ACC item metadata failed (${metaRes.status})`);
      const meta = (await metaRes.json()) as { included?: { relationships?: { storage?: { meta?: { link?: { href?: string } } } } }[] };
      const href = meta.included?.[0]?.relationships?.storage?.meta?.link?.href;
      if (!href) throw new Error("No downloadable storage URL returned by Autodesk ACC.");
      const bin = await fetchImpl(applyRelayUrl(href, conn.corsRelayUrl), { headers: { Authorization: `Bearer ${token}` } });
      if (!bin.ok) throw new Error(`Autodesk ACC file download failed (${bin.status})`);
      result = { bytes: await bin.arrayBuffer() };
      break;
    }
  }
  if (result.etag) etagCache.set(uri, result.etag);
  return result.bytes;
}

export async function writeCloudBytes(
  uri: string,
  bytes: Uint8Array,
  mime = "application/pdf",
  opts?: { connections?: readonly CloudConnectionConfig[]; secret?: CloudSecret; fetchImpl?: typeof fetch },
): Promise<void> {
  const parsed = parseCloudPath(uri);
  if (!parsed) throw new Error(`Invalid cloud URI: ${uri}`);
  const conn = findConnection(parsed.connId, opts?.connections);
  const secret = opts?.secret ?? getCloudSecret(conn.id);
  const fetchImpl = opts?.fetchImpl ?? globalThis.fetch;
  const knownEtag = etagCache.get(uri);

  switch (conn.kind) {
    case "webdav": {
      const res = await writeWebDav(conn, secret, parsed.remotePath, bytes, mime, knownEtag, fetchImpl);
      if (res.etag) etagCache.set(uri, res.etag);
      return;
    }
    case "s3": {
      const res = await writeS3(conn, secret, parsed.remotePath, bytes, mime, knownEtag, fetchImpl);
      if (res.etag) etagCache.set(uri, res.etag);
      return;
    }
    case "gdrive":
      await writeGoogleDrive(conn, secret, parsed.remotePath, bytes, mime, fetchImpl);
      return;
    case "onedrive":
      await writeOneDrive(conn, secret, parsed.remotePath, bytes, mime, fetchImpl);
      return;
    case "dropbox":
      await writeDropbox(conn, secret, parsed.remotePath, bytes, fetchImpl);
      return;
    case "procore":
    case "acc":
      throw new Error(`Direct overwrite is not supported for ${conn.kind.toUpperCase()} — use Save As or export a revision.`);
  }
}

export async function testCloudConnection(
  conn: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: boolean; detail: string }> {
  if (conn.kind === "webdav") return testWebDav(conn, secret, fetchImpl);
  try {
    const rows = await listCloudDirectory(formatCloudPath(conn.id, "/"), {
      connections: [conn],
      secret,
      fetchImpl,
    });
    return { ok: true, detail: `Connected (${rows.length} item${rows.length === 1 ? "" : "s"} in root).` };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

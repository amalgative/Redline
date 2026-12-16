import {
  applyRelayUrl,
  isOpenableCloudDoc,
  sortCloudEntries,
  type CloudConnectionConfig,
  type CloudEntry,
  type CloudSecret,
} from "./types";

function requireToken(config: CloudConnectionConfig, secret?: CloudSecret): string {
  const tok = secret?.token?.trim();
  if (!tok) throw new Error(`Enter a session Bearer access token for "${config.name}" first.`);
  return tok;
}

async function apiJson<T>(
  url: string,
  config: CloudConnectionConfig,
  token: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<T> {
  const res = await fetchImpl(applyRelayUrl(url, config.corsRelayUrl), {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error(`${config.kind} API error (${res.status} ${res.statusText})`);
  return (await res.json()) as T;
}

/* ── Google Drive ──────────────────────────────────────────────────────────── */

export async function listGoogleDrive(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const token = requireToken(config, secret);
  const folderId = remotePath === "/" || !remotePath ? (config.rootPath?.replace(/^\/+/g, "") || "root") : remotePath.replace(/^\/+/g, "");
  const q = `'${folderId}' in parents and trashed = false`;
  const url = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name,mimeType,size,modifiedTime,md5Checksum)&pageSize=200`;
  const data = await apiJson<{
    files?: { id: string; name: string; mimeType: string; size?: string; modifiedTime?: string }[];
  }>(url, config, token, {}, fetchImpl);
  const out: CloudEntry[] = [];
  for (const f of data.files ?? []) {
    const isDir = f.mimeType === "application/vnd.google-apps.folder";
    if (!isDir && !isOpenableCloudDoc(f.name)) continue;
    out.push({
      name: f.name,
      path: `/${f.id}`,
      isDir,
      size: isDir ? 0 : Number.parseInt(f.size ?? "0", 10) || 0,
      ...(f.modifiedTime ? { modifiedAt: f.modifiedTime } : {}),
    });
  }
  return sortCloudEntries(out);
}

export async function readGoogleDrive(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer }> {
  const token = requireToken(config, secret);
  const fileId = remotePath.replace(/^\/+/g, "");
  const res = await fetchImpl(
    applyRelayUrl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, config.corsRelayUrl),
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`Google Drive download failed (${res.status})`);
  return { bytes: await res.arrayBuffer() };
}

export async function writeGoogleDrive(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  bytes: Uint8Array,
  mime: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const token = requireToken(config, secret);
  const fileId = remotePath.replace(/^\/+/g, "");
  const res = await fetchImpl(
    applyRelayUrl(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media`, config.corsRelayUrl),
    {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": mime || "application/pdf" },
      body: bytes.slice().buffer as ArrayBuffer,
    },
  );
  if (!res.ok) throw new Error(`Google Drive upload failed (${res.status})`);
}

/* ── OneDrive / SharePoint (Microsoft Graph) ───────────────────────────────── */

function graphDriveBase(config: CloudConnectionConfig): string {
  const custom = config.baseUrl?.trim().replace(/\/+$/g, "");
  return custom || "https://graph.microsoft.com/v1.0/me/drive";
}

export async function listOneDrive(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const token = requireToken(config, secret);
  const base = graphDriveBase(config);
  const clean = remotePath === "/" ? "" : remotePath.replace(/^\/+|\/+$/g, "");
  const endpoint = clean ? `${base}/root:/${clean.split("/").map(encodeURIComponent).join("/")}:/children` : `${base}/root/children`;
  const data = await apiJson<{
    value?: { id: string; name: string; size?: number; folder?: unknown; eTag?: string; lastModifiedDateTime?: string }[];
  }>(endpoint, config, token, {}, fetchImpl);
  const out: CloudEntry[] = [];
  for (const item of data.value ?? []) {
    const isDir = Boolean(item.folder);
    if (!isDir && !isOpenableCloudDoc(item.name)) continue;
    const itemPath = clean ? `/${clean}/${item.name}` : `/${item.name}`;
    out.push({
      name: item.name,
      path: itemPath,
      isDir,
      size: isDir ? 0 : item.size ?? 0,
      ...(item.eTag ? { etag: item.eTag } : {}),
      ...(item.lastModifiedDateTime ? { modifiedAt: item.lastModifiedDateTime } : {}),
    });
  }
  return sortCloudEntries(out);
}

export async function readOneDrive(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer; etag?: string }> {
  const token = requireToken(config, secret);
  const clean = remotePath.replace(/^\/+|\/+$/g, "").split("/").map(encodeURIComponent).join("/");
  const res = await fetchImpl(
    applyRelayUrl(`${graphDriveBase(config)}/root:/${clean}:/content`, config.corsRelayUrl),
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new Error(`OneDrive download failed (${res.status})`);
  const etag = res.headers.get("etag") ?? undefined;
  return { bytes: await res.arrayBuffer(), ...(etag ? { etag } : {}) };
}

export async function writeOneDrive(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  bytes: Uint8Array,
  mime: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const token = requireToken(config, secret);
  const clean = remotePath.replace(/^\/+|\/+$/g, "").split("/").map(encodeURIComponent).join("/");
  const res = await fetchImpl(
    applyRelayUrl(`${graphDriveBase(config)}/root:/${clean}:/content`, config.corsRelayUrl),
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": mime || "application/pdf" },
      body: bytes.slice().buffer as ArrayBuffer,
    },
  );
  if (!res.ok) throw new Error(`OneDrive save failed (${res.status})`);
}

/* ── Dropbox ───────────────────────────────────────────────────────────────── */

export async function listDropbox(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const token = requireToken(config, secret);
  const path = remotePath === "/" ? "" : remotePath;
  const data = await apiJson<{
    entries?: { ".tag": string; name: string; path_display?: string; path_lower?: string; size?: number; rev?: string }[];
  }>(
    "https://api.dropboxapi.com/2/files/list_folder",
    config,
    token,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) },
    fetchImpl,
  );
  const out: CloudEntry[] = [];
  for (const e of data.entries ?? []) {
    const isDir = e[".tag"] === "folder";
    if (!isDir && !isOpenableCloudDoc(e.name)) continue;
    out.push({
      name: e.name,
      path: e.path_display ?? e.path_lower ?? `/${e.name}`,
      isDir,
      size: isDir ? 0 : e.size ?? 0,
      ...(e.rev ? { etag: e.rev } : {}),
    });
  }
  return sortCloudEntries(out);
}

export async function readDropbox(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer }> {
  const token = requireToken(config, secret);
  const res = await fetchImpl(
    applyRelayUrl("https://content.dropboxapi.com/2/files/download", config.corsRelayUrl),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Dropbox-API-Arg": JSON.stringify({ path: remotePath }),
      },
    },
  );
  if (!res.ok) throw new Error(`Dropbox download failed (${res.status})`);
  return { bytes: await res.arrayBuffer() };
}

export async function writeDropbox(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  bytes: Uint8Array,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const token = requireToken(config, secret);
  const res = await fetchImpl(
    applyRelayUrl("https://content.dropboxapi.com/2/files/upload", config.corsRelayUrl),
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/octet-stream",
        "Dropbox-API-Arg": JSON.stringify({ path: remotePath, mode: "overwrite" }),
      },
      body: bytes.slice().buffer as ArrayBuffer,
    },
  );
  if (!res.ok) throw new Error(`Dropbox save failed (${res.status})`);
}

/* ── Procore & Autodesk Construction Cloud (ACC) ──────────────────────────── */

export async function listProcore(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const token = requireToken(config, secret);
  const projectId = config.projectId?.trim();
  if (!projectId) throw new Error(`Procore connection "${config.name}" requires a Project ID.`);
  const base = (config.baseUrl || "https://api.procore.com").replace(/\/+$/g, "");
  const folderId = remotePath === "/" ? "" : remotePath.replace(/^\/+/g, "");
  const url = folderId
    ? `${base}/rest/v1.0/folders/${encodeURIComponent(folderId)}?project_id=${encodeURIComponent(projectId)}`
    : `${base}/rest/v1.0/projects/${encodeURIComponent(projectId)}/documents`;
  const data = await apiJson<{
    folders?: { id: number | string; name: string }[];
    files?: { id: number | string; name: string; size?: number }[];
  }>(url, config, token, {}, fetchImpl);
  const out: CloudEntry[] = [];
  for (const f of data.folders ?? []) out.push({ name: f.name, path: `/${f.id}`, isDir: true, size: 0 });
  for (const f of data.files ?? []) {
    if (!isOpenableCloudDoc(f.name)) continue;
    out.push({ name: f.name, path: `/file:${f.id}`, isDir: false, size: f.size ?? 0 });
  }
  return sortCloudEntries(out);
}

export async function listAcc(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const token = requireToken(config, secret);
  const projectId = config.projectId?.trim();
  if (!projectId) throw new Error(`Autodesk ACC connection "${config.name}" requires a Project ID.`);
  const base = (config.baseUrl || "https://developer.api.autodesk.com").replace(/\/+$/g, "");
  const folderId = remotePath === "/" ? (config.rootPath?.replace(/^\/+/g, "") || "top") : remotePath.replace(/^\/+/g, "");
  const url = `${base}/data/v1/projects/${encodeURIComponent(projectId)}/folders/${encodeURIComponent(folderId)}/contents`;
  const data = await apiJson<{
    data?: { id: string; type: string; attributes?: { displayName?: string; name?: string; storageSize?: number } }[];
  }>(url, config, token, {}, fetchImpl);
  const out: CloudEntry[] = [];
  for (const item of data.data ?? []) {
    const isDir = item.type === "folders";
    const name = item.attributes?.displayName ?? item.attributes?.name ?? item.id;
    if (!isDir && !isOpenableCloudDoc(name)) continue;
    out.push({
      name,
      path: `/${item.id}`,
      isDir,
      size: isDir ? 0 : item.attributes?.storageSize ?? 0,
    });
  }
  return sortCloudEntries(out);
}

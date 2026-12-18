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

export async function readProcore(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer }> {
  const token = requireToken(config, secret);
  const base = (config.baseUrl || "https://api.procore.com").replace(/\/+$/g, "");
  const fileId = remotePath.replace(/^\/?(?:file:)?/, "");
  const metaRes = await fetchImpl(
    applyRelayUrl(
      `${base}/rest/v1.0/files/${encodeURIComponent(fileId)}?project_id=${encodeURIComponent(config.projectId ?? "")}`,
      config.corsRelayUrl,
    ),
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!metaRes.ok) throw new Error(`Procore file metadata failed (${metaRes.status})`);
  const meta = (await metaRes.json()) as { file_versions?: { url?: string }[] };
  const dl = meta.file_versions?.[0]?.url;
  if (!dl) throw new Error("No downloadable file version URL returned by Procore.");
  const bin = await fetchImpl(applyRelayUrl(dl, config.corsRelayUrl));
  if (!bin.ok) throw new Error(`Procore file download failed (${bin.status})`);
  return { bytes: await bin.arrayBuffer() };
}

export async function readAcc(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer }> {
  const token = requireToken(config, secret);
  const base = (config.baseUrl || "https://developer.api.autodesk.com").replace(/\/+$/g, "");
  const itemId = remotePath.replace(/^\/+/, "");
  const metaRes = await fetchImpl(
    applyRelayUrl(
      `${base}/data/v1/projects/${encodeURIComponent(config.projectId ?? "")}/items/${encodeURIComponent(itemId)}`,
      config.corsRelayUrl,
    ),
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!metaRes.ok) throw new Error(`Autodesk ACC item metadata failed (${metaRes.status})`);
  const meta = (await metaRes.json()) as {
    included?: { relationships?: { storage?: { meta?: { link?: { href?: string } } } } }[];
  };
  const href = meta.included?.[0]?.relationships?.storage?.meta?.link?.href;
  if (!href) throw new Error("No downloadable storage URL returned by Autodesk ACC.");
  const bin = await fetchImpl(applyRelayUrl(href, config.corsRelayUrl), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!bin.ok) throw new Error(`Autodesk ACC file download failed (${bin.status})`);
  return { bytes: await bin.arrayBuffer() };
}

/* ── Box ────────────────────────────────────────────────────────────────────── */

export async function listBox(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const token = requireToken(config, secret);
  const base = (config.baseUrl || "https://api.box.com/2.0").replace(/\/+$/g, "");
  const folderId =
    remotePath === "/" || !remotePath
      ? config.rootPath?.replace(/^\/+/g, "") || "0"
      : remotePath.replace(/^\/?(?:folder:)?/, "");
  const url = `${base}/folders/${encodeURIComponent(folderId)}/items?fields=id,name,type,size,etag,modified_at&limit=1000`;
  const data = await apiJson<{
    entries?: { id: string; name: string; type: string; size?: number; etag?: string; modified_at?: string }[];
  }>(url, config, token, {}, fetchImpl);
  const out: CloudEntry[] = [];
  for (const e of data.entries ?? []) {
    const isDir = e.type === "folder";
    if (!isDir && !isOpenableCloudDoc(e.name)) continue;
    out.push({
      name: e.name,
      path: isDir ? `/folder:${e.id}` : `/file:${e.id}`,
      isDir,
      size: isDir ? 0 : e.size ?? 0,
      ...(e.etag ? { etag: e.etag } : {}),
      ...(e.modified_at ? { modifiedAt: e.modified_at } : {}),
    });
  }
  return sortCloudEntries(out);
}

export async function readBox(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer; etag?: string }> {
  const token = requireToken(config, secret);
  const base = (config.baseUrl || "https://api.box.com/2.0").replace(/\/+$/g, "");
  const fileId = remotePath.replace(/^\/?(?:file:)?/, "");
  const res = await fetchImpl(
    applyRelayUrl(`${base}/files/${encodeURIComponent(fileId)}/content`, config.corsRelayUrl),
    { headers: { Authorization: `Bearer ${token}` }, redirect: "follow" },
  );
  if (!res.ok) throw new Error(`Box download failed (${res.status})`);
  const etag = res.headers.get("etag") ?? undefined;
  return { bytes: await res.arrayBuffer(), ...(etag ? { etag } : {}) };
}

export async function writeBox(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  bytes: Uint8Array,
  mime: string,
  expectedEtag?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ etag?: string }> {
  const token = requireToken(config, secret);
  const uploadBase = config.baseUrl?.trim()
    ? config.baseUrl.trim().replace(/\/+$/g, "")
    : "https://upload.box.com/api/2.0";
  const fileId = remotePath.replace(/^\/?(?:file:)?/, "");
  const form = new FormData();
  form.append("attributes", JSON.stringify({ name: "document.pdf" }));
  form.append("file", new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime || "application/pdf" }), "document.pdf");
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (expectedEtag) headers["If-Match"] = expectedEtag;
  const res = await fetchImpl(
    applyRelayUrl(`${uploadBase}/files/${encodeURIComponent(fileId)}/content`, config.corsRelayUrl),
    { method: "POST", headers, body: form },
  );
  if (res.status === 412) {
    throw new Error("ETag mismatch — remote file in Box was modified by someone else.");
  }
  if (!res.ok) throw new Error(`Box upload failed (${res.status})`);
  const etag = res.headers.get("etag") ?? undefined;
  return { ...(etag ? { etag } : {}) };
}

/* ── ProjectWise (WSG / iTwin Storage) ─────────────────────────────────────── */

function encodeBasicBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function projectWiseAuthHeader(config: CloudConnectionConfig, secret?: CloudSecret): string {
  const tok = secret?.token?.trim();
  if (tok) return `Bearer ${tok}`;
  if (config.username && secret?.password !== undefined) {
    return `Basic ${encodeBasicBase64(`${config.username}:${secret.password}`)}`;
  }
  throw new Error(`Enter a Bearer token or WSG username/password for "${config.name}" first.`);
}

function isITwinStorageBase(baseUrl: string): boolean {
  return /api\.bentley\.com/i.test(baseUrl) || /\/storage(?:\/|$)/i.test(baseUrl);
}

export async function listProjectWise(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const base = config.baseUrl?.trim().replace(/\/+$/g, "");
  if (!base) throw new Error(`ProjectWise connection "${config.name}" requires a Base URL.`);
  const projectId = config.projectId?.trim();
  if (!projectId) {
    throw new Error(`ProjectWise connection "${config.name}" requires a Datasource / Project ID.`);
  }
  const auth = projectWiseAuthHeader(config, secret);

  if (isITwinStorageBase(base)) {
    const folderId =
      remotePath === "/" || !remotePath
        ? config.rootPath?.replace(/^\/+/g, "") || ""
        : remotePath.replace(/^\/?(?:folder:)?/, "");
    const url = folderId
      ? `${base}/folders/${encodeURIComponent(folderId)}/list`
      : `${base}/top-level?iTwinId=${encodeURIComponent(projectId)}`;
    const res = await fetchImpl(applyRelayUrl(url, config.corsRelayUrl), {
      headers: { Authorization: auth, Accept: "application/vnd.bentley.itwin-platform.v1+json" },
    });
    if (!res.ok) throw new Error(`ProjectWise iTwin API error (${res.status} ${res.statusText})`);
    const data = (await res.json()) as {
      items?: { id: string; type: string; displayName?: string; size?: number; lastModifiedDateTime?: string }[];
    };
    const out: CloudEntry[] = [];
    for (const item of data.items ?? []) {
      const isDir = item.type === "folder";
      const name = item.displayName ?? item.id;
      if (!isDir && !isOpenableCloudDoc(name)) continue;
      out.push({
        name,
        path: isDir ? `/folder:${item.id}` : `/file:${item.id}`,
        isDir,
        size: isDir ? 0 : item.size ?? 0,
        ...(item.lastModifiedDateTime ? { modifiedAt: item.lastModifiedDateTime } : {}),
      });
    }
    return sortCloudEntries(out);
  }

  // ProjectWise Web Services Gateway (WSG) REST endpoint
  const repo = encodeURIComponent(projectId);
  const folderId =
    remotePath === "/" || !remotePath
      ? config.rootPath?.replace(/^\/+/g, "") || ""
      : remotePath.replace(/^\/?(?:folder:)?/, "");
  const filter = folderId
    ? `ParentGuid+eq+'${encodeURIComponent(folderId)}'`
    : `IsRoot+eq+true`;
  const [foldersRes, docsRes] = await Promise.all([
    fetchImpl(applyRelayUrl(`${base}/Repositories/${repo}/PW_WSG/Project?$filter=${filter}`, config.corsRelayUrl), {
      headers: { Authorization: auth, Accept: "application/json" },
    }),
    fetchImpl(applyRelayUrl(`${base}/Repositories/${repo}/PW_WSG/Document?$filter=${filter}`, config.corsRelayUrl), {
      headers: { Authorization: auth, Accept: "application/json" },
    }),
  ]);
  if (!foldersRes.ok) throw new Error(`ProjectWise WSG folder error (${foldersRes.status})`);
  if (!docsRes.ok) throw new Error(`ProjectWise WSG document error (${docsRes.status})`);
  const foldersJson = (await foldersRes.json()) as {
    instances?: { instanceId: string; properties?: { Name?: string } }[];
  };
  const docsJson = (await docsRes.json()) as {
    instances?: { instanceId: string; properties?: { FileName?: string; Name?: string; FileSize?: number } }[];
  };
  const out: CloudEntry[] = [];
  for (const f of foldersJson.instances ?? []) {
    out.push({
      name: f.properties?.Name || f.instanceId,
      path: `/folder:${f.instanceId}`,
      isDir: true,
      size: 0,
    });
  }
  for (const d of docsJson.instances ?? []) {
    const name = d.properties?.FileName || d.properties?.Name || `${d.instanceId}.pdf`;
    if (!isOpenableCloudDoc(name)) continue;
    out.push({
      name,
      path: `/file:${d.instanceId}`,
      isDir: false,
      size: d.properties?.FileSize ?? 0,
    });
  }
  return sortCloudEntries(out);
}

export async function readProjectWise(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer; etag?: string }> {
  const base = config.baseUrl?.trim().replace(/\/+$/g, "");
  if (!base) throw new Error(`ProjectWise connection "${config.name}" requires a Base URL.`);
  const projectId = config.projectId?.trim();
  if (!projectId) throw new Error(`ProjectWise connection "${config.name}" requires a Datasource / Project ID.`);
  const auth = projectWiseAuthHeader(config, secret);
  const fileId = remotePath.replace(/^\/?(?:file:)?/, "");

  if (isITwinStorageBase(base)) {
    const metaRes = await fetchImpl(applyRelayUrl(`${base}/files/${encodeURIComponent(fileId)}`, config.corsRelayUrl), {
      headers: { Authorization: auth, Accept: "application/vnd.bentley.itwin-platform.v1+json" },
    });
    if (!metaRes.ok) throw new Error(`ProjectWise iTwin file metadata failed (${metaRes.status})`);
    const meta = (await metaRes.json()) as { _links?: { downloadUrl?: { href?: string } }; file?: { _links?: { downloadUrl?: { href?: string } } } };
    const dl = meta._links?.downloadUrl?.href ?? meta.file?._links?.downloadUrl?.href;
    if (!dl) throw new Error("No downloadable file URL returned by iTwin Storage.");
    const bin = await fetchImpl(applyRelayUrl(dl, config.corsRelayUrl), { redirect: "follow" });
    if (!bin.ok) throw new Error(`ProjectWise iTwin download failed (${bin.status})`);
    const etag = bin.headers.get("etag") ?? undefined;
    return { bytes: await bin.arrayBuffer(), ...(etag ? { etag } : {}) };
  }

  const repo = encodeURIComponent(projectId);
  const res = await fetchImpl(
    applyRelayUrl(`${base}/Repositories/${repo}/PW_WSG/Document/${encodeURIComponent(fileId)}/$file`, config.corsRelayUrl),
    { headers: { Authorization: auth }, redirect: "follow" },
  );
  if (!res.ok) throw new Error(`ProjectWise WSG download failed (${res.status})`);
  const etag = res.headers.get("etag") ?? undefined;
  return { bytes: await res.arrayBuffer(), ...(etag ? { etag } : {}) };
}

export async function writeProjectWise(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  bytes: Uint8Array,
  mime: string,
  expectedEtag?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ etag?: string }> {
  const base = config.baseUrl?.trim().replace(/\/+$/g, "");
  if (!base) throw new Error(`ProjectWise connection "${config.name}" requires a Base URL.`);
  if (isITwinStorageBase(base)) {
    throw new Error("Direct overwrite is not supported for iTwin Storage — use Save As or export a revision.");
  }
  const projectId = config.projectId?.trim();
  if (!projectId) throw new Error(`ProjectWise connection "${config.name}" requires a Datasource / Project ID.`);
  const auth = projectWiseAuthHeader(config, secret);
  const fileId = remotePath.replace(/^\/?(?:file:)?/, "");
  const headers: Record<string, string> = {
    Authorization: auth,
    "Content-Type": mime || "application/pdf",
  };
  if (expectedEtag) headers["If-Match"] = expectedEtag;
  const repo = encodeURIComponent(projectId);
  const res = await fetchImpl(
    applyRelayUrl(`${base}/Repositories/${repo}/PW_WSG/Document/${encodeURIComponent(fileId)}/$file`, config.corsRelayUrl),
    {
      method: "PUT",
      headers,
      body: bytes.slice().buffer as ArrayBuffer,
    },
  );
  if (res.status === 412) {
    throw new Error("ETag mismatch — ProjectWise document was modified remotely.");
  }
  if (!res.ok) throw new Error(`ProjectWise WSG upload failed (${res.status})`);
  const etag = res.headers.get("etag") ?? undefined;
  return { ...(etag ? { etag } : {}) };
}

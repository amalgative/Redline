import {
  applyRelayUrl,
  isOpenableCloudDoc,
  sortCloudEntries,
  type CloudConnectionConfig,
  type CloudEntry,
  type CloudSecret,
} from "./types";

const PROPFIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getcontentlength/>
    <d:getetag/>
    <d:getlastmodified/>
    <d:displayname/>
  </d:prop>
</d:propfind>`;

function davHeaders(config: CloudConnectionConfig, secret?: CloudSecret): Record<string, string> {
  const headers: Record<string, string> = {};
  if (secret?.token) {
    headers.Authorization = `Bearer ${secret.token}`;
  } else if (config.username || secret?.password) {
    const raw = `${config.username ?? ""}:${secret?.password ?? ""}`;
    const bytes = new TextEncoder().encode(raw);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
    headers.Authorization = `Basic ${btoa(bin)}`;
  }
  return headers;
}

function buildDavUrl(config: CloudConnectionConfig, remotePath: string): string {
  const base = (config.baseUrl ?? "").replace(/\/+$/g, "");
  if (!base) throw new Error(`Connection "${config.name}" is missing a WebDAV base URL.`);
  const root = (config.rootPath ?? "").replace(/\/+$/g, "");
  const cleanRemote = remotePath.startsWith("/") ? remotePath : `/${remotePath}`;
  const fullPath = `${root}${cleanRemote === "/" ? "" : cleanRemote}` || "/";
  const encoded = fullPath
    .split("/")
    .map((seg) => encodeURIComponent(decodeSafe(seg)))
    .join("/");
  return applyRelayUrl(`${base}${encoded.startsWith("/") ? encoded : `/${encoded}`}`, config.corsRelayUrl);
}

function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function tagText(xml: string, localName: string): string | undefined {
  const re = new RegExp(`<(?:[\\w-]+:)?${localName}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${localName}>`, "i");
  const m = re.exec(xml);
  return m ? m[1]!.replace(/<[^>]+>/g, "").trim() : undefined;
}

function hasCollectionType(xml: string): boolean {
  const rt = new RegExp(`<(?:[\\w-]+:)?resourcetype\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?resourcetype>`, "i").exec(xml);
  if (!rt) return false;
  return /<(?:[\w-]+:)?collection\b/i.test(rt[1]!);
}

/** Parse a WebDAV PROPFIND XML multistatus response into normalized entries. */
export function parseWebDavMultistatus(
  xml: string,
  baseUrl: string,
  requestedRemotePath: string,
): CloudEntry[] {
  const basePathname = (() => {
    try {
      return new URL(baseUrl).pathname.replace(/\/+$/g, "");
    } catch {
      return "";
    }
  })();

  const reqFull = `${basePathname}${requestedRemotePath === "/" ? "" : requestedRemotePath}`.replace(/\/+$/g, "") || "/";
  const blocks = [...xml.matchAll(/<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi)];
  const out: CloudEntry[] = [];

  for (const b of blocks) {
    const body = b[1]!;
    const rawHref = tagText(body, "href");
    if (!rawHref) continue;
    let hrefPath: string;
    try {
      hrefPath = rawHref.startsWith("http") ? new URL(rawHref).pathname : rawHref;
    } catch {
      hrefPath = rawHref;
    }
    const cleanHref = decodeSafe(hrefPath).replace(/\/+$/g, "") || "/";
    if (cleanHref === reqFull) continue; // skip self entry

    const isDir = hasCollectionType(body) || rawHref.endsWith("/");
    const segName = cleanHref.split("/").filter(Boolean).pop() ?? "";
    const name = tagText(body, "displayname") || segName;
    if (!name || (!isDir && !isOpenableCloudDoc(name))) continue;

    let remotePath = cleanHref;
    if (basePathname && remotePath.startsWith(basePathname)) {
      remotePath = remotePath.slice(basePathname.length) || "/";
    }
    if (!remotePath.startsWith("/")) remotePath = `/${remotePath}`;

    const size = Number.parseInt(tagText(body, "getcontentlength") ?? "0", 10) || 0;
    const etag = tagText(body, "getetag");
    const modifiedAt = tagText(body, "getlastmodified");

    out.push({
      name,
      path: remotePath,
      isDir,
      size: isDir ? 0 : size,
      ...(etag ? { etag } : {}),
      ...(modifiedAt ? { modifiedAt } : {}),
    });
  }
  return sortCloudEntries(out);
}

export async function listWebDav(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const url = buildDavUrl(config, remotePath.endsWith("/") ? remotePath : `${remotePath}/`);
  const res = await fetchImpl(url, {
    method: "PROPFIND",
    headers: {
      ...davHeaders(config, secret),
      Depth: "1",
      "Content-Type": "application/xml; charset=utf-8",
    },
    body: PROPFIND_BODY,
  });
  if (!res.ok) throw new Error(`WebDAV list failed (${res.status} ${res.statusText})`);
  const xml = await res.text();
  return parseWebDavMultistatus(xml, config.baseUrl ?? "", remotePath);
}

export async function readWebDav(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer; etag?: string }> {
  const res = await fetchImpl(buildDavUrl(config, remotePath), {
    method: "GET",
    headers: davHeaders(config, secret),
  });
  if (!res.ok) throw new Error(`WebDAV download failed (${res.status} ${res.statusText})`);
  const etag = res.headers.get("etag") ?? undefined;
  return { bytes: await res.arrayBuffer(), ...(etag ? { etag } : {}) };
}

export async function writeWebDav(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  bytes: Uint8Array,
  mime: string,
  etag?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ etag?: string }> {
  const headers: Record<string, string> = {
    ...davHeaders(config, secret),
    "Content-Type": mime || "application/pdf",
    ...(etag ? { "If-Match": etag } : {}),
  };
  const res = await fetchImpl(buildDavUrl(config, remotePath), {
    method: "PUT",
    headers,
    body: bytes.slice().buffer as ArrayBuffer,
  });
  if (res.status === 412) {
    throw new Error("Remote file changed since it was opened (ETag mismatch). Re-open or Save As a copy.");
  }
  if (!res.ok) throw new Error(`WebDAV save failed (${res.status} ${res.statusText})`);
  const nextEtag = res.headers.get("etag") ?? undefined;
  return nextEtag ? { etag: nextEtag } : {};
}

export async function testWebDav(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: boolean; detail: string }> {
  try {
    const res = await fetchImpl(buildDavUrl(config, "/"), {
      method: "PROPFIND",
      headers: {
        ...davHeaders(config, secret),
        Depth: "0",
        "Content-Type": "application/xml; charset=utf-8",
      },
      body: PROPFIND_BODY,
    });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status} ${res.statusText}` };
    return { ok: true, detail: "Connected via WebDAV." };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

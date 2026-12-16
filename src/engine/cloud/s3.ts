import {
  applyRelayUrl,
  isOpenableCloudDoc,
  sortCloudEntries,
  type CloudConnectionConfig,
  type CloudEntry,
  type CloudSecret,
} from "./types";

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < u.length; i++) out += u[i]!.toString(16).padStart(2, "0");
  return out;
}

async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice().buffer as ArrayBuffer);
  return toHex(digest);
}

async function hmac(key: Uint8Array, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey(
    "raw",
    key.slice().buffer as ArrayBuffer,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return new Uint8Array(sig);
}

export async function signS3Request(opts: {
  method: "GET" | "PUT" | "HEAD";
  url: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  payload: Uint8Array | string;
  extraHeaders?: Record<string, string>;
  now?: Date;
}): Promise<{ headers: Record<string, string> }> {
  const u = new URL(opts.url);
  const now = opts.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = await sha256Hex(opts.payload);

  const canonHeadersMap: Record<string, string> = {
    host: u.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (opts.sessionToken) canonHeadersMap["x-amz-security-token"] = opts.sessionToken;
  if (opts.extraHeaders) {
    for (const [k, v] of Object.entries(opts.extraHeaders)) {
      canonHeadersMap[k.toLowerCase()] = v.trim();
    }
  }

  const headerKeys = Object.keys(canonHeadersMap).sort();
  const canonicalHeaders = headerKeys.map((k) => `${k}:${canonHeadersMap[k]}\n`).join("");
  const signedHeaders = headerKeys.join(";");

  const queryPairs = [...u.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)] as const)
    .sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join("&");

  const canonicalRequest = [
    opts.method,
    u.pathname || "/",
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/${opts.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmac(new TextEncoder().encode(`AWS4${opts.secretAccessKey}`), dateStamp);
  const kRegion = await hmac(kDate, opts.region);
  const kService = await hmac(kRegion, "s3");
  const kSigning = await hmac(kService, "aws4_request");
  const signature = toHex(await hmac(kSigning, stringToSign));

  const outHeaders: Record<string, string> = {
    ...canonHeadersMap,
    Authorization: `AWS4-HMAC-SHA256 Credential=${opts.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  delete outHeaders.host;
  return { headers: outHeaders };
}

function s3ObjectUrl(config: CloudConnectionConfig, key: string, query = ""): string {
  const endpoint = (config.baseUrl ?? "https://s3.amazonaws.com").replace(/\/+$/g, "");
  const bucket = (config.bucket ?? "").trim();
  if (!bucket) throw new Error(`S3 connection "${config.name}" is missing a bucket name.`);
  const cleanKey = key.replace(/^\/+/g, "");
  const encodedKey = cleanKey
    .split("/")
    .filter(Boolean)
    .map((s) => encodeURIComponent(s))
    .join("/");
  return `${endpoint}/${encodeURIComponent(bucket)}${encodedKey ? `/${encodedKey}` : ""}${query ? `?${query}` : ""}`;
}

function prefixFor(config: CloudConnectionConfig, remotePath: string): string {
  const root = (config.rootPath ?? "").replace(/^\/+|\/+$/g, "");
  const sub = remotePath.replace(/^\/+|\/+$/g, "");
  const joined = [root, sub].filter(Boolean).join("/");
  return joined ? `${joined}/` : "";
}

function tagAll(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
  return [...xml.matchAll(re)].map((m) => m[1]!.trim());
}

function tagOne(xml: string, tag: string): string | undefined {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`);
  const m = re.exec(xml);
  return m ? m[1]!.trim() : undefined;
}

export function parseS3ListXml(xml: string, requestedPrefix: string): CloudEntry[] {
  const entries: CloudEntry[] = [];
  for (const cp of tagAll(xml, "CommonPrefixes")) {
    const p = tagOne(cp, "Prefix");
    if (!p || p === requestedPrefix) continue;
    const trimmed = p.replace(/\/+$/g, "");
    const name = trimmed.split("/").pop() ?? trimmed;
    entries.push({ name, path: `/${trimmed}`, isDir: true, size: 0 });
  }
  for (const obj of tagAll(xml, "Contents")) {
    const key = tagOne(obj, "Key");
    if (!key || key === requestedPrefix || key.endsWith("/")) continue;
    const name = key.split("/").pop() ?? key;
    if (!isOpenableCloudDoc(name)) continue;
    const size = Number.parseInt(tagOne(obj, "Size") ?? "0", 10) || 0;
    const etag = tagOne(obj, "ETag")?.replace(/&quot;/g, '"');
    const modifiedAt = tagOne(obj, "LastModified");
    entries.push({
      name,
      path: `/${key}`,
      isDir: false,
      size,
      ...(etag ? { etag } : {}),
      ...(modifiedAt ? { modifiedAt } : {}),
    });
  }
  return sortCloudEntries(entries);
}

function requireS3Creds(config: CloudConnectionConfig, secret?: CloudSecret): { accessKeyId: string; secretAccessKey: string } {
  if (!secret?.accessKeyId || !secret?.secretAccessKey) {
    throw new Error(`Enter S3 Access Key ID & Secret Access Key for "${config.name}" first.`);
  }
  return { accessKeyId: secret.accessKeyId, secretAccessKey: secret.secretAccessKey };
}

export async function listS3(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CloudEntry[]> {
  const creds = requireS3Creds(config, secret);
  const prefix = prefixFor(config, remotePath);
  const qs = `list-type=2&delimiter=${encodeURIComponent("/")}${prefix ? `&prefix=${encodeURIComponent(prefix)}` : ""}`;
  const rawUrl = s3ObjectUrl(config, "", qs);
  const { headers } = await signS3Request({
    method: "GET",
    url: rawUrl,
    region: config.region || "us-east-1",
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    sessionToken: secret?.sessionToken,
    payload: "",
  });
  const res = await fetchImpl(applyRelayUrl(rawUrl, config.corsRelayUrl), { method: "GET", headers });
  if (!res.ok) throw new Error(`S3 list failed (${res.status} ${res.statusText})`);
  return parseS3ListXml(await res.text(), prefix);
}

export async function readS3(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ bytes: ArrayBuffer; etag?: string }> {
  const creds = requireS3Creds(config, secret);
  const rawUrl = s3ObjectUrl(config, remotePath);
  const { headers } = await signS3Request({
    method: "GET",
    url: rawUrl,
    region: config.region || "us-east-1",
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    sessionToken: secret?.sessionToken,
    payload: "",
  });
  const res = await fetchImpl(applyRelayUrl(rawUrl, config.corsRelayUrl), { method: "GET", headers });
  if (!res.ok) throw new Error(`S3 download failed (${res.status} ${res.statusText})`);
  const etag = res.headers.get("etag") ?? undefined;
  return { bytes: await res.arrayBuffer(), ...(etag ? { etag } : {}) };
}

export async function writeS3(
  config: CloudConnectionConfig,
  secret: CloudSecret | undefined,
  remotePath: string,
  bytes: Uint8Array,
  mime: string,
  etag?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ etag?: string }> {
  const creds = requireS3Creds(config, secret);
  const rawUrl = s3ObjectUrl(config, remotePath);
  const extra: Record<string, string> = { "content-type": mime || "application/pdf" };
  if (etag) extra["if-match"] = etag;
  const { headers } = await signS3Request({
    method: "PUT",
    url: rawUrl,
    region: config.region || "us-east-1",
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    sessionToken: secret?.sessionToken,
    payload: bytes,
    extraHeaders: extra,
  });
  const res = await fetchImpl(applyRelayUrl(rawUrl, config.corsRelayUrl), {
    method: "PUT",
    headers,
    body: bytes.slice().buffer as ArrayBuffer,
  });
  if (res.status === 412) {
    throw new Error("Remote S3 object changed since open (ETag mismatch).");
  }
  if (!res.ok) throw new Error(`S3 save failed (${res.status} ${res.statusText})`);
  const next = res.headers.get("etag") ?? undefined;
  return next ? { etag: next } : {};
}

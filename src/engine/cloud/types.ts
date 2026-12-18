export type CloudProviderKind =
  | "webdav"
  | "s3"
  | "gdrive"
  | "onedrive"
  | "dropbox"
  | "procore"
  | "acc"
  | "box"
  | "projectwise";

export const CLOUD_PROVIDER_LABELS: Record<CloudProviderKind, string> = {
  webdav: "WebDAV / Nextcloud / SharePoint DAV",
  s3: "S3-Compatible (AWS / R2 / MinIO / B2)",
  gdrive: "Google Drive",
  onedrive: "OneDrive / SharePoint (Graph)",
  dropbox: "Dropbox",
  procore: "Procore Documents",
  acc: "Autodesk Construction Cloud (ACC)",
  box: "Box",
  projectwise: "ProjectWise (WSG / iTwin)",
};

/**
 * Non-secret connection metadata safe to persist in `settings.cloudConnections`.
 * Credentials, passwords, OAuth tokens, and secret keys MUST NEVER be placed here.
 */
export interface CloudConnectionConfig {
  id: string;
  name: string;
  kind: CloudProviderKind;
  baseUrl?: string;
  bucket?: string;
  region?: string;
  rootPath?: string;
  username?: string;
  projectId?: string;
  corsRelayUrl?: string;
}

/**
 * Ephemeral credentials held strictly in memory (or explicit opt-in sessionStorage).
 */
export interface CloudSecret {
  token?: string;
  password?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  sessionToken?: string;
}

export interface CloudEntry {
  name: string;
  /** Remote path/key inside the provider (normalized `/...` or key). */
  path: string;
  isDir: boolean;
  size: number;
  modifiedAt?: string;
  etag?: string;
}

export function applyRelayUrl(targetUrl: string, corsRelayUrl?: string): string {
  const relay = corsRelayUrl?.trim();
  if (!relay) return targetUrl;
  const sep = relay.includes("?") ? "&" : "?";
  return `${relay}${sep}url=${encodeURIComponent(targetUrl)}`;
}

export function isOpenableCloudDoc(name: string): boolean {
  return /\.(pdf|amed)$/i.test(name);
}

export function sortCloudEntries(entries: readonly CloudEntry[]): CloudEntry[] {
  return [...entries].sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}

export function joinRemotePath(base: string, child: string): string {
  const cleanChild = child.replace(/^\/+|\/+$/g, "");
  if (!cleanChild) return base || "/";
  const cleanBase = base.replace(/\/+$/g, "");
  if (!cleanBase || cleanBase === "/") return `/${cleanChild}`;
  return `${cleanBase}/${cleanChild}`;
}

export function parentRemotePath(remotePath: string): string | null {
  const trimmed = remotePath.replace(/\/+$/g, "");
  if (!trimmed || trimmed === "/") return null;
  const slash = trimmed.lastIndexOf("/");
  if (slash <= 0) return "/";
  return trimmed.slice(0, slash) || "/";
}

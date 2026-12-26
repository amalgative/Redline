/**
 * Shared `.amproj` project workspace manifest (`amalgative.project.v1`).
 *
 * Unifies Redline Sets (`.amset`), PDFs, Draft CAD/BIM files (`.ambd`/`.amdr`),
 * Sequence schedules (`.amsq`), Record/Build packages, and Cloud Plan Room /
 * Huddle links under one portable JSON manifest.
 */

import type { CloudProject, CloudProjectLink } from "../../ipc/cloudClient";

export const AMPROJ_SCHEMA = "amalgative.project.v1" as const;
export const AMPROJ_EXTENSION = "amproj" as const;

export type AmprojAssetKind =
  | "redline-set"
  | "redline-pdf"
  | "draft-bim"
  | "draft-cad"
  | "sequence-schedule"
  | "record-doc"
  | "build-package"
  | "cloud-planroom"
  | "cloud-huddle";

export interface AmprojAsset {
  id: string;
  kind: AmprojAssetKind;
  name: string;
  /** Local filesystem path (desktop) or relative project path. */
  path?: string;
  /** Cloud or companion app URL / room identifier. */
  url?: string;
  roomId?: string;
  code?: string;
  serverUrl?: string;
  addedAt: number;
  notes?: string;
}

export interface AmprojActivityEntry {
  id: string;
  ts: number;
  app: "redline" | "draft" | "sequence" | "record" | "build" | "cloud";
  summary: string;
  actor?: string;
  assetId?: string;
}

export interface AmprojManifest {
  schema: typeof AMPROJ_SCHEMA;
  id: string;
  name: string;
  number?: string;
  cloudOrgId?: string;
  cloudProjectId?: string;
  serverUrl?: string;
  updatedAt: number;
  assets: AmprojAsset[];
  activity: AmprojActivityEntry[];
}

const VALID_KINDS = new Set<AmprojAssetKind>([
  "redline-set",
  "redline-pdf",
  "draft-bim",
  "draft-cad",
  "sequence-schedule",
  "record-doc",
  "build-package",
  "cloud-planroom",
  "cloud-huddle",
]);

const VALID_APPS = new Set<AmprojActivityEntry["app"]>([
  "redline",
  "draft",
  "sequence",
  "record",
  "build",
  "cloud",
]);

const MAX_ACTIVITY = 200;

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createAmprojManifest(opts: {
  name: string;
  number?: string;
  serverUrl?: string;
  now?: number;
}): AmprojManifest {
  const ts = opts.now ?? Date.now();
  return {
    schema: AMPROJ_SCHEMA,
    id: makeId("proj"),
    name: opts.name.trim() || "Untitled Project",
    ...(opts.number?.trim() ? { number: opts.number.trim() } : {}),
    ...(opts.serverUrl?.trim() ? { serverUrl: opts.serverUrl.trim() } : {}),
    updatedAt: ts,
    assets: [],
    activity: [
      {
        id: makeId("act"),
        ts,
        app: "redline",
        summary: `Created project workspace "${opts.name.trim() || "Untitled Project"}"`,
      },
    ],
  };
}

export function serializeAmproj(manifest: AmprojManifest): string {
  return JSON.stringify(manifest, null, 2);
}

export function parseAmproj(raw: string): AmprojManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.schema !== AMPROJ_SCHEMA) return null;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;

  const assets: AmprojAsset[] = [];
  if (Array.isArray(obj.assets)) {
    for (const item of obj.assets) {
      if (!item || typeof item !== "object") continue;
      const a = item as Record<string, unknown>;
      if (typeof a.id !== "string" || typeof a.name !== "string") continue;
      if (typeof a.kind !== "string" || !VALID_KINDS.has(a.kind as AmprojAssetKind)) continue;
      assets.push({
        id: a.id,
        kind: a.kind as AmprojAssetKind,
        name: a.name,
        ...(typeof a.path === "string" ? { path: a.path } : {}),
        ...(typeof a.url === "string" ? { url: a.url } : {}),
        ...(typeof a.roomId === "string" ? { roomId: a.roomId } : {}),
        ...(typeof a.code === "string" ? { code: a.code } : {}),
        ...(typeof a.serverUrl === "string" ? { serverUrl: a.serverUrl } : {}),
        addedAt: typeof a.addedAt === "number" && Number.isFinite(a.addedAt) ? a.addedAt : Date.now(),
        ...(typeof a.notes === "string" ? { notes: a.notes } : {}),
      });
    }
  }

  const activity: AmprojActivityEntry[] = [];
  if (Array.isArray(obj.activity)) {
    for (const item of obj.activity) {
      if (!item || typeof item !== "object") continue;
      const e = item as Record<string, unknown>;
      if (typeof e.id !== "string" || typeof e.summary !== "string") continue;
      const app = typeof e.app === "string" && VALID_APPS.has(e.app as AmprojActivityEntry["app"])
        ? (e.app as AmprojActivityEntry["app"])
        : "redline";
      activity.push({
        id: e.id,
        ts: typeof e.ts === "number" && Number.isFinite(e.ts) ? e.ts : Date.now(),
        app,
        summary: e.summary,
        ...(typeof e.actor === "string" ? { actor: e.actor } : {}),
        ...(typeof e.assetId === "string" ? { assetId: e.assetId } : {}),
      });
    }
  }

  return {
    schema: AMPROJ_SCHEMA,
    id: typeof obj.id === "string" && obj.id.trim() ? obj.id : makeId("proj"),
    name: obj.name.trim(),
    ...(typeof obj.number === "string" && obj.number.trim() ? { number: obj.number.trim() } : {}),
    ...(typeof obj.cloudOrgId === "string" ? { cloudOrgId: obj.cloudOrgId } : {}),
    ...(typeof obj.cloudProjectId === "string" ? { cloudProjectId: obj.cloudProjectId } : {}),
    ...(typeof obj.serverUrl === "string" ? { serverUrl: obj.serverUrl } : {}),
    updatedAt: typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
    assets,
    activity: activity.slice(-MAX_ACTIVITY),
  };
}

export function upsertAmprojAsset(
  manifest: AmprojManifest,
  asset: Omit<AmprojAsset, "id" | "addedAt"> & { id?: string; addedAt?: number },
  now = Date.now(),
): AmprojManifest {
  const matchIdx = manifest.assets.findIndex((existing) => {
    if (asset.id && existing.id === asset.id) return true;
    if (existing.kind !== asset.kind) return false;
    if (asset.path && existing.path === asset.path) return true;
    if (asset.roomId && existing.roomId === asset.roomId) return true;
    if (asset.url && existing.url === asset.url) return true;
    return false;
  });

  const nextAsset: AmprojAsset =
    matchIdx >= 0
      ? { ...manifest.assets[matchIdx]!, ...asset, id: manifest.assets[matchIdx]!.id, addedAt: manifest.assets[matchIdx]!.addedAt }
      : {
          ...asset,
          id: asset.id ?? makeId("asset"),
          addedAt: asset.addedAt ?? now,
        };

  const assets =
    matchIdx >= 0
      ? manifest.assets.map((a, i) => (i === matchIdx ? nextAsset : a))
      : [...manifest.assets, nextAsset];

  return {
    ...manifest,
    updatedAt: now,
    assets,
  };
}

export function removeAmprojAsset(manifest: AmprojManifest, assetId: string, now = Date.now()): AmprojManifest {
  return {
    ...manifest,
    updatedAt: now,
    assets: manifest.assets.filter((a) => a.id !== assetId),
  };
}

export function appendAmprojActivity(
  manifest: AmprojManifest,
  entry: Omit<AmprojActivityEntry, "id" | "ts"> & { id?: string; ts?: number },
): AmprojManifest {
  const ts = entry.ts ?? Date.now();
  const next: AmprojActivityEntry = {
    ...entry,
    id: entry.id ?? makeId("act"),
    ts,
  };
  return {
    ...manifest,
    updatedAt: ts,
    activity: [...manifest.activity, next].slice(-MAX_ACTIVITY),
  };
}

function mapCloudLinkKind(kind: CloudProjectLink["kind"]): AmprojAssetKind {
  switch (kind) {
    case "planroom":
      return "cloud-planroom";
    case "huddle":
      return "cloud-huddle";
    case "draft_space":
      return "draft-cad";
    case "sequence_room":
      return "sequence-schedule";
    case "mail_thread":
      return "record-doc";
    case "record_job":
      return "record-doc";
  }
}

export function mergeCloudProjectIntoAmproj(
  manifest: AmprojManifest,
  project: CloudProject,
  links: readonly CloudProjectLink[],
  serverUrl?: string,
  now = Date.now(),
): AmprojManifest {
  let next: AmprojManifest = {
    ...manifest,
    cloudProjectId: project.id,
    ...(project.orgId ? { cloudOrgId: project.orgId } : {}),
    ...(serverUrl ? { serverUrl } : {}),
    updatedAt: now,
  };
  for (const link of links) {
    next = upsertAmprojAsset(
      next,
      {
        id: `cloud-${link.kind}-${link.resourceId}`,
        kind: mapCloudLinkKind(link.kind),
        name: link.label || `${link.kind} (${link.resourceId})`,
        roomId: link.resourceId,
        ...(serverUrl ? { serverUrl } : {}),
      },
      now,
    );
  }
  return appendAmprojActivity(next, {
    app: "cloud",
    ts: now,
    summary: `Synced ${links.length} link${links.length === 1 ? "" : "s"} from Cloud project "${project.name}"`,
  });
}

export function buildAmprojJumpUrl(asset: AmprojAsset, manifest?: AmprojManifest | null): string | null {
  if (asset.url && /^https?:\/\//i.test(asset.url)) return asset.url;
  const server = asset.serverUrl || manifest?.serverUrl || "";
  const qs = new URLSearchParams();
  if (server) qs.set("server", server);
  if (asset.roomId) qs.set("roomId", asset.roomId);
  if (asset.code) qs.set("code", asset.code);
  if (asset.name) qs.set("name", asset.name);
  const query = qs.toString();

  switch (asset.kind) {
    case "draft-bim":
    case "draft-cad":
      return `amalgative-draft://open${query ? `?${query}` : ""}`;
    case "sequence-schedule":
      return `amalgative-sequence://open${query ? `?${query}` : ""}`;
    case "record-doc":
      return `amalgative-record://open${query ? `?${query}` : ""}`;
    case "build-package":
      return `amalgative-build://open${query ? `?${query}` : ""}`;
    case "cloud-planroom":
      return `amalgative-redline://planroom${query ? `?${query}` : ""}`;
    case "cloud-huddle":
      return `amalgative-redline://huddle${query ? `?${query}` : ""}`;
    default:
      return null;
  }
}

export function amprojAppBadge(kind: AmprojAssetKind): string {
  switch (kind) {
    case "redline-set":
      return "SET";
    case "redline-pdf":
      return "PDF";
    case "draft-bim":
      return "BIM";
    case "draft-cad":
      return "DRAFT";
    case "sequence-schedule":
      return "SEQ";
    case "record-doc":
      return "REC";
    case "build-package":
      return "BUILD";
    case "cloud-planroom":
      return "ROOM";
    case "cloud-huddle":
      return "HUDDLE";
  }
}

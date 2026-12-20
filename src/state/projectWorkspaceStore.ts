import { create } from "zustand";
import {
  appendAmprojActivity,
  createAmprojManifest,
  mergeCloudProjectIntoAmproj,
  parseAmproj,
  removeAmprojAsset,
  serializeAmproj,
  upsertAmprojAsset,
  type AmprojActivityEntry,
  type AmprojAsset,
  type AmprojManifest,
} from "../engine/interop/amproj";
import type { CloudProject, CloudProjectLink } from "../ipc/cloudClient";

const STORAGE_KEY = "amed.projectWorkspace.v1";

interface PersistedWorkspace {
  manifest: AmprojManifest | null;
  filePath: string | null;
}

function loadInitial(): PersistedWorkspace {
  try {
    const raw = typeof localStorage !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return { manifest: null, filePath: null };
    const parsed = JSON.parse(raw) as { manifest?: unknown; filePath?: unknown };
    const manifest = parsed.manifest ? parseAmproj(JSON.stringify(parsed.manifest)) : null;
    return {
      manifest,
      filePath: typeof parsed.filePath === "string" ? parsed.filePath : null,
    };
  } catch {
    return { manifest: null, filePath: null };
  }
}

function persist(manifest: AmprojManifest | null, filePath: string | null): void {
  try {
    if (typeof localStorage === "undefined") return;
    if (!manifest) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ manifest: JSON.parse(serializeAmproj(manifest)), filePath }));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

interface ProjectWorkspaceState {
  manifest: AmprojManifest | null;
  filePath: string | null;
  dirty: boolean;
  newProject: (opts: { name: string; number?: string; serverUrl?: string }) => AmprojManifest;
  loadManifest: (manifest: AmprojManifest, filePath?: string | null) => void;
  addAsset: (asset: Omit<AmprojAsset, "id" | "addedAt"> & { id?: string; addedAt?: number }) => void;
  removeAsset: (assetId: string) => void;
  syncCloudLinks: (project: CloudProject, links: readonly CloudProjectLink[], serverUrl?: string) => void;
  logActivity: (entry: Omit<AmprojActivityEntry, "id" | "ts"> & { id?: string; ts?: number }) => void;
  markSaved: (filePath?: string | null) => void;
  closeProject: () => void;
}

const init = loadInitial();

export const useProjectWorkspaceStore = create<ProjectWorkspaceState>((set, get) => ({
  manifest: init.manifest,
  filePath: init.filePath,
  dirty: false,

  newProject: (opts) => {
    const manifest = createAmprojManifest(opts);
    persist(manifest, null);
    set({ manifest, filePath: null, dirty: true });
    return manifest;
  },

  loadManifest: (manifest, filePath = null) => {
    persist(manifest, filePath);
    set({ manifest, filePath, dirty: false });
  },

  addAsset: (asset) => {
    const cur = get().manifest;
    if (!cur) return;
    const next = appendAmprojActivity(upsertAmprojAsset(cur, asset), {
      app: asset.kind.startsWith("draft") ? "draft" : asset.kind === "sequence-schedule" ? "sequence" : asset.kind.startsWith("cloud") ? "cloud" : "redline",
      summary: `Linked ${asset.name}`,
    });
    persist(next, get().filePath);
    set({ manifest: next, dirty: true });
  },

  removeAsset: (assetId) => {
    const cur = get().manifest;
    if (!cur) return;
    const next = removeAmprojAsset(cur, assetId);
    persist(next, get().filePath);
    set({ manifest: next, dirty: true });
  },

  syncCloudLinks: (project, links, serverUrl) => {
    const cur = get().manifest ?? createAmprojManifest({ name: project.name, serverUrl });
    const next = mergeCloudProjectIntoAmproj(cur, project, links, serverUrl);
    persist(next, get().filePath);
    set({ manifest: next, dirty: true });
  },

  logActivity: (entry) => {
    const cur = get().manifest;
    if (!cur) return;
    const next = appendAmprojActivity(cur, entry);
    persist(next, get().filePath);
    set({ manifest: next, dirty: true });
  },

  markSaved: (filePath) => {
    const cur = get().manifest;
    const nextPath = filePath !== undefined ? filePath : get().filePath;
    persist(cur, nextPath);
    set({ filePath: nextPath, dirty: false });
  },

  closeProject: () => {
    persist(null, null);
    set({ manifest: null, filePath: null, dirty: false });
  },
}));

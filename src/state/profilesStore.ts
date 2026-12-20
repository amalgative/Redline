import { create } from "zustand";
import { parseSettings, type UserSettings } from "../engine/settings/schema";
import { ROLE_PRESETS, applyViewLayout, type WorkspaceView } from "../engine/settings/rolePresets";
import { useLayoutStore } from "./layoutStore";
import { useSettingsStore } from "./settingsStore";

/** Bounds for a desktop detached pop-out window (physical/logical px). */
export interface PopoutWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

/** Dockview drawer state captured by the shell bridge. */
interface ProfileDockSnapshot {
  openPanels: string[];
  drawerWidth?: number;
  drawerWidths?: Record<string, number>;
  activePanels?: Partial<Record<"left" | "right", string>>;
}

/** Bridge registered by `App.tsx` so `profilesStore` stays testable without React/Dockview. */
interface ProfileDockBridge {
  capture: () => ProfileDockSnapshot;
  apply: (dock: ProfileDockSnapshot) => void;
}

/**
 * Serializable snapshot of layoutStore + open dockview drawer state captured
 * alongside {@link UserSettings} inside a full workspace profile.
 */
interface ProfileWorkspace {
  markupsCollapsed: boolean;
  markupsHeight: number;
  pagesThumbSize: number;
  markupColVis: Record<string, boolean>;
  markupColOrder: string[];
  markupColWidths?: Record<string, number>;
  markupsSortCol: string | null;
  markupsSortDir: 1 | -1;
  markupsGroupBy: string | null;
  openPanels: string[];
  drawerWidth?: number;
  drawerWidths?: Record<string, number>;
  activePanels?: Partial<Record<"left" | "right", string>>;
  popoutBounds?: PopoutWindowBounds;
}

/** Built-in starter workspace profile preset definition (creates a saved Profile snapshot). */
export interface StarterWorkspacePreset {
  id: string;
  name: string;
  description: string;
  workspace: Omit<ProfileWorkspace, "markupColVis" | "markupColOrder" | "markupsSortCol" | "markupsSortDir" | "markupsGroupBy">;
}

/** Five ready-to-save starter workspace layouts tailored to core AEC workflows. */
export const STARTER_WORKSPACE_PRESETS: readonly StarterWorkspacePreset[] = [
  {
    id: "review",
    name: "Review",
    description: "Pages + Bookmarks on the left, Properties + Markups List open for drawing review.",
    workspace: { openPanels: ["pages", "bookmarks", "properties"], activePanels: { left: "pages", right: "properties" }, drawerWidth: 260, markupsCollapsed: false, markupsHeight: 240, pagesThumbSize: 120 },
  },
  {
    id: "takeoff",
    name: "Takeoff",
    description: "Takeoff Hanger + Measurements open with expanded Markups List for estimating.",
    workspace: { openPanels: ["takeoff-hanger", "measurements"], activePanels: { left: "takeoff-hanger", right: "measurements" }, drawerWidth: 280, markupsCollapsed: false, markupsHeight: 290, pagesThumbSize: 100 },
  },
  {
    id: "field",
    name: "Field",
    description: "Flags & Punch List + Field Media with compact bottom sheet for tablet/site use.",
    workspace: { openPanels: ["flags", "field-media"], activePanels: { left: "flags" }, drawerWidth: 280, markupsCollapsed: true, markupsHeight: 200, pagesThumbSize: 110 },
  },
  {
    id: "bim",
    name: "BIM",
    description: "3D Model + Spaces + Layers ready for 2D/3D coordination.",
    workspace: { openPanels: ["3d-model", "spaces", "layers"], activePanels: { left: "layers", right: "3d-model" }, drawerWidth: 340, markupsCollapsed: true, markupsHeight: 220, pagesThumbSize: 100 },
  },
  {
    id: "qaqc",
    name: "QA/QC",
    description: "Compare & Overlay + Forms + Redaction + Signatures for quality checks.",
    workspace: { openPanels: ["compare", "forms", "redaction", "signatures"], activePanels: { left: "compare" }, drawerWidth: 290, markupsCollapsed: false, markupsHeight: 240, pagesThumbSize: 100 },
  },
];

/**
 * A workspace profile: a named snapshot of the whole {@link UserSettings}
 * template (theme, layout edges, toolbar/activity-bar config, units, defaults,
 * …) PLUS the workspace layout state (Markups List height/collapse/columns/
 * sort/grouping, Pages thumbnail size, open dockview side drawers, and drawer
 * width). Applying one restores the full workspace setup so users can switch
 * complete setups on the fly (spec §23 role workspaces build on this).
 */
export interface Profile {
  id: string;
  name: string;
  settings: UserSettings;
  workspace?: ProfileWorkspace;
}

/** Serialized shape persisted to disk (profiles.json). */
export interface ProfilesFile {
  profiles: Profile[];
  activeProfileId: string | null;
}

interface ProfilesStore {
  profiles: Profile[];
  /** The last-applied / last-saved profile (may be stale if settings changed). */
  activeProfileId: string | null;
  /** Save one of the built-in starter workspace presets as a full Profile and apply it. */
  saveStarterPreset: (presetId: string) => Profile | null;
  /** Snapshot the current settings as a new profile and make it active. */
  saveCurrent: (name: string) => Profile;
  /** Overwrite an existing profile with the current settings. */
  overwrite: (id: string) => void;
  /** Apply a profile's settings to the live template. */
  apply: (id: string) => void;
  rename: (id: string, name: string) => void;
  remove: (id: string) => void;
  /** Replace the whole store from a loaded file (boot hydrate). */
  hydrate: (file: ProfilesFile) => void;

  /* ── §23 role workspaces — a SECOND, different axis. See the note below. ── */

  /**
   * The five built-in role views plus whatever the `.amedprofile` registry
   * found. ⚠ NOT persisted: the presets are code and the discovered ones are
   * files on disk, so writing them into `profiles.json` would make a third copy
   * that can disagree with both.
   */
  registry: WorkspaceView[];
  /** One line per file the registry refused. ⚠ Shown in the Creator, not swallowed. */
  registryWarnings: string[];
  /** The last role view applied, or null. ⚠ Also not persisted — see `applyView`. */
  activeViewId: string | null;
  /** Replace the registry after a scan. */
  setRegistry: (views: WorkspaceView[], warnings: string[]) => void;
  /** Merge a role view's layout over the live settings. */
  applyView: (id: string) => void;
  /** Add or replace one view in the in-memory registry (the Creator's Save). */
  upsertView: (view: WorkspaceView) => void;
  /** Remove a custom (non-preset) view from the in-memory registry. */
  deleteView: (id: string) => void;
}

let dockBridge: ProfileDockBridge | null = null;

/**
 * Register the live Dockview drawer capture/apply bridge (called by `App.tsx`).
 * Returns a cleanup callback that clears the bridge only if still current.
 */
export function registerProfileDockBridge(bridge: ProfileDockBridge | null): () => void {
  dockBridge = bridge;
  return () => {
    if (dockBridge === bridge) dockBridge = null;
  };
}

const snapshot = (): UserSettings =>
  // Deep-clone through the schema so a profile is decoupled from live edits.
  parseSettings(JSON.parse(JSON.stringify(useSettingsStore.getState().settings)));

function sanitizeDrawerWidths(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = Math.round(Math.max(120, Math.min(720, v)));
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeActivePanels(raw: unknown): Partial<Record<"left" | "right", string>> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const out: Partial<Record<"left" | "right", string>> = {};
  if (typeof obj.left === "string" && obj.left) out.left = obj.left;
  if (typeof obj.right === "string" && obj.right) out.right = obj.right;
  return out.left || out.right ? out : undefined;
}

function sanitizeColWidths(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = Math.round(v);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

const snapshotWorkspace = (): ProfileWorkspace => {
  const l = useLayoutStore.getState();
  const dock = dockBridge?.capture();
  const openPanels = Array.isArray(dock?.openPanels)
    ? dock.openPanels.filter((id): id is string => typeof id === "string")
    : [];
  const drawerWidth =
    typeof dock?.drawerWidth === "number" && Number.isFinite(dock.drawerWidth) && dock.drawerWidth > 0
      ? Math.round(dock.drawerWidth)
      : undefined;
  const drawerWidths = sanitizeDrawerWidths(dock?.drawerWidths);
  const activePanels = sanitizeActivePanels(dock?.activePanels);
  const markupColWidths = sanitizeColWidths(l.markupColWidths);
  return {
    markupsCollapsed: l.markupsCollapsed,
    markupsHeight: l.markupsHeight,
    pagesThumbSize: l.pagesThumbSize,
    markupColVis: { ...l.markupColVis },
    markupColOrder: [...l.markupColOrder],
    ...(markupColWidths ? { markupColWidths } : {}),
    markupsSortCol: l.markupsSortCol,
    markupsSortDir: l.markupsSortDir,
    markupsGroupBy: l.markupsGroupBy,
    openPanels: [...openPanels],
    ...(drawerWidth !== undefined ? { drawerWidth } : {}),
    ...(drawerWidths ? { drawerWidths } : {}),
    ...(activePanels ? { activePanels } : {}),
  };
};

const applyWorkspace = (workspace: ProfileWorkspace | undefined): void => {
  if (!workspace || typeof workspace !== "object") return;
  const layout = useLayoutStore.getState();
  if (typeof workspace.markupsCollapsed === "boolean") {
    layout.setMarkupsCollapsed(workspace.markupsCollapsed);
  }
  if (typeof workspace.markupsHeight === "number" && Number.isFinite(workspace.markupsHeight)) {
    layout.setMarkupsHeight(workspace.markupsHeight);
  }
  if (typeof workspace.pagesThumbSize === "number" && Number.isFinite(workspace.pagesThumbSize)) {
    layout.setPagesThumbSize(workspace.pagesThumbSize);
  }

  const colVis: Record<string, boolean> = {};
  if (workspace.markupColVis && typeof workspace.markupColVis === "object" && !Array.isArray(workspace.markupColVis)) {
    for (const [k, v] of Object.entries(workspace.markupColVis)) {
      if (typeof v === "boolean") colVis[k] = v;
    }
  }
  const colOrder = Array.isArray(workspace.markupColOrder)
    ? workspace.markupColOrder.filter((id): id is string => typeof id === "string")
    : [];
  const sortCol = typeof workspace.markupsSortCol === "string" ? workspace.markupsSortCol : null;
  const sortDir: 1 | -1 = workspace.markupsSortDir === -1 ? -1 : 1;
  const groupBy = typeof workspace.markupsGroupBy === "string" ? workspace.markupsGroupBy : null;
  const colWidths = sanitizeColWidths(workspace.markupColWidths);
  layout.applyMarkupArrangement({
    colVis,
    colOrder,
    sortCol,
    sortDir,
    groupBy,
    ...(colWidths ? { colWidths } : {}),
  });

  const openPanels = Array.isArray(workspace.openPanels)
    ? workspace.openPanels.filter((id): id is string => typeof id === "string")
    : [];
  const drawerWidth =
    typeof workspace.drawerWidth === "number" && Number.isFinite(workspace.drawerWidth) && workspace.drawerWidth > 0
      ? Math.round(workspace.drawerWidth)
      : undefined;
  const drawerWidths = sanitizeDrawerWidths(workspace.drawerWidths);
  const activePanels = sanitizeActivePanels(workspace.activePanels);
  dockBridge?.apply({
    openPanels,
    ...(drawerWidth !== undefined ? { drawerWidth } : {}),
    ...(drawerWidths ? { drawerWidths } : {}),
    ...(activePanels ? { activePanels } : {}),
  });
};

export const useProfilesStore = create<ProfilesStore>((set, get) => ({
  profiles: [],
  activeProfileId: null,
  saveStarterPreset: (presetId) => {
    const preset = STARTER_WORKSPACE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return null;
    const base = snapshotWorkspace();
    const profile: Profile = {
      id: crypto.randomUUID(),
      name: preset.name,
      settings: snapshot(),
      workspace: {
        ...base,
        ...preset.workspace,
        openPanels: [...preset.workspace.openPanels],
        ...(preset.workspace.activePanels ? { activePanels: { ...preset.workspace.activePanels } } : {}),
      },
    };
    set((s) => ({ profiles: [...s.profiles, profile], activeProfileId: profile.id }));
    applyWorkspace(profile.workspace);
    return profile;
  },
  saveCurrent: (name) => {
    const profile: Profile = {
      id: crypto.randomUUID(),
      name: name.trim() || "Untitled",
      settings: snapshot(),
      workspace: snapshotWorkspace(),
    };
    set((s) => ({ profiles: [...s.profiles, profile], activeProfileId: profile.id }));
    return profile;
  },
  overwrite: (id) =>
    set((s) => ({
      profiles: s.profiles.map((p) =>
        p.id === id ? { ...p, settings: snapshot(), workspace: snapshotWorkspace() } : p,
      ),
      activeProfileId: id,
    })),
  apply: (id) => {
    const profile = get().profiles.find((p) => p.id === id);
    if (!profile) return;
    // Re-parse so an older snapshot fills in any settings added since it was saved.
    // Applied before `applyWorkspace` so `App.tsx`'s settings layout subscription
    // updates rail/drawer edges before drawer panels open.
    useSettingsStore.getState().setSettings(parseSettings(profile.settings));
    applyWorkspace(profile.workspace);
    set({ activeProfileId: id });
  },
  rename: (id, name) =>
    set((s) => ({ profiles: s.profiles.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p)) })),
  remove: (id) =>
    set((s) => ({
      profiles: s.profiles.filter((p) => p.id !== id),
      activeProfileId: s.activeProfileId === id ? null : s.activeProfileId,
    })),
  hydrate: (file) => set({ profiles: file.profiles ?? [], activeProfileId: file.activeProfileId ?? null }),

  /**
   * ## ⚠⚠⚠ TWO AXES, NOT ONE LIST — AND MERGING THEM DESTROYS USER CONTENT
   *
   * A **saved profile** (above) is a snapshot of the WHOLE settings template and
   * applying one replaces everything, signature and custom tools included. A
   * **role view** (here) is a LAYOUT OVERLAY: applying one merges `layout` and
   * touches nothing else. `engine/settings/rolePresets.ts` carries the full
   * argument; the short form is that a user picking "Legal & Compliance" must
   * not silently lose their signature.
   *
   * ⚠ They therefore have separate "active" markers. `activeProfileId` names a
   * snapshot the settings were last set FROM; `activeViewId` names a view whose
   * layout was last merged IN. Either can be stale, and a view being active says
   * nothing about the rest of the settings.
   */
  registry: ROLE_PRESETS,
  registryWarnings: [],
  activeViewId: null,
  setRegistry: (views, warnings) => set({ registry: views, registryWarnings: warnings }),
  applyView: (id) => {
    const view = get().registry.find((v) => v.id === id);
    if (!view) return;
    /**
     * ⚠ Straight into `settings.layout` rather than through `parseSettings`. The
     * live settings are already parsed and the view's layout was validated when
     * it was read (`profileRegistry.ts`) or is a built-in constant; re-parsing
     * would run 180 `.catch`es over content the user authored for no gain.
     */
    useSettingsStore.getState().update((s) => ({ ...s, layout: applyViewLayout(s.layout, view) }));
    set({ activeViewId: id });
  },
  /**
   * ⚠⚠ **A built-in role cannot be overwritten, and the refusal is here as well
   * as in `buildRegistry`.** That one guards the directory scan; this one guards
   * the Creator, which reaches the registry without going near a file. The same
   * rule with two doors — `CLAUDE.md`'s "count the copies" cuts both ways, and
   * the copies are named in each other's comments rather than trusted to stay in
   * step by memory.
   */
  upsertView: (view) =>
    set((s) => {
      const existing = s.registry.find((v) => v.id === view.id);
      if (existing?.source === "preset") return s;
      return {
        registry: existing
          ? s.registry.map((v) => (v.id === view.id ? view : v))
          : [...s.registry, view],
      };
    }),
  deleteView: (id) =>
    set((s) => {
      const existing = s.registry.find((v) => v.id === id);
      if (!existing || existing.source === "preset") return s;
      return {
        registry: s.registry.filter((v) => v.id !== id),
        activeViewId: s.activeViewId === id ? null : s.activeViewId,
      };
    }),
}));

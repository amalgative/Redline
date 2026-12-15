import { create } from "zustand";
import { parseSettings, type UserSettings } from "../engine/settings/schema";
import { ROLE_PRESETS, applyViewLayout, type WorkspaceView } from "../engine/settings/rolePresets";
import { useSettingsStore } from "./settingsStore";

/**
 * A workspace profile: a named snapshot of the whole {@link UserSettings}
 * template (theme, layout edges, toolbar/activity-bar config, units, defaults,
 * …). Applying one swaps the live settings; users save the current state as a
 * profile to switch setups on the fly (spec §23 role workspaces build on this).
 *
 * NOTE (v1 scope): a profile captures UserSettings only — not the transient dock
 * layout (open drawers / pane arrangement) or the session-only `layoutStore`
 * (markup column visibility). Capturing those is a documented follow-up.
 */
export interface Profile {
  id: string;
  name: string;
  settings: UserSettings;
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

const snapshot = (): UserSettings =>
  // Deep-clone through the schema so a profile is decoupled from live edits.
  parseSettings(JSON.parse(JSON.stringify(useSettingsStore.getState().settings)));

export const useProfilesStore = create<ProfilesStore>((set, get) => ({
  profiles: [],
  activeProfileId: null,
  saveCurrent: (name) => {
    const profile: Profile = { id: crypto.randomUUID(), name: name.trim() || "Untitled", settings: snapshot() };
    set((s) => ({ profiles: [...s.profiles, profile], activeProfileId: profile.id }));
    return profile;
  },
  overwrite: (id) =>
    set((s) => ({
      profiles: s.profiles.map((p) => (p.id === id ? { ...p, settings: snapshot() } : p)),
      activeProfileId: id,
    })),
  apply: (id) => {
    const profile = get().profiles.find((p) => p.id === id);
    if (!profile) return;
    // Re-parse so an older snapshot fills in any settings added since it was saved.
    useSettingsStore.getState().setSettings(parseSettings(profile.settings));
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

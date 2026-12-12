import { create } from "zustand";
import { DEFAULT_SETTINGS, type UserSettings } from "../engine/settings/schema";

/**
 * Holds the portable user settings template. Phase 1 hydrates this from the
 * OS config dir on boot and autosaves changes back (see ui/App.tsx). Import/
 * export moves the same JSON between machines.
 */
interface SettingsStore {
  settings: UserSettings;
  /**
   * True once the app has finished reading the saved settings at start (`ui/App.tsx`) —
   * whatever the outcome: loaded, first run with no file, or a file that could not be read.
   * Before that, `settings` is DEFAULTS, and anything that copies live state INTO settings
   * must wait, or it writes a default over what the person had
   * (`ui/panels/markupListMemory.ts`).
   */
  hydrated: boolean;
  setSettings: (s: UserSettings) => void;
  update: (fn: (s: UserSettings) => UserSettings) => void;
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  settings: DEFAULT_SETTINGS,
  hydrated: false,
  setSettings: (settings) => set({ settings }),
  update: (fn) => set((s) => ({ settings: fn(s.settings) })),
}));

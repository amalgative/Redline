import { create } from "zustand";
import type { PreflightProfile } from "../engine/preflight/profiles";

const STORAGE_KEY = "amalgative-preflight-profiles-v1";

function loadCustomProfiles(): PreflightProfile[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is PreflightProfile =>
        Boolean(p) &&
        typeof p.id === "string" &&
        typeof p.name === "string" &&
        (p.baseStandard === "pdfa1b" ||
          p.baseStandard === "pdfx1a" ||
          p.baseStandard === "pdfx4" ||
          p.baseStandard === "pdfe1" ||
          p.baseStandard === "pdfua1"),
    );
  } catch {
    return [];
  }
}

function persistCustomProfiles(profiles: readonly PreflightProfile[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profiles));
  } catch {
    /* ignore storage quota failures */
  }
}

interface PreflightProfileState {
  customProfiles: PreflightProfile[];
  saveProfile: (profile: PreflightProfile) => void;
  deleteProfile: (id: string) => void;
}

export const usePreflightProfileStore = create<PreflightProfileState>((set) => ({
  customProfiles: loadCustomProfiles(),
  saveProfile: (profile) =>
    set((s) => {
      const clean: PreflightProfile = { ...profile, builtIn: undefined };
      const next = [clean, ...s.customProfiles.filter((p) => p.id !== clean.id)].slice(0, 40);
      persistCustomProfiles(next);
      return { customProfiles: next };
    }),
  deleteProfile: (id) =>
    set((s) => {
      const next = s.customProfiles.filter((p) => p.id !== id);
      persistCustomProfiles(next);
      return { customProfiles: next };
    }),
}));

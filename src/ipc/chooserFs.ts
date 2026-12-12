import { invoke } from "@tauri-apps/api/core";
import { desktopOnly, hasTauri } from "./commands";
import type { DirEntry } from "../ui/common/fileDialogModel";
import type { ChooserFs } from "../ui/common/FileChooser";

/**
 * The editor's half of `ChooserFs` — thin wrappers over the Rust commands in
 * `src-tauri/src/commands/mod.rs`.
 *
 * ⚠⚠ **This file exists so `FileChooser.tsx` never learns it is in the editor.**
 * The component came from `amalgative_draft` and is host-agnostic by design —
 * "an adapter, so this component belongs to no application" — and it compiled
 * here unchanged. Keeping it that way is the point: an import of ours added to
 * that file makes the next port a merge instead of a copy.
 *
 * ⚠ **`list_dir`, NOT `list_directory`.** The latter filters through
 * `is_listable` for the Explorer panel, which is right there and wrong here: a
 * chooser that hid files would hide the one being looked for, and in a Save
 * prompt it would hide the very file about to be overwritten.
 *
 * ⚠ The web build has no filesystem. Every call degrades to empty rather than
 * throwing, so a browser preview shows an empty chooser instead of a crash —
 * the same rule the rest of `commands.ts` follows.
 */
export const chooserFs: ChooserFs = {
  async listDir(path: string): Promise<DirEntry[]> {
    if (!hasTauri()) return [];
    // ⚠ camelCase on the wire — the Rust DTO carries `#[serde(rename_all)]`, so
    // this needs no mapping. `DirEntryInfo` (the Explorer's) does; do not copy
    // that pattern here and quietly re-introduce the shape mismatch.
    return await invoke<DirEntry[]>("list_dir", { path });
  },

  async userPlaces(): Promise<[string, string][]> {
    if (!hasTauri()) return [];
    return await invoke<[string, string][]>("user_places");
  },

  async pathExists(path: string): Promise<boolean> {
    if (!hasTauri()) return false;
    return await invoke<boolean>("path_exists", { path });
  },

  async parentDir(path: string): Promise<string | null> {
    if (!hasTauri()) return null;
    return (await invoke<string | null>("parent_directory", { path })) ?? null;
  },

  /* ⚠ The four WRITES throw where the reads degrade to empty: an empty listing is
     an honest picture of no filesystem, but a folder that silently was not made is
     a lie. Unguarded until 2026-09-14 — a raw `invoke` TypeError in a browser. */
  async makeDir(path: string): Promise<void> {
    if (!hasTauri()) throw desktopOnly("Creating a folder");
    await invoke("make_dir", { path });
  },

  async isDir(path: string): Promise<boolean> {
    if (!hasTauri()) return false;
    return await invoke<boolean>("is_dir", { path });
  },

  /** ⚠ Refuses to overwrite — the Rust side checks, and says so. */
  async rename(from: string, to: string): Promise<void> {
    if (!hasTauri()) throw desktopOnly("Renaming a file");
    await invoke("rename_path", { from, to });
  },

  /** ⚠ TRASH, not delete, and a failure is reported rather than downgraded. */
  async remove(path: string): Promise<void> {
    if (!hasTauri()) throw desktopOnly("Moving a file to the trash");
    await invoke("delete_path", { path });
  },

  async createFile(path: string): Promise<void> {
    if (!hasTauri()) throw desktopOnly("Creating a file");
    await invoke("create_file", { path });
  },

  /**
   * ⚠ Deliberately absent. It is optional on `ChooserFs`, and the editor has
   * nothing to say about a PDF that the name, size and date do not already say.
   * Draft fills it with a drawing's §18 branch. Adding a stub that returns null
   * would only look like an unfinished feature.
   */
};

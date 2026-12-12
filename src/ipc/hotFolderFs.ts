import { invoke } from "@tauri-apps/api/core";
import { appendTextFile, desktopOnly, hasTauri, readFileBytes, writeFileBytes } from "./commands";
import type { HotFolderFs } from "../engine/batch/hotFolder";

/** What Rust's `list_dir` returns, per entry. Camel-cased on the wire. */
interface Row {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  /** Milliseconds since the epoch, or 0 when the platform could not say. */
  modified: number;
  hidden: boolean;
}

/**
 * The desktop's half of {@link HotFolderFs} (spec §55) — thin wrappers over the
 * Rust commands, exactly as `chooserFs.ts` is for the file chooser.
 *
 * ⚠⚠ **`list_dir`, NOT `list_directory`.** The latter filters through
 * `is_listable`, which keeps only `.pdf`/`.amed` and directories — right for the
 * Explorer panel and wrong here twice over. A hot folder must be able to SEE the
 * `foo.pdf.part` and `.foo.pdf.abc123` that rsync, Finder and every browser
 * leave beside a file mid-copy, because `hotFolderNameProblem` is what decides
 * to ignore them and it cannot decide about an entry it was never shown. And
 * `list_dir` carries `modified`, which is the second half of the stability
 * signal; `list_directory` has no mtime at all.
 *
 * ⚠ **Desktop only, and every method THROWS rather than degrading.** The rest of
 * `commands.ts` returns empty in a browser build, which is honest for a chooser
 * — an empty listing is a true picture of no filesystem. It is not honest here:
 * a watcher whose `list` returned `[]` would report a folder as processed having
 * looked at nothing, for ever, and `hotfolder.status` would show a healthy
 * daemon. A hot folder has no meaning without a filesystem, so it says so.
 */
export const hotFolderFs: HotFolderFs = {
  async list(dir: string) {
    if (!hasTauri()) throw desktopOnly("Watching a folder");
    const rows = await invoke<Row[]>("list_dir", { path: dir });
    return rows.map((r) => ({ name: r.name, isDir: r.isDir, size: r.size }));
  },

  /**
   * ⚠ There is no per-file stat command, so this lists the parent and picks the
   * entry out. That is O(entries) per poll, which the poll interval (500 ms by
   * default) makes affordable for a working folder and would not be for one
   * holding tens of thousands of files. Said here rather than discovered later.
   */
  async stat(path: string) {
    if (!hasTauri()) throw desktopOnly("Watching a folder");
    const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    if (cut <= 0) return null;
    const dir = path.slice(0, cut);
    const name = path.slice(cut + 1);
    const rows = await invoke<Row[]>("list_dir", { path: dir });
    const row = rows.find((r) => r.name === name && !r.isDir);
    if (!row) return null;
    /**
     * ⚠⚠ **`modified: 0` means "this platform could not tell me", and it must
     * be dropped rather than passed on.** A constant zero never changes, so it
     * would agree with itself on every poll and make the mtime half of the
     * stability check assert something it never measured — a guard that cannot
     * fail, reading as one that passed.
     */
    return row.modified > 0 ? { size: row.size, mtimeMs: row.modified } : { size: row.size };
  },

  async read(path: string) {
    if (!hasTauri()) throw desktopOnly("Watching a folder");
    return new Uint8Array(await readFileBytes(path));
  },

  async write(path: string, bytes: Uint8Array) {
    if (!hasTauri()) throw desktopOnly("Watching a folder");
    await writeFileBytes(path, bytes);
  },

  /**
   * ⚠⚠ **`rename_path` REFUSES to overwrite**, and the hot folder's safety
   * argument leans on that: a move that would land on an existing file errors
   * instead of destroying it. Do not "simplify" this to a plain `fs::rename`.
   */
  async move(from: string, to: string) {
    if (!hasTauri()) throw desktopOnly("Moving a file");
    await invoke("rename_path", { from, to });
  },

  async exists(path: string) {
    if (!hasTauri()) throw desktopOnly("Watching a folder");
    return await invoke<boolean>("path_exists", { path });
  },

  /** ⚠ A real append. See `appendTextFile` and the Rust command behind it. */
  async appendText(path: string, text: string) {
    await appendTextFile(path, text);
  },
};

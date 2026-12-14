import { invoke } from "@tauri-apps/api/core";
import { check as tauriCheck } from "@tauri-apps/plugin-updater";
import { hasTauri, installSource } from "../ipc/commands";
import type { InstallSource, UpdateOffer, UpdaterHost } from "./core/host";

/**
 * Redline's implementation of the update seam — ported from Draft's
 * `draftUpdaterHost.ts` (amalgative_draft 26bca893), owner's call 2026-09-14:
 * "updater first", before the first public build goes on dl.amalgative.com.
 *
 * ⚠ The endpoint and public key live in `tauri.conf.json` (`plugins.updater`),
 * not here — `updaterConfig.test.ts` pins them against what `publish.mjs` writes.
 */

/** The pending update, held between `check()` and `download()` — a Tauri HANDLE. */
let pending: Awaited<ReturnType<typeof tauriCheck>> | null = null;

/** ⚠ Starts at the SAFE value: `unknown` withholds the install button. */
let cachedSource: InstallSource = "unknown";

/** Read the install source once, at startup (the panel needs it during render). */
export async function primeInstallSource(): Promise<void> {
  if (!hasTauri()) return;
  try {
    cachedSource = await installSource();
  } catch {
    // ⚠ Left at `unknown`. A failed read must not become a self-updating source.
  }
}

export const redlineUpdaterHost: UpdaterHost = {
  isSupported: () => hasTauri(),
  installSource: () => cachedSource,

  async check(): Promise<UpdateOffer | null> {
    if (!hasTauri()) return null;
    pending = await tauriCheck();
    if (!pending) return null;
    // The static manifest carries no length; the download response supplies it.
    return { version: pending.version, notes: pending.body ?? null, bytes: null };
  },

  async download(onProgress) {
    if (!pending) throw new Error("no update has been checked for");
    let done = 0;
    let total: number | null = null;
    await pending.download((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? null;
      else if (ev.event === "Progress") {
        done += ev.data.chunkLength;
        onProgress(done, total);
      } else if (ev.event === "Finished" && total !== null) onProgress(total, total);
    });
  },

  /**
   * ⚠⚠ `install()` does NOT restart on Linux or macOS (Draft read the plugin: the
   * `exit` is in the Windows branch, after the installer is launched). So relaunch
   * explicitly — `process:allow-restart` is granted in `capabilities/default.json`.
   * On Windows the installer has already ended this process, and relaunch never runs.
   */
  async installAndRestart() {
    if (!hasTauri()) return;
    if (!pending) throw new Error("no update has been downloaded");
    await pending.install();
    if (cachedSource === "macos-app") {
      await invoke("relaunch_macos_app");
      return;
    }
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  },
};

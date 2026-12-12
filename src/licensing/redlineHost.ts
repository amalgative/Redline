import { invoke } from "@tauri-apps/api/core";
import { hasTauri, pickSaveAnyFile, writeTextFile } from "../ipc/commands";
import { VERSION } from "../version";
import { EULA } from "./eula";
import type { LicenseHost } from "./core/host.ts";
import type { BuildInfo, UpdateOutcome } from "./core/types.ts";

/**
 * Amalgative Redline's implementation of the vendored module's ONE seam.
 *
 * ⚠ This file is Amalgative Redline's, not the module's — it is the whole of what an app
 * has to write. Everything else lives in `src/licensing/`, which is VENDORED
 * from the amalgative-licence repo and must not be edited here; fix it there and
 * re-run its `tools/sync.mjs`.
 *
 * ⚠ **The browser fallback is dev-only and deliberately lossy.** `npm run dev`
 * has no Tauri runtime, so acceptance goes to `localStorage` and "quit" cannot
 * close anything. Production is always the Tauri path.
 */

/**
 * ⚠⚠ **DELIBERATELY STILL SAYS `editor` — DO NOT "FINISH THE RENAME" HERE.**
 * This is a persisted localStorage KEY, not a name: the shape of the reference
 * decides whether it moves, and a key that already exists on disk does not.
 * Renaming it silently orphans every acceptance already stored under the old
 * key — the reader would look up a key nobody ever wrote and see "not accepted".
 * Same rule that pins `AMED_NS`.
 *
 * ⚠ Blast radius is dev-only (the `!hasTauri()` fallback below; production goes
 * through `license_load`/`license_save`), which is why this is a comment and not
 * a migration. If it ever stops being dev-only, it needs `migrate.rs` treatment
 * — read the old key once, write the new one — not a bare rename.
 */
const LS_KEY = "amalgative-editor-license";


function platform(): string {
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const os = /Windows/i.test(ua) ? "windows" : /Mac OS X|Macintosh/i.test(ua) ? "macos" : "linux";
  /*
   * ⚠⚠ A BROWSER CANNOT SAY WHAT THE CPU IS. Browsers freeze the user-agent at
   * "Intel Mac OS X" on every Mac, so the old `x86_64` default reported
   * `macos-x86_64` on the owner's Apple Silicon Mac (found reading About on the
   * dev server, 2026-09-14) — a wrong line in the one place a bug report copies.
   * So a browser build says it is one, and names no architecture.
   * ⚠ NOT FIXED FOR THE DESKTOP BUILD: WebKit's user-agent says Intel too, so the
   * packaged Mac app on Apple Silicon very likely reports x86_64 as well. The Rust
   * side knows (`std::env::consts::ARCH`); asking it is a separate change.
   */
  if (!hasTauri()) return `${os} (web browser)`;
  const arch = /arm64|aarch64/i.test(ua) ? "aarch64" : "x86_64";
  return `${os}-${arch}`;
}

const build: BuildInfo = {
  product: VERSION.product,
  display: VERSION.display,
  full: VERSION.full,
  canonical: VERSION.canonical,
  channel: VERSION.channel,
  releasedOnMs: VERSION.releasedOnMs,
  releasedOn: VERSION.releasedOn,
  // ⚠ The module's two facts (amalgative-support 1b2710a): About says "Built <day>"
  // until CHANGELOG carries this release — see tools/releasePlan.mjs `releaseFacts`.
  builtOn: VERSION.builtOn,
  isReleased: VERSION.isReleased,
  expiresAtMs: null, // open source: no build stops running on a date (tools/releasePlan.mjs expiryRefusal)
  platform: platform(),
};

export const redlineHost: LicenseHost = {
  build,
  eula: EULA,

  /**
   * Both pages now exist. `downloadUrl` is the product page; `docsUrl` is the
   * product's section of the documentation site, which is authored in the
   * amalgative-support repository and served from amalgative.com/docs/.
   *
   * ⚠ `docsUrl` MOVED from /support/editor/ on 2026-08-18, then again to
   * /docs/redline/ on 2026-08-26 with the Editor → Redline rename.
   *
   * ⚠⚠ **THE SECOND MOVE HAS NO SAFETY NET.** The first left a redirect, so an
   * older build still landed somewhere useful. `/docs/editor/` CANNOT have one:
   * amalgative-support's `sync-docs.mjs` does `rmSync(docs)` before copying, so
   * a stub placed there dies on the next publish. Any build shipped with the old
   * string 404s permanently — which is why this is a constant and not a guess
   * buried in a component. One edit per application, and that is what made both
   * moves cost three lines.
   *
   * ⚠ Measured 2026-08-26: /docs/, /software/ and /legal/acknowledgements/ all
   * return 404 while amalgative.com/ returns 200 — the sections are not
   * published yet. These strings are the correct POST-DEPLOY destinations, not
   * a claim that they resolve today.
   */
  downloadUrl: "https://amalgative.com/software/redline/",
  docsUrl: "https://amalgative.com/docs/redline/",

  /**
   * `updates.md` §6: the expiry screen and the warning banner offer a check, and
   * this does the work (ported from Draft's `draftHost.checkForUpdate`, 2026-09-14).
   *
   * ⚠⚠ Gated on `selfUpdates(installSource)` — Draft's version was NOT: on an
   * expired `.deb`/`.rpm` it would download and install over a package-managed
   * binary, which U3 forbids. Here a build that cannot replace itself answers
   * `unavailable` with the reason, and the screen's download link does the job.
   * ⚠ Dynamic import: an expired build never mounts App, so the updater code is
   * only loaded when someone asks. ⚠ Resolves, never throws (§6).
   */
  async checkForUpdate(): Promise<UpdateOutcome> {
    if (!hasTauri()) return { kind: "unavailable", reason: "the web version updates when you reload the page" };
    try {
      const { redlineUpdaterHost } = await import("../updater/redlineUpdaterHost");
      const { selfUpdates, sourceOf } = await import("../updater/core/host");
      const offer = await redlineUpdaterHost.check();
      if (!offer) return { kind: "up-to-date" };
      if (!selfUpdates(sourceOf(redlineUpdaterHost))) {
        return { kind: "unavailable", reason: `${offer.version} is available — install it from the download page` };
      }
      await redlineUpdaterHost.download(() => {});
      await redlineUpdaterHost.installAndRestart();
      return { kind: "installing" };
    } catch (err) {
      return { kind: "unavailable", reason: String(err) };
    }
  },

  async load() {
    if (!hasTauri()) return localStorage.getItem(LS_KEY);
    return await invoke<string | null>("license_load");
  },

  async save(json) {
    if (!hasTauri()) {
      localStorage.setItem(LS_KEY, json);
      return;
    }
    await invoke("license_save", { json });
  },

  async openExternal(url) {
    if (!hasTauri()) {
      window.open(url, "_blank", "noopener");
      return;
    }
    await invoke("license_open_external", { url });
  },

  async openMail(to, subject, body) {
    const url = `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    await this.openExternal(url);
  },

  async saveTextAs(suggestedName, contents) {
    /*
     * ⛔ **On the FIRST-RUN agreement there is no file chooser to ask.** The gate is drawn
     * INSTEAD of the application, and the chooser lives in the application — so
     * `requestFilePath` had no listener, answered null, and "Save a copy…" did nothing at
     * all, at the moment the app is asking for consent (found 2026-10-07; every release
     * since the gate landed). `withFileChooser` mounts one for this one question when none
     * is on screen, and takes it away after. From a Help dialog the app's own chooser is
     * there and is used as before.
     * ⚠ Desktop only: in a browser `pickSaveAnyFile` never asks the in-app chooser (it uses
     * the browser's save window or a download), so there is nothing to mount.
     * ⚠ Imported when pressed, not at the top: this file is read by tests that have no DOM.
     */
    const ask = () => pickSaveAnyFile(suggestedName);
    const path = hasTauri() ? await (await import("../ui/gateFileChooser")).withFileChooser(ask) : await ask();
    if (!path) return; // the user cancelled - not an error
    await writeTextFile(path, contents);
  },

  async quit() {
    if (!hasTauri()) {
      /*
       * ⚠ A page cannot close its own tab (`window.close()` only closes windows a
       * script opened), and this returned silently — so Decline and Quit in the
       * licence gate did NOTHING in a browser (2026-09-14 inventory). The browser
       * equivalent of quitting is to stop: the app is replaced by one sentence,
       * and a reload starts it again (where the gate asks again).
       */
      const p = document.createElement("p");
      p.textContent = "Amalgative Redline has closed. Reload this page to start again.";
      p.setAttribute("style", "font: 15px system-ui, sans-serif; padding: 32px; margin: 0;");
      p.dataset.redlineClosed = "true";
      document.title = "Amalgative Redline — closed";
      document.body.replaceChildren(p);
      return;
    }
    await invoke("license_quit");
  },

  suggestedName() {
    return cachedUser;
  },

  async configPath() {
    if (!hasTauri()) return "(browser dev build — localStorage)";
    return await invoke<string>("license_path");
  },

  /** ⚠ DYNAMIC import — the notices are ~600 KB and belong in their own chunk. */
  async loadNotices() {
    return await import('../generated/notices');
  },
};

/**
 * The OS user name, read once at startup.
 *
 * ⚠ Cached rather than fetched on demand because `suggestedName()` is called
 * during render, and a promise there would mean the field arrives empty and then
 * fills in under the user's cursor.
 */
let cachedUser: string | null = null;
export async function primeLicenseHost(): Promise<void> {
  if (!hasTauri()) return;
  try {
    cachedUser = (await invoke<string | null>("license_os_user")) ?? null;
  } catch {
    cachedUser = null;
  }
}

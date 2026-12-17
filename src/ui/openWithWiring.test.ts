import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stripComments } from "../engine/testing/stripComments.ts";

/**
 * **A document the OS hands us must actually open.**
 *
 * ## ⚠⚠⚠ THERE WAS NO PATH FOR THIS AT ALL
 *
 * Reported by the owner on macOS, 2026-09-08: right-click ▸ Open With ▸ Redline and
 * nothing opened. Measured in the source rather than guessed — `src-tauri/` had
 * **no `RunEvent`, no `env::args` and no deep-link handling of any kind**, so
 * the app launched and ignored whatever it was given. On every platform, not
 * just macOS; it went unnoticed because the app is normally started from a
 * launcher and files are opened through its own dialog.
 *
 * ## ⚠⚠ WHY THIS IS PINNED BY SOURCE
 *
 * The macOS half **cannot be executed here**: `RunEvent::Opened` is compiled
 * only on macOS/iOS/Android and arrives from an Apple Event no test on Linux can
 * send. `openwith.rs`'s Rust tests cover the two pure decisions (which argv
 * entries are documents, and what a percent-encoded `file://` URL means); what
 * is left is whether the app is WIRED to either source, and that is what this
 * checks. ▶ Both halves are needed: an implementation reading `env::args()`
 * alone works on every platform except the one the report came from.
 */

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const src = (rel: string) => stripComments(readFileSync(ROOT + rel, "utf8"));

test("⚠⚠⚠ Rust captures BOTH sources — argv and the macOS Apple Event", () => {
  const lib = src("src-tauri/src/lib.rs");
  assert.ok(lib.includes("openwith::paths_from_args"), "argv is not read — Linux and Windows are unwired");
  assert.match(
    lib,
    /cfg\(target_os = "macos"\)[\s\S]{0,400}RunEvent::Opened/,
    "there is no `RunEvent::Opened` arm — macOS sends an Apple Event and nothing else, so " +
      "Open With does nothing there however well argv is handled",
  );
  assert.ok(
    lib.includes("openwith::path_from_file_url"),
    "the macOS arm does not decode its file:// URLs — a name with a space arrives percent-encoded",
  );
});

test("⚠⚠ the queue is TAKEN, and the running app is told about later opens", () => {
  const lib = src("src-tauri/src/lib.rs");
  // ⚠ The command is REGISTERED in lib.rs and DEFINED in commands/mod.rs, where
  // every other one lives. This guard checked lib.rs for both and failed when
  // the definition moved there — which is the guard being specific about the
  // wrong file, not the wiring being wrong.
  const cmds = src("src-tauri/src/commands/mod.rs");
  assert.ok(lib.includes("take_pending_opens"), "the collection command is not registered");
  assert.match(cmds, /std::mem::take/, "the queue is read rather than taken — one launch would open twice");
  assert.match(
    lib,
    /emit\("open-with"/,
    "nothing is emitted for a document opened while the app RUNS. macOS reuses the running " +
      "instance, so a startup-only poll opens the first document and ignores every one after it",
  );
});

test("⚠⚠⚠ the app collects the queue AND subscribes, and opens what it gets", () => {
  const app = src("src/ui/App.tsx");
  assert.match(app, /takePendingOpens\(\)/, "the startup queue is never collected");
  assert.match(app, /onOpenWith\(/, "nothing subscribes to a later open");
  // ⚠ Both must reach `openPath` — collecting the paths and doing nothing with
  // them is the same defect one layer up, and looks identical from the outside.
  const at = app.indexOf("takePendingOpens()");
  const body = app.slice(Math.max(0, at - 600), at + 600);
  assert.match(body, /openPath\(/, "the collected paths are not opened");
});

test("⚠⚠ the bundle DECLARES the file types, or the OS never offers us", () => {
  /**
   * ⚠ Without `fileAssociations` the macOS bundle carries no
   * `CFBundleDocumentTypes`, so Redline is not a registered handler and the
   * wiring above is unreachable through the Finder. **Both halves or neither.**
   */
  const conf = JSON.parse(readFileSync(ROOT + "src-tauri/tauri.conf.json", "utf8"));
  const fa = conf.bundle?.fileAssociations ?? [];
  assert.ok(Array.isArray(fa) && fa.length >= 1, "the bundle declares no file associations");
  const exts = fa.flatMap((a: { ext?: string[] }) => a.ext ?? []);
  assert.ok(exts.includes("pdf"), `pdf is not associated (${exts.join(", ")})`);
  assert.ok(exts.includes("amed"), `our own project format is not associated (${exts.join(", ")})`);
  assert.ok(exts.includes("amtc"), `tool chest library format is not associated (${exts.join(", ")})`);
});

test("OS bundles register the amalgative-redline:// URL scheme on macOS, Windows, and Linux", () => {
  const plist = readFileSync(ROOT + "src-tauri/Info.plist", "utf8");
  assert.ok(plist.includes("CFBundleURLSchemes"), "macOS Info.plist missing CFBundleURLSchemes");
  assert.ok(plist.includes("amalgative-redline"), "macOS Info.plist missing amalgative-redline scheme");

  const nsh = readFileSync(ROOT + "src-tauri/windows/installer-hooks.nsh", "utf8");
  assert.ok(nsh.includes("NSIS_HOOK_POSTINSTALL"), "Windows NSIS hook missing NSIS_HOOK_POSTINSTALL");
  assert.ok(nsh.includes("amalgative-redline"), "Windows NSIS hook missing amalgative-redline protocol");

  const desktop = readFileSync(ROOT + "src-tauri/linux/redline.desktop", "utf8");
  assert.ok(
    desktop.includes("x-scheme-handler/amalgative-redline"),
    "Linux desktop template missing x-scheme-handler/amalgative-redline",
  );
});

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { copyrightHolder } from "./bundledLicences.mjs";

/**
 * **What this build is, and who offers the source** — read by BOTH Linux licence steps (the
 * AppImage repack and the .deb/.rpm staging), so it exists once.
 *
 * Every value is READ from the repo, never written here: the product and version from
 * `tauri.conf.json`, the contact from the licensing module's `SUPPORT_EMAIL`, the copyright
 * holder through `copyrightHolder` (which handles both the open licence and the old beta
 * agreement), and the distribution from `/etc/os-release`.
 *
 * ⚠ Extracted from `appimage-licences.mjs` 2026-10-21, unchanged, when the .deb/.rpm step
 * needed the same five values. A second copy would have been the "count the copies" trap with a
 * legal notice downstream of it.
 * ⚠ `APPIMAGE_OS_RELEASE` names another file, so the holder check can run off Linux — measured
 * 2026-10-13 on macOS, where this died with a bare ENOENT.
 *
 * @param {string} REPO the repository root
 * @param {(msg: string) => never} fail how to refuse — the callers exit differently
 */
export function licenceMeta(REPO, fail) {
  const conf = JSON.parse(readFileSync(join(REPO, "src-tauri/tauri.conf.json"), "utf8"));
  // ⚠ The contact is the licensing module's, read from it — never written here.
  const contact = /SUPPORT_EMAIL = "([^"]+)"/.exec(readFileSync(join(REPO, "src/licensing/core/host.ts"), "utf8"))?.[1];
  /* ⚠ The holder is a RULE, in `bundledLicences.mjs`'s `copyrightHolder` — which licence line each
     app carries, and why a missing one fails the build, are written there ONCE. This is plumbing. */
  const holder = copyrightHolder(readFileSync(join(REPO, "src/licensing/eula.ts"), "utf8"));
  if (!contact || !holder) fail('could not read the contact address (src/licensing/core/host.ts SUPPORT_EMAIL) or the copyright holder (src/licensing/eula.ts: a `copyright:` field, or the agreement\'s own "© <year> <holder>. All rights reserved." line) — the source offer needs both');
  /*
   * ⚠ The distribution the bundled libraries come from. The AppImage is built on Linux only, and off
   * Linux there is no `/etc/os-release` — measured 2026-10-13 on macOS, where the source-offer test
   * died with a bare ENOENT. `APPIMAGE_OS_RELEASE` names another file (the test's fake one, so the
   * holder check runs on every platform); with neither, it stops here and says why.
   */
  const osRelease = process.env.APPIMAGE_OS_RELEASE || "/etc/os-release";
  if (!existsSync(osRelease)) fail(`no ${osRelease} — the AppImage is built on Linux, which has one (APPIMAGE_OS_RELEASE names another)`);
  const osr = Object.fromEntries(
    readFileSync(osRelease, "utf8")
      .split("\n")
      .map((l) => /^([A-Z_]+)=(.*)$/.exec(l))
      .filter(Boolean)
      .map((m) => [m[1], m[2].replace(/^"|"$/g, "")]),
  );
  return { product: conf.productName, version: conf.version, holder, contact, distro: { id: osr.ID, like: osr.ID_LIKE ?? "", pretty: osr.PRETTY_NAME ?? osr.ID } };
}

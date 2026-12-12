import { readdirSync } from "node:fs";

/**
 * **Where a bundled library came from on this system** — one copy, read by both the AppImage step
 * and the .deb/.rpm step, because two copies of this is how one of them gets fixed alone.
 *
 * `ldconfig -p` answers for anything in the loader cache; the directory walk answers for what is
 * not in it (gtk print backends, gio modules, pulseaudio's private libpulsecommon). First answer
 * wins, so the cache beats the walk.
 *
 * ⚠ Extracted from `appimage-licences.mjs` 2026-10-21, unchanged, when the .deb/.rpm licence
 * step needed the same lookup. It is PLUMBING, not rules — the rules are in
 * `bundledLicences.mjs`, which stays portable with Sequence's copy and must not grow this.
 *
 * @param {(cmd: string, args: string[]) => string} run a command runner returning stdout
 * @returns {Map<string, string>} base name → absolute path
 */
const LIB_DIRS = ["/usr/lib64", "/lib64", "/usr/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu", "/usr/lib/aarch64-linux-gnu", "/usr/lib"];
export function byNameIndex(run) {
  const index = new Map();
  const add = (base, path) => {
    if (!index.has(base)) index.set(base, path);
  };
  try {
    for (const line of run("ldconfig", ["-p"]).split("\n")) {
      const m = /^\s*(\S+) \(([^)]*)\) => (\S+)$/.exec(line);
      if (m && (/x86-64|AArch64/.test(m[2]) || !/,/.test(m[2]))) add(m[1], m[3]);
    }
  } catch {
    /* no ldconfig cache: the directory walk below still answers */
  }
  // ⚠ Modules (gtk print backends, gio, pulseaudio's private libpulsecommon) are not in the cache.
  const walk = (dir, depth) => {
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of list) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory() && depth > 0) walk(p, depth - 1);
      else if (!e.isDirectory()) add(e.name, p);
    }
  };
  for (const d of LIB_DIRS) walk(d, 4);
  return index;
}

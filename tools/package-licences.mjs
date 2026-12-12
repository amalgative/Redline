#!/usr/bin/env node
/**
 * The licences of the OCR libraries a **.deb or .rpm** carries, staged into a directory the
 * bundler ships. The AppImage half is `appimage-licences.mjs`; the rules both read are in
 * `bundledLicences.mjs`.
 *
 *   node tools/package-licences.mjs            stage them into src-tauri/binaries/licences/
 *   node tools/package-licences.mjs --dry-run  collect and report; write nothing
 *
 * ⛔ **WHY A SECOND TOOL AT ALL.** The AppImage step works on a finished AppDir: it extracts the
 * image, reads what linuxdeploy copied in, adds licences and repacks. A .deb and .rpm have no
 * AppDir and no repack hook — what they carry is declared up front, by `resources` in
 * `tauri.ocr.conf.json` (`binaries/lib/*` → `lib/`). So this runs BEFORE the bundler, over the
 * staged tree, and the output is shipped as another resource.
 *
 * ⚠⚠ **IT MUST RUN IN THE SAME ENVIRONMENT THAT STAGED THE TREE AND BUILDS THE PACKAGE** —
 * `editor-build` on the Linux host. Measured 2026-10-19: the host has
 * `libcurl-minimal-8.18.0-12.fc44` where the box has full `libcurl-8.18.0-6.fc44`, and
 * `libnghttp3.so.9` exists in the box and not on the host at all. Stage in one and credit in the
 * other and `rpm -qf` names a package that did not build the bytes being shipped — a wrong
 * package and version in a legal notice. `tools/ocr-sidecar.mjs`'s header carries the same rule.
 *
 * ⚠⚠ **FLAT, ON PURPOSE.** Tauri's `resources` globs do not recurse: `tauri.ocr.conf.json` has to
 * list `binaries/tessdata/configs/*` and `binaries/tessdata/tessconfigs/*` separately from
 * `binaries/tessdata/*`, which is the evidence. A per-package subdirectory tree would need one
 * `resources` line per package and would break the moment a new dependency appeared. So the
 * package name goes in the FILE name, and `writeInto`'s per-package layout is flattened by the
 * injected io rather than by changing the portable rules module.
 *
 * ⚠ **BASENAMES, NOT `lib/<name>`.** `resolveSystemPath` tries `/<rel>` before the loader index,
 * and on this host `/lib/libz.so.1` is a **32-bit** library while `/usr/lib64/libz.so.1` is the
 * 64-bit one that was actually staged (measured 2026-10-21, `file -L`). Passing `lib/<name>`
 * would have credited the wrong architecture's package — right name, wrong arch and version.
 * A basename falls through to `byNameIndex`, which filters for the build arch.
 *
 * Exit: 0 staged | 1 a library's package or licence could not be established, or nothing staged.
 */
import { existsSync, readdirSync, readFileSync, mkdirSync, copyFileSync, writeFileSync, realpathSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { LICENCE_DIR, collect, writeInto, resolveSystemPath, rpmAdapter, dpkgAdapter } from "./bundledLicences.mjs";
import { byNameIndex } from "./systemLibIndex.mjs";
import { licenceMeta } from "./licenceMeta.mjs";
import { claimFor } from "./ocrCredits.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DRY = process.argv.includes("--dry-run");
const STAGED = join(REPO, "src-tauri/binaries/lib");
const OUT = join(REPO, "src-tauri/binaries/licences");

const run = (cmd, a) => execFileSync(cmd, a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const fail = (msg) => {
  console.error(`package-licences: ${msg}`);
  process.exit(1);
};

if (!existsSync(STAGED)) fail(`no staged OCR tree at ${STAGED} — run \`npm run ocr:sidecar\` in editor-build first`);
const libs = readdirSync(STAGED).filter((f) => /\.so(\.[0-9][0-9.]*)?$/.test(f)).sort();
/* ⚠ An empty list would write an empty index and an offer naming nothing — compliance-shaped and
   empty, which is the one outcome this family of tools exists to prevent. */
if (!libs.length) fail(`${STAGED} holds no shared objects — nothing to credit, which cannot be right`);

const meta0 = licenceMeta(REPO, fail);
/* ⚠ This offer travels in a .deb and a .rpm, not an AppImage — `sourceOffer` names the package
   it is inside, and its first real output called itself an AppImage. */
const m = { ...meta0, kind: "Linux .deb / .rpm package" };
const debianish = m.distro.id === "debian" || m.distro.id === "ubuntu" || /debian/.test(m.distro.like);
const adapter = debianish ? dpkgAdapter(run, existsSync) : rpmAdapter(run);
const config = JSON.parse(readFileSync(join(REPO, "tools/appimage-licences.config.json"), "utf8"));
const vendored = JSON.parse(readFileSync(join(REPO, "tools/vendored.json"), "utf8")).vendored;

const names = byNameIndex(run);
const result = collect(
  libs,
  {
    resolve: (rel) => resolveSystemPath(rel, { exists: () => false, byName: (b) => names.get(b) ?? null, realpath: realpathSync }),
    owner: (p) => adapter.owner(p),
    licences: (pkg) => adapter.licences(pkg),
    vendoredText: (pkg, rel) => {
      const claim = claimFor(basename(rel), vendored);
      if (!claim) return null;
      const entry = vendored.find((v) => v.name === claim.entry);
      if (!entry?.text) return null;
      return { name: entry.name, claim: claim.claim, text: entry.text, wildcard: claim.wildcard };
    },
  },
  /* ⚠⚠ The "packages" SURFACE, not the AppImage's. Its set is the staged OCR libraries; the
     AppImage's is everything linuxdeploy copied. Sharing one list made each tool refuse the
     other's entries as stale — `hyphen` is WebKit's and no OCR library needs it. Empty today,
     and an OCR library with only a README refuses loudly and names itself, which is the owner's
     rule: no standing downloads, a missing licence text is his question. */
  { docFallback: config.docFallback?.packages?.[m.distro.id] ?? String(m.distro.like ?? "").split(/\s+/).map((l) => config.docFallback?.packages?.[l]).find(Boolean) ?? {} },
);

console.log(
  `package-licences: ${libs.length} staged libraries → ${result.rows.length} attributed to ${result.packages.size} ${m.distro.pretty} packages` +
    (result.problems.length ? `, ${result.problems.length} PROBLEM(S)` : ""),
);
for (const p of result.problems) console.log(`  * ${p}`);
if (result.problems.length) fail("the .deb/.rpm would carry libraries whose licence cannot be shown — not staging it");
if (DRY) {
  console.log("package-licences: --dry-run, wrote nothing");
  process.exit(0);
}

/* ⚠⚠ The FLATTENING io. `writeInto` wants `<root>/<package>/<file>`; Tauri's resources need one
   directory with no subdirectories (see the header). So the package name is folded into the file
   name here, in the plumbing, leaving `bundledLicences.mjs` byte-portable with Sequence's copy. */
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
/* ⚠ `writeInto` builds its root as `<dir>/<LICENCE_DIR>`, so the paths it hands the io are
   under THAT, not under `OUT`. Flattening relative to `OUT` folded "usr" into the file name —
   caught by reading the paths it produced rather than by it failing, since every write succeeded. */
const ROOT = `${OUT}/${LICENCE_DIR}`;
const flat = (p) => {
  const rel = p.startsWith(`${ROOT}/`) ? p.slice(`${ROOT}/`.length) : basename(p);
  const parts = rel.split("/");
  return join(OUT, parts.length > 1 ? `${parts[0]}.${parts.slice(1).join(".")}` : rel);
};
let wrote = 0;
const { copied } = writeInto(OUT, result, m, {
  mkdir: () => {
    /* ⚠ Every directory `writeInto` asks for is a per-package one we are flattening away; OUT
       itself is made above. Creating them would leave empty directories in the package. */
  },
  copy: (from, to) => {
    copyFileSync(from, flat(to));
    wrote++;
  },
  write: (to, text) => {
    writeFileSync(flat(to), text);
    wrote++;
  },
});
console.log(`package-licences: ${wrote} files in src-tauri/binaries/licences/ (${copied} licence texts) — ship it with \`"binaries/licences/*": "licences/"\``);

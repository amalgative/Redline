#!/usr/bin/env node
/**
 * Put the licences of the system libraries an AppImage bundles INTO the AppImage, with an index and a
 * statement of where their source is published, with a written offer as the fallback. The rules live
 * in `bundledLicences.mjs` (tested); this is the plumbing.
 *
 *   node tools/appimage-licences.mjs <AppDir>                 add them to an AppDir in place
 *   node tools/appimage-licences.mjs --appimage <X.AppImage>  extract, add, REPACK, RE-SIGN
 *   … --dry-run                                               collect and report; write nothing
 *
 * ⚠⚠ **WHY A REPACK.** Tauri's bundler builds the AppDir and hands it to linuxdeploy, whose
 * `--output appimage` packs it in the SAME call — there is no hook between "libraries copied" and
 * "squashfs written", and which libraries get copied is only known once linuxdeploy has run. So
 * `tools/tauri.mjs` runs this after a successful `tauri build`: it extracts the finished AppImage
 * (the shipped bytes, not the AppDir left beside it), adds the licences, and repacks with the SAME
 * tool Tauri used — `linuxdeploy-plugin-appimage` from Tauri's own tool cache — then re-signs, because
 * the updater's `.sig` covers the AppImage's bytes and a repacked file no longer matches the old one.
 *
 * ⚠ Without `TAURI_SIGNING_PRIVATE_KEY` the stale `.sig` is DELETED, never left beside a file it does
 * not match; linux-build.yml already fails a build with no `.sig`.
 *
 * Exit: 0 done | 1 a bundled file's package or licence could not be established, or a step failed.
 */
import { existsSync, readFileSync, readdirSync, lstatSync, mkdirSync, copyFileSync, writeFileSync, realpathSync, rmSync, renameSync, statSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve, dirname, basename, relative } from "node:path";
import { homedir, arch as osArch } from "node:os";
import { fileURLToPath } from "node:url";
import { LICENCE_DIR, copyrightHolder, isBundledObject, resolveSystemPath, collect, writeInto, rpmAdapter, dpkgAdapter } from "./bundledLicences.mjs";
/* ⚠⚠ `claimFor` is READ, not re-implemented. It already answers "which credited component
   claims this library file", wildcards and all, for the OCR staged-tree check — and a second
   copy of that matching is how one of them gets fixed alone (the working rules' copies rule).
   ⚠ It matches by the LIBRARY: `zlib-ng-compat` is nothing like `libz`, so matching on the
   package name would have found nothing and refused a text that was in the repo. */
import { claimFor } from "./ocrCredits.mjs";
import { byNameIndex } from "./systemLibIndex.mjs";
import { licenceMeta } from "./licenceMeta.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const appImageAt = args.indexOf("--appimage");
const target = appImageAt >= 0 ? args[appImageAt + 1] : args.find((a) => !a.startsWith("--"));
if (!target) {
  console.error("usage: node tools/appimage-licences.mjs <AppDir> | --appimage <file.AppImage> [--dry-run]");
  process.exit(1);
}

const run = (cmd, a) => execFileSync(cmd, a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const fail = (msg) => {
  console.error(`appimage-licences: ${msg}`);
  process.exit(1);
};

/* -- what this build is, and who offers the source -------------------------- */

/* -- the library-name index the loader would use ---------------------------- */

/* -- the AppDir ------------------------------------------------------------- */
function bundledFiles(appDir) {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      const p = join(dir, e);
      const st = lstatSync(p);
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) {
        const rel = relative(appDir, p);
        if (isBundledObject(rel)) out.push(rel);
      }
    }
  };
  walk(appDir);
  return out;
}

function addLicences(appDir) {
  const m = licenceMeta(REPO, fail);
  const debianish = m.distro.id === "debian" || m.distro.id === "ubuntu" || /debian/.test(m.distro.like);
  const adapter = debianish ? dpkgAdapter(run, existsSync) : rpmAdapter(run);
  const config = JSON.parse(readFileSync(join(REPO, "tools/appimage-licences.config.json"), "utf8"));
  const names = byNameIndex(run);
  const vendored = JSON.parse(readFileSync(join(REPO, "tools/vendored.json"), "utf8")).vendored;
  const files = bundledFiles(appDir);
  const result = collect(
    files,
    {
      resolve: (rel) => resolveSystemPath(rel, { exists: existsSync, byName: (b) => names.get(b) ?? null, realpath: realpathSync }),
      owner: (p) => adapter.owner(p),
      licences: (pkg) => adapter.licences(pkg),
      /*
       * ⚠ Redline's own fallback for a package that installs NO licence at all: the text this
       * app already ships for that library, from `tools/vendored.json`. `bundledLicences.mjs`
       * labels the provenance and refuses to use it for a file with no owning package — the
       * reasoning is at the `vendoredText` call there. Injected, so the rules stay portable.
       */
      vendoredText: (pkg, rel) => {
        const claim = claimFor(rel.slice(rel.lastIndexOf("/") + 1), vendored);
        if (!claim) return null;
        const entry = vendored.find((v) => v.name === claim.entry);
        /* ⚠ An entry with no text is NOT an answer — it would write an empty licence file, which
           looks like compliance and is the thing this tool exists to prevent. */
        if (!entry?.text) return null;
        return { name: entry.name, claim: claim.claim, text: entry.text, wildcard: claim.wildcard };
      },
    },
    /* ⚠ By `ID` first, then by each `ID_LIKE` — `ID=bazzite ID_LIKE="fedora"` must find the
       fedora entries, or every doc-only package on a derivative is an unanswerable refusal.
       ⚠⚠ And by SURFACE: this tool's set is what linuxdeploy copied in, which is not the .deb/.rpm's
       OCR set. A shared list made each tool refuse the other's entries as stale (2026-10-21). */
    { docFallback: config.docFallback?.appimage?.[m.distro.id] ?? String(m.distro.like ?? "").split(/\s+/).map((l) => config.docFallback?.appimage?.[l]).find(Boolean) ?? {} },
  );
  const fileCount = [...result.packages.values()].reduce((n, p) => n + p.files.length, 0);
  console.log(
    `appimage-licences: ${files.length} bundled files → ${result.rows.length} attributed to ${result.packages.size} ${m.distro.pretty} packages, ` +
      `${fileCount} licence files` + (result.problems.length ? `, ${result.problems.length} PROBLEM(S)` : ""),
  );
  if (result.problems.length) {
    for (const p of result.problems) console.error(`  * ${p}`);
    fail("the AppImage would carry libraries whose licence cannot be shown — not packaging it");
  }
  if (DRY) return result;
  if (existsSync(join(appDir, LICENCE_DIR))) rmSync(join(appDir, LICENCE_DIR), { recursive: true });
  const { copied } = writeInto(appDir, result, m, {
    mkdir: (p) => mkdirSync(p, { recursive: true }),
    copy: (a, b) => copyFileSync(a, b),
    write: (p, t) => writeFileSync(p, t),
  });
  console.log(`appimage-licences: wrote ${copied} licence files, INDEX.tsv and SOURCE-OFFER.txt to ${LICENCE_DIR}/`);
  return result;
}

/* -- the AppImage: extract, add, repack, re-sign ---------------------------- */
function repack(appImage) {
  const file = resolve(appImage);
  if (!existsSync(file)) fail(`${file} does not exist`);
  const work = join(dirname(file), ".licences-work");
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work);
  const ex = spawnSync(file, ["--appimage-extract"], { cwd: work, stdio: ["ignore", "ignore", "inherit"] });
  if (ex.status !== 0) fail(`could not extract ${basename(file)} (exit ${ex.status})`);
  const appDir = join(work, "squashfs-root");
  addLicences(appDir);
  if (DRY) {
    rmSync(work, { recursive: true, force: true });
    return;
  }

  const ch = spawnSync("chmod", ["-R", "a+rX", appDir], { stdio: "inherit" });
  if (ch.status !== 0) fail(`could not normalize AppDir permissions (chmod exit ${ch.status})`);

  const cache = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  const plugin = process.env.LINUXDEPLOY_PLUGIN_APPIMAGE || join(cache, "tauri", "linuxdeploy-plugin-appimage.AppImage");
  if (!existsSync(plugin)) fail(`${plugin} is not there — it is the packer Tauri's own build downloaded; run \`npm run tauri build\` first`);
  const out = join(work, "repacked.AppImage");
  const ARCH = { x64: "x86_64", arm64: "aarch64" }[osArch()] ?? osArch();
  const pk = spawnSync(plugin, ["--appimage-extract-and-run", "--appdir", appDir], {
    cwd: work,
    stdio: ["ignore", "inherit", "inherit"],
    env: { ...process.env, OUTPUT: out, ARCH, APPIMAGE_EXTRACT_AND_RUN: "1" },
  });
  if (pk.status !== 0 || !existsSync(out)) fail(`repacking failed (linuxdeploy-plugin-appimage exit ${pk.status})`);

  // ⚠ Prove the shipped file carries them: pull INDEX.tsv back OUT of the repacked AppImage.
  const check = join(work, "check");
  mkdirSync(check);
  spawnSync(out, ["--appimage-extract", `${LICENCE_DIR}/INDEX.tsv`], { cwd: check, stdio: "ignore" });
  const back = join(check, "squashfs-root", LICENCE_DIR, "INDEX.tsv");
  if (!existsSync(back) || readFileSync(back, "utf8") !== readFileSync(join(appDir, LICENCE_DIR, "INDEX.tsv"), "utf8")) {
    fail("the repacked AppImage does not contain the index that was written — not replacing the original");
  }
  const before = statSync(file).size;
  renameSync(out, file);
  console.log(`appimage-licences: repacked ${basename(file)} (${before} → ${statSync(file).size} bytes)`);

  const sig = `${file}.sig`;
  rmSync(sig, { force: true });
  if (process.env.TAURI_SIGNING_PRIVATE_KEY || process.env.TAURI_SIGNING_PRIVATE_KEY_PATH) {
    const cli = join(REPO, "node_modules/@tauri-apps/cli/tauri.js");
    const s = spawnSync(process.execPath, [cli, "signer", "sign", file], { stdio: ["ignore", "ignore", "inherit"] });
    if (s.status !== 0 || !existsSync(sig)) fail("re-signing the repacked AppImage failed — the updater could not install it");
    console.log(`appimage-licences: re-signed → ${basename(sig)}`);
  } else {
    console.error(`appimage-licences: ⚠ no TAURI_SIGNING_PRIVATE_KEY — the old .sig no longer matches and was REMOVED; this AppImage is unsigned`);
  }
  rmSync(work, { recursive: true, force: true });
}

if (appImageAt >= 0) repack(target);
else addLicences(resolve(target));

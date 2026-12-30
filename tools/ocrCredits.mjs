/**
 * **Is everything the OCR engine packs into the installer CREDITED?**
 *
 * ⛔ Found 2026-10-10, by a scan and then by the Linux session reading the tools: Redline
 * packed Tesseract, Leptonica and a dozen more libraries into every installer — and the
 * in-app list of open-source components named none of them. Each of their licences asks
 * for its notice in a distributed binary. `tools/notices.mjs` could not see the gap: it
 * reads `npm ls` and `cargo metadata`, and a library the build STAGES from the build host
 * is in neither. A check is only as good as what it can see.
 *
 * So the question is asked where the libraries are: `tools/ocr-sidecar.mjs` calls this after
 * it has staged them, on every platform, and REFUSES a set that contains a file no entry in
 * `tools/vendored.json` claims. A new library on some host then fails that host's build with
 * its name, instead of shipping uncredited.
 *
 * ⚠ An entry claims a library by its bare name (`libraries: ["libwebp", …]`), because the
 * file name carries a version and a platform's spelling and the credit does not depend on
 * either: `libwebp.7.dylib`, `libwebp.so.7.1.8` and `libwebp-7.dll` are one library.
 *
 * ⚠⚠ **WHAT SHIPS IS A PROPERTY OF THE BUILD ROUTE, NOT OF THE PROJECT** — measured
 * 2026-10-13 from the published packages, after two sessions each named a different list and
 * each was right about one release. 0.7.3's Linux packages were built on the Fedora host and
 * carry its 42 libraries; 0.7.4's were built by CI on Ubuntu 22.04 and carry 23 others; both
 * Windows installers carry the Tesseract installer's whole directory, 55 DLLs; this Mac
 * stages Homebrew's 15. And a Linux set is whatever that machine had installed that day.
 * ▶ So the entries here are the UNION, an entry for a library one route never packs is
 * harmless, and the only place that sees the real set is the staging step — which is why
 * the question is asked there and nowhere else.
 *
 * ⚠ A claim may end in `*` — `libicu*` — for the few libraries that carry their VERSION
 * inside the name (`libicuuc78.dll`), which would otherwise refuse on every upgrade.
 * ⛔ The cost, named by the Linux session: a wildcard match is indistinguishable from a
 * reviewed one. So `wildcardMatches` reports each file a wildcard accepted and the staging
 * step prints them — visible in the build log instead of invisible in a pass. Do not use a
 * wildcard as a convenience.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The files in a staged OCR tree that get PACKED: the binary at the top, everything in
 * `lib/`, and the top level of `tessdata/`.
 * ⚠ `statSync`, which FOLLOWS a link: the host-build route makes `src-tauri/binaries` a real
 * directory of LINKS into the main checkout (`tools/hostbuild/linux-build.sh`), and a
 * listing that asked each entry "are you a file" without following it found nothing at all.
 */
export function stagedFiles(dir) {
  const out = [];
  for (const sub of ["", "lib", "tessdata"]) {
    const d = join(dir, sub);
    if (!existsSync(d)) continue;
    for (const name of readdirSync(d)) {
      try {
        if (statSync(join(d, name)).isFile()) out.push(name);
      } catch {
        out.push(name); // a dangling link is still something the bundler was told to pack
      }
    }
  }
  return out;
}

/**
 * The whole question, for a staged tree on disk: what is there, what no entry claims, and
 * what only a wildcard accepted. Asked in TWO places, because there are two ways to arrive
 * at a build — `tools/ocr-sidecar.mjs` when a tree is staged, and `tools/tauri.mjs` when one
 * is packed. ⛔ The second exists because a tree staged LAST MONTH is still on disk: the
 * host-build route links it in and the macOS route uses it as it lies, and neither runs the
 * staging tool. A rule asked only where the tree is made does not see a tree already made.
 */
export function checkStagedTree(dir, vendoredPath) {
  const staged = stagedFiles(dir);
  const vendored = JSON.parse(readFileSync(vendoredPath, "utf8")).vendored ?? [];
  return { staged, missing: uncredited(staged, vendored), wildcards: wildcardMatches(staged, vendored) };
}

/** A staged file's bare library name: no directory, extension, version or architecture. */
export function libraryKey(file) {
  let n = String(file).split(/[\\/]/).pop().toLowerCase();
  if (n.endsWith(".traineddata") || n.endsWith(".ttf")) return n; // data files are claimed by full name
  n = n.replace(/\.exe$/, "");
  n = n.replace(/\.so(\.\d+)*$/, ""); // libwebp.so.7.1.8
  n = n.replace(/(\.\d+)*\.dylib$/, ""); // libwebp.7.dylib
  n = n.replace(/\.dll$/, "").replace(/-(x64|arm64|aarch64)$/, "").replace(/(-\d+)+$/, ""); // libpng16-16.dll, libcrypto-3-x64.dll
  n = n.replace(/-(aarch64|x86_64|i686)-[a-z0-9_-]+$/, ""); // tesseract-aarch64-apple-darwin
  return n;
}

/**
 * The staged files no vendored entry claims.
 * @param {string[]} files staged file names
 * @param {{ name: string, libraries?: string[] }[]} vendored `tools/vendored.json`'s entries
 * @returns {string[]} the uncredited files, sorted — empty when everything is credited
 */
export function uncredited(files, vendored) {
  return [...new Set(files.filter((f) => !claimFor(f, vendored)))].sort();
}

/**
 * Which entry claims a staged file, and by which claim — or null. An exact claim wins over a
 * wildcard, so a library with an entry of its own is never swallowed by a neighbour's `*`.
 * @returns {{ entry: string, claim: string, wildcard: boolean } | null}
 */
export function claimFor(file, vendored) {
  const key = libraryKey(file);
  let wild = null;
  for (const v of vendored) {
    for (const raw of v.libraries ?? []) {
      const claim = raw.toLowerCase();
      if (claim === key) return { entry: v.name, claim: raw, wildcard: false };
      // ⚠ A bare "*" or a one-letter stem would claim everything: a wildcard needs a real stem.
      if (!wild && claim.endsWith("*") && claim.length > 4 && key.startsWith(claim.slice(0, -1))) wild = { entry: v.name, claim: raw, wildcard: true };
    }
  }
  return wild;
}

/** The staged files that only a WILDCARD claim accepted — to be printed, never silent. */
export function wildcardMatches(files, vendored) {
  return [...new Set(files)].sort().flatMap((f) => {
    const c = claimFor(f, vendored);
    return c?.wildcard ? [{ file: f, entry: c.entry, claim: c.claim }] : [];
  });
}

/** What to print when a staged set is refused. */
/**
 * Why a .deb/.rpm build must REFUSE over its bundled libraries' licence texts — the decision as a
 * pure function, so it can be mutation-tested without running a bundler.
 *
 * ⛔⛔ `tauri.ocr.conf.json` ships `binaries/licences/*` as a resource, and **a glob that matches
 * nothing is not an error to the bundler**: an absent or half-written directory produces a .deb
 * and .rpm holding the libraries and none of their licences, with every step exiting 0. The
 * AppImage cannot hit this — its licences are added by the post-build repack — which is why the
 * package half needs a check of its own.
 * ⚠ Staleness matters as much as presence. Re-stage the OCR tree and the OLD licence directory
 * still matches the glob, so it ships describing the previous tree: right-looking files about the
 * wrong bytes. Compared by mtime, the same shape as `npm run audit` refusing when `src/` is newer
 * than `dist/`.
 *
 * @param {{ files: string[], libNewestMs: number, licNewestMs: number, libDir: string, licDir: string }} s
 * @returns {string} the refusal, or "" to proceed
 */
export function packageLicenceRefusal({ files, libNewestMs, licNewestMs, libDir, licDir }) {
  /* ⚠ Both markers, not just one: a directory holding only licence texts with no INDEX.tsv names
     no library, and one with no SOURCE-OFFER.txt satisfies LGPL's text and not its source offer. */
  for (const marker of ["INDEX.tsv", "SOURCE-OFFER.txt"]) {
    if (!files.includes(marker)) {
      return `${licDir} has no ${marker} — the .deb and .rpm would carry the OCR libraries with no licence texts. Run \`node tools/package-licences.mjs\` in the environment that staged the tree.`;
    }
  }
  if (libNewestMs > licNewestMs) {
    return `${libDir} is NEWER than ${licDir} — the licence texts describe a previous staged tree and would ship as though they described this one. Re-run \`node tools/package-licences.mjs\`.`;
  }
  return "";
}

export function refusal(missing) {
  return (
    `the OCR engine would pack ${missing.length} file(s) that the app's open-source list does not credit:\n` +
    missing.map((m) => `    ${m}   (as "${libraryKey(m)}")`).join("\n") +
    `\n  Each needs an entry in tools/vendored.json — its name, its licence, the licence TEXT from the package's own file,\n` +
    `  and this library's bare name in "libraries" — then \`npm run notices\`. Shipping it uncredited is a licence breach.`
  );
}

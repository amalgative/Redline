import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkStagedTree, claimFor, libraryKey, packageLicenceRefusal, refusal, stagedFiles, uncredited, wildcardMatches } from "../../../tools/ocrCredits.mjs";
import { stripComments } from "../testing/stripComments.ts";

/**
 * The OCR engine's libraries are CREDITED — `tools/ocrCredits.mjs` has the account.
 *
 * Until 2026-10-13 every installer packed Tesseract, Leptonica and a dozen more, and the
 * app's list of open-source components named none: the notices tool reads npm and cargo,
 * and a library staged from the build host is in neither.
 */

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));
interface Entry { name: string; license: string; text: string; libraries?: string[]; sourceUrl?: string; offer?: boolean }
const VENDORED: Entry[] = JSON.parse(readFileSync(root("tools/vendored.json"), "utf8")).vendored;
const OCR = VENDORED.filter((v) => v.libraries?.length);

test("⛔ one library is one library, however a platform spells its file", () => {
  for (const f of ["libwebp.7.dylib", "libwebp.so.7.1.8", "libwebp-7.dll", "lib/libwebp.7.2.0.dylib", "LIBWEBP.dll"]) assert.equal(libraryKey(f), "libwebp", f);
  assert.equal(libraryKey("libpng16.16.dylib"), "libpng16");
  assert.equal(libraryKey("libpng16-16.dll"), "libpng16", "the 16 in the NAME must survive; the one after the dash is a version");
  assert.equal(libraryKey("libcrypto-3-x64.dll"), "libcrypto");
  assert.equal(libraryKey("libstdc++.so.6"), "libstdc++");
  assert.equal(libraryKey("tesseract-aarch64-apple-darwin"), "tesseract");
  assert.equal(libraryKey("tesseract-x86_64-pc-windows-msvc.exe"), "tesseract");
  assert.equal(libraryKey("tesseract-x86_64-unknown-linux-gnu"), "tesseract");
  // Data files are claimed by their whole name: "eng" is a language, not a library.
  assert.equal(libraryKey("eng.traineddata"), "eng.traineddata");
  assert.equal(libraryKey("pdf.ttf"), "pdf.ttf");
});

test("⛔⛔ a staged file NO entry claims is named — and one claimed under another spelling is not", () => {
  const entries = [{ name: "libwebp", libraries: ["libwebp", "libsharpyuv"] }, { name: "Tesseract", libraries: ["tesseract", "libtesseract"] }];
  assert.deepEqual(uncredited(["libwebp.so.7", "libsharpyuv.0.dylib", "tesseract-aarch64-apple-darwin", "libtesseract-5.dll"], entries), []);
  assert.deepEqual(uncredited(["libwebp.so.7", "libjbig.so.2.1", "libssh.so.4", "libjbig.so.2.1"], entries), ["libjbig.so.2.1", "libssh.so.4"]);
  // ⚠ An entry with no `libraries` claims nothing — the two word-list entries must not excuse a library.
  assert.deepEqual(uncredited(["libfoo.so.1"], [{ name: "SCOWL" }]), ["libfoo.so.1"]);
  assert.match(refusal(["libjbig.so.2.1"]), /libjbig\.so\.2\.1 {3}\(as "libjbig"\)/);
});

test("⛔⛔ every library this Mac's OCR engine was measured to pack has an entry, with a real licence text", () => {
  // The set measured on 2026-10-13 (Homebrew): 15 libraries, the binary, and two data files.
  const mac = ["libarchive.13.dylib", "libb2.1.dylib", "libgif.7.2.0.dylib", "libjpeg.8.3.2.dylib", "libleptonica.6.dylib", "liblz4.1.10.0.dylib", "liblzma.5.dylib", "libopenjp2.2.5.4.dylib", "libpng16.16.dylib", "libsharpyuv.0.1.2.dylib", "libtesseract.5.dylib", "libtiff.6.dylib", "libwebp.7.2.0.dylib", "libwebpmux.3.1.2.dylib", "libzstd.1.5.7.dylib", "tesseract-aarch64-apple-darwin", "eng.traineddata", "pdf.ttf"];
  assert.deepEqual(uncredited(mac, VENDORED), []);
  assert.ok(OCR.length >= 14, `only ${OCR.length} entries claim a library — the list has shrunk`);
  for (const e of OCR) {
    assert.ok(e.text.length > 400, `${e.name}: ${e.text.length} characters is a summary, not a licence text`);
    assert.match(e.text, /copyright|public domain|CC0|permission/i, `${e.name}: the text does not read as a licence`);
  }
  // No library is claimed twice: two entries for one file means one of the credits is wrong.
  const all = OCR.flatMap((e) => (e.libraries ?? []).map((l) => l.toLowerCase()));
  assert.deepEqual(all.filter((l, i) => all.indexOf(l) !== i), []);
});

/*
 * ⛔ WHAT SHIPS IS A PROPERTY OF THE BUILD ROUTE. These three lists were read on 2026-10-13
 * out of the PUBLISHED packages (`bsdtar -tf` on each rpm; the file table of each msi):
 * 0.7.4's Linux packages were built by CI on Ubuntu 22.04, 0.7.3's on the Fedora host, and
 * both Windows installers carry the same 55.
 */
const UBUNTU_0_7_4 = [
  "libacl.so.1", "libarchive.so.13", "libbz2.so.1.0", "libdeflate.so.0", "libgif.so.7",
  "libgomp.so.1", "libicudata.so.70", "libicuuc.so.70", "libjbig.so.0", "libjpeg.so.8",
  "liblept.so.5", "liblz4.so.1", "liblzma.so.5", "libnettle.so.8", "libopenjp2.so.7",
  "libpng16.so.16", "libtesseract.so.4", "libtiff.so.5", "libwebp.so.7", "libwebpmux.so.3",
  "libxml2.so.2", "libz.so.1", "libzstd.so.1",
];
const FEDORA_0_7_3 = [
  "libLerc.so.4", "libbrotlicommon.so.1", "libbrotlidec.so.1", "libcbor.so.0.13",
  "libcom_err.so.2", "libcrypt.so.2", "libcrypto.so.3", "libcurl.so.4", "libevent-2.1.so.7",
  "libfido2.so.1", "libgif.so.7", "libgssapi_krb5.so.2", "libidn2.so.0", "libjbig.so.2.1",
  "libjpeg.so.62", "libk5crypto.so.3", "libkeyutils.so.1", "libkrb5.so.3", "libkrb5support.so.0",
  "liblber.so.2", "libldap.so.2", "libleptonica.so.6", "libnghttp2.so.14", "libnghttp3.so.9",
  "libngtcp2.so.16", "libngtcp2_crypto_ossl.so.0", "libpcre2-8.so.0", "libpng16.so.16",
  "libpsl.so.5", "libsasl2.so.3", "libselinux.so.1", "libsharpyuv.so.0", "libssh.so.4",
  "libssl.so.3", "libtesseract.so.5.5", "libtiff.so.6", "libudev.so.1", "libunistring.so.5",
  "libwebp.so.7", "libwebpmux.so.3", "libz.so.1", "libzstd.so.1",
];
const WINDOWS_0_7_3_AND_0_7_4 = [
  "libarchive-13.dll", "libb2-1.dll", "libbrotlicommon.dll", "libbrotlidec.dll", "libbz2-1.dll",
  "libcairo-2.dll", "libcurl-4.dll", "libdatrie-1.dll", "libdeflate.dll", "libexpat-1.dll",
  "libffi-8.dll", "libfontconfig-1.dll", "libfreetype-6.dll", "libfribidi-0.dll",
  "libgcc_s_seh-1.dll", "libgif-7.dll", "libgio-2.0-0.dll", "libglib-2.0-0.dll",
  "libgmodule-2.0-0.dll", "libgobject-2.0-0.dll", "libgraphite2.dll", "libharfbuzz-0.dll",
  "libiconv-2.dll", "libicudt78.dll", "libicuin78.dll", "libicuuc78.dll", "libidn2-0.dll",
  "libintl-8.dll", "libjbig-0.dll", "libjpeg-8.dll", "libleptonica-6.dll", "libLerc.dll",
  "liblz4.dll", "liblzma-5.dll", "libopenjp2-7.dll", "libpango-1.0-0.dll",
  "libpangocairo-1.0-0.dll", "libpangoft2-1.0-0.dll", "libpangowin32-1.0-0.dll",
  "libpcre2-8-0.dll", "libpixman-1-0.dll", "libpng16-16.dll", "libpsl-5.dll",
  "libsharpyuv-0.dll", "libssh2-1.dll", "libstdc++-6.dll", "libtesseract-5.dll", "libthai-0.dll",
  "libtiff-6.dll", "libunistring-5.dll", "libwebp-7.dll", "libwebpmux-3.dll",
  "libwinpthread-1.dll", "libzstd.dll", "zlib1.dll",
];

/**
 * ⛔ **STILL OWED, BY NAME — and this list may only SHRINK.** Every library in a published
 * package that no entry claims yet. The staging step refuses a build that packs one, so a
 * release cannot go out while its platform has a name here; the test pins the list exactly so
 * that crediting one means deleting it from here, and a NEW uncredited name cannot hide
 * among the old ones.
 */
const OWED: Record<string, string[]> = {
  // ALL EMPTY since 2026-10-18, and PINNED empty rather than deleted: "owed: nothing" is a
  // claim worth keeping. The last was `libz` — zlib-ng's text joined zlib's entry.
  // A name appearing here again means a published package holds a library nobody credits.
  ubuntu: [],
  fedora: [],
  windows: [],
};

test("⛔⛔ every library in a PUBLISHED package is credited — or is owed by name, and the owed list only shrinks", () => {
  const sets = { ubuntu: UBUNTU_0_7_4, fedora: FEDORA_0_7_3, windows: WINDOWS_0_7_3_AND_0_7_4 };
  assert.deepEqual([UBUNTU_0_7_4.length, FEDORA_0_7_3.length, WINDOWS_0_7_3_AND_0_7_4.length], [23, 42, 55]);
  for (const [platform, files] of Object.entries(sets)) {
    assert.deepEqual(uncredited(files, VENDORED), [...OWED[platform]!].sort(), `${platform}: the uncredited libraries are not the ones recorded as owed`);
  }
});

test("⚠ a claim ending in * covers a library whose NAME carries its version — and says that it did", () => {
  const entries = [{ name: "ICU", libraries: ["libicu*"] }, { name: "Exact", libraries: ["libicuextra"] }, { name: "Greedy", libraries: ["*", "lib*"] }];
  assert.deepEqual(claimFor("libicuuc78.dll", entries), { entry: "ICU", claim: "libicu*", wildcard: true });
  assert.deepEqual(claimFor("libicudata.so.70", entries), { entry: "ICU", claim: "libicu*", wildcard: true });
  // An exact claim wins, wherever it sits in the list.
  assert.deepEqual(claimFor("libicuextra.so.1", entries), { entry: "Exact", claim: "libicuextra", wildcard: false });
  // ⛔ A wildcard with no real stem would claim everything; it claims nothing.
  assert.equal(claimFor("libjbig.so.0", entries), null);
  assert.deepEqual(wildcardMatches(["libicuuc78.dll", "libicuextra.so.1", "libjbig.so.0"], entries), [{ file: "libicuuc78.dll", entry: "ICU", claim: "libicu*" }]);
  /*
   * ⚠ TWO wildcards in the real list, and both for the SAME reason: the soname carries the
   * version, so an exact claim would refuse on every upgrade of a library nobody has changed.
   * `libicuuc78.dll` → key `libicuuc78` (the Windows spelling carries ICU's version; Linux's
   * `libicuuc.so.70` → `libicuuc`); `libevent-2.1.so.7` → key `libevent-2.1`. Neither is a convenience, and nothing else may join them without the same
   * justification — a wildcard accepts a library no one has read.
   * ⚠ `libevent_core-2.1.so.7` has an UNDERSCORE and is not matched by `libevent-*`, which is
   * what we want: a second libevent library would be refused by name rather than swallowed.
   */
  assert.deepEqual(VENDORED.flatMap((v) => (v.libraries ?? []).filter((l) => l.includes("*"))), ["libicu*", "libevent-*"]);
});

test("⛔⛔ a copyleft library is accepted ONLY as a separate file with a source address, under the written offer", () => {
  const copyleft = VENDORED.filter((v) => /\b(LGPL|AGPL|GPL)-/.test(v.license) && !/^(MIT|MPL-2\.0)( OR |$)/.test(v.license));
  assert.ok(copyleft.length >= 10, `only ${copyleft.length} copyleft entries — the pattern has stopped finding them`);
  for (const v of copyleft) {
    assert.ok(v.libraries?.length, `${v.name} is copyleft and claims no library file`);
    assert.match(v.sourceUrl ?? "", /^https:\/\/\S+$/, `${v.name} is copyleft and does not say where its source is published`);
  }
  const offers = VENDORED.filter((v) => v.offer);
  assert.equal(offers.length, 1);
  assert.match(offers[0]!.text, /for at least three years[\s\S]*support@amalgative\.com/);
  // The offer as SHIPPED lists every one of them — the list is generated, not typed.
  const generated = readFileSync(root("src/generated/notices.ts"), "utf8");
  assert.ok(generated.includes(`Libraries (${copyleft.length}):`), `the shipped offer does not list ${copyleft.length} libraries — run \`npm run notices\``);
  for (const v of copyleft) assert.ok(generated.includes(JSON.stringify(`${v.name} — ${v.license}`).slice(1, -1)), `${v.name} is not in the shipped offer's list`);
  // ⛔ …and the tool keeps the door that narrow: never an npm or cargo dependency.
  const tool = stripComments(readFileSync(root("tools/notices.mjs"), "utf8"));
  assert.match(tool, /if \(e\.source !== "vendored" \|\| !e\.separateLibrary\) return false;/);
  assert.match(tool, /if \(verdict === "copyleft" && separateCopyleftAccepted\(e\)\) continue;/);
});

test("⚠⚠ …and they reach the app: each is in the generated list the Acknowledgements screen shows", () => {
  const generated = readFileSync(root("src/generated/notices.ts"), "utf8");
  for (const e of OCR) assert.ok(generated.includes(JSON.stringify(e.name)), `${e.name} is declared and not in src/generated/notices.ts — run \`npm run notices\``);
});

test("⛔ the staging tool ASKS, last, on every platform — and removes a tree it refuses", () => {
  const tool = stripComments(readFileSync(root("tools/ocr-sidecar.mjs"), "utf8"));
  assert.match(tool, /\nverify\(\);\nassertCredited\(\);\s*$/, "the staging tool no longer ends by asking whether what it staged is credited");
  const fn = tool.slice(tool.indexOf("function assertCredited()"));
  assert.match(fn, /checkStagedTree\(OUT, join\(ROOT, "tools", "vendored\.json"\)\)/);
  assert.match(fn, /rmSync\(OUT, \{ recursive: true, force: true \}\)/, "a refused tree is left on disk for the next build to pack");
  assert.match(fn, /process\.exit\(1\)/);
  assert.match(fn, /staged\.length === 0\) throw/, "an empty tree would pass the question by vacuity");
  assert.match(fn, /for \(const w of wildcards\) console\.log/, "a wildcard match is no longer printed");
});

/** A staged tree in a temp folder: `files` maps a relative path to "file" or "link". */
function tree(files: Record<string, "file" | "link">): string {
  const dir = mkdtempSync(join(tmpdir(), "ocr-credits-"));
  const real = mkdtempSync(join(tmpdir(), "ocr-credits-real-"));
  for (const [rel, kind] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    if (kind === "file") writeFileSync(join(dir, rel), "x");
    else {
      writeFileSync(join(real, rel.replace(/\//g, "_")), "x");
      symlinkSync(join(real, rel.replace(/\//g, "_")), join(dir, rel));
    }
  }
  return dir;
}

test("⛔⛔ the question is asked of the tree ON DISK — through links, which is how the host build holds it", () => {
  const vendored = root("tools/vendored.json");
  // The shape tools/hostbuild/linux-build.sh makes: a real directory whose entries are links.
  const linked = tree({ "tesseract-x86_64-unknown-linux-gnu": "link", "lib/libtesseract.so.5.5": "link", "lib/libnotcredited.so.9": "link", "tessdata/eng.traineddata": "link", "tessdata/configs/tsv": "file" });
  try {
    assert.deepEqual(stagedFiles(linked).sort(), ["eng.traineddata", "libnotcredited.so.9", "libtesseract.so.5.5", "tesseract-x86_64-unknown-linux-gnu"], "a linked file was not seen, or a tessdata subfolder's file was counted");
    const r = checkStagedTree(linked, vendored);
    /*
     * ⚠⚠ **A FICTITIOUS NAME, AND IT HAS TO BE.** This was `libjbig.so.2.1` until the Fedora
     * entries landed on 2026-10-13 — and then JBIG-KIT was credited, the fixture had no
     * uncredited library left, and a test about REFUSING an uncredited file began asserting
     * that nothing was refused. A fixture that depends on something being ABSENT from a list
     * whose whole purpose is to GROW goes stale the moment the work succeeds.
     * ▶ `libnotcredited.so.9` is not a real library and no entry will ever claim it, so this
     * keeps testing the refusal rather than the current state of the credits.
     */
    assert.deepEqual(r.missing, ["libnotcredited.so.9"], "the one library no entry claims is not the one reported");
  } finally {
    rmSync(linked, { recursive: true, force: true });
  }
  const icu = tree({ "tesseract-x86_64-pc-windows-msvc.exe": "file", "lib/libicuuc78.dll": "file", "lib/libpng16-16.dll": "file" });
  try {
    const r = checkStagedTree(icu, vendored);
    assert.deepEqual(r.missing, []);
    assert.deepEqual(r.wildcards.map((w) => w.file), ["libicuuc78.dll"]);
  } finally {
    rmSync(icu, { recursive: true, force: true });
  }
  // Nothing there is nothing staged — each caller refuses that itself rather than passing.
  assert.deepEqual(stagedFiles(join(tmpdir(), "ocr-credits-no-such-folder")), []);
});

test("⛔⛔ EVERY route to an installer is asked: the build wrapper refuses to pack an uncredited tree", () => {
  // Two routes never run the staging tool — the host build links an old tree, the macOS
  // script uses the one lying in the checkout — and every route runs `npm run tauri build`.
  assert.match(JSON.parse(readFileSync(root("package.json"), "utf8")).scripts.tauri, /^node tools\/tauri\.mjs$/);
  const wrapper = stripComments(readFileSync(root("tools/tauri.mjs"), "utf8"));
  const ask = wrapper.indexOf("checkStagedTree(");
  const start = wrapper.indexOf("spawn(process.execPath");
  assert.ok(ask > 0 && start > ask, "the wrapper starts the build before asking — or no longer asks");
  const block = wrapper.slice(wrapper.indexOf("const packsOcr"), start);
  assert.match(block, /args\[0\] === "build" && args\.some\(\(a\) => \/.*tauri\\\.ocr\\\.conf\\\.json\$\/\.test\(a\)\)/, "the check is no longer keyed off the argument that makes the bundler pack the tree");
  assert.match(block, /if \(missing\.length\) \{[\s\S]*?process\.exit\(1\);/);
  assert.match(block, /if \(staged\.length === 0\) \{[\s\S]*?process\.exit\(1\);/, "an empty tree would be packed as credited");
  // …and each route really does pass that argument when it packs the engine.
  for (const route of [".github/workflows/linux.yml", ".github/workflows/macos.yml", ".github/workflows/windows.yml"]) {
    assert.match(readFileSync(root(route), "utf8"), /tauri\.ocr\.conf\.json/, `${route} no longer names the OCR config — does it still pack the engine, and by what argument?`);
  }
  for (const route of ["tools/hostbuild/linux-build.sh", "tools/macos-release.sh", "tools/hostbuild/win-build.ps1"]) {
    if (!existsSync(root(route))) continue;
    assert.match(readFileSync(root(route), "utf8"), /tauri\.ocr\.conf\.json/, `${route} no longer names the OCR config — does it still pack the engine, and by what argument?`);
  }
});

test("what is staged on THIS machine is credited", { skip: existsSync(root("src-tauri/binaries/lib")) ? false : "no OCR engine is staged here (src-tauri/binaries/lib) — run `npm run ocr:sidecar`" }, () => {
  const staged = stagedFiles(root("src-tauri/binaries"));
  assert.ok(staged.length > 3, `only ${staged.length} staged files — the tree is not what this test thinks it is`);
  assert.deepEqual(uncredited(staged, VENDORED), [], "this machine's staged OCR tree holds files the app does not credit");
});

/*
 * ⛔⛔ The .deb/.rpm licence refusal. Its whole point is that the bundler does NOT fail on a glob
 * matching nothing, so without this the packages ship libraries with no licence texts and every
 * step exits 0. The reasoning is at `packageLicenceRefusal`.
 */
const OK = { files: ["INDEX.tsv", "SOURCE-OFFER.txt", "zlib-ng-compat.LICENSE.txt"], libNewestMs: 1000, licNewestMs: 2000, libDir: "/r/lib", licDir: "/r/licences" };

test("⛔⛔ a staged, current licence directory proceeds", () => {
  assert.equal(packageLicenceRefusal(OK), "");
  /* ⚠ Equal mtimes proceed: re-staging and re-crediting in one run can land in the same
     millisecond, and refusing that would make a correct build unreproducible. */
  assert.equal(packageLicenceRefusal({ ...OK, libNewestMs: 2000, licNewestMs: 2000 }), "");
});

test("⛔⛔ it refuses an EMPTY or half-written directory — the bundler would not", () => {
  assert.match(packageLicenceRefusal({ ...OK, files: [] }), /has no INDEX\.tsv/);
  /* ⚠ BOTH markers, not one: texts with no INDEX.tsv name no library, and an INDEX with no
     SOURCE-OFFER.txt satisfies the LGPL's text requirement and not its source offer. */
  assert.match(packageLicenceRefusal({ ...OK, files: ["INDEX.tsv", "a.LICENSE"] }), /has no SOURCE-OFFER\.txt/);
  assert.match(packageLicenceRefusal({ ...OK, files: ["SOURCE-OFFER.txt", "a.LICENSE"] }), /has no INDEX\.tsv/);
});

test("⚠⚠ Ubuntu 24.04 ARM64 OCR sidecar transitive libraries are credited", () => {
  assert.deepEqual(
    uncredited(
      [
        "libgmp.so.10",
        "libgnutls.so.30",
        "libhogweed.so.6",
        "libp11-kit.so.0",
        "librtmp.so.1",
        "libtasn1.so.6",
        "tesseract-aarch64-unknown-linux-gnu",
        "eng.traineddata",
      ],
      VENDORED,
    ),
    [],
  );
});

test("⚠⚠ it refuses a STALE directory — right-looking files about the wrong bytes", () => {
  const stale = packageLicenceRefusal({ ...OK, libNewestMs: 5000, licNewestMs: 2000 });
  assert.match(stale, /is NEWER than/);
  assert.match(stale, /describe a previous staged tree/);
  /* ⚠ It names the re-run, because a refusal nobody can act on gets worked around. */
  assert.match(stale, /package-licences\.mjs/);
});

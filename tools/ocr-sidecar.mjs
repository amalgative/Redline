#!/usr/bin/env node
/**
 * §H4b's packaging spike — stage a RELOCATABLE Tesseract as a Tauri sidecar.
 *
 * ## ⚠⚠ WHAT THE SPIKE IS FOR
 *
 * `spec_hard.md` §H4b: *"the packaging risk is real and must be resolved before
 * writing recognition code … a Rust command that returns a version string from a
 * bundled build on all three targets."* This is the macOS leg, and it is a
 * script rather than a set of instructions because **a recipe recorded on the
 * day it was found is still unverified** (CLAUDE.md). Run it; it verifies
 * itself and refuses.
 *
 * ## ⛔⛔ ON THE LINUX HOST, RUN THIS IN `editor-build` — NOT ON THE HOST
 *
 * Measured 2026-10-19. Staging and CREDITING must happen in the same environment, and the one
 * that counts is the one that BUILDS: `tools/hostbuild/linux-build.sh` re-execs itself inside
 * `editor-build` and runs `npm run tauri build` there, so `tools/tauri.mjs`'s credit check and
 * the AppImage licence step's `rpm -qf`/`rpm -qL` all read the BOX's package database.
 *
 *     distrobox enter editor-build -- bash -lc \
 *       'export PATH="$HOME/.nvm/versions/node/v26.8.1/bin:$PATH" && cd <checkout> && npm run ocr:sidecar'
 *
 * ⚠ The nvm PATH is required: `node-check.mjs` demands 26.8.1 and the box has Node 22.
 * ⚠⚠ **The two environments genuinely differ, so this is not pedantry.** The host has
 * `libcurl-minimal-8.18.0-12.fc44`; the box has full `libcurl-8.18.0-6.fc44`, which pulls
 * `libnghttp3` — a library the host does not have AT ALL. Stage on the host and the tree is
 * missing it; credit on the host a tree staged in the box and `rpm -qf` cannot name it. Either
 * way the mismatch surfaces as a licence refusal that looks like a packaging bug.
 * ▶ Evidence that 0.7.3's shipped tree was staged in the box too: a fresh box stage reproduces
 * all 42 of its libraries BYTE-IDENTICALLY, `libnghttp3.so.9` included.
 * ⚠ This host is image-based (Bazzite), so `dnf install tesseract` does not work on it and
 * layering it with `rpm-ostree` is not needed — the box already has it.
 *
 * ## ⚠⚠⚠ THE THREE THINGS THAT MAKE THIS HARDER THAN "COPY THE BINARY"
 *
 * 1. **Homebrew's binary names its libraries by ABSOLUTE PATH.** Measured:
 *    `/opt/homebrew/bin/tesseract` loads `libtesseract`, `libleptonica` and
 *    `libarchive` from `/opt/homebrew/...`, and leptonica pulls seven image
 *    codecs after them. **Ten non-system dylibs**, none of which exist on a
 *    customer's Mac. ⚠ A sidecar copied without relocation RUNS PERFECTLY on
 *    the developer's machine and fails on every other one.
 * 2. ⚠⚠ **`install_name_tool` INVALIDATES THE CODE SIGNATURE, and on arm64 an
 *    invalid signature is FATAL** — the kernel kills the process rather than
 *    warning. Every rewritten Mach-O must be re-signed (`codesign -f -s -`).
 *    Nothing about this shows up as a link error; it shows up as "Killed: 9".
 * 3. ⚠⚠⚠ **HOMEBREW LIBRARIES MIX ABSOLUTE AND `@rpath` INSTALL NAMES, AND A
 *    WALK THAT FOLLOWS ONLY ABSOLUTE ONES SILENTLY DROPS LIBRARIES.** Measured
 *    on this script's first run: `libwebpmux.3.dylib` names
 *    `@rpath/libsharpyuv.0.dylib`, which the closure skipped, so `libsharpyuv`
 *    was never copied. ▶ **The path audit below would have passed** — an
 *    `@rpath/` reference contains no `/opt/homebrew` — and the sidecar was
 *    dead. Only the RUN caught it, with `dyld: Library not loaded`. Both checks
 *    are kept, and a third was added: every `@rpath/` name must resolve to a
 *    file actually present in `lib/`.
 * 4. **`tessdata` is not optional and is not small.** Tesseract reads
 *    `eng.traineddata` at run time from `TESSDATA_PREFIX`. ⚠ Homebrew ships
 *    22 MB of it; only `eng` (3.9 MB) is needed for the AEC case, and taking the
 *    lot would put `osd` (10 MB) and `snum` (8 MB) into every download.
 *
 * ⚠ `brew info tesseract` lists cairo, glib, harfbuzz, pango and icu4c as
 * dependencies. **NONE of them is in the runtime chain** — they belong to the
 * training tools. Reading the formula instead of the binary overstates the
 * bundle by an order of magnitude, and understates which libraries actually
 * have to travel. Read `otool -L`, not the formula.
 *
 *   node tools/ocr-sidecar.mjs           # stage + verify
 *   node tools/ocr-sidecar.mjs --verify  # verify an existing stage only
 */
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkStagedTree, refusal } from "./ocrCredits.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "src-tauri", "binaries");

/** ⚠ Anything under these prefixes ships with macOS and must NOT be copied —
 *  bundling a system library is how an app stops working after an OS update. */
const SYSTEM = ["/usr/lib/", "/System/Library/"];

/**
 * The Tauri target triple this host produces.
 *
 * ⚠⚠ Tauri matches `externalBin` files by EXACT triple suffix and, on a
 * mismatch, reports the file as missing rather than as wrongly named. Ask rustc
 * rather than guessing from `process.arch`, which cannot tell an
 * `x86_64-apple-darwin` cross-build from a native arm64 one.
 */
function triple() {
  const idx = process.argv.indexOf("--target");
  const fromArg = idx >= 0 ? (process.argv[idx + 1] ?? "").trim() : "";
  const fromEnv = (process.env.AMED_TARGET_TRIPLE ?? "").trim();
  if (fromArg) return fromArg;
  if (fromEnv) return fromEnv;
  const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const m = /^host:\s*(\S+)$/m.exec(out);
  if (!m) throw new Error("rustc -vV did not report a host triple");
  return m[1];
}

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" });

/**
 * Non-system libraries a Mach-O names, exactly as its load commands write them.
 *
 * ⚠⚠ **`@rpath/…` AND `@loader_path/…` ENTRIES ARE KEPT.** They are the ones
 * that cost a run — see point 3 in the header. Filtering to absolute paths, the
 * obvious reading of "a library it depends on", drops them.
 */
function linkedLibs(macho) {
  return sh("otool", ["-L", macho])
    .split("\n")
    .slice(1)
    .map((l) => l.trim().split(" (")[0])
    .filter((p) => p && !SYSTEM.some((s) => p.startsWith(s)));
}

/**
 * Where a load-command name points on THIS machine.
 *
 * ⚠ A relative name is resolved against the referring library's own directory
 * first — Homebrew keeps a formula's libraries together — and then against
 * `/opt/homebrew/lib`, which is the symlink farm every formula links into. That
 * is not a general `@rpath` resolver (it ignores `LC_RPATH` order) and it does
 * not need to be: it either finds the file or the caller refuses.
 */
function locate(name, referrer) {
  if (name.startsWith("/")) return existsSync(name) ? realpathSync(name) : null;
  const base = basename(name);
  for (const dir of [dirname(referrer), "/opt/homebrew/lib", "/usr/local/lib"]) {
    const c = join(dir, base);
    if (existsSync(c)) return realpathSync(c);
  }
  return null;
}

/** Every non-system dylib reachable from `root`, transitively. */
function closure(root) {
  const seen = new Map();
  const missing = [];
  const queue = [root];
  while (queue.length) {
    const m = queue.shift();
    for (const lib of linkedLibs(m)) {
      const base = basename(lib);
      if (seen.has(base)) continue;
      const real = locate(lib, m);
      if (!real) {
        /* ⚠ A library's first `otool -L` line is its OWN install name. After
           the rewrite that is `@rpath/<self>`, which resolves to itself; before
           it, it is the absolute path. Either way it is not a miss. */
        if (base !== basename(m)) missing.push(`${basename(m)} → ${lib}`);
        continue;
      }
      seen.set(base, real);
      queue.push(real);
    }
  }
  if (missing.length) {
    console.error("\n⛔ these load-command names could not be resolved on this machine:");
    for (const x of missing) console.error(`   ${x}`);
    process.exit(1);
  }
  return seen;
}

/**
 * ⚠⚠ **RE-SIGN AFTER EVERY REWRITE.** `install_name_tool` edits the Mach-O in
 * place and leaves the code-directory hash stale. On Apple Silicon that is not a
 * warning — the binary is killed on exec, with no message naming the cause.
 */
function resign(path) {
  /* ⚠⚠ A RELEASE build signs with the Developer ID (2026-09-15, macOS release): Apple's
     notary REJECTS any Mach-O in the bundle that is ad-hoc signed, lacks the hardened
     runtime, or has no secure timestamp — and these dylibs sit in Resources, where Tauri
     does not sign. AMED_CODESIGN_IDENTITY is the identity NAME, never a secret. Without
     it, the ad-hoc signature a local build needs to run at all. */
  const identity = (process.env.AMED_CODESIGN_IDENTITY ?? "").trim();
  if (identity) sh("codesign", ["--force", "--options", "runtime", "--timestamp", "--sign", identity, path]);
  else sh("codesign", ["--force", "--sign", "-", "--timestamp=none", path]);
}

/**
 * ⚠⚠⚠ **LINUX AND WINDOWS: WRITTEN HERE, FIRST RUN IN CI ON 2026-09-14.**
 * ▶ Both `stageLinux` and `stageWindows` STAGED AND VERIFIED on GitHub's runners
 * (linux-build 34832311805, windows-build 34832309804 — the "Stage and verify the
 * OCR sidecar" step passed on both). Both PACKAGED layouts were then proved by
 * the workflows' own checks: Linux's .deb/AppImage/.rpm, and — on the second
 * Windows run (34834884458) — a silent NSIS install whose installed
 * tesseract.exe listed `eng` with a stripped PATH. The paragraphs below are kept
 * as written; they describe why the checks exist. ⚠ A human launching the app and
 * running Recognise Text on Windows or Linux is still unmeasured.
 *
 * §H4b asks for the spike *"on all three targets"* and only macOS has been
 * answered — the machine this was written on has neither of the other two, and
 * no distrobox. `docs/OCR_SIDECAR.md` carried these as prose; they are code now
 * for one reason and it is not confidence: **the verification is mechanical
 * either way**, so a person on a Linux box gets a run that either succeeds or
 * refuses with a named cause, instead of a paragraph to translate.
 *
 * ⚠⚠ Do not quote either branch as a measurement, and do not mark §H4b
 * answered because this file mentions them. The rule this repo already carries:
 * **a recipe recorded on the day it was found is still unverified**, and
 * compiling it into JavaScript does not change that.
 *
 * ⚠ The verify step below is deliberately platform-generic in SHAPE — no
 * absolute host-prefix references survive, every dynamic dependency named is
 * present, and it RUNS with the environment stripped — so whichever branch
 * staged the tree, the same three questions decide it.
 */
function hostKind() {
  if (process.platform === "darwin") return "darwin";
  if (process.platform === "linux") return "linux";
  if (process.platform === "win32") return "win32";
  throw new Error(`no staging branch for ${process.platform}`);
}

/**
 * Linux staging — ⚠⚠ **UNRUN.**
 *
 * The analogues of the macOS tools: `ldd` for the closure, `patchelf` for the
 * rpath, and **no signing step at all** (ELF carries no code signature, so the
 * trap that kills an arm64 Mach-O after `install_name_tool` has no equivalent).
 *
 * ⚠⚠⚠ **`$ORIGIN` MUST REACH `patchelf` LITERALLY.** Passed through a shell it
 * expands to nothing and the rpath becomes `/lib`, which points at the system
 * and therefore WORKS ON THE BUILD MACHINE. `execFileSync` takes an argv array
 * and never invokes a shell, which is why this is safe here and why the prose
 * version in `docs/OCR_SIDECAR.md` warned about quoting.
 *
 * ⚠⚠ **glibc version skew is the Linux equivalent of this whole problem.** A
 * sidecar built against a newer glibc will not start on an older distribution,
 * and nothing in this script can see that — build it in the oldest supported
 * container. It is not a bug this can catch; it is a build-host decision.
 *
 * ⚠ Which libraries travel is a JUDGEMENT the macOS branch did not have to
 * make: Homebrew's live under a prefix nothing else uses, while a
 * distribution's sit in `/usr/lib` beside `libc` and `libstdc++`, which must
 * NOT be bundled — shipping them is how an app stops working after a system
 * update. So the copy list is the closure MINUS a deny-list, and the deny-list
 * is the part most likely to be wrong on a distribution nobody has tried.
 */
const LINUX_SYSTEM = [
  /^libc\.so/, /^libm\.so/, /^libdl\.so/, /^libpthread\.so/, /^librt\.so/,
  /^libstdc\+\+\.so/, /^libgcc_s\.so/, /^ld-linux/, /^libresolv\.so/,
];

function stageLinux() {
  const bin = realpathSync(sh("which", ["tesseract"]).trim());
  const t = triple();
  const libDir = join(OUT, "lib");
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(libDir, { recursive: true });

  /* `ldd` prints `name => /path (0x…)`; the arrow form is the only one that
     names a file. Lines without it are the loader itself or a vDSO. */
  const libs = new Map();
  for (const line of sh("ldd", [bin]).split("\n")) {
    const m = /^\s*(\S+)\s+=>\s+(\/\S+)/.exec(line);
    if (!m) continue;
    const [, name, path] = m;
    if (LINUX_SYSTEM.some((r) => r.test(name))) continue;
    if (existsSync(path)) libs.set(name, realpathSync(path));
  }

  const dest = join(OUT, `tesseract-${t}`);
  copyFileSync(bin, dest);
  chmodSync(dest, 0o755);
  for (const [name, src] of libs) {
    copyFileSync(src, join(libDir, name));
    chmodSync(join(libDir, name), 0o755);
  }

  /* ⚠ The binary looks one directory DOWN, a library looks beside itself —
     the same asymmetry as the macOS branch, for the same reason. */
  /*
   * ## ⚠⚠⚠ TWO ENTRIES, AND THE SECOND IS WHERE A LINUX PACKAGE PUTS THE LIBRARIES
   *
   * This was `$ORIGIN/lib` alone, which is right for the STAGED tree (and the
   * `ldd` check below) and wrong for an INSTALLED package: Tauri puts the
   * sidecar in `usr/bin/` beside the app, and the `binaries/lib/*` resources in
   * `usr/lib/<productName>/lib/` — so `$ORIGIN/lib` is `/usr/bin/lib`, which is
   * nothing. Measured 2026-09-13 from Tauri's source at the locked versions
   * (`tauri-utils` 2.9.3 resolves `../lib/{name}`; `tauri-codegen` 2.6.3 sets the
   * name to `productName`). ⚠⚠ **And it would have PASSED on any machine with
   * Tesseract installed system-wide**, because the dynamic linker falls back to
   * the system's `libtesseract`/`libleptonica` by soname — the bug would only
   * ever appear on a tester's clean machine. The Linux workflow removes the
   * system copies before running the installed sidecar for exactly that reason.
   * ▶ `$ORIGIN/../lib/<productName>/lib`, with the product name READ from
   * `tauri.conf.json` rather than spelled again here — a second copy of it is
   * how the two would come to disagree. It contains a SPACE; `execFileSync`
   * passes argv without a shell, so it reaches `patchelf` intact, like `$ORIGIN`.
   */
  const productName = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8")).productName;
  if (!productName) throw new Error("tauri.conf.json has no productName — cannot derive where a Linux package installs the libraries");
  sh("patchelf", ["--set-rpath", `$ORIGIN/lib:$ORIGIN/../lib/${productName}/lib`, dest]);
  for (const name of libs.keys()) sh("patchelf", ["--set-rpath", "$ORIGIN", join(libDir, name)]);

  copyTessdata(bin);
  return { dest, libDir, t };
}

/**
 * Windows staging — ⚠⚠ **UNRUN**, and the easiest of the three.
 *
 * Windows resolves a DLL from the executable's own directory first, so **there
 * is no rewriting to do at all**: copy `tesseract.exe` and the DLLs beside it
 * into one folder and it works. No `patchelf`, no `install_name_tool`, no
 * signing.
 *
 * ⚠⚠⚠ **THE NAME IS THE TRAP.** Tauri matches the target triple BEFORE the
 * extension, so the file must be `tesseract-x86_64-pc-windows-msvc.exe`. A
 * file named `tesseract.exe-x86_64-pc-windows-msvc` is reported as MISSING
 * rather than as misnamed, which sends somebody looking for the wrong problem.
 *
 * ⚠ There is no Homebrew. The candidate is the UB-Mannheim installer's
 * `tesseract.exe`, which ships its DLLs beside it; vcpkg's build is the
 * alternative.
 */
function stageWindows() {
  const bin = realpathSync(sh("where", ["tesseract"]).split("\n")[0].trim());
  const t = triple();
  const from = dirname(bin);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  /* ⚠ `.exe` LAST — see the naming trap above. */
  const dest = join(OUT, `tesseract-${t}.exe`);
  copyFileSync(bin, dest);
  /*
   * Every DLL beside the executable travels: Windows has no `ldd`, and the
   * installer's directory is already the closure somebody else computed.
   *
   * ## ⚠⚠⚠ INTO `lib/`, AND TWO DEFECTS WERE HIDING IN WHERE THEY USED TO GO
   *
   * They were copied to `OUT` itself, beside the staged exe. Read 2026-09-13,
   * against `src-tauri/tauri.ocr.conf.json` and never run:
   *
   * 1. **Nothing bundled them.** That config ships `externalBin: binaries/tesseract`
   *    and resources `binaries/lib/*`, `binaries/tessdata/*` — no pattern names
   *    a DLL at `binaries/`. The STAGED sidecar would verify (its DLLs sit beside
   *    it) and the INSTALLED one could not start. **The instrument checked a
   *    different object from the one that ships.**
   * 2. **The build would likely have failed first.** Windows never created
   *    `binaries/lib/`, and Tauri refuses a resource glob that matches no file.
   *
   * ▶ `lib/` satisfies the base glob on every platform, and
   * `src-tauri/tauri.ocr.windows.conf.json` re-targets that one key to the
   * install ROOT on Windows, where DLL search looks — beside `tesseract.exe`,
   * because Windows has no rpath. ⚠ UNRUN; `.github/workflows/windows-build.yml`
   * installs the real installer and runs the INSTALLED sidecar with a stripped
   * PATH, which is the instrument that can tell these apart.
   */
  const libDir = join(OUT, "lib");
  mkdirSync(libDir, { recursive: true });
  let dlls = 0;
  for (const f of readdirSync(from)) {
    if (f.toLowerCase().endsWith(".dll")) { copyFileSync(join(from, f), join(libDir, f)); dlls++; }
  }
  /* ⚠ SIZE FIRST (CLAUDE.md). A Tesseract with no DLLs beside it is not the
     UB-Mannheim layout this branch assumes, and an empty `lib/` would satisfy
     the resource glob only if it had files — so refuse rather than stage a
     sidecar that cannot load. */
  if (dlls === 0) {
    throw new Error(`no .dll beside ${bin} — this is not the UB-Mannheim layout stageWindows expects, and the sidecar could not load`);
  }
  copyTessdata(bin);
  return { dest, libDir, t };
}

/**
 * Where THIS host keeps `eng.traineddata` — or a refusal naming everywhere it looked.
 *
 * ## ⚠⚠⚠ THE HOMEBREW SHAPE WAS HARDCODED, AND FEDORA DOES NOT USE IT
 *
 * This was `join(dirname(dirname(bin)), "share", "tessdata")` — `/usr/share/tessdata`
 * for `/usr/bin/tesseract`. **Fedora ships `/usr/share/tesseract/tessdata`.**
 * MEASURED 2026-09-10 on the Linux host: `/usr/share/tessdata` absent,
 * `/usr/share/tesseract/tessdata/eng.traineddata` present, and the staged
 * `tessdata/` came out EMPTY. `--list-langs` then reported `(0)` and the sidecar
 * could not OCR at all — *"Tesseract couldn't load any languages!"*.
 *
 * ⚠⚠ **AND THE PATH WAS THE SHALLOWER HALF.** The copy was
 * `if (existsSync(f)) copyFileSync(f)` — a SILENT SKIP. Fixing only the path
 * leaves the same trap armed for the next distro that moves the directory, and
 * the symptom is identical: a sidecar that stages, verifies, and cannot read a
 * word. **A sidecar staged without a language file is not a sidecar**, so this
 * refuses rather than continuing.
 *
 * ⚠ `$TESSDATA_PREFIX` is tried FIRST because it is the one answer the host
 * operator has stated explicitly, and both spellings are accepted: tesseract 5
 * wants it to name the `tessdata` directory itself, tesseract 4 wanted its
 * parent, and installations exist in the wild for both readings.
 */
function tessdataSource(bin) {
  const prefix = dirname(dirname(bin));
  const env = process.env.TESSDATA_PREFIX;
  const candidates = [
    ...(env ? [env, join(env, "tessdata")] : []),
    /* ⚠⚠ The WINDOWS layout, and it was missing — read 2026-09-13. The
       UB-Mannheim installer puts `tessdata` BESIDE `tesseract.exe`
       (`C:\Program Files\Tesseract-OCR\tessdata`), not under a `share/`
       parent. With `prefix` = `C:\Program Files` every candidate below looked in
       the wrong tree, so `stageWindows` would have thrown "no eng.traineddata"
       on a correct install. Harmless elsewhere: `…/bin/tessdata` does not exist. */
    join(dirname(bin), "tessdata"),
    join(prefix, "share", "tessdata"),          // Homebrew, and most from-source builds
    join(prefix, "share", "tesseract", "tessdata"), // Fedora
    "/usr/share/tessdata",
    "/usr/share/tesseract/tessdata",
    "/usr/local/share/tessdata",
  ];
  /* ⚠ Debian and Ubuntu version the directory (`tesseract-ocr/4.00/tessdata`),
     so it cannot be spelled — it has to be looked for. */
  for (const root of [join(prefix, "share", "tesseract-ocr"), "/usr/share/tesseract-ocr"]) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root)) candidates.push(join(root, d, "tessdata"), join(root, d));
  }

  const found = candidates.find((d) => existsSync(join(d, "eng.traineddata")));
  if (!found) {
    throw new Error(
      `no eng.traineddata anywhere this knows to look, so the sidecar would stage WITHOUT A LANGUAGE ` +
        `and could not read a word. Looked in:\n  ${candidates.join("\n  ")}\n` +
        `Install the English language pack (Fedora: tesseract-langpack-eng; Debian: tesseract-ocr-eng; ` +
        `Homebrew: it ships with tesseract), or set TESSDATA_PREFIX to the directory that has it.`,
    );
  }
  return found;
}

/**
 * `eng` only — see the note in the header on why not the whole 22 MB.
 *
 * ⚠ Every platform goes through here, which is what makes the refusal above
 * cover Windows and macOS as well as the host that exposed the defect.
 */
function copyTessdata(bin) {
  const share = tessdataSource(bin);
  const td = join(OUT, "tessdata");
  mkdirSync(td, { recursive: true });
  copyFileSync(join(share, "eng.traineddata"), join(td, "eng.traineddata"));
  /* ⚠ `pdf.ttf` is genuinely optional — it is only needed for `tesseract … pdf`
     output, which this sidecar does not use. Absent is fine; silent is fine HERE
     because nothing depends on it. */
  if (existsSync(join(share, "pdf.ttf"))) copyFileSync(join(share, "pdf.ttf"), join(td, "pdf.ttf"));
  for (const dir of ["configs", "tessconfigs"]) {
    if (existsSync(join(share, dir))) cpSync(join(share, dir), join(td, dir), { recursive: true });
  }
  /* ⚠⚠ The control on our own copy: staging is not finished until the file is
     THERE, not merely until a copy was attempted. */
  if (!existsSync(join(td, "eng.traineddata"))) {
    throw new Error(`eng.traineddata was read from ${share} and is not in ${td} — the copy did not land`);
  }
  return td;
}

/**
 * ⚠⚠⚠ **A GREEN TICK ON AN EMPTY LIST IS WHAT SHIPPED.** This was
 * `console.log(\`✅ languages: ${…}\`)` with **no assertion**, so a sidecar with
 * no tessdata at all printed `✅ languages: ` and the script exited 0 — while
 * its own header promises *"Run it; it verifies itself and refuses."*
 * ▶ `--list-langs` prints a header line then one language per line, so
 * `.slice(1)` on an empty list yields `[]` and joins to the empty string. The
 * formatting hid the emptiness; nothing tested it.
 */
function assertLanguages(langs, dest) {
  const list = langs.trim().split("\n").slice(1).map((l) => l.trim()).filter(Boolean);
  if (!list.includes("eng")) {
    throw new Error(
      `the staged sidecar reports ${list.length} language(s) [${list.join(", ")}] and needs 'eng'. ` +
        `It would run and read nothing. Ran: ${dest} --list-langs`,
    );
  }
  return list;
}

function stage() {
  const kind = hostKind();
  if (kind === "linux") return stageLinux();
  if (kind === "win32") return stageWindows();
  const bin = realpathSync(sh("which", ["tesseract"]).trim());
  const t = triple();
  const libDir = join(OUT, "lib");
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(libDir, { recursive: true });

  const libs = closure(bin);
  console.log(`tesseract: ${bin}`);
  console.log(`triple:    ${t}`);
  console.log(`libs:      ${libs.size} non-system dylibs`);

  /* ── copy ─────────────────────────────────────────────────────────────── */
  const dest = join(OUT, `tesseract-${t}`);
  copyFileSync(bin, dest);
  chmodSync(dest, 0o755);
  for (const [name, src] of libs) {
    copyFileSync(src, join(libDir, name));
    chmodSync(join(libDir, name), 0o755);
  }

  /* ── rewrite ──────────────────────────────────────────────────────────── */
  const machos = [dest, ...[...libs.keys()].map((n) => join(libDir, n))];
  for (const m of machos) {
    /* ⚠ `-id` first: a library keeps naming ITSELF by its old absolute path,
       and dyld resolves a dependency by the name the DEPENDENCY declares, not
       by where the file was found. Leaving it makes the whole rewrite a no-op
       for anything that loads this library second-hand. */
    if (m !== dest) sh("install_name_tool", ["-id", `@rpath/${basename(m)}`, m]);
    for (const lib of linkedLibs(m)) {
      /* ⚠ Already-`@rpath` names are left alone: rewriting one to itself is a
         no-op that `install_name_tool` reports as an error, and they are
         ALREADY correct — the rpath added below is what makes them resolve. */
      if (!lib.startsWith("/") || !libs.has(basename(lib))) continue;
      sh("install_name_tool", ["-change", lib, `@rpath/${basename(lib)}`, m]);
    }
    /*
     * ⚠ The binary's rpath is relative to ITSELF; a library's is relative to
     * whatever loaded it, which is why the two differ. Both are needed: the
     * binary finds `lib/`, and a library finds its siblings beside itself.
     *
     * ⚠⚠ **TWO rpaths on the binary, and the second is not belt-and-braces.**
     * Tauri puts an `externalBin` in `Contents/MacOS/` and a `resource` in
     * `Contents/Resources/`, so inside a shipped `.app` the libraries are one
     * directory ACROSS rather than one below. dyld tries each `LC_RPATH` in
     * order and the working copy's flat layout keeps the first, so one binary
     * serves `cargo test` and the bundle without a second staging step.
     */
    if (m === dest) {
      sh("install_name_tool", ["-add_rpath", "@executable_path/lib", m]);
      sh("install_name_tool", ["-add_rpath", "@executable_path/../Resources/lib", m]);
    } else {
      sh("install_name_tool", ["-add_rpath", "@loader_path", m]);
    }
    resign(m);
  }

  /* ── tessdata: `eng` only ─────────────────────────────────────────────── */
  /* ⚠ Was a third inline copy of the same six lines, with the same hardcoded
     Homebrew path. Three copies is how one of them gets fixed alone. */
  /*
   * ⚠⚠⚠ **AND THE CONSOLIDATION BROKE THE COPY IT CONSOLIDATED — found
   * 2026-09-13 by running it.** `bf9b60b` (2026-09-10) replaced the inline copy
   * with `copyTessdata(bin)` and left the `return` below naming `td`, a local that
   * copy had declared. So from that commit **macOS staging crashed with
   * `ReferenceError: td is not defined` AFTER staging and BEFORE `verify()`** —
   * the one platform §H4b had actually answered went unverified, and nothing
   * said so, because the change was made on the Linux host and never re-run here.
   * ▶ `copyTessdata` returns the directory; take it.
   */
  const td = copyTessdata(bin);
  return { dest, libDir, td, t };
}

/**
 * ⚠⚠⚠ **THE CHECK THAT DECIDES THE SPIKE.** Not "does it run here" — it runs
 * here whatever we do, because `/opt/homebrew` is right there. **Zero absolute
 * Homebrew paths anywhere in the staged tree** is the property that makes it run
 * somewhere else, and dyld can only load what the load commands name.
 */
/**
 * ⚠⚠ The three questions are the same on every platform; only the instrument
 * differs. **Nothing from the build host's package manager survives in the
 * staged tree**, **every dynamic dependency the tree names is present**, and
 * **it runs with the environment stripped**. The last one is the only
 * behavioural check and it is the one that has caught something.
 */
function verify() {
  const kind = hostKind();
  if (kind === "linux") return verifyLinux();
  if (kind === "win32") return verifyWindows();
  const t = triple();
  const dest = join(OUT, `tesseract-${t}`);
  if (!existsSync(dest)) throw new Error(`no staged sidecar at ${dest} — run without --verify first`);
  const machos = [dest, ...readdirSync(join(OUT, "lib")).map((n) => join(OUT, "lib", n))];

  const leaks = [];
  for (const m of machos) {
    for (const line of sh("otool", ["-L", m]).split("\n").slice(1)) {
      const p = line.trim().split(" (")[0];
      if (p.includes("/opt/homebrew") || p.includes("/usr/local/Cellar")) leaks.push(`${basename(m)} → ${p}`);
    }
  }
  if (leaks.length) {
    console.error(`\n⛔ ${leaks.length} absolute Homebrew reference(s) survive — this sidecar runs ONLY on this machine:`);
    for (const l of leaks) console.error(`   ${l}`);
    process.exit(1);
  }

  /**
   * ⚠⚠⚠ **THE CHECK THE FIRST RUN DID NOT HAVE.** A missing `@rpath` dependency
   * leaves no absolute path behind, so the audit above passes over a sidecar
   * that cannot start. Every `@rpath/` name must name a file that is here.
   */
  const present = new Set(readdirSync(join(OUT, "lib")));
  const dangling = [];
  for (const m of machos) {
    for (const line of sh("otool", ["-L", m]).split("\n").slice(1)) {
      const p = line.trim().split(" (")[0];
      if (!p.startsWith("@rpath/")) continue;
      const b = basename(p);
      if (!present.has(b) && b !== basename(m)) dangling.push(`${basename(m)} → ${p}`);
    }
  }
  if (dangling.length) {
    console.error(`\n⛔ ${dangling.length} @rpath reference(s) name a library that was not copied:`);
    for (const x of dangling) console.error(`   ${x}`);
    process.exit(1);
  }

  /* ⚠ A run, with the environment stripped. `DYLD_*` left set would let the
     loader find Homebrew's copies and the check above would be the only real
     evidence — this makes the run evidence too. */
  const env = { PATH: "/usr/bin:/bin", TESSDATA_PREFIX: join(OUT, "tessdata") };
  const ver = execFileSync(dest, ["--version"], { encoding: "utf8", env }).split("\n")[0].trim();
  const langs = execFileSync(dest, ["--list-langs"], { encoding: "utf8", env });

  let bytes = statSync(dest).size;
  for (const m of machos.slice(1)) bytes += statSync(m).size;
  let data = 0;
  for (const f of readdirSync(join(OUT, "tessdata"))) {
    const p = join(OUT, "tessdata", f);
    if (statSync(p).isFile()) data += statSync(p).size;
  }

  console.log(`\n✅ relocatable — 0 absolute Homebrew references in ${machos.length} Mach-O files`);
  console.log(`✅ runs with a stripped environment: ${ver}`);
  console.log(`✅ languages: ${assertLanguages(langs, dest).join(", ")}`);
  console.log(`   binary + libs: ${(bytes / 1e6).toFixed(1)} MB`);
  console.log(`   tessdata:      ${(data / 1e6).toFixed(1)} MB`);
  console.log(`   TOTAL added to the macOS bundle: ${((bytes + data) / 1e6).toFixed(1)} MB`);
}

/**
 * Linux verification — ⚠⚠ **UNRUN**, like the staging beside it.
 *
 * ⚠⚠⚠ **`ldd` REPORTING "not found" IS THE WHOLE CHECK**, and it is the exact
 * analogue of the macOS `@rpath` sweep: a dependency the tree names and does not
 * carry. ▶ On macOS that class was found only by RUNNING the binary, after the
 * path audit passed over it — so it is checked statically here rather than
 * being left to the run.
 *
 * ⚠ There is no "foreign prefix" sweep. A distribution's libraries live in
 * `/usr/lib` beside the ones that must not travel, so an absolute path there is
 * not evidence of anything; `stageLinux`'s deny-list is where that judgement is
 * made, and it is the part most likely to be wrong on an untried distribution.
 */
function verifyLinux() {
  const t = triple();
  const dest = join(OUT, `tesseract-${t}`);
  if (!existsSync(dest)) throw new Error(`no staged sidecar at ${dest} — run without --verify first`);

  const files = [dest, ...readdirSync(join(OUT, "lib")).map((n) => join(OUT, "lib", n))];
  const missing = [];
  for (const f of files) {
    for (const line of sh("ldd", [f]).split("\n")) {
      if (/not found/.test(line)) missing.push(`${basename(f)} → ${line.trim()}`);
    }
  }
  if (missing.length) {
    console.error(`\n⛔ ${missing.length} dependency/ies the staged tree names and does not carry:`);
    for (const m of missing) console.error(`   ${m}`);
    process.exit(1);
  }

  const env = { PATH: "/usr/bin:/bin", TESSDATA_PREFIX: join(OUT, "tessdata") };
  const ver = execFileSync(dest, ["--version"], { encoding: "utf8", env }).split("\n")[0].trim();
  const langs = execFileSync(dest, ["--list-langs"], { encoding: "utf8", env });
  console.log(`\n✅ every dependency resolves — ${files.length} ELF files`);
  console.log(`✅ runs with a stripped environment: ${ver}`);
  console.log(`✅ languages: ${assertLanguages(langs, dest).join(", ")}`);
  console.log("⚠ UNRUN BRANCH — this is the first time these lines have executed. Record the result.");
}

/**
 * Windows verification — ⚠⚠ **UNRUN.**
 *
 * There is no rewriting to audit: Windows resolves a DLL from the executable's
 * own directory, so the only question that can be asked here is the behavioural
 * one. ⚠ A missing DLL surfaces as a loader dialog or a non-zero exit, which is
 * exactly what `execFileSync` will throw on.
 */
function verifyWindows() {
  const t = triple();
  const dest = join(OUT, `tesseract-${t}.exe`);
  if (!existsSync(dest)) throw new Error(`no staged sidecar at ${dest} — run without --verify first`);
  /*
   * ⚠⚠ `lib/` ON `PATH`, AND ONLY `lib/` — the staged DLLs live there (see
   * `stageWindows`), and Windows finds a DLL beside the exe or on PATH. With the
   * runner's own Tesseract directory left on PATH this would load ITS DLLs and
   * pass over a staged tree missing every one of them.
   */
  const env = {
    PATH: join(OUT, "lib"),
    TESSDATA_PREFIX: join(OUT, "tessdata"),
    SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
  };
  const ver = execFileSync(dest, ["--version"], { encoding: "utf8", env }).split("\n")[0].trim();
  /*
   * ⚠⚠⚠ **THIS BRANCH NEVER ASKED FOR A LANGUAGE — read 2026-09-13.** macOS and
   * Linux both call `assertLanguages`, which exists because *"a green tick on an
   * empty list is what shipped"*. Windows printed `✅ runs` on `--version` alone,
   * so a sidecar that could not read a word would have verified. Same assertion
   * now, on every platform.
   */
  const langs = execFileSync(dest, ["--list-langs"], { encoding: "utf8", env });
  console.log(`\n✅ runs with a stripped environment: ${ver}`);
  console.log(`✅ languages: ${assertLanguages(langs, dest).join(", ")}`);
  console.log(`✅ named for Tauri: ${basename(dest)}`);
  console.log("⚠ UNRUN BRANCH — this is the first time these lines have executed. Record the result.");
}

/**
 * ⛔ **Everything staged must be CREDITED, or nothing is staged.** The last step, on every
 * platform, after the tree has been verified to run: each file in `lib/`, the language data
 * and the binary itself must be claimed by an entry in `tools/vendored.json` (which is what
 * puts it in Help ▸ Acknowledgements). `tools/ocrCredits.mjs` has why — until 2026-10-13
 * this tool packed a dozen libraries into every installer that the app credited nowhere,
 * and the notices check could not see them.
 * ⚠ It reads what is IN the staged tree, not what this run copied: `--verify` on a tree
 * staged last month asks the same question of that tree.
 * ⚠ A refused tree is REMOVED. A build that follows would otherwise pick up the very files
 * that were just refused, since the bundler only asks whether they exist.
 */
function assertCredited() {
  const { staged, missing, wildcards } = checkStagedTree(OUT, join(ROOT, "tools", "vendored.json"));
  if (staged.length === 0) throw new Error(`nothing is staged in ${OUT} — there is nothing to ask the question of`);
  if (missing.length) {
    console.error(`\n⛔ ${refusal(missing)}\n`);
    if (!process.argv.includes("--keep-refused")) {
      rmSync(OUT, { recursive: true, force: true });
      console.error(`   ${OUT} was removed so that no build can pack it. (--keep-refused leaves it, to look at.)\n`);
    }
    process.exit(1);
  }
  console.log(`✅ credited: all ${staged.length} staged files are claimed by an entry in tools/vendored.json`);
  // ⚠ A wildcard match is not a reviewed one — say which files only a `*` accepted.
  for (const w of wildcards) console.log(`   ⚠ by wildcard: ${w.file} → "${w.entry}" (claim ${w.claim})`);
}

if (!process.argv.includes("--verify")) {
  const s = stage();
  console.log(`staged:    ${s.dest}`);
}
verify();
assertCredited();

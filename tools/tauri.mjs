#!/usr/bin/env node
/**
 * The Tauri CLI, with the one environment fix a Linux AppImage needs.
 *
 * ⚠⚠ THIS IS A GATE, NOT A CONVENTION, AND THAT IS THE WHOLE POINT. The first
 * fix here was a second script (`"tauri:build": "NO_STRIP=1 tauri build"`) beside
 * a plain `"tauri"`, which leaves the WRONG ONE REACHABLE — and a written rule
 * about which command to type is exactly the kind this repo has watched rot.
 * Every subcommand goes through this file, so there is nothing to remember.
 * ⚠ Adopted from Amalgative Sequence's `tools/tauri.mjs`, whose session hit this
 * on 2026-08-26 and solved it a day before we did.
 *
 * ## WHY IT EXISTS — measured here 2026-08-31
 *
 * `npm run tauri build` produced `.deb` and `.rpm` cleanly and died on the
 * AppImage with:
 *
 *     failed to bundle project: `failed to run linuxdeploy`
 *
 * ⚠⚠ THAT MESSAGE NAMES THE WRONG PROGRAM. It is what Tauri prints for ANY
 * non-zero exit from linuxdeploy, and linuxdeploy ran fine. The real failure is
 * only visible under `--verbose`, ~900 lines in, and it is the STRIP step:
 *
 *     ERROR: Strip call failed: .../usr/bin/strip: libzstd.so.1:
 *            unknown type [0x13] section `.relr.dyn'
 *
 * repeated for nearly every bundled system library. linuxdeploy carries its own
 * GNU strip **2.35, built 2020**; Fedora 44 ships binutils **2.46.1** and links
 * with `.relr.dyn` (DT_RELR, ELF section type 0x13), which postdates the bundled
 * stripper by six years. (Version arithmetic: Sequence.) Nothing is wrong with
 * the libraries and nothing is wrong with the container — the tool is older than
 * what it is reading.
 *
 * ⚠⚠ SO THIS BROKE WITH NO CHANGE TO THIS REPO. The 2026-08-27 build worked and
 * the 2026-08-31 build did not; the HOST LIBRARIES moved underneath it. It will
 * always look like your code broke when it did not.
 *
 * `NO_STRIP=1` is linuxdeploy's own supported escape hatch. The cost is an
 * AppImage whose bundled libraries keep their symbols — SIZE, not correctness —
 * and here there is not even a trade-off to weigh: without it there is no
 * AppImage at all, so the cost cannot be measured on this machine.
 *
 * ⚠ Set only on Linux, and never over an operator's own value.
 *
 * ## HOW IT WAS PROVED — both directions, 2026-08-31
 *
 * Without it: two runs, exit 1, and NO FILE ON DISK. With it: the file lands, in
 * a directory emptied first. ⚠ The failing direction was run with the variable
 * ABSENT, not empty — see the reproduction note below.
 *
 * ⚠⚠ TO REPRODUCE THE ORIGINAL FAILURE, BYPASS THIS WRAPPER. Do NOT try to unset
 * the variable through it: linuxdeploy tests `NO_STRIP` for PRESENCE, so
 * `NO_STRIP=` empty STILL disables stripping and looks exactly like a fix that is
 * not one. (Sequence's finding; it would have caught us.)
 *
 *     rm -rf src-tauri/target/release/bundle && ./node_modules/.bin/tauri build
 *
 * ⚠ FUSE IS A RED HERRING. Run `linuxdeploy-x86_64.AppImage` bare and it fails on
 * `libfuse.so.2` — the container has FUSE 3, AppImageKit's type-2 runtime wants
 * FUSE 2. Real, and IRRELEVANT: Tauri already passes `--appimage-extract-and-run`,
 * which never mounts. A bare invocation and Tauri's invocation fail for different
 * reasons and print the same sentence. Do not "fix" FUSE and conclude anything.
 * (Sequence, who lost an hour to it. We checked `/dev/fuse` and `fusermount`,
 * found both present, and were saved only by their being there.)
 *
 * ## READING THE RESULT — three ways this lies to you
 *
 * ⚠⚠ NEVER BELIEVE THE EXIT CODE. On 2026-08-31 three instruments disagreed about
 * one build: the harness task notification said "exit code 0", the wrapper's own
 * echoed status said 1, and the disk said there was no AppImage. **Check for the
 * file.**
 *
 * ⚠⚠ AND CHECK ITS MTIME — a STALE AppImage passes "is the file there?" exactly as
 * well as a fresh one. The one on disk was dated 08-27 and predated the entire
 * feature it was about to be used to test.
 *
 * ✅ A POSITIVE TELL, NOT AN ABSENCE (Sequence): an `.AppDir` in `bundle/appimage/`
 * with NO artefact of the same date beside it is a bundling run that started and
 * did not finish. Both of our failing runs left exactly that.
 *
 * ⚠⚠ BUT IT ONLY RUNS ONE WAY, AND DRAFT HAS THE COUNTER-EXAMPLE. The CONVERSE is
 * FALSE: a same-dated artefact does NOT mean success. Draft's `STATUS.md` records
 * a failed bundling run that "left an `.AppImage` of plausible size and fresh
 * mtime behind" — exactly the check that failure defeats. ⚠ And an AppDir on its
 * own means nothing either: Draft's sits at the same MINUTE as a completed
 * artefact, because it is simply never cleaned up. So: AppDir with no artefact
 * ⇒ failed; anything else ⇒ UNDECIDED, and only after a directory that was
 * cleared first. (Draft 54.)
 *
 * ⚠⚠ DELETE `bundle/appimage/*.AppDir` BEFORE EVERY REBUILD. Draft's separate
 * cause, which bites when you rebuild in the same tree: linuxdeploy's GTK plugin
 * is NOT IDEMPOTENT over an existing AppDir —
 * `ln: failed to create symbolic link .../libprintbackend-cups.so: File exists` —
 * and it surfaces through Tauri as nothing but `failed to run linuxdeploy`, the
 * same useless sentence as the strip failure. Two unrelated causes, one message.
 *
 * ## TWO THINGS THE BUILD TOUCHES THAT ARE NOT YOURS
 *
 * ⚠⚠ TAURI WIPES `src-tauri/target/release/bundle/appimage/` BEFORE BUNDLING, AND
 * IT DOES SO EVEN WHEN THE BUILD THEN FAILS. Measured: a file renamed aside IN
 * PLACE inside that directory was gone after a build that died at linuxdeploy.
 *
 * ⚠⚠ **TWO WRONG PLACES FOR THE SAME CORRECT IMPULSE, ONE PER REPO.** Ours died
 * inside `bundle/appimage/`. Sequence found one of theirs set aside into a
 * SESSION SCRATCHPAD under `/tmp` — which is swept, and was protecting an
 * unpublished artefact that cannot be rebuilt. **Outside `target/` is not
 * enough: it must also be outside anything session-scoped or `/tmp`.** A durable
 * sibling directory with the sums beside it is the shape that survives.
 * ⚠ Note this file's own advice is not self-executing — the copies THIS session
 * set aside live in a scratchpad too. *(Sequence 44.)*
 *
 * ⚠⚠⚠ **AND "IT CAN BE REBUILT" IS WEAKER THAN IT SOUNDS: AN APPIMAGE BUILD HERE
 * IS NOT BYTE-DETERMINISTIC.** Measured 2026-08-31 — FOUR builds of IDENTICAL
 * source produced FOUR different sha256s, and two different sizes (112,527,864
 * twice, 112,523,768 once), with the value of `NO_STRIP` not even correlating.
 * So a set-aside artefact **can never be re-made, only re-approximated**, whether
 * or not it carries a tag. ⚠ Redline has no version tags today, so nothing lost
 * here was irreplaceable — but the reasoning that made it safe was *"it is
 * reproducible"*, and that reasoning is FALSE in general. **Copy the artefact;
 * do not rely on being able to build it again.** *(Sequence pushed on exactly
 * this sentence, and was right to.)*
 *
 * ⚠ `~/.cache/tauri/` IS A USER CACHE SHARED BY REDLINE, DRAFT AND SEQUENCE, and
 * EVERY AppImage build here rewrites `linuxdeploy-x86_64.AppImage` in it — the
 * mtime moved to 17:17 and again to 18:09 with two builds, leaving a permission
 * bit (`-rwxrwx--x`) unlike every other file there (`-rwxrwx---`, Aug 11).
 *
 * ✅✅ **SETTLED 2026-08-31, AND NOTHING WAS SWAPPED.** AppImage's
 * `--appimage-extract-and-run` names its extraction directory
 * `appimage_extracted_<md5-of-the-binary>`, so a `--verbose` build log RECORDS the
 * hash of the linuxdeploy it ran. Nobody meant to keep one; Sequence had two:
 *
 *     ~/.cache/s8/build2.log   2026-08-12 19:55   672c489a6b8b55dbecb34cc6a794f7c3
 *     ~/.cache/s8/build5.log   2026-08-13 10:06   5a27dadc81a3abf452534fdbee9c58ee
 *     the file today, after three rewrites      → 5a27dadc81a3abf452534fdbee9c58ee
 *
 * **The bytes have been `5a27dadc…` since 2026-08-13 — eighteen days before any
 * build of ours.** A build touches the mtime and the mode and does NOT change the
 * content. (Verified here against both logs; found by Draft 54.)
 * ⚠ It DID change once — `672c489a…` → `5a27dadc…` overnight on 08-12/08-13 — so
 * the worry was aimed at the wrong date rather than being paranoid. No cause
 * known; it predates anything either repo can see.
 *
 * ⚠⚠ **THE TECHNIQUE HAS A TRAP, AND IT IS THE USUAL ONE: THE MARKER NAMES
 * WHICHEVER linuxdeploy RAN, NOT THE HOST'S.** The same grep across this machine
 * also hits `~/Dev/lamb-mail/dist/matrix-results/*.log` from the SAME afternoon
 * carrying THREE different hashes — `1eb438da…`, `ba6665e2…`, and one with none.
 * Read naively that says the binary changed three times in an afternoon. It says
 * nothing of the kind: those are per-distro MATRIX builds, each downloading its
 * own linuxdeploy INSIDE its container. A different file, in a different
 * filesystem, printing the same marker.
 *
 * ✅ **THE DISCRIMINATOR IS MECHANICAL — require the log to reference the host
 * cache before believing its hash says anything about the shared binary:**
 *
 *     grep -c '\.cache/tauri/linuxdeploy' <log>   # Sequence's host builds: 1 and 3
 *                                                # every lamb-mail container log: 0
 *
 * Without that check the afternoon's matrix logs would have been reported as a
 * three-way swap, with timestamps to make it convincing. *(Draft 54 caught it
 * before it was believed; verified here.)*
 * ⚠ linuxdeploy lives in that cache, NOT under `src-tauri/target/`. Finding
 * nothing in the target tree does NOT mean it was never downloaded — that
 * inference was made here and was wrong.
 *
 * Usage:  node tools/tauri.mjs <any tauri cli args>   (via `npm run tauri`)
 * Exit:   the Tauri CLI's own exit code, unaltered — a bundle step that fails
 *         must still fail. Death by signal reports 1, never 0.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkStagedTree, packageLicenceRefusal, refusal } from "./ocrCredits.mjs";
import { appImagesToProcess } from "./bundledLicences.mjs";

const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
/* ⚠ When this run began — `appImagesToProcess` uses it to ignore an AppImage from an EARLIER
   build still sitting in `target/`, which is the stale-artefact trap the working rules record. */
const STARTED = Date.now();

/*
 * ⚠ THE VALUE IS `"true"`, AND THE REASON IS NOT WHAT THIS COMMENT FIRST SAID.
 *
 * ⚠⚠ **IT SAID DRAFT HAD A DATED FINDING THAT `1` DOES NOT WORK. THERE IS NO SUCH
 * FINDING, AND THE CORRECTION IS THE MORE VALUABLE HALF OF THIS NOTE.** Draft 54
 * traced their own provenance rather than remembering it:
 *   · the ORIGINAL note is `c0ebd09`, **2026-08-11**, and its whole content is
 *     *"`NO_STRIP` must be the literal string `true`"* plus a command line — an
 *     INSTRUCTION. No comparison, no failure quoted, no strip step named, and no
 *     mention of `1` at all.
 *   · the phrase *"`1` does not work"* appears exactly once in that repo, added
 *     **2026-08-28**, seventeen days later.
 *   · `git log -S` over their full history finds **no experiment and no log of
 *     `1` ever being tried.**
 *
 * ⚠⚠⚠ **SO AN INSTRUCTION HARDENED INTO A MEASUREMENT.** *"Must be `true`"* is a
 * rule about what to type; *"`1` does not work"* is a claim about the world, and
 * it is strictly stronger. A later session restated one as the other with nothing
 * behind it, and I then propagated it into three files here as though two dated
 * measurements disagreed. **They did not: one side is a proof, the other is a
 * habit wearing a proof's clothes.** Rule 3's shape — a comment in a codebase is
 * not evidence — with a mechanism attached.
 *
 * ⚠ What IS measured: `NO_STRIP=1` was proved to work in both directions by
 * Sequence on 2026-08-27 and here on 2026-08-31, and `"true"` was proved here the
 * same day. **Both values work on the binary this host actually has.**
 *
 * ✅ So `"true"` is kept for a weaker and honest reason: it satisfies a PRESENCE
 * test and a literal-`true` test alike, so it is correct under every reading that
 * remains live — **not** because `1` is suspect. `1` is not suspect. If you are
 * reading this deciding what to use, either works here. (Draft 54's own
 * recommendation, on their own corrected foundation.)
 *
 * ⚠ Only when UNDEFINED, never over an operator's own value — and note the trap
 * that makes this matter: because linuxdeploy tests for PRESENCE, an operator who
 * exports `NO_STRIP=` empty to "turn it off" gets stripping DISABLED and this
 * wrapper politely standing aside.
 */
const env = { ...process.env };
if (process.platform === "linux" && env.NO_STRIP === undefined) env.NO_STRIP = "true";
if (process.platform === "linux" && env.APPIMAGE_EXTRACT_AND_RUN === undefined) env.APPIMAGE_EXTRACT_AND_RUN = "1";

/*
 * ⛔ **A BUILD THAT PACKS THE OCR ENGINE PACKS ONLY CREDITED LIBRARIES** — asked HERE as
 * well as where the tree is staged, because every route to an installer comes through this
 * wrapper and not every route stages. Measured 2026-10-13: `tools/hostbuild/linux-build.sh`
 * LINKS a tree staged earlier into the tag's worktree, and `tools/macos-release.sh` uses
 * the one lying in the checkout; neither runs `tools/ocr-sidecar.mjs`, so a rule asked only
 * there would never have been asked of 0.7.3's Linux packages or of any macOS build.
 * `tools/ocrCredits.mjs` has the account of what those packages carried, uncredited.
 * ⚠ Keyed off the SAME argument that makes the bundler pack the tree — a `--config` naming
 * `tauri.ocr.conf.json` — so the check and the packing cannot drift apart. A build without
 * it packs no OCR engine and is not asked.
 * ⚠ It refuses and leaves the tree alone: this wrapper did not make it.
 */
{
  const args = process.argv.slice(2);
  const packsOcr = args[0] === "build" && args.some((a) => /(^|[\\/])tauri\.ocr\.conf\.json$/.test(a));
  if (packsOcr) {
    const root = join(dirname(fileURLToPath(import.meta.url)), "..");
    const { staged, missing, wildcards } = checkStagedTree(join(root, "src-tauri", "binaries"), join(root, "tools", "vendored.json"));
    if (staged.length === 0) {
      console.error("tauri: this build packs the OCR engine (tauri.ocr.conf.json) and src-tauri/binaries holds nothing — run `npm run ocr:sidecar`");
      process.exit(1);
    }
    if (missing.length) {
      console.error(`\ntauri: ⛔ ${refusal(missing)}\n`);
      process.exit(1);
    }
    console.log(`tauri: the OCR engine's ${staged.length} staged files are all credited`);
    /*
     * ⛔⛔ **AND THE .deb/.rpm MUST CARRY THEIR LICENCE TEXTS, which is a separate thing from
     * being credited.** `tauri.ocr.conf.json` ships `binaries/licences/*` as a resource, and a
     * glob that matches nothing is not an error to the bundler — an absent or half-written
     * directory would produce a .deb and .rpm holding the libraries and none of their licences,
     * and nothing would have failed. The AppImage cannot hit this, because its licences are
     * added by the post-build repack, which is exactly why the package half needs its own check.
     * ⚠ STALENESS matters as much as presence: re-stage the OCR tree and the OLD licence
     * directory still matches the glob, so it would ship describing the previous tree. Compared
     * by mtime, the same shape as `npm run audit` refusing when `src/` is newer than `dist/`.
     */
    if (process.platform === "linux") {
      const licDir = join(root, "src-tauri", "binaries", "licences");
      const libDir = join(root, "src-tauri", "binaries", "lib");
      const licFiles = existsSync(licDir) ? readdirSync(licDir) : [];
      const newest = (d) => (existsSync(d) ? Math.max(0, ...readdirSync(d).map((f) => statSync(join(d, f)).mtimeMs)) : 0);
      /* ⚠ The decision is a RULE, in `ocrCredits.mjs`'s `packageLicenceRefusal` — tested there,
         because a check that only runs inside a bundler invocation cannot be mutation-tested. */
      const licRefusal = packageLicenceRefusal({ files: licFiles, libNewestMs: newest(libDir), licNewestMs: newest(licDir), libDir, licDir });
      if (licRefusal) {
        console.error(`\ntauri: ⛔ ${licRefusal}\n`);
        process.exit(1);
      }
      console.log(`tauri: the .deb/.rpm licence texts are staged and current (${licFiles.length} files)`);
    }
    for (const w of wildcards) console.log(`tauri:    ⚠ by wildcard: ${w.file} → "${w.entry}" (claim ${w.claim})`);
  }
}

const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], { stdio: "inherit", env });

child.on("error", (err) => {
  console.error(`tauri: could not start the Tauri CLI - ${err.message}`);
  process.exit(1);
});

/*
 * ⚠ A signalled child has no exit code. Reporting 0 there would turn a killed
 * build into a green one — the exact shape of failure this repository keeps
 * finding, and the reason the notification above could say "0" at all.
 */
child.on("close", (code, signal) => {
  if (signal) {
    console.error(`tauri: the Tauri CLI was killed by ${signal}`);
    process.exit(1);
  }
  /* ⚠ Only a SUCCESSFUL build gets licences added: a failed build's AppImage, if any, is not
     something to repack and re-sign. `appImagesToProcess` decides whether anything qualifies. */
  if (code === 0) code = bundledLicences();
  process.exit(code ?? 1);
});
/**
 * ⛔ **THE APPIMAGE CARRIES THE BUILD MACHINE'S SYSTEM LIBRARIES, AND THEIR LICENCES GO IN WITH
 * THEM** — ported from Sequence (its `fe46e7c`/`2eeebf8`/`cad745b`), owner's call 2026-10-18.
 * linuxdeploy copies ~165 shared objects out of the distribution — WebKitGTK, GTK, GLib, gnutls,
 * ICU, krb5 … mostly LGPL — and until now they travelled with no licence text and no source offer
 * anywhere in the file. LGPL-2.1 §6 / LGPL-3 §4 and GPL-2 §3 require both to accompany a binary.
 * Help ▸ Acknowledgements covers what we BUILD (npm, cargo); this covers what PACKAGING copies.
 *
 * ⚠⚠ **WHY IT HANGS OFF THE END OF A BUILD** rather than being a bundler step: Tauri hands the
 * AppDir to linuxdeploy, which packs the squashfs in the SAME call, so there is no hook between
 * "libraries copied" and "image written" — and WHICH libraries were copied is only knowable after
 * linuxdeploy has run. So the finished AppImage is extracted, added to, repacked and re-signed.
 *
 * ⚠⚠ **ITS FAILURE IS THE BUILD'S FAILURE.** An AppImage whose libraries' licences cannot be
 * established is not one to ship, and the same premise as `notices.mjs` applies: a list that
 * silently omits something looks like compliance and is not.
 * ⚠⚠ **A CLAIM THIS COMMENT MADE FOR A DAY, AND IT WAS WRONG.** It said the staged tree's
 * `libnghttp3.so.9` had no owning package, so a build would refuse until the OCR refresh. The
 * file was real and the host reading was right — `/usr/lib64/libnghttp3.so.9` does not exist on
 * this host at all — but **the build does not run on the host.** `tools/hostbuild/linux-build.sh`
 * re-execs itself inside `editor-build` (line 70) and runs `npm run tauri build` there, so THIS
 * file, the credit check and the licence step all run in the box, where `rpm -qf` answers
 * `libnghttp3-1.16.0-1.fc44` and `rpm -qL` gives `/usr/share/licenses/libnghttp3/COPYING`.
 * The refusal I predicted could never have happened in a real build.
 * ▶ Measured 2026-10-19 when the refresh finally ran: I had asserted a failure of the
 * environment I was standing in rather than the one that builds. The box/host divergence is
 * real (`libcurl-minimal` here, full `libcurl` there, which is why the host lacks nghttp3 at
 * all) — I had the divergence right and the direction of the consequence backwards.
 * ⚠ The gap that IS real in the box: `zlib-ng-compat` ships no licence file there either
 * (`rpm -qL` and `-qd` both empty), which is what the vendored-credit fallback answers.
 *
 * ⚠ The OCR libraries under `binaries/lib/` need no special case: they land in the AppDir as
 * `.so` files like any other, so `isBundledObject` already sees them. The .deb and .rpm carry the
 * same libraries and are NOT covered yet — owner's scope call, AppImage first, deb/rpm to follow.
 *
 * See `tools/bundledLicences.mjs` for the rules, which are the tested half.
 */
function bundledLicences() {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const candidates = [];
  const walk = (dir, depth) => {
    let list;
    try {
      list = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // a target tree that does not exist is not an error here
    }
    for (const e of list) {
      const p = `${dir}/${e.name}`;
      /* ⚠ Never descend into an `.AppDir`: it holds the SAME libraries unpacked, and the AppDir
         left beside a finished image is not what ships — the bytes in the .AppImage are. */
      if (e.isDirectory() && depth > 0 && !e.name.endsWith(".AppDir")) walk(p, depth - 1);
      else if (e.isFile() && e.name.endsWith(".AppImage")) candidates.push({ path: p, mtimeMs: statSync(p).mtimeMs });
    }
  };
  walk(join(root, "src-tauri", "target"), 4);
  const tool = fileURLToPath(new URL("./appimage-licences.mjs", import.meta.url));
  for (const file of appImagesToProcess({ platform: process.platform, argv: process.argv.slice(2), candidates, startedMs: STARTED })) {
    const r = spawnSync(process.execPath, [tool, "--appimage", file], { stdio: "inherit", env });
    if (r.status !== 0) {
      console.error(`tauri: the bundled-library licences could not be added to ${file} — the build FAILS`);
      return 1;
    }
  }
  return 0;
}


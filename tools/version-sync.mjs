#!/usr/bin/env node
/**
 * version-sync - one source of truth for what build this is.
 *
 * `version.json` is authoritative. Everything else is GENERATED from it:
 *
 *   package.json          version  -> full canonical  ("0.5.0-beta.1")
 *   src-tauri/tauri.conf.json      -> numeric only    ("0.5.0")
 *   src-tauri/Cargo.toml           -> numeric only    ("0.5.0")
 *   .devenv/viewport.env  APP    -> the AppImage FILENAME, which embeds the
 *                                  numeric version and the product name
 *
 * ⚠⚠ `.devenv/viewport.env` was added here 2026-08-26 after it was found naming
 * `..._0.1.0_amd64.AppImage` while the product was at 0.7.0 — SIX minor versions
 * stale, pointing DevEnv's viewport tab at a file that could not exist. It had
 * drifted because it was the one place the version appears that nothing
 * generated. ⚠ The tell it is a GENERATED value and not prose: the filename is
 * `${productName}_${version}_amd64.AppImage`, both halves of which already live
 * in `version.json` and `tauri.conf.json`.
 *   src/version.ts                 -> the constant the app reads
 *
 * WHY the bundle version is numeric-only: Windows MSI ProductVersion takes
 * numeric fields only and macOS CFBundleShortVersionString is happiest that way.
 * Tauri's config schema does not reject a prerelease string - the BUNDLER is
 * where it would fail, which is the worst moment to find out. The channel and
 * counter live in version.ts instead; the app knows it is beta 1, the installer
 * does not need to.
 *
 * WHY `releasedOn` is load-bearing: entitlement is gated on a build's RELEASE
 * DATE, not its version number (`entitledToVersion`). Backdate it and you hand
 * out free upgrades; post-date it and you cut off paying customers.
 *
 * Usage:  node tools/version-sync.mjs [--check]
 * Exit:   0 in sync (or written) | 1 drifted (--check) or malformed input
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
/* ⚠ One definition of a version's two names — see releasePlan.mjs. */
import { buildPredatesRelease, canonicalOf, displayOf, endpointForChannel, expiryRefusal, localDate, releaseFacts } from "./releasePlan.mjs";
import { execSync } from "node:child_process";

const CHECK = process.argv.includes("--check");
const SRC = "version.json";

if (!existsSync(SRC)) {
  console.error(`version-sync: no ${SRC} in ${process.cwd()}`);
  process.exit(1);
}
const v = JSON.parse(readFileSync(SRC, "utf8"));

/* -- validate ------------------------------------------------------------- */
const CHANNELS = ["dev", "beta", "rc", "release"];
const problems = [];
if (!/^\d+\.\d+\.\d+$/.test(v.version ?? "")) problems.push(`version must be X.Y.Z, got ${JSON.stringify(v.version)}`);
if (!CHANNELS.includes(v.channel)) problems.push(`channel must be one of ${CHANNELS.join(" | ")}, got ${JSON.stringify(v.channel)}`);
if (!/^\d{4}-\d{2}-\d{2}$/.test(v.releasedOn ?? "")) problems.push(`releasedOn must be YYYY-MM-DD, got ${JSON.stringify(v.releasedOn)}`);
const releasedOnMs = Date.parse(`${v.releasedOn}T00:00:00Z`);
if (Number.isNaN(releasedOnMs)) problems.push(`releasedOn is not a real date: ${v.releasedOn}`);
// A future release date would grant update entitlement nobody has paid for.
if (releasedOnMs > Date.now() + 86_400_000) problems.push(`releasedOn ${v.releasedOn} is in the future - see versioning.md section 7`);
// ⚠⚠ Builds do not expire: an expiryDays or betaWave key is refused by name (see expiryRefusal).
const expiryProblem = expiryRefusal(v);
if (expiryProblem) problems.push(expiryProblem);
if (problems.length) {
  console.error(`version-sync: ${SRC} is malformed\n  - ${problems.join("\n  - ")}`);
  process.exit(1);
}

/* -- derive --------------------------------------------------------------- */
// ⚠ null under the counter-less scheme (2026-09-14); a number only for a legacy version.
const counter = v.counter === undefined || v.counter === null ? null : Number(v.counter);
const canonical = canonicalOf(v);
const display = displayOf(v);

const git = (cmd, fallback) => {
  try {
    return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return fallback;
  }
};
const commit = git("git rev-parse --short HEAD", "unknown");
/**
 * ⚠⚠ **`src/version.ts` MUST NOT COUNT AS DIRT.** It is this script's own
 * output, and `npm run build` now runs this script — so on the SECOND build of
 * a clean checkout the only modified file would be the one we just wrote, and a
 * naive `--porcelain` check would report `dirty: true` on a pristine tree. That
 * is a FALSE POSITIVE in the field a bug report is read from, which is worse
 * than the staleness this whole change exists to fix: a spurious `+` teaches
 * people to ignore the marker.
 *
 * ⚠ A generated file can never contain the sha of the commit that contains it,
 * so `version.ts` in git ALWAYS lags by one commit and is ALWAYS modified after
 * a sync. That is inherent, not a defect — it is also why `--check` strips
 * `commit`/`dirty`/`full` before comparing.
 */
const dirty = git("git status --porcelain", "")
  .split("\n")
  .some((l) => l.trim() !== "" && !l.endsWith("src/version.ts"));

const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const product = conf.productName;
// ⚠ The date is the release date only once released; until then the BUILD date —
// see `releaseFacts`. `--check` strips `full` and `builtOn`, so a new day is never drift.
const changelog = existsSync("CHANGELOG.md") ? readFileSync("CHANGELOG.md", "utf8") : "";
// ⚠ The LOCAL date (owner, 2026-09-14) — see localDate in releasePlan.mjs.
const facts = releaseFacts(changelog, v, localDate());
/**
 * ⚠⚠ A SESSION'S CLOCK CAN BE DAYS OUT, AND IT LANDS ON `builtOn` (the Sequence
 * session measured one at 2026-09-10 while the machine said 09-14). A build cannot
 * predate the commit it is built from, so a clock more than a day behind HEAD's
 * commit is refused here rather than written into About. (A future `releasedOn` is
 * already refused above, which is the other half.)
 * ⚠⚠⚠ WHAT THIS DOES NOT CATCH — and it is the case that prompted it (Sequence's
 * correction, same day): a session whose clock is UNIFORMLY wrong also stamped its
 * own commits wrong, so HEAD agrees with the bad clock and this passes. No local
 * check can see that; every local timestamp comes from the same clock. It was caught
 * only by a date from OUTSIDE the machine. A green run here means "not behind the
 * commit", never "the clock is right". Release builds take the date from CI's
 * runner and version.json (release.mjs), not from a dev machine.
 */
const headCommitMs = Number(git("git log -1 --format=%ct", "0")) * 1000;
if (headCommitMs && Date.now() < headCommitMs - 86_400_000) {
  console.error(
    `version-sync: this machine's clock (${new Date().toISOString()}) is more than a day BEHIND the commit it is building ` +
      `(${new Date(headCommitMs).toISOString()}). The build date would be wrong — fix the clock and re-run.`,
  );
  process.exit(1);
}
// ⚠ And a build cannot predate the release date it carries — beyond the one day two
// machines' LOCAL dates can honestly differ by (see buildPredatesRelease).
if (buildPredatesRelease(facts.builtOn, v.releasedOn)) {
  console.error(`version-sync: the build date ${facts.builtOn} is more than a day BEFORE releasedOn ${v.releasedOn} — this machine's clock is behind. Fix it and re-run.`);
  process.exit(1);
}
const full = `${product} ${display} (${commit}${dirty ? "+" : ""}, ${facts.dateText})`;

/* -- render targets ------------------------------------------------------- */
const versionTs = `// GENERATED by tools/version-sync.mjs from version.json - do not edit.
// Run \`npm run version:sync\` after changing version.json.

export type Channel = "dev" | "beta" | "rc" | "release";

export const VERSION = {
  product: ${JSON.stringify(product)},
  /** Numeric only - what the OS installer sees. */
  version: ${JSON.stringify(v.version)},
  channel: ${JSON.stringify(v.channel)} as Channel,
  counter: ${counter},
  /** Sorts correctly, feeds tooling: "0.5.0-beta.1". */
  canonical: ${JSON.stringify(canonical)},
  /** What a human quotes: "0.5.0 B1". */
  display: ${JSON.stringify(display)},
  /** Bug reports. A trailing + on the commit means the tree was dirty. */
  full: ${JSON.stringify(full)},
  commit: ${JSON.stringify(commit)},
  dirty: ${dirty},
  /** Release date, epoch ms. Gates update entitlement - see versioning.md. */
  releasedOnMs: ${releasedOnMs},
  releasedOn: ${JSON.stringify(v.releasedOn)},
  /** The day this build was made. About shows it ("Built") while not released, and beside "Released" when the days differ. */
  builtOn: ${JSON.stringify(facts.builtOn)},
  /** CHANGELOG carries this version's release heading dated releasedOn. */
  isReleased: ${facts.isReleased},
} as const;
`;

const targets = [];

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
if (pkg.version !== canonical) {
  pkg.version = canonical;
  targets.push(["package.json", JSON.stringify(pkg, null, 2) + "\n"]);
}

/**
 * The window title carries the version on every channel EXCEPT release.
 *
 * A beta tester's screenshot is often the whole bug report, and a title bar
 * reading "Amalgative Draft 0.5.0 B1" answers "which build?" without anyone
 * having to ask. A shipped product with a version in its title bar looks
 * unfinished, so `release` gets the bare product name back.
 */
const wantTitle = v.channel === "release" ? product : `${product} ${display}`;
const win = conf.app?.windows?.[0];
/*
 * ⚠⚠ The update endpoint names the CHANNEL, and it follows version.json like the
 * version does (owner, 2026-09-14). An rc build must poll the rc feed and a release
 * build the release feed — left on `beta/`, a release install would be offered the
 * next beta. publish.mjs writes each build into its own feed and the less stable
 * ones (feedsFor), so the two together move every install forward and never back.
 * Only the channel segment is touched; updaterConfig.test.ts checks the rest.
 */
const endpoints = conf.plugins?.updater?.endpoints;
const wantEndpoints = Array.isArray(endpoints)
  ? endpoints.map((e) => endpointForChannel(e, v.channel))
  : endpoints;
if (conf.version !== v.version || (win && win.title !== wantTitle) || JSON.stringify(wantEndpoints) !== JSON.stringify(endpoints)) {
  conf.version = v.version;
  if (win) win.title = wantTitle;
  if (Array.isArray(endpoints)) conf.plugins.updater.endpoints = wantEndpoints;
  targets.push(["src-tauri/tauri.conf.json", JSON.stringify(conf, null, 2) + "\n"]);
}

const cargoPath = "src-tauri/Cargo.toml";
const cargo = readFileSync(cargoPath, "utf8");
const cargoNew = cargo.replace(/^(version\s*=\s*)"[^"]*"/m, `$1"${v.version}"`);
if (cargoNew !== cargo) targets.push([cargoPath, cargoNew]);

/*
 * ⚠⚠ Cargo.lock carries this crate's version TOO. Left at the old one, the first local
 * cargo build after a release rewrites it, the tree goes dirty, and the NEXT
 * release.mjs refuses — found after 0.7.1 B (the Linux session): Cargo.toml said 0.7.1
 * and the lock 0.7.0. Only THIS crate's entry is touched (its [package] name); every
 * dependency's pin is cargo's business and stays byte-identical.
 */
const lockPath = "src-tauri/Cargo.lock";
const crate = cargo.match(/^\[package\][^[]*?^name\s*=\s*"([^"]+)"/ms)?.[1];
if (crate && existsSync(lockPath)) {
  const lock = readFileSync(lockPath, "utf8");
  const esc = crate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lockNew = lock.replace(new RegExp(`(\\[\\[package\\]\\]\\nname = "${esc}"\\nversion = )"[^"]*"`), `$1"${v.version}"`);
  if (lockNew !== lock) targets.push([lockPath, lockNew]);
}

/**
 * ⚠ The APP line only. Everything else in `viewport.env` is hand-written
 * runbook prose owned by this repo (SPEC §3.2) and must survive untouched — so
 * this rewrites ONE line rather than regenerating the file.
 *
 * ⚠⚠ **This makes the STRING right, not the FILE present.** A correct path to
 * an AppImage nobody has built is still unlaunchable; `--check` proves the name
 * matches `version.json`, and proves nothing about `target/release/`. Do not
 * read a green version-sync as "the viewport tab works".
 */
const envPath = ".devenv/viewport.env";
if (existsSync(envPath)) {
  const env = readFileSync(envPath, "utf8");
  const wantApp = `APP=src-tauri/target/release/bundle/appimage/${product}_${v.version}_amd64.AppImage`;
  const envNew = env.replace(/^APP=.*$/m, wantApp);
  if (envNew !== env) targets.push([envPath, envNew]);
}

const tsPath = "src/version.ts";
if (!existsSync(tsPath) || readFileSync(tsPath, "utf8") !== versionTs) targets.push([tsPath, versionTs]);

/* -- apply or report ------------------------------------------------------ */
if (CHECK) {
  // The commit hash and dirty flag move on every commit, so version.ts is
  // compared on everything EXCEPT those - otherwise `--check` would fail on
  // every clean checkout and get switched off.
  const stable = (s) =>
    s.replace(/commit: "[^"]*"/, "").replace(/dirty: (true|false)/, "").replace(/full: "[^"]*"/, "").replace(/builtOn: "[^"]*"/, "");
  const drifted = targets.filter(([p, body]) =>
    p !== tsPath ? true : !existsSync(p) || stable(readFileSync(p, "utf8")) !== stable(body),
  );
  if (!drifted.length) {
    console.log(`version-sync: in sync - ${product} ${display} (${canonical})`);
    process.exit(0);
  }
  console.error(`\nversion-sync: DRIFTED from ${SRC} (${canonical})\n`);
  for (const [p] of drifted) console.error(`  * ${p}`);
  console.error(`\nRun: npm run version:sync\n`);
  process.exit(1);
}

for (const [p, body] of targets) writeFileSync(p, body);
console.log(
  targets.length
    ? `version-sync: wrote ${targets.length} file(s) - ${product} ${display} (${canonical})`
    : `version-sync: already in sync - ${product} ${display} (${canonical})`,
);

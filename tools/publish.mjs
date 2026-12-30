#!/usr/bin/env node
/**
 * Publish a built release to GitHub Releases, and write the update feeds.
 *
 *   https://github.com/amalgative/Redline/releases/download/v<canonical>/<artifact>               immutable
 *   https://github.com/amalgative/Redline/releases/download/updates-<channel>/<target>-<arch>.json   rewritten
 *
 * ⚠⚠ **A VERSION'S ASSETS ARE IMMUTABLE AND THIS REFUSES TO OVERWRITE ONE.** An artifact
 * that changes under an installed app is the worst failure this system can have: the
 * updater verified a signature against bytes that are no longer there, and every diagnosis
 * starts from a false premise. Re-publishing means bumping the version, which is cheap.
 *
 * ⚠ **Each run publishes the platforms it HAS, and only their feeds.** The Linux and
 * Windows builds publish from their own CI jobs (`linux.yml`, `windows.yml`) and macOS from
 * the Mac, each into the same version's release. A feed file is per platform
 * (`linux-x86_64.json`), so one platform's run cannot remove another's.
 *
 * ⚠ **CREDENTIALS ARE `gh`'s.** A real run calls the GitHub CLI, which reads `GH_TOKEN` (in
 * CI, the job's own token with `contents: write`) or the owner's own `gh auth login`.
 * Nothing here reads, writes or prints a token, and `--dry-run` needs none: it never calls
 * `gh` at all.
 *
 * Usage:
 *   node tools/publish.mjs --dry-run              show exactly what would happen
 *   node tools/publish.mjs                        upload + write the update feeds
 *   node tools/publish.mjs --pull 0.7.5-beta      how to withdraw a release (prints it)
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, basename } from "node:path";
import { canonicalOf, displayOf, feedsFor, releaseFacts } from "./releasePlan.mjs";
import {
  PUBLIC_REPOSITORY,
  SAFE_ASSET_NAME,
  assetUrl,
  feedTag,
  releasePage,
  uploadName,
  versionTag,
} from "./releaseLayout.mjs";
import { buildGithubReleaseNotes } from "./releaseHighlights.mjs";

/**
 * ⚠ Unknown arguments are REFUSED. A misspelt `--dry-run` would otherwise be a REAL
 * publish, and `--add-platform` / `--drop-platform`, which merged into and pruned the old
 * download pointer, are retired with it — a habit that still types them should be told so.
 */
const KNOWN = new Set(["--dry-run", "--pull"]);
{
  const args = process.argv.slice(2);
  const bad = args.filter((a, i) => (a.startsWith("--") ? !KNOWN.has(a) : args[i - 1] !== "--pull"));
  if (bad.length) {
    console.error(
      `publish: unknown argument ${bad.join(" ")}\n` +
        "  usage: node tools/publish.mjs [--dry-run] | --pull <version>\n" +
        "  ⚠ --add-platform and --drop-platform are retired: each platform publishes its own feed now.",
    );
    process.exit(1);
  }
}

const DRY = process.argv.includes("--dry-run");
const argOf = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const REPO = PUBLIC_REPOSITORY;

/* -- what are we publishing? --------------------------------------------- */

if (!existsSync("version.json")) {
  console.error("publish: run this from an app root (no version.json here)");
  process.exit(1);
}
const v = JSON.parse(readFileSync("version.json", "utf8"));
const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const display = displayOf(v);
const canonical = canonicalOf(v);

/**
 * Which built files are a release.
 *
 * ⚠ Only the formats that can SELF-UPDATE go in the manifest. `.deb` and `.rpm`
 * are uploaded so the release page can offer them, but they are not update
 * targets — an updater that offered a `.deb` would install one and never be able
 * to replace it.
 *
 * Tauri 2 signs the installers themselves (`…_amd64.AppImage` + `.sig`,
 * `…_x64-setup.exe` + `.sig`, `…_x64_en-US.msi` + `.sig`), and on macOS outputs
 * `<Product>.app.tar.gz` + `.sig` (or `<Product>_<arch>.app.tar.gz`).
 * The third field is the manifest's platform key(s): setup `.exe` writes both
 * `windows-x86_64-nsis` and `windows-x86_64` (the fallback), while `.msi` writes
 * only `windows-x86_64-msi`.
 */
const UPDATABLE = [
  [/_(aarch64|arm64)\.AppImage\.tar\.gz$/i, "linux-aarch64", ["linux-aarch64"]],
  [/_(aarch64|arm64)\.AppImage$/i, "linux-aarch64", ["linux-aarch64"]],
  [/\.AppImage\.tar\.gz$/, "linux-x86_64", ["linux-x86_64"]],
  [/\.AppImage$/, "linux-x86_64", ["linux-x86_64"]],
  [/_(arm64|aarch64)-setup\.nsis\.zip$/i, "windows-aarch64", ["windows-aarch64-nsis", "windows-aarch64"]],
  [/_(arm64|aarch64)_[A-Za-z-]+\.msi\.zip$/i, "windows-aarch64", ["windows-aarch64-msi"]],
  [/_(arm64|aarch64)-setup\.exe$/i, "windows-aarch64", ["windows-aarch64-nsis", "windows-aarch64"]],
  [/_(arm64|aarch64)_[A-Za-z-]+\.msi$/i, "windows-aarch64", ["windows-aarch64-msi"]],
  [/_x64-setup\.nsis\.zip$/, "windows-x86_64", ["windows-x86_64-nsis", "windows-x86_64"]],
  [/_x64\.msi\.zip$/, "windows-x86_64", ["windows-x86_64-msi"]],
  [/_x64-setup\.exe$/, "windows-x86_64", ["windows-x86_64-nsis", "windows-x86_64"]],
  [/_x64_[A-Za-z-]+\.msi$/, "windows-x86_64", ["windows-x86_64-msi"]],
  [/_x64\.app\.tar\.gz$/, "darwin-x86_64", ["darwin-x86_64"]],
  [/_aarch64\.app\.tar\.gz$/, "darwin-aarch64", ["darwin-aarch64"]],
];
const ALSO_UPLOAD = [/\.AppImage$/, /\.deb$/, /\.rpm$/, /\.flatpak$/, /\.pkg\.tar\.zst$/, /\.msi$/, /-setup\.exe$/, /\.dmg$/];

/* Overridable for a build whose target directory is not the default. */
const BUNDLE_DIR = (process.env.AMED_BUNDLE_DIR ?? "").trim() || "src-tauri/target/release/bundle";

function findArtifacts(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) findArtifacts(p, out);
    else out.push(p);
  }
  return out;
}

const all = findArtifacts(BUNDLE_DIR);

/**
 * Tauri 2 on macOS outputs `<Product>.app.tar.gz` without an architecture suffix
 * (unlike `.dmg` or Linux/Windows bundles). Infer the architecture from the companion
 * `.dmg` when unambiguous, falling back to the host arch on darwin so native macOS
 * builds publish directly to `darwin-aarch64` / `darwin-x86_64` with the arch suffix
 * in the upload name.
 */
const dmgArches = new Set(
  all
    .map((f) => /_(aarch64|x64)\.dmg$/.exec(basename(f))?.[1])
    .filter(Boolean),
);
const inferredMacArch =
  dmgArches.size === 1
    ? [...dmgArches][0]
    : process.platform === "darwin"
      ? process.arch === "arm64"
        ? "aarch64"
        : "x64"
      : null;

function matchUpdatable(file) {
  const direct = UPDATABLE.find(([re]) => re.test(file));
  if (direct) return direct;
  if (
    inferredMacArch &&
    /\.app\.tar\.gz$/i.test(file) &&
    !/\.AppImage\.tar\.gz$/i.test(file) &&
    !/_(x64|aarch64)\.app\.tar\.gz$/i.test(file)
  ) {
    return [
      null,
      `darwin-${inferredMacArch}`,
      [`darwin-${inferredMacArch}`],
      inferredMacArch,
    ];
  }
  return null;
}

const artifacts = all.filter((f) => matchUpdatable(f) || ALSO_UPLOAD.some((re) => re.test(f)));

/**
 * A `.sig` with nothing to sign for is the silent un-publish: if one exists and
 * `matchUpdatable` fails to recognise it, the manifest goes out without that platform.
 */
const orphanSigs = all
  .filter((f) => f.endsWith(".sig"))
  .map((f) => f.slice(0, -4))
  .filter((f) => existsSync(f) && !matchUpdatable(f));
if (orphanSigs.length) {
  console.error(
    "publish: these artifacts are SIGNED but are not update targets:\n" +
      orphanSigs.map((f) => `    ${basename(f)}`).join("\n") +
      "\n  ⚠ The build signed them, so it meant them to be updatable. Publishing now would\n" +
      "    write a manifest WITHOUT them, and every installed build on that platform would\n" +
      "    poll a path nobody writes — checking successfully and finding nothing, forever.\n" +
      "  Add the pattern to UPDATABLE.",
  );
  process.exit(1);
}

if (!artifacts.length) {
  console.error(
    `publish: no artifacts under ${BUNDLE_DIR}.\n` +
      "  Run `npm run tauri build` first. On a release this is CI's job: linux.yml and windows.yml build AND publish from the tag.",
  );
  process.exit(1);
}

/**
 * Stale-artifact check: refuse any artifact whose filename carries a product name
 * other than `tauri.conf.json`'s `productName` or any `X.Y.Z` version token that
 * does not include `v.version`. Names carrying no version token (e.g. `.app.tar.gz`)
 * are allowed.
 */
const PRODUCT_IN_NAME = new RegExp(
  conf.productName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[ _-]"),
  "i",
);
const versionTokens = (name) => [...name.matchAll(/\d+\.\d+\.\d+/g)].map((m) => m[0]);

const mismatched = artifacts.filter((f) => {
  const name = basename(f);
  if (!PRODUCT_IN_NAME.test(name)) return true;
  const tokens = versionTokens(name);
  return tokens.length > 0 && !tokens.includes(v.version);
});
if (mismatched.length) {
  console.error(
    `publish: ${mismatched.length} artifact(s) do not match tauri.conf.json ` +
      `(${conf.productName} ${v.version}) — they are from an EARLIER BUILD:\n` +
      mismatched.map((f) => `    ${basename(f)}`).join("\n") +
      "\n\n  These would upload under the CURRENT version number while carrying the old\n" +
      "  identity or version. Rebuild, do not rename:\n\n" +
      `    rm -rf ${BUNDLE_DIR} && npm run tauri build\n`,
  );
  process.exit(1);
}

/**
 * Platform completeness: if this build produced any member of the Linux family,
 * require all three (`.AppImage`, `.deb`, `.rpm`).
 */
const PLATFORM_FAMILIES = [{ platform: "Linux", formats: [".AppImage", ".deb", ".rpm"] }];

for (const { platform, formats } of PLATFORM_FAMILIES) {
  const present = formats.filter((ext) => artifacts.some((f) => basename(f).endsWith(ext)));
  if (!present.length) continue;
  const missing = formats.filter((ext) => !present.includes(ext));
  if (missing.length) {
    console.error(
      `publish: this is a ${platform} build and it is INCOMPLETE - ` +
        `${missing.length} of ${formats.length} formats are missing:\n` +
        missing.map((e) => `    ${e}${e === ".AppImage" ? "   <- the only UPDATABLE format" : ""}`).join("\n") +
        `\n\n  Present: ${present.join(", ")}\n\n` +
        "  A build that writes some formats and not others exits NON-ZERO at the bundle\n" +
        "  step while leaving a directory that looks fine. Rebuild, do not publish a partial set:\n\n" +
        `    rm -rf ${BUNDLE_DIR} && npm run tauri build\n`,
    );
    process.exit(1);
  }
}

/**
 * Mtime vs `version.json`: refuse any artifact built before `version.json` was written.
 */
{
  const cutAt = statSync("version.json").mtimeMs;
  const stale = artifacts.filter((f) => statSync(f).mtimeMs < cutAt);
  if (stale.length) {
    console.error(
      `publish: ${stale.length} artifact(s) were built BEFORE ${display} was cut:\n` +
        stale.map((f) => `    ${basename(f)}`).join("\n") +
        `\n\n  version.json was written at ${new Date(cutAt).toISOString()}; these predate it.\n` +
        "  Rebuild before publishing:\n\n" +
        `    rm -rf ${BUNDLE_DIR} && npm run tauri build\n`,
    );
    process.exit(1);
  }
}

/* -- GitHub Releases, through `gh` ---------------------------------------- */

const gh = (args) => spawnSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const said = (r) =>
  r.error ? String(r.error.message ?? r.error) : `${r.stderr ?? ""}${r.stdout ?? ""}`.trim().split("\n").slice(-3).join(" | ") || `exit ${r.status}`;

const assetCache = new Map();
function assetsOf(tag) {
  if (assetCache.has(tag)) return assetCache.get(tag);
  const r = gh(["release", "view", tag, "--repo", REPO, "--json", "assets", "--jq", ".assets[].name"]);
  let names;
  if (r.status === 0) names = new Set(String(r.stdout).split("\n").filter(Boolean));
  else if (/release not found/i.test(`${r.stderr}${r.stdout}`)) names = null;
  else throw new Error(`cannot read the release ${tag} of ${REPO}: ${said(r)}`);
  assetCache.set(tag, names);
  return names;
}

async function exists(key) {
  const at = key.indexOf("/");
  return assetsOf(key.slice(0, at))?.has(key.slice(at + 1)) ?? false;
}

function ensureRelease(tag, { title, notes, verifyTag, target }) {
  if (DRY) {
    console.log(`  would CREATE release ${tag} unless it exists`);
    return;
  }
  if (assetsOf(tag) !== null) return;
  const args = ["release", "create", tag, "--repo", REPO, "--title", title, "--notes", notes];
  if (verifyTag) args.push("--verify-tag");
  if (target) args.push("--target", target);
  if (v.channel !== "release" || !verifyTag) args.push("--prerelease", "--latest=false");
  const r = gh(args);
  assetCache.delete(tag);
  if (r.status !== 0 && assetsOf(tag) === null) {
    console.error(`publish: cannot create the release ${tag} on ${REPO}: ${said(r)}\n  Nothing was uploaded.`);
    process.exit(1);
  }
  console.log(`  created release ${tag}`);
}

let STAGE = null;

async function put(key, body, label, { replace = false } = {}) {
  if (DRY) {
    console.log(`  would PUT  ${key.padEnd(60)} ${label}`);
    return;
  }
  const at = key.indexOf("/");
  const tag = key.slice(0, at);
  const name = key.slice(at + 1);
  STAGE ??= mkdtempSync(join(tmpdir(), "redline-publish-"));
  const dir = join(STAGE, tag);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, body);
  const r = gh(["release", "upload", tag, path, "--repo", REPO, ...(replace ? ["--clobber"] : [])]);
  rmSync(path, { force: true });
  if (r.status !== 0) {
    console.error(
      `publish: uploading ${key} failed — ${said(r)}\n` +
        `  ⚠ Earlier assets of this run are in ${releasePage(tag)} and NO FEED names them yet.\n` +
        "    Delete those assets (gh release delete-asset), then publish again.",
    );
    process.exit(1);
  }
  console.log(`  put ${key}  ${label}`);
}

/* -- publish -------------------------------------------------------------- */

const tag = versionTag(canonical);
console.log(`\npublish: ${conf.productName} ${canonical} (${v.channel})`);
console.log(`  target: ${releasePage(tag)}\n`);

if (argOf("pull")) {
  const pulled = versionTag(argOf("pull"));
  console.log("publish --pull is not implemented yet. To withdraw a release:");
  console.log(`  1. gh release delete ${pulled} --repo ${REPO}     (the tag stays; it is the gated commit)`);
  console.log(`  2. re-run publish from the previous good build, so the feeds point back at it`);
  console.log("⚠ Both steps. The feeds alone leave the artifacts listed and reachable.");
  process.exit(0);
}

const cleanName = (n) => uploadName(n, v.version);

/* -- every refusal, BEFORE the first byte is written ----------------------- */

const uploads = artifacts.map((file) => {
  const match = matchUpdatable(file);
  const base = cleanName(basename(file));
  const name = match?.[3] ? base.replace(/\.app\.tar\.gz$/i, `_${match[3]}.app.tar.gz`) : base;
  return { file, name, key: `${tag}/${name}`, feed: match?.[1], platformKeys: match?.[2] ?? [] };
});

{
  const unsafe = uploads.filter((u) => !SAFE_ASSET_NAME.test(u.name) || !SAFE_ASSET_NAME.test(`${u.name}.sig`));
  if (unsafe.length) {
    console.error(
      `publish: ${unsafe.length} artefact name(s) would be changed by GitHub on upload:\n` +
        unsafe.map((u) => `    ${u.name}`).join("\n") +
        "\n  ⚠ The feed would then name a file that does not exist. Nothing was uploaded.\n" +
        "  Teach uploadName (tools/releaseLayout.mjs) the new character.",
    );
    process.exit(1);
  }
}

{
  const claims = new Map();
  const claim = (what, by) => claims.set(what, [...(claims.get(what) ?? []), by]);
  for (const u of uploads) {
    claim(`asset ${u.key}`, basename(u.file));
    for (const pk of u.platformKeys) claim(`${u.feed}.json key "${pk}"`, basename(u.file));
  }
  const clashes = [...claims].filter(([, by]) => by.length > 1);
  if (clashes.length) {
    console.error(
      `publish: ${clashes.length} name(s) on the server would be written by more than one artefact:\n` +
        clashes.map(([what, by]) => `    ${what}\n      ${by.join("\n      ")}`).join("\n") +
        "\n  ⚠ The last one uploaded would win, silently. Nothing was uploaded.\n" +
        `  Remove the one that is not this release from ${BUNDLE_DIR} and publish again.`,
    );
    process.exit(1);
  }
}

const unsigned = uploads.filter((u) => u.feed && !existsSync(`${u.file}.sig`));
if (unsigned.length) {
  console.error(
    `publish: ${unsigned.length} update target(s) have no .sig beside them:\n` +
      unsigned.map((u) => `    ${u.name}`).join("\n") +
      "\n  ⚠ The updater REFUSES an unsigned artifact, so publishing one would ship a build\n" +
      "    nobody can install. Set TAURI_SIGNING_PRIVATE_KEY and rebuild.",
  );
  process.exit(1);
}

/* -- the facts the placeholder must not supply ---------------------------- */

const generated = existsSync("src/version.ts") ? readFileSync("src/version.ts", "utf8") : "";
const builtOn = /builtOn: "([^"]+)"/.exec(generated)?.[1];
if (!builtOn) {
  console.error(
    "publish: cannot read builtOn from src/version.ts — run `npm run version:sync` first.\n" +
      "  Nothing was uploaded.",
  );
  process.exit(1);
}
const changelog = existsSync("CHANGELOG.md") ? readFileSync("CHANGELOG.md", "utf8") : "";
const { isReleased } = releaseFacts(changelog, v, builtOn);
const shownDate = isReleased ? v.releasedOn : builtOn;

/* -- the GitHub side: asked only by a real run ------------------------------ */

if (!DRY) {
  const ciRepo = process.env.GITHUB_REPOSITORY;
  if (ciRepo && ciRepo !== REPO) {
    console.error(`publish: REFUSED — this CI run belongs to ${ciRepo}, and releases are published only to ${REPO}.\n  Nothing was uploaded.`);
    process.exit(1);
  }
  if (process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME !== tag) {
    console.error(
      `publish: REFUSED — this run is for the tag ${process.env.GITHUB_REF_NAME}, but version.json says ${canonical} (tag ${tag}).\n` +
        "  The tag is on a commit whose version is not the one it names. Nothing was uploaded.",
    );
    process.exit(1);
  }

  const tagRef = gh(["api", `repos/${REPO}/git/ref/tags/${tag}`, "--jq", ".object.sha"]);
  if (tagRef.status !== 0) {
    console.error(
      `publish: REFUSED — the tag ${tag} is not on ${REPO} (${said(tagRef)}).\n` +
        "  Push the snapshot and the tag to the public repository first.\n" +
        "  Nothing was uploaded.",
    );
    process.exit(1);
  }

  const taken = [];
  try {
    for (const u of uploads) {
      if (await exists(u.key)) taken.push(u.key);
      if (u.feed && (await exists(`${u.key}.sig`))) taken.push(`${u.key}.sig`);
    }
  } catch (e) {
    console.error(`publish: REFUSED — ${e.message}\n  Without it there is no telling what would be overwritten. Nothing was uploaded.`);
    process.exit(1);
  }
  if (taken.length) {
    console.error(
      `publish: ${taken.length} asset(s) already exist:\n` +
        taken.map((k) => `    ${k}`).join("\n") +
        "\n  ⚠ A version's assets are IMMUTABLE. An artifact that changes under an installed app\n" +
        "    means the updater verified a signature against bytes that are no longer there.\n" +
        "  Nothing was uploaded. Bump the version in version.json and publish again.",
    );
    process.exit(1);
  }
}

const feeds = feedsFor(v.channel);
const hasFeeds = uploads.some((u) => u.feed);
ensureRelease(tag, {
  title: `Amalgative Redline ${display}`,
  notes: buildGithubReleaseNotes({ display, canonical, repo: REPO, tag, changelog }),
  verifyTag: true,
});
if (hasFeeds) {
  for (const feed of feeds) {
    ensureRelease(feedTag(feed), {
      title: `Update feed: ${feed}`,
      notes:
        `Not a release. The files here are what an installed Amalgative Redline on the ${feed} channel reads to find its next update; ` +
        `they are replaced by every publish. Downloads are on each version's own release.`,
      verifyTag: false,
      target: process.env.GITHUB_SHA || undefined,
    });
  }
}

/* -- upload --------------------------------------------------------------- */

/*
 * ⛔ By here every refusal has passed. Nothing below this line may refuse —
 * `publishSafety.test.ts` fails if a non-zero exit appears after it.
 */
const platforms = {};
for (const { file, feed, platformKeys, key } of uploads) {
  await put(key, readFileSync(file), `${(statSync(file).size / 1048576).toFixed(1)} MB`);
  if (!feed) continue;
  const sigPath = `${file}.sig`;
  await put(`${key}.sig`, readFileSync(sigPath), "signature");
  platforms[feed] ??= {};
  const at = key.indexOf("/");
  for (const pk of platformKeys) {
    platforms[feed][pk] = { signature: readFileSync(sigPath, "utf8").trim(), url: assetUrl(key.slice(0, at), key.slice(at + 1)) };
  }
}

/* -- the manifest --------------------------------------------------------- */

if (!Object.keys(platforms).length) {
  console.log("\npublish: no update targets in this build — artifacts uploaded, feeds unchanged.");
  console.log("  (enable bundle.createUpdaterArtifacts and sign, to publish a self-updating build)");
  process.exit(0);
}

const manifest = {
  version: v.version,
  notes: `See ${releasePage(tag)}`,
  pub_date: new Date(`${shownDate}T00:00:00Z`).toISOString(),
  platforms,
};

for (const feedFile of Object.keys(platforms)) {
  const body = JSON.stringify({ ...manifest, platforms: platforms[feedFile] }, null, 2);
  for (const feed of feeds) {
    const key = `${feedTag(feed)}/${feedFile}.json`;
    await put(key, body, `manifest (${feed})`, { replace: true });
    if (DRY) console.log(`  manifest ${key} ${JSON.stringify(platforms[feedFile])}`);
  }
}

if (STAGE) rmSync(STAGE, { recursive: true, force: true });

const keyCount = Object.values(platforms).reduce((n, p) => n + Object.keys(p).length, 0);
console.log(`\npublish: done — ${Object.keys(platforms).length} feed file(s), ${keyCount} update key(s):`);
for (const [feedFile, keys] of Object.entries(platforms)) {
  console.log(`  ${feedFile}.json  ${Object.keys(keys).join(", ")}`);
}
console.log(`  feeds: ${assetUrl(feedTag(v.channel), "<target>-<arch>.json")}`);

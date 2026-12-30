#!/usr/bin/env node
/**
 * Release Highlights & Documentation Sync Audit.
 *
 * Keeps the main product webpage release-agnostic ("to sell, not mega details") while
 * making big user-facing changes prominent on GitHub Releases and flagging which
 * documentation pages should be refreshed on each release.
 *
 *   node tools/releaseHighlights.mjs
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalOf, displayOf } from "./releasePlan.mjs";
import { PUBLIC_REPOSITORY, versionTag } from "./releaseLayout.mjs";

/**
 * Extract concise top-level user-facing highlight bullets from a CHANGELOG.md section.
 * Reads `## <displayVersion>` first, falling back to `## Unreleased` when previewing
 * before a version cut. Deep nested implementation sub-bullets are omitted so release
 * notes highlight big changes rather than mega details.
 *
 * @param {string} changelog
 * @param {string} displayVersion
 * @param {{ maxBullets?: number }} [opts]
 * @returns {string[]}
 */
export function extractReleaseHighlights(changelog, displayVersion, { maxBullets = 8 } = {}) {
  const text = String(changelog ?? "").replace(/\r\n/g, "\n");
  if (!text.trim()) return [];

  const sections = text.split(/^##\s+/m).slice(1);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const versionRe = new RegExp(`^${escapeRe(String(displayVersion ?? "").trim())}(?:\\s|$|—|-)`, "i");

  const section =
    (displayVersion ? sections.find((s) => versionRe.test(s.split("\n")[0] ?? "")) : undefined) ??
    sections.find((s) => /^Unreleased(?:\s|$)/i.test(s.split("\n")[0] ?? ""));
  if (!section) return [];

  const bullets = [];
  for (const rawLine of section.split("\n").slice(1)) {
    // Only top-level list items (not 2+ space indented developer sub-bullets).
    const m = /^-\s+(.+)$/.exec(rawLine);
    if (!m) continue;
    let body = m[1].trim();
    if (!body) continue;
    // If a top-level bullet ends with ":" (heading for nested sub-bullets), strip trailing colon
    // so it reads cleanly as a standalone highlight.
    if (body.endsWith(":")) body = body.slice(0, -1).trim();
    if (body.length > 220) body = `${body.slice(0, 217).trimEnd()}...`;
    bullets.push(body);
    if (bullets.length >= maxBullets) break;
  }
  return bullets;
}

/**
 * Build concise, release-agnostic-friendly GitHub Release notes featuring big changes
 * and direct links to the release-agnostic product page, web app, and documentation.
 *
 * @param {{ display: string, canonical: string, repo?: string, tag: string, changelog?: string }} opts
 * @returns {string}
 */
export function buildGithubReleaseNotes({ display, canonical, repo = PUBLIC_REPOSITORY, tag, changelog = "" }) {
  const highlights = extractReleaseHighlights(changelog, display);
  const lines = [`Amalgative Redline ${display} (${canonical}).`];

  if (highlights.length) {
    lines.push("", "### Highlights", ...highlights.map((h) => `- ${h}`));
  }

  lines.push(
    "",
    "### Downloads & Documentation",
    "- **Product overview & web app:** https://amalgative.com/software/redline/ · https://redline.amalgative.com/",
    "- **Documentation:** https://amalgative.com/docs/redline/",
    "- **Installation notes (macOS, Windows x64/ARM64, Linux x64/ARM64):** https://amalgative.com/docs/redline/installing.html",
    `- **Full changelog:** https://github.com/${repo}/blob/${tag}/CHANGELOG.md`,
  );

  return lines.join("\n");
}

/**
 * Inspect local docs and (when present beside this repo) the sibling `amalgative-support`
 * documentation checkout, returning a release-time docs sync checklist without writing files.
 *
 * @param {string} repoRoot
 */
export function auditDocsSync(repoRoot) {
  const root = resolve(repoRoot);
  const v = existsSync(join(root, "version.json"))
    ? JSON.parse(readFileSync(join(root, "version.json"), "utf8"))
    : { version: "0.0.0", channel: "dev" };
  const display = displayOf(v);
  const changelog = existsSync(join(root, "CHANGELOG.md")) ? readFileSync(join(root, "CHANGELOG.md"), "utf8") : "";
  const highlights = extractReleaseHighlights(changelog, display);

  const readmePath = join(root, "README.md");
  const keymapPath = join(root, "keymap.md");
  const localDocsOk = existsSync(readmePath) && existsSync(keymapPath);

  const supportDocsDir = resolve(root, "..", "amalgative-support", "site", "content", "redline");
  const supportDocsPresent = existsSync(supportDocsDir);
  const reminders = [];

  if (!highlights.length) {
    reminders.push("Add user-facing highlight bullets under `## Unreleased` in CHANGELOG.md before cutting the release.");
  }
  if (supportDocsPresent) {
    const installingMd = join(supportDocsDir, "installing.md");
    if (existsSync(installingMd)) {
      const txt = readFileSync(installingMd, "utf8");
      if (!/Flatpak/i.test(txt) || !/Arch/i.test(txt) || !/ARM64/i.test(txt)) {
        reminders.push("Refresh the support site installing.md guide to document Linux ARM64, Flatpak, Arch, and Windows ARM64 installs.");
      }
    }
    reminders.push("Sync big feature highlights into the support site Redline guides (leaving the main amalgative.com product page release-agnostic).");
  }

  return {
    display,
    canonical: canonicalOf(v),
    highlights,
    localDocsOk,
    supportDocsPresent,
    reminders,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const v = JSON.parse(readFileSync(join(root, "version.json"), "utf8"));
  const display = displayOf(v);
  const canonical = canonicalOf(v);
  const tag = versionTag(canonical);
  const changelog = existsSync(join(root, "CHANGELOG.md")) ? readFileSync(join(root, "CHANGELOG.md"), "utf8") : "";
  const notes = buildGithubReleaseNotes({ display, canonical, repo: PUBLIC_REPOSITORY, tag, changelog });
  const audit = auditDocsSync(root);

  console.log("=== GitHub Release Notes Preview ===");
  console.log(notes);
  console.log("\n=== Documentation Sync Audit ===");
  console.log(`Local docs (README.md, keymap.md): ${audit.localDocsOk ? "OK" : "MISSING"}`);
  console.log(`Sibling support docs checkout:     ${audit.supportDocsPresent ? "present" : "not present"}`);
  console.log(`Extracted highlights:              ${audit.highlights.length}`);
  for (const r of audit.reminders) console.log(`  - ${r}`);
}

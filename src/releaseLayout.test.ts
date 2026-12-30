import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FEED_CHANNELS,
  FEED_FILE_PATTERN,
  OLD_FEED_URL,
  PUBLIC_REPOSITORY,
  SAFE_ASSET_NAME,
  assetUrl,
  dlRedirectHtaccess,
  feedTag,
  updaterEndpoint,
  uploadName,
  versionTag,
} from "../tools/releaseLayout.mjs";
import { feedsFor } from "../tools/releasePlan.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const PRODUCT_REPO = "amalgative/Redline"; // self-repo-name-ok
const FEED_FILES = [
  "linux-x86_64.json",
  "linux-aarch64.json",
  "windows-x86_64.json",
  "windows-aarch64.json",
  "darwin-x86_64.json",
  "darwin-aarch64.json",
];

test("⛔ uploadName: an AppImage loses its `_X.Y.Z_`, and nothing else does", () => {
  const v = "0.7.5";
  assert.equal(uploadName("Amalgative Redline_0.7.5_amd64.AppImage", v), "Amalgative-Redline_amd64.AppImage");
  assert.equal(uploadName("Amalgative Redline_0.7.5_aarch64.AppImage", v), "Amalgative-Redline_aarch64.AppImage");
  for (const [local, key] of [
    ["Amalgative Redline_0.7.5_amd64.deb", "Amalgative-Redline_0.7.5_amd64.deb"],
    ["Amalgative Redline_0.7.5_arm64.deb", "Amalgative-Redline_0.7.5_arm64.deb"],
    ["Amalgative Redline-0.7.5-1.x86_64.rpm", "Amalgative-Redline-0.7.5-1.x86_64.rpm"],
    ["Amalgative Redline-0.7.5-1.aarch64.rpm", "Amalgative-Redline-0.7.5-1.aarch64.rpm"],
    ["Amalgative-Redline_0.7.5_x86_64.flatpak", "Amalgative-Redline_0.7.5_x86_64.flatpak"],
    ["Amalgative-Redline_0.7.5_aarch64.flatpak", "Amalgative-Redline_0.7.5_aarch64.flatpak"],
    ["amalgative-redline-0.7.5-1-x86_64.pkg.tar.zst", "amalgative-redline-0.7.5-1-x86_64.pkg.tar.zst"],
    ["amalgative-redline-0.7.5-1-aarch64.pkg.tar.zst", "amalgative-redline-0.7.5-1-aarch64.pkg.tar.zst"],
    ["Amalgative Redline_0.7.5_x64-setup.exe", "Amalgative-Redline_0.7.5_x64-setup.exe"],
    ["Amalgative Redline_0.7.5_arm64-setup.exe", "Amalgative-Redline_0.7.5_arm64-setup.exe"],
    ["Amalgative Redline_0.7.5_x64_en-US.msi", "Amalgative-Redline_0.7.5_x64_en-US.msi"],
    ["Amalgative Redline_0.7.5_aarch64.dmg", "Amalgative-Redline_0.7.5_aarch64.dmg"],
    ["Amalgative Redline_0.7.5_x64.dmg", "Amalgative-Redline_0.7.5_x64.dmg"],
    ["Amalgative Redline_aarch64.app.tar.gz", "Amalgative-Redline_aarch64.app.tar.gz"],
    ["Amalgative Redline_0.7.5_amd64.AppImage.tar.gz", "Amalgative-Redline_0.7.5_amd64.AppImage.tar.gz"],
  ] as const) {
    assert.equal(uploadName(local, v), key, local);
    assert.equal(SAFE_ASSET_NAME.test(key), true, key);
    assert.equal(SAFE_ASSET_NAME.test(`${key}.sig`), true, `${key}.sig`);
  }

  assert.equal(uploadName("Amalgative Redline_0.7.4_amd64.AppImage", v), "Amalgative-Redline_0.7.4_amd64.AppImage");
  assert.equal(uploadName("App_10.7.5_amd64.AppImage", v), "App_10.7.5_amd64.AppImage");
  assert.equal(uploadName("App_0.7.55_amd64.AppImage", v), "App_0.7.55_amd64.AppImage");

  for (const bad of ["Amalgative Redline_amd64.AppImage", "Redline (1).AppImage", "Redline#1.exe", "Redline_é.deb", ".hidden"]) {
    assert.equal(SAFE_ASSET_NAME.test(bad), false, bad);
  }
});

test("⛔ the addresses: one repository, a tag per version, a release per channel's feed", () => {
  assert.equal(PUBLIC_REPOSITORY, PRODUCT_REPO);
  assert.equal(updaterEndpoint("beta"), `https://github.com/${PRODUCT_REPO}/releases/download/updates-beta/{{target}}-{{arch}}.json`);
  assert.equal(
    assetUrl(versionTag("0.7.5-beta"), "Amalgative-Redline_amd64.AppImage"),
    `https://github.com/${PRODUCT_REPO}/releases/download/v0.7.5-beta/Amalgative-Redline_amd64.AppImage`,
  );

  const release = readFileSync(resolve(ROOT, "tools/release.mjs"), "utf8");
  assert.match(release, /run\("git", \["tag", "-a", `v\$\{to\}`/);
  assert.equal(versionTag("0.7.5-beta"), "v0.7.5-beta");

  for (const channel of ["dev", "beta", "rc", "release"]) {
    for (const feed of feedsFor(channel)) {
      assert.ok(FEED_CHANNELS.includes(feed), `${channel} writes ${feed}`);
    }
  }
  assert.equal(feedTag("beta"), "updates-beta");
});

test("⛔⛔ the old feed address redirects to the new feed, file for file", () => {
  const text = dlRedirectHtaccess();
  const line = text.split("\n").find((l) => l.startsWith("RedirectMatch "));
  assert.ok(line, text);
  const m = /^RedirectMatch 302 "([^"]+)" "([^"]+)"$/.exec(line);
  assert.ok(m, line);
  assert.equal(text.match(/^RedirectMatch /gm)?.length, 1);
  const redirect = (path: string): string | null => {
    const hit = new RegExp(m[1]).exec(path);
    return hit ? m[2].replace(/\$(\d)/g, (_, n: string) => hit[Number(n)] ?? "") : null;
  };

  const shipped = "https://dl.amalgative.com/redline/beta/{{target}}-{{arch}}.json";
  for (const file of FEED_FILES) {
    const target = file.replace(/\.json$/, "");
    const oldPath = new URL(shipped.replace("{{target}}-{{arch}}", target)).pathname;
    assert.equal(redirect(oldPath), updaterEndpoint("beta").replace("{{target}}-{{arch}}", target), oldPath);
  }

  for (const channel of FEED_CHANNELS) {
    for (const file of FEED_FILES) {
      const oldPath = new URL(OLD_FEED_URL.replace("<channel>", channel).replace("<file>", file)).pathname;
      assert.equal(redirect(oldPath), assetUrl(feedTag(channel), file), oldPath);
      assert.equal(new RegExp(FEED_FILE_PATTERN).test(file), true, file);
    }
  }

  for (const path of [
    "/redline/0.7.4-beta/Amalgative-Redline_amd64.AppImage",
    "/redline/0.7.4-beta/Amalgative-Redline_amd64.AppImage.sig",
    "/redline/latest.json",
    "/redline/beta/linux-x86_64.json.sig",
    "/redline/beta/latest.json",
    "/redline/stable/linux-x86_64.json",
    "/draft/beta/linux-x86_64.json",
    "/x/redline/beta/linux-x86_64.json",
  ]) {
    assert.equal(redirect(path), null, path);
  }
});

const SETUP = resolve(ROOT, "docs/PUBLIC_REPO_SETUP.md");
test(
  "⛔ PUBLIC_REPO_SETUP.md carries dlRedirectHtaccess() byte for byte",
  { skip: existsSync(SETUP) ? false : "docs/PUBLIC_REPO_SETUP.md is excluded in the public snapshot" },
  () => {
    assert.ok(readFileSync(SETUP, "utf8").includes(dlRedirectHtaccess()));
  },
);

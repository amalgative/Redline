import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assetUrl, feedTag, updaterEndpoint } from "../tools/releaseLayout.mjs";

/**
 * The updater's CONFIGURATION agrees with what `tools/publish.mjs` writes.
 */

const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const publish = readFileSync("tools/publish.mjs", "utf8");
const version = JSON.parse(readFileSync("version.json", "utf8"));

/** `<os>-<arch>` targets publish.mjs writes manifests for, read from its table. */
function publishTargets(): string[] {
  const table = publish.slice(publish.indexOf("const UPDATABLE = ["), publish.indexOf("];", publish.indexOf("const UPDATABLE = [")));
  return [...new Set([...table.matchAll(/\/,\s*"([a-z0-9]+-[a-z0-9_]+)"/g)].map((m) => m[1]))];
}

test("⚠ the table is actually being read", () => {
  const t = publishTargets();
  assert.ok(t.length >= 3, `found ${JSON.stringify(t)} in publish.mjs UPDATABLE — the parse is wrong`);
  assert.ok(t.includes("linux-x86_64") && t.includes("windows-x86_64"), JSON.stringify(t));
});

test("⚠⚠ ONE endpoint, https, for THIS repository and channel, templated by target and arch", () => {
  const eps: string[] = conf.plugins?.updater?.endpoints ?? [];
  assert.equal(eps.length, 1, `expected exactly one endpoint, got ${JSON.stringify(eps)}`);
  const ep = eps[0];
  assert.ok(ep.startsWith("https://"), ep);
  assert.equal(ep, updaterEndpoint(version.channel), "tauri.conf.json endpoint disagrees with tools/releaseLayout.mjs");
});

test("⚠⚠ every target publish.mjs writes is a file the endpoint can ask for", () => {
  const ep: string = conf.plugins.updater.endpoints[0];
  for (const t of publishTargets()) {
    const [os, arch] = [t.slice(0, t.indexOf("-")), t.slice(t.indexOf("-") + 1)];
    const url = ep.replace("{{target}}", os).replace("{{arch}}", arch);
    assert.equal(url, assetUrl(feedTag(version.channel), `${t}.json`));
  }
  assert.match(publish, /const key = `\$\{feedTag\(feed\)\}\/\$\{feedFile\}\.json`;/, "publish.mjs's feed key changed shape");
  assert.match(publish, /const feeds = feedsFor\(v\.channel\);/, "publish.mjs no longer derives its feeds from the build's channel");
});

test("⚠⚠ it signs, it has a key, the Windows install is passive, and macOS sets minimumSystemVersion 11.0", () => {
  assert.equal(conf.bundle?.createUpdaterArtifacts, true, "without it the build does not sign and no copy can ever update");
  assert.ok((conf.plugins?.updater?.pubkey ?? "").length > 40, "the plugin PANICS at startup with no pubkey");
  assert.equal(conf.plugins?.updater?.windows?.installMode, "passive");
  assert.equal(conf.bundle?.macOS?.minimumSystemVersion, "11.0");
});

test("⚠ the plugins are registered and permitted — a missing permission fails silently at runtime", () => {
  const lib = readFileSync("src-tauri/src/lib.rs", "utf8");
  assert.match(lib, /\.plugin\(tauri_plugin_updater::Builder::new\(\)\.build\(\)\)/);
  assert.match(lib, /\.plugin\(tauri_plugin_process::init\(\)\)/);
  const caps = JSON.parse(readFileSync("src-tauri/capabilities/default.json", "utf8")).permissions as string[];
  for (const p of ["updater:default", "process:allow-restart"]) assert.ok(caps.includes(p), `capabilities/default.json lacks ${p}`);
});

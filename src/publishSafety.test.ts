import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, utimesSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

/**
 * `tools/publish.mjs` must refuse a bad release BEFORE it writes anything.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLISH = join(HERE, "..", "tools", "publish.mjs");
const PUBLIC_REPO = "amalgative/Redline"; // self-repo-name-ok
const VERSION = "0.7.5";

interface Root {
  dir: string;
  cleanup: () => void;
}

// self-repo-name-ok — product name inside artifact filenames
const PRODUCT = "Amalgative Redline";

function appRoot(files: Record<string, string>, productName = PRODUCT, { bundleBase }: { bundleBase?: string } = {}): Root {
  const base = mkdtempSync(join(tmpdir(), "amed-publish-"));
  const dir = join(base, "app");
  mkdirSync(join(dir, "src-tauri"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  writeFileSync(join(dir, "version.json"), JSON.stringify({ version: VERSION, channel: "beta", releasedOn: "2026-12-12" }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "amalgative-redline" }));
  writeFileSync(join(dir, "src-tauri", "tauri.conf.json"), JSON.stringify({ productName, version: VERSION }));
  writeFileSync(join(dir, "src", "version.ts"), 'export const VERSION = { builtOn: "2026-12-12" } as const;\n');

  const rootBundle = bundleBase ? join(base, bundleBase) : join(dir, "src-tauri", "target", "release", "bundle");
  for (const [rel, body] of Object.entries(files)) {
    const path = join(rootBundle, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  }

  return {
    dir,
    cleanup: () => {
      rmSync(base, { recursive: true, force: true });
      assert.ok(!existsSync(base), `could not remove ${base}`);
    },
  };
}

function dryRun(root: Root, extra: string[] = [], envExtra: Record<string, string> = {}): { code: number; out: string; puts: string[] } {
  const res = spawnSync(process.execPath, [PUBLISH, "--dry-run", ...extra], {
    cwd: root.dir,
    encoding: "utf8",
    env: { ...process.env, ...envExtra },
  });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  return {
    code: res.status ?? -1,
    out,
    puts: out
      .split("\n")
      .filter((l) => l.includes("would PUT"))
      .map((l) => l.trim()),
  };
}

const GOOD = {
  [`appimage/${PRODUCT}_${VERSION}_amd64.AppImage`]: "appimage",
  [`appimage/${PRODUCT}_${VERSION}_amd64.AppImage.sig`]: "signature",
  [`deb/${PRODUCT}_${VERSION}_amd64.deb`]: "deb",
  [`rpm/${PRODUCT}-${VERSION}-1.x86_64.rpm`]: "rpm",
};

test("⚠ the control: a correct Linux build publishes — AppImage upload name drops version, feeds write to updates-beta", () => {
  const root = appRoot(GOOD);
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 0, `a correct build must publish — got:\n${out}`);
    // 3 artifacts + 1 .sig + 1 feed manifest
    assert.equal(puts.length, 5, `expected 5 puts, got ${puts.length}:\n${out}`);
    assert.ok(puts.some((l) => l.includes(`v${VERSION}-beta/Amalgative-Redline_amd64.AppImage`)), out);
    assert.ok(puts.some((l) => l.includes(`v${VERSION}-beta/Amalgative-Redline_${VERSION}_amd64.deb`)), out);
    assert.ok(puts.some((l) => l.includes(`v${VERSION}-beta/Amalgative-Redline-${VERSION}-1.x86_64.rpm`)), out);
    assert.ok(puts.some((l) => l.includes("updates-beta/linux-x86_64.json")), out);
  } finally {
    root.cleanup();
  }
});

test("⚠ AMED_BUNDLE_DIR overrides the bundle directory", () => {
  const root = appRoot(GOOD, PRODUCT, { bundleBase: "custom-bundle" });
  try {
    const customDir = join(dirname(root.dir), "custom-bundle");
    const { code, puts, out } = dryRun(root, [], { AMED_BUNDLE_DIR: customDir });
    assert.equal(code, 0, out);
    assert.equal(puts.length, 5, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ only real artifacts are selected — a .deb's own internals are not a release", () => {
  const root = appRoot({
    ...GOOD,
    [`deb/${PRODUCT}_${VERSION}_amd64/control.tar.gz`]: "control",
    [`deb/${PRODUCT}_${VERSION}_amd64/data.tar.gz`]: "data",
    [`deb/${PRODUCT}_${VERSION}_amd64/debian-binary`]: "2.0",
    [`appimage/${PRODUCT}.AppDir/usr/lib/libgtk-3.so.0`]: "elf",
    [`appimage/${PRODUCT}.AppDir/AppRun`]: "#!/bin/sh",
  });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 0, out);
    assert.equal(puts.length, 5, out);
    for (const noise of ["control.tar.gz", "data.tar.gz", "debian-binary", ".so", "AppRun"]) {
      assert.ok(!puts.some((p) => p.includes(noise)), `${noise} was selected:\n${out}`);
    }
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ a stale artifact from an earlier version refuses, and NOTHING uploads", () => {
  const root = appRoot({ ...GOOD, [`rpm/zz ${PRODUCT}-0.1.0-1.x86_64.rpm`]: "stale" });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.ok(out.includes("0.1.0"), out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ an update target with no signature refuses, and NOTHING uploads", () => {
  const root = appRoot({ ...GOOD, [`msi/${PRODUCT}_${VERSION}_x64_en-US.msi`]: "installer" });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.match(out, /\.sig/, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ a productName carrying a version-shaped token does NOT refuse a correct build", () => {
  const root = appRoot(
    {
      [`appimage/${PRODUCT} 2.1.0_${VERSION}_amd64.AppImage`]: "appimage",
      [`appimage/${PRODUCT} 2.1.0_${VERSION}_amd64.AppImage.sig`]: "signature",
      [`deb/${PRODUCT} 2.1.0_${VERSION}_amd64.deb`]: "deb",
      [`rpm/${PRODUCT} 2.1.0-${VERSION}-1.x86_64.rpm`]: "rpm",
    },
    `${PRODUCT} 2.1.0`,
  );
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 0, out);
    assert.equal(puts.length, 5, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ Tauri 2 bare macOS .app.tar.gz infers arch from companion .dmg and rewrites upload name", () => {
  const root = appRoot({
    [`dmg/${PRODUCT}_${VERSION}_aarch64.dmg`]: "dmg",
    [`macos/${PRODUCT}.app.tar.gz`]: "update",
    [`macos/${PRODUCT}.app.tar.gz.sig`]: "MAC-SIG",
  });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 0, out);
    assert.equal(puts.length, 4, `dmg + tar.gz + sig + feed expected:\n${out}`);
    assert.ok(puts.some((l) => l.includes(`v${VERSION}-beta/Amalgative-Redline_aarch64.app.tar.gz`)), out);
    assert.ok(puts.some((l) => l.includes("updates-beta/darwin-aarch64.json")), out);
    assert.ok(
      out.includes('"darwin-aarch64":{"signature":"MAC-SIG","url":"https://github.com/amalgative/Redline/releases/download/v0.7.5-beta/Amalgative-Redline_aarch64.app.tar.gz"}'),
      out,
    );
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ a SIGNED artifact that is not an update target refuses — the silent un-publish", () => {
  const root = appRoot({ ...GOOD, [`deb/zz ${PRODUCT}_${VERSION}_amd64.deb.sig`]: "signature", [`deb/zz ${PRODUCT}_${VERSION}_amd64.deb`]: "deb" });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.match(out, /SIGNED but are not update targets/, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ an INCOMPLETE Linux set refuses — the format that self-updates is the one that goes missing", () => {
  const root = appRoot({
    [`deb/${PRODUCT}_${VERSION}_amd64.deb`]: "deb",
    [`rpm/${PRODUCT}-${VERSION}-1.x86_64.rpm`]: "rpm",
  });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.match(out, /INCOMPLETE/, out);
    assert.match(out, /\.AppImage/, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ an artifact built BEFORE the version was cut refuses", () => {
  const root = appRoot(GOOD);
  try {
    const now = Date.now() / 1000;
    utimesSync(join(root.dir, "version.json"), now, now);
    for (const rel of Object.keys(GOOD)) {
      utimesSync(join(root.dir, "src-tauri", "target", "release", "bundle", rel), now - 3600, now - 3600);
    }
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.match(out, /built BEFORE/, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ an artifact from a PREVIOUS PRODUCT IDENTITY refuses", () => {
  const root = appRoot({ ...GOOD, [`deb/zz Amalgative Manage_${VERSION}_amd64.deb`]: "stale-identity" });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.match(out, /EARLIER BUILD/, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ two artifacts claiming one upload name or manifest key are REFUSED before upload", () => {
  const root = appRoot({
    ...GOOD,
    [`appimage/${PRODUCT}_${VERSION}_amd64.AppImage.tar.gz`]: "t1",
    [`appimage/${PRODUCT}_${VERSION}_amd64.AppImage.tar.gz.sig`]: "t1-sig",
  });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.match(out, /more than one artefact/, out);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ the updater manifest: each Windows installer under its own key, the setup .exe as fallback", () => {
  const root = appRoot({
    ...GOOD,
    [`msi/${PRODUCT}_${VERSION}_x64_en-US.msi`]: "msi",
    [`msi/${PRODUCT}_${VERSION}_x64_en-US.msi.sig`]: "MSI-SIG",
    [`nsis/${PRODUCT}_${VERSION}_x64-setup.exe`]: "exe",
    [`nsis/${PRODUCT}_${VERSION}_x64-setup.exe.sig`]: "EXE-SIG",
  });
  try {
    const { code, out } = dryRun(root);
    assert.equal(code, 0, out);
    const manifests = Object.fromEntries(
      out
        .split("\n")
        .filter((l) => l.trim().startsWith("manifest "))
        .map((l) => {
          const [, key, ...json] = l.trim().split(" ");
          return [key, JSON.parse(json.join(" "))];
        }),
    );
    assert.deepEqual(Object.keys(manifests).sort(), ["updates-beta/linux-x86_64.json", "updates-beta/windows-x86_64.json"], out);
    const win = manifests["updates-beta/windows-x86_64.json"];
    const base = `https://github.com/${PUBLIC_REPO}/releases/download/v${VERSION}-beta`;
    assert.deepEqual(win, {
      "windows-x86_64-msi": { signature: "MSI-SIG", url: `${base}/Amalgative-Redline_${VERSION}_x64_en-US.msi` },
      "windows-x86_64-nsis": { signature: "EXE-SIG", url: `${base}/Amalgative-Redline_${VERSION}_x64-setup.exe` },
      "windows-x86_64": { signature: "EXE-SIG", url: `${base}/Amalgative-Redline_${VERSION}_x64-setup.exe` },
    });
    assert.deepEqual(Object.keys(manifests["updates-beta/linux-x86_64.json"]), ["linux-x86_64"]);
  } finally {
    root.cleanup();
  }
});

test("⚠⚠ an rc is written into the beta feed too, and a release into beta and rc", () => {
  const want: Record<string, string[]> = {
    beta: ["updates-beta/linux-x86_64.json"],
    rc: ["updates-beta/linux-x86_64.json", "updates-rc/linux-x86_64.json"],
    release: ["updates-beta/linux-x86_64.json", "updates-rc/linux-x86_64.json", "updates-release/linux-x86_64.json"],
  };
  for (const channel of Object.keys(want)) {
    const root = appRoot(GOOD);
    try {
      writeFileSync(join(root.dir, "version.json"), JSON.stringify({ version: VERSION, channel, releasedOn: "2026-12-12" }));
      const past = Date.now() / 1000 - 3600;
      utimesSync(join(root.dir, "version.json"), past, past);
      const { code, out } = dryRun(root);
      assert.equal(code, 0, out);
      const feeds = out
        .split("\n")
        .filter((l) => l.trim().startsWith("manifest "))
        .map((l) => l.trim().split(" ")[1])
        .sort();
      assert.deepEqual(feeds, want[channel], `${channel}:\n${out}`);
    } finally {
      root.cleanup();
    }
  }
});

test("⛔ unknown and retired flags (--add-platform / --drop-platform) are refused", () => {
  const root = appRoot(GOOD);
  try {
    for (const flag of ["--add-platform", "--drop-platform", "--dryrun"]) {
      const { code, out } = dryRun(root, [flag]);
      assert.equal(code, 1, flag);
      assert.match(out, /unknown argument/, flag);
    }
  } finally {
    root.cleanup();
  }
});

test("⛔ missing src/version.ts builtOn refuses BEFORE any upload", () => {
  const root = appRoot(GOOD);
  try {
    rmSync(join(root.dir, "src", "version.ts"));
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 1, out);
    assert.deepEqual(puts, [], out);
    assert.match(out, /builtOn/, out);
  } finally {
    root.cleanup();
  }
});

test("⛔⛔ ordering invariant: zero process.exit(1) after the upload marker", () => {
  const src = readFileSync(PUBLISH, "utf8");
  const marker = src.indexOf("/* -- upload ---");
  assert.ok(marker > 0, "upload marker missing");
  const after = src.slice(marker);
  assert.doesNotMatch(after, /process\.exit\(\s*1\s*\)/, "a refusal sits after the upload marker");
});

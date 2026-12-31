import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, utimesSync, readFileSync, chmodSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { auditDocsSync, buildGithubReleaseNotes, extractReleaseHighlights } from "../tools/releaseHighlights.mjs";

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

test("⚠⚠ full 15-target cross-platform release matrix publishes all 6 updater feeds and matches release-agnostic download slots", () => {
  const root = appRoot({
    // Linux x64 (5 formats + .sig)
    [`appimage/${PRODUCT}_${VERSION}_amd64.AppImage`]: "linux-x64-appimage",
    [`appimage/${PRODUCT}_${VERSION}_amd64.AppImage.sig`]: "LIN64-SIG",
    [`deb/${PRODUCT}_${VERSION}_amd64.deb`]: "linux-x64-deb",
    [`rpm/${PRODUCT}-${VERSION}-1.x86_64.rpm`]: "linux-x64-rpm",
    [`flatpak/Amalgative-Redline_${VERSION}_x86_64.flatpak`]: "linux-x64-flatpak",
    [`arch/amalgative-redline-${VERSION}-1-x86_64.pkg.tar.zst`]: "linux-x64-arch",
    // Linux ARM64 (5 formats + .sig)
    [`appimage/${PRODUCT}_${VERSION}_aarch64.AppImage`]: "linux-arm-appimage",
    [`appimage/${PRODUCT}_${VERSION}_aarch64.AppImage.sig`]: "LINARM-SIG",
    [`deb/${PRODUCT}_${VERSION}_arm64.deb`]: "linux-arm-deb",
    [`rpm/${PRODUCT}-${VERSION}-1.aarch64.rpm`]: "linux-arm-rpm",
    [`flatpak/Amalgative-Redline_${VERSION}_aarch64.flatpak`]: "linux-arm-flatpak",
    [`arch/amalgative-redline-${VERSION}-1-aarch64.pkg.tar.zst`]: "linux-arm-arch",
    // Windows x64 (.exe + .msi + .sigs) & ARM64 (.exe + .sig)
    [`nsis/${PRODUCT}_${VERSION}_x64-setup.exe`]: "win-x64-exe",
    [`nsis/${PRODUCT}_${VERSION}_x64-setup.exe.sig`]: "WIN64-EXE-SIG",
    [`msi/${PRODUCT}_${VERSION}_x64_en-US.msi`]: "win-x64-msi",
    [`msi/${PRODUCT}_${VERSION}_x64_en-US.msi.sig`]: "WIN64-MSI-SIG",
    [`nsis/${PRODUCT}_${VERSION}_arm64-setup.exe`]: "win-arm-exe",
    [`nsis/${PRODUCT}_${VERSION}_arm64-setup.exe.sig`]: "WINARM-EXE-SIG",
    // macOS Apple Silicon & Intel (.dmg + .app.tar.gz + .sigs)
    [`dmg/${PRODUCT}_${VERSION}_aarch64.dmg`]: "mac-arm-dmg",
    [`macos/${PRODUCT}_aarch64.app.tar.gz`]: "mac-arm-upd",
    [`macos/${PRODUCT}_aarch64.app.tar.gz.sig`]: "MACARM-SIG",
    [`dmg/${PRODUCT}_${VERSION}_x64.dmg`]: "mac-x64-dmg",
    [`macos/${PRODUCT}_x64.app.tar.gz`]: "mac-x64-upd",
    [`macos/${PRODUCT}_x64.app.tar.gz.sig`]: "MACX64-SIG",
  });
  try {
    const { code, puts, out } = dryRun(root);
    assert.equal(code, 0, `full 15-target release must succeed — got:\n${out}`);
    const manifests = Object.fromEntries(
      out
        .split("\n")
        .filter((l) => l.trim().startsWith("manifest "))
        .map((l) => {
          const [, key, ...json] = l.trim().split(" ");
          return [key, JSON.parse(json.join(" "))];
        }),
    );
    assert.deepEqual(
      Object.keys(manifests).sort(),
      [
        "updates-beta/darwin-aarch64.json",
        "updates-beta/darwin-x86_64.json",
        "updates-beta/linux-aarch64.json",
        "updates-beta/linux-x86_64.json",
        "updates-beta/windows-aarch64.json",
        "updates-beta/windows-x86_64.json",
      ],
      out,
    );
    assert.deepEqual(Object.keys(manifests["updates-beta/linux-aarch64.json"]), ["linux-aarch64"]);
    assert.deepEqual(Object.keys(manifests["updates-beta/windows-aarch64.json"]).sort(), ["windows-aarch64", "windows-aarch64-nsis"]);

    // Verify every release-agnostic download slot on amalgative.com matches an uploaded asset.
    const uploadedNames = puts
      .map((l) => /would PUT\s+v[^/]+\/(\S+)/.exec(l)?.[1] ?? "")
      .filter((n) => n && !n.endsWith(".sig"));
    const slotChecks: Record<string, RegExp> = {
      macos: /[-_]aarch64\.dmg$/,
      "macos-intel": /[-_](x64|x86_64)\.dmg$/,
      windows: /(x64|x86_64|amd64).*-setup\.exe$/i,
      "windows-msi": /(x64|x86_64|amd64).*\.msi$/i,
      "windows-arm64": /(arm64|aarch64).*-setup\.exe$/i,
      "linux-appimage": /(x86_64|amd64).*\.AppImage$/i,
      "linux-deb": /(amd64|x86_64).*\.deb$/i,
      "linux-rpm": /(x86_64|amd64).*\.rpm$/i,
      "linux-flatpak": /(x86_64|amd64).*\.flatpak$/i,
      "linux-arch": /(x86_64|amd64).*\.pkg\.tar\.zst$/i,
      "linux-appimage-arm64": /(aarch64|arm64).*\.AppImage$/i,
      "linux-deb-arm64": /(arm64|aarch64).*\.deb$/i,
      "linux-rpm-arm64": /(aarch64|arm64).*\.rpm$/i,
      "linux-flatpak-arm64": /(aarch64|arm64).*\.flatpak$/i,
      "linux-arch-arm64": /(aarch64|arm64).*\.pkg\.tar\.zst$/i,
    };
    for (const [slot, re] of Object.entries(slotChecks)) {
      assert.ok(
        uploadedNames.some((n) => re.test(n)),
        `website slot "${slot}" (${re}) did not match any uploaded asset:\n  ${uploadedNames.join("\n  ")}`,
      );
    }
  } finally {
    root.cleanup();
  }
});

test("⚠ Linux Arch packaging script builds valid .pkg.tar.zst for x86_64 and aarch64, and Flatpak manifest matches app-id", () => {
  const repoRoot = join(HERE, "..");
  const archScript = join(repoRoot, "src-tauri", "linux", "build-arch.sh");
  const flatpakScript = join(repoRoot, "src-tauri", "linux", "build-flatpak.sh");
  const flatpakManifest = readFileSync(join(repoRoot, "src-tauri", "linux", "com.amalgative.redline.yml"), "utf8");
  assert.match(flatpakManifest, /^app-id:\s*com\.amalgative\.redline$/m);
  assert.match(flatpakManifest, /^command:\s*amalgative-redline$/m);
  assert.match(flatpakManifest, /^appstream-compose:\s*false$/m);
  assert.match(flatpakManifest, /no-debuginfo:\s*true/);
  assert.match(flatpakManifest, /strip:\s*false/);
  const runtimeVer = flatpakManifest.match(/^runtime-version:\s*['"]?([^'"\s]+)['"]?$/m)?.[1];
  assert.ok(runtimeVer, "flatpak manifest must declare runtime-version");
  const linuxWorkflow = readFileSync(join(repoRoot, ".github", "workflows", "linux.yml"), "utf8");
  assert.match(linuxWorkflow, /\belfutils\b/);
  assert.ok(
    linuxWorkflow.includes(`org.gnome.Platform//${runtimeVer}`) &&
      linuxWorkflow.includes(`org.gnome.Sdk//${runtimeVer}`),
    `linux.yml must install org.gnome.Platform//${runtimeVer} and org.gnome.Sdk//${runtimeVer}`,
  );
  assert.doesNotMatch(
    linuxWorkflow,
    /tar\s+--zstd\s+-tf\b[^|\n]*\|\s*grep\s+-q/,
    "linux.yml must not pipe tar --zstd -tf directly into grep -q under pipefail (SIGPIPE exit 2)",
  );
  assert.match(linuxWorkflow, /arch-files\.txt/);
  assert.ok(existsSync(flatpakScript));
  const macosWorkflow = readFileSync(join(repoRoot, ".github", "workflows", "macos.yml"), "utf8");
  assert.match(macosWorkflow, /restore-keys:\s*ocr-sidecar-macos-/);
  assert.doesNotMatch(
    macosWorkflow,
    /-DDISABLED_LEGACY_ENGINE=ON/,
    "Tesseract 5.5.2 fails to compile equationdetect.cpp/docqual.cpp when DISABLED_LEGACY_ENGINE=ON",
  );
  assert.match(macosWorkflow, /DanBloomberg\/leptonica\/archive\/refs\/tags\/1\.87\.0\.tar\.gz/);
  assert.match(macosWorkflow, /-DLeptonica_DIR=\/usr\/local\/lib\/cmake\/leptonica/);
  assert.match(macosWorkflow, /rm -rf "src-tauri\/target\/\$\{\{ matrix\.target \}\}\/release\/bundle"/);
  assert.match(linuxWorkflow, /rm -rf "src-tauri\/target\/\$\{\{ matrix\.target \}\}\/release\/bundle"/);
  const windowsWorkflow = readFileSync(join(repoRoot, ".github", "workflows", "windows.yml"), "utf8");
  assert.match(windowsWorkflow, /Remove-Item -Recurse -Force "src-tauri\/target\/\$\{\{ matrix\.target \}\}\/release\/bundle"/);
  const webDeployWorkflow = readFileSync(join(repoRoot, ".github", "workflows", "web-deploy.yml"), "utf8");
  assert.match(webDeployWorkflow, /build-repo-site\.sh[^\n]*dist\/repos/);

  const work = mkdtempSync(join(tmpdir(), "amed-arch-test-"));
  try {
    const stubAppImage = join(work, `Amalgative-Redline_${VERSION}_amd64.AppImage`);
    writeFileSync(
      stubAppImage,
      [
        "#!/usr/bin/env bash",
        'if [ "${1:-}" = "--appimage-extract" ]; then',
        "  mkdir -p squashfs-root/usr/bin",
        '  printf "#!/bin/sh\\necho ok\\n" > squashfs-root/AppRun',
        '  printf "#!/bin/sh\\necho bin\\n" > squashfs-root/usr/bin/amalgative-redline',
        "  chmod +x squashfs-root/AppRun squashfs-root/usr/bin/amalgative-redline",
        "  exit 0",
        "fi",
        "exit 1",
      ].join("\n"),
    );
    chmodSync(stubAppImage, 0o755);

    const outDir = join(work, "out");
    for (const arch of ["x86_64", "aarch64"]) {
      const r = spawnSync("bash", [archScript, stubAppImage, VERSION, arch, outDir], { encoding: "utf8" });
      assert.equal(r.status, 0, `build-arch.sh (${arch}) failed:\n${r.stdout}\n${r.stderr}`);
      const pkgPath = join(outDir, `amalgative-redline-${VERSION}-1-${arch}.pkg.tar.zst`);
      assert.ok(existsSync(pkgPath), `missing ${pkgPath}`);
      const list = spawnSync("tar", ["--zstd", "-tf", pkgPath], { encoding: "utf8" });
      assert.equal(list.status, 0, list.stderr);
      assert.match(list.stdout, /^\.PKGINFO$/m);
      assert.match(list.stdout, /^usr\/bin\/amalgative-redline$/m);
      assert.match(list.stdout, /^opt\/amalgative-redline\/AppRun$/m);
      assert.match(list.stdout, /^usr\/share\/applications\/amalgative-redline\.desktop$/m);
      assert.match(list.stdout, /^usr\/share\/metainfo\/com\.amalgative\.redline\.metainfo\.xml$/m);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("⚠ releaseHighlights extracts concise top-level highlights and links documentation without mega details", () => {
  const sampleChangelog = [
    "# Changelog",
    "",
    "## Unreleased",
    "",
    "### Added",
    "- **Full Cross-Platform Release Matrix**:",
    "  - Deep developer sub-bullet that should not bloat the top-level highlight list.",
    "- **5D Bid Workbook**: Formula-driven AIA G702/G703 export.",
    "",
    "## 0.9.47 R — 2026-12-29",
    "- **Older entry**: Should not be mixed in.",
  ].join("\n");

  const bullets = extractReleaseHighlights(sampleChangelog, "0.9.48 R");
  assert.deepEqual(bullets, [
    "**Full Cross-Platform Release Matrix**",
    "**5D Bid Workbook**: Formula-driven AIA G702/G703 export.",
  ]);

  const notes = buildGithubReleaseNotes({
    display: "0.9.48 R",
    canonical: "0.9.48",
    repo: PUBLIC_REPO,
    tag: "v0.9.48",
    changelog: sampleChangelog,
  });
  assert.match(notes, /### Highlights/);
  assert.match(notes, /https:\/\/amalgative\.com\/docs\/redline\//);
  assert.match(notes, /https:\/\/amalgative\.com\/software\/redline\//);
  assert.doesNotMatch(notes, /Deep developer sub-bullet/);

  const audit = auditDocsSync(join(HERE, ".."));
  assert.equal(audit.localDocsOk, true);
  assert.ok(audit.highlights.length > 0);
});

test("⚠ Linux APT/DNF repo builder emits signed Packages, Release, InRelease, keyring, and index.html across amd64 + arm64", () => {
  const repoRoot = join(HERE, "..");
  const script = join(repoRoot, "src-tauri", "linux", "build-repo-site.sh");
  assert.ok(existsSync(script));

  const hasAr = spawnSync("ar", ["--version"], { encoding: "utf8" }).status === 0;
  const hasGpg = spawnSync("gpg", ["--version"], { encoding: "utf8" }).status === 0;
  if (!hasAr) return;

  const work = mkdtempSync(join(tmpdir(), "amed-repo-site-test-"));
  try {
    const assetsDir = join(work, "assets");
    mkdirSync(assetsDir, { recursive: true });
    for (const arch of ["amd64", "arm64"]) {
      const stage = join(work, `deb-${arch}`);
      mkdirSync(stage, { recursive: true });
      writeFileSync(join(stage, "debian-binary"), "2.0\n");
      writeFileSync(
        join(stage, "control"),
        [
          "Package: amalgative-redline",
          `Version: ${VERSION}`,
          `Architecture: ${arch}`,
          "Maintainer: Amalgative <support@amalgative.com>",
          "Section: graphics",
          "Priority: optional",
          "Description: Amalgative Redline PDF markup and takeoff",
          "",
        ].join("\n"),
      );
      assert.equal(spawnSync("tar", ["-czf", join(stage, "control.tar.gz"), "-C", stage, "control"]).status, 0);
      writeFileSync(join(stage, "dummy.txt"), "ok\n");
      assert.equal(spawnSync("tar", ["-czf", join(stage, "data.tar.gz"), "-C", stage, "dummy.txt"]).status, 0);
      const debPath = join(assetsDir, `Amalgative-Redline_${VERSION}_${arch}.deb`);
      assert.equal(
        spawnSync("ar", ["rcs", debPath, join(stage, "debian-binary"), join(stage, "control.tar.gz"), join(stage, "data.tar.gz")]).status,
        0,
      );
    }

    const env = { ...process.env };
    let gpgSigned = false;
    if (hasGpg) {
      const gnupgHome = join(work, "gnupg");
      mkdirSync(gnupgHome, { mode: 0o700 });
      env.GNUPGHOME = gnupgHome;
      const gen = spawnSync(
        "gpg",
        ["--batch", "--passphrase", "", "--quick-generate-key", "Amalgative Test <support@amalgative.com>", "default", "default", "never"],
        { encoding: "utf8", env },
      );
      gpgSigned = gen.status === 0;
    }

    const outDir = join(work, "repo-site");
    const run = spawnSync("bash", [script, assetsDir, outDir, VERSION], { encoding: "utf8", env });
    assert.equal(run.status, 0, `build-repo-site.sh failed:\n${run.stdout}\n${run.stderr}`);

    const pkgs = readFileSync(join(outDir, "apt", "Packages"), "utf8");
    assert.match(pkgs, /Architecture:\s*amd64/);
    assert.match(pkgs, /Architecture:\s*arm64/);
    assert.ok(existsSync(join(outDir, "apt", "Packages.gz")));
    assert.ok(existsSync(join(outDir, "apt", "Release")));
    assert.ok(existsSync(join(outDir, "index.html")));

    if (gpgSigned) {
      assert.ok(existsSync(join(outDir, "amalgative-redline-archive-keyring.gpg")));
      assert.ok(existsSync(join(outDir, "amalgative-redline.asc")));
      assert.ok(existsSync(join(outDir, "apt", "InRelease")));
      assert.ok(existsSync(join(outDir, "apt", "Release.gpg")));
      const ver = spawnSync("gpg", ["--verify", join(outDir, "apt", "InRelease")], { encoding: "utf8", env });
      assert.equal(ver.status, 0, ver.stderr);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

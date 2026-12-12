import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error — untyped tool module, imported so the REAL rules are tested
import { LICENCE_DIR, copyrightHolder, isBundledObject, resolveSystemPath, collect, writeInto, indexText, sourceLocation, sourceOffer, rpmAdapter, dpkgAdapter, appImagesToProcess } from "../tools/bundledLicences.mjs";

/**
 * ⛔ THE LINUX APPIMAGE CARRIES ~165 SYSTEM LIBRARIES — MOSTLY LGPL — AND NOW THEIR LICENCES AND A
 * SOURCE OFFER (decided 2026-10-07). `tools/appimage-licences.mjs` runs after every Linux `tauri build`;
 * these drive its rules with a fake AppDir and fake package managers. The real run (the container's
 * rpm, CI's dpkg) cannot happen in `npm test`.
 */

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

type Pkg = { name: string; version: string; arch: string; license: string; sourceName: string; sourceVersion: string; sourceRpm?: string };
const pkg = (name: string, over: Partial<Pkg> = {}): Pkg => ({ name, version: "1.0-1", arch: "x86_64", license: "LGPL-2.1-or-later", sourceName: name, sourceVersion: "1.0-1", ...over });

/** A fake system: AppDir file → system path → package → licence files. */
function fakeIo(over: { paths?: Record<string, string | null>; owners?: Record<string, Pkg | null>; licences?: Record<string, { files: string[]; how: string }> } = {}) {
  const paths: Record<string, string | null> = {
    "usr/lib/libglib-2.0.so.0": "/usr/lib64/libglib-2.0.so.0.8800.3",
    "usr/lib/libgio-2.0.so": "/usr/lib64/libgio-2.0.so.0.8800.3",
    "usr/lib/libsoup-3.0.so.0": "/usr/lib64/libsoup-3.0.so.0.7.0",
    "usr/libexec/webkit2gtk-4.1/WebKitWebProcess": "/usr/libexec/webkit2gtk-4.1/WebKitWebProcess",
    ...over.paths,
  };
  const owners: Record<string, Pkg | null> = {
    "/usr/lib64/libglib-2.0.so.0.8800.3": pkg("glib2"),
    "/usr/lib64/libgio-2.0.so.0.8800.3": pkg("glib2"),
    "/usr/lib64/libsoup-3.0.so.0.7.0": pkg("libsoup3"),
    "/usr/libexec/webkit2gtk-4.1/WebKitWebProcess": pkg("webkit2gtk4.1", { license: "LGPL-2.0-or-later AND BSD-3-Clause" }),
    ...over.owners,
  };
  const licences: Record<string, { files: string[]; how: string }> = {
    glib2: { files: ["/usr/share/licenses/glib2/LGPL-2.1-or-later.txt"], how: "own" },
    libsoup3: { files: ["/usr/share/licenses/libsoup3/COPYING"], how: "own" },
    "webkit2gtk4.1": { files: ["/usr/share/licenses/webkit2gtk4.1/COPYING", "/usr/share/licenses/webkit2gtk4.1/LICENSE"], how: "own" },
    ...over.licences,
  };
  return {
    resolve: (rel: string) => paths[rel] ?? null,
    owner: (p: string) => owners[p] ?? null,
    licences: (p: Pkg) => licences[p.name] ?? { files: [], how: "none" },
    files: Object.keys(paths),
  };
}

test("⛔ what counts as bundled: shared objects and libexec helpers — not our binary, not AppRun, not our own output", () => {
  for (const yes of ["usr/lib/libglib-2.0.so.0", "usr/lib/libgio-2.0.so", "usr/lib/libicudata.so.77.1", "usr/lib64/gtk-3.0/3.0.0/printbackends/libprintbackend-cups.so", "usr/libexec/webkit2gtk-4.1/WebKitNetworkProcess"]) {
    assert.equal(isBundledObject(yes), true, yes);
  }
  for (const no of ["usr/bin/amalgative-redline", "AppRun", "AppRun.wrapped", "usr/share/glib-2.0/schemas/gschemas.compiled", `${LICENCE_DIR}/glib2/libfoo.so`, "usr/lib64/gdk-pixbuf-2.0/2.10.0/loaders.cache", "usr/lib/libfoo.so.txt"]) {
    assert.equal(isBundledObject(no), false, no);
  }
});

test("⛔ the system copy: same path under / first, else the loader's name; a -devel symlink resolves to the runtime file", () => {
  const real = (p: string) => (p === "/usr/lib64/libgio-2.0.so" ? "/usr/lib64/libgio-2.0.so.0.8800.3" : p);
  const io = { exists: (p: string) => p === "/usr/lib64/gtk-3.0/3.0.0/printbackends/libprintbackend-cups.so", byName: (b: string) => (b === "libgio-2.0.so" ? "/usr/lib64/libgio-2.0.so" : null), realpath: real };
  assert.equal(resolveSystemPath("usr/lib64/gtk-3.0/3.0.0/printbackends/libprintbackend-cups.so", io), "/usr/lib64/gtk-3.0/3.0.0/printbackends/libprintbackend-cups.so");
  assert.equal(resolveSystemPath("usr/lib/libgio-2.0.so", io), "/usr/lib64/libgio-2.0.so.0.8800.3", "followed to the file whose package owns the bytes");
  assert.equal(resolveSystemPath("usr/lib/libnowhere.so.1", io), null);
});

test("⛔ collect: every file attributed to its package, each package once with its licence files", () => {
  const io = fakeIo();
  const r = collect(io.files, io);
  assert.deepEqual(r.problems, []);
  assert.equal(r.rows.length, 4);
  assert.deepEqual([...r.packages.keys()].sort(), ["glib2", "libsoup3", "webkit2gtk4.1"]);
  assert.deepEqual(r.packages.get("glib2").objects, ["usr/lib/libgio-2.0.so", "usr/lib/libglib-2.0.so.0"], "two libraries, one package");
});

test("⛔ FAILS on a library with no system copy, no owning package, or no licence file", () => {
  const nopath = fakeIo({ paths: { "usr/lib/libmystery.so.1": null } });
  const a = collect(nopath.files, nopath);
  assert.equal(a.problems.length, 1);
  assert.match(a.problems[0], /^usr\/lib\/libmystery\.so\.1: no copy of it on this system/);

  const unowned = fakeIo({ paths: { "usr/lib/libhand.so.1": "/usr/local/lib/libhand.so.1" } });
  const b = collect(unowned.files, unowned);
  assert.equal(b.problems.length, 1);
  assert.match(b.problems[0], /libhand\.so\.1: \/usr\/local\/lib\/libhand\.so\.1 is owned by no distribution package/);

  const unlicensed = fakeIo({ licences: { libsoup3: { files: [], how: "none" } } });
  const c = collect(unlicensed.files, unlicensed);
  assert.equal(c.problems.length, 1);
  assert.match(c.problems[0], /package libsoup3 1\.0-1 has no licence file/);
});

test("⚠ a README-only package is refused unless docFallback names it — and a docFallback nothing needs is refused too", () => {
  const io = fakeIo({ licences: { libsoup3: { files: ["/usr/share/doc/libsoup3/README"], how: "doc-fallback" } } });
  assert.match(collect(io.files, io).problems[0], /libsoup3 installs no licence file — only \/usr\/share\/doc\/libsoup3\/README/);
  const allowed = collect(io.files, io, { docFallback: { libsoup3: "its README states LGPL" } });
  assert.deepEqual(allowed.problems, []);
  // ...and its WHERE-FROM note, which ships in the AppImage, says so in the family's one spelling.
  const written: Record<string, string> = {};
  writeInto("/A", allowed, { product: "P", version: "1", holder: "H", contact: "c@x", distro: { id: "fedora", pretty: "F" } }, { mkdir: () => {}, copy: () => {}, write: (p: string, t: string) => void (written[p] = t) });
  assert.equal(written[`/A/${LICENCE_DIR}/libsoup3/WHERE-FROM.txt`], "This package installs no license file; these are its own documentation files carrying its license statement.\n");
  const clean = fakeIo();
  const stale = collect(clean.files, clean, { docFallback: { hyphen: "reason" } });
  assert.deepEqual(stale.problems, ["docFallback names hyphen, which no bundled object needs — remove it"]);
});

test("⛔ written into a fake AppDir: licence files per package, the index, the offer with the EULA's contact", () => {
  const dir = mkdtempSync(join(REPO, "node_modules", ".bundled-licences-"));
  try {
    const sys = join(dir, "sys");
    mkdirSync(sys);
    const files: Record<string, string> = {};
    for (const [name, text] of [["glib2-LGPL", "GNU LESSER GENERAL PUBLIC LICENSE 2.1"], ["soup-COPYING", "soup copying"], ["wk-COPYING", "webkit copying"], ["wk-LICENSE", "webkit bsd"]]) {
      writeFileSync(join(sys, name), text);
      files[name] = join(sys, name);
    }
    // A second file with the SAME name (a package's own + another directory's) must not overwrite the first.
    mkdirSync(join(sys, "other"));
    writeFileSync(join(sys, "other", "wk-COPYING"), "webkit third-party copying");
    files["other/wk-COPYING"] = join(sys, "other", "wk-COPYING");
    const io = fakeIo({
      licences: {
        glib2: { files: [files["glib2-LGPL"]], how: "own" },
        libsoup3: { files: [files["soup-COPYING"]], how: "the libsoup3-common package" },
        "webkit2gtk4.1": { files: [files["wk-COPYING"], files["wk-LICENSE"], files["other/wk-COPYING"]], how: "own" },
      },
    });
    const r = collect(io.files, io);
    const appDir = join(dir, "App.AppDir");
    mkdirSync(appDir);
    const meta = { product: "Amalgative Redline", version: "0.7.5-beta", holder: "Amalgative LLC", contact: "support@amalgative.com", distro: { id: "fedora", pretty: "Fedora Linux 44" } };
    const { copied } = writeInto(appDir, r, meta, { mkdir: (p: string) => mkdirSync(p, { recursive: true }), copy: (a: string, b: string) => copyFileSync(a, b), write: (p: string, t: string) => writeFileSync(p, t) });
    assert.equal(copied, 5);
    const root = join(appDir, LICENCE_DIR);
    assert.deepEqual(readdirSync(root).sort(), ["INDEX.tsv", "README.txt", "SOURCE-OFFER.txt", "glib2", "libsoup3", "webkit2gtk4.1"]);
    assert.equal(readFileSync(join(root, "glib2", "glib2-LGPL"), "utf8"), "GNU LESSER GENERAL PUBLIC LICENSE 2.1");
    assert.deepEqual(readdirSync(join(root, "webkit2gtk4.1")).sort(), ["wk-COPYING", "wk-COPYING.2", "wk-LICENSE"]);
    assert.equal(readFileSync(join(root, "webkit2gtk4.1", "wk-COPYING.2"), "utf8"), "webkit third-party copying");
    assert.match(readFileSync(join(root, "libsoup3", "WHERE-FROM.txt"), "utf8"), /from the libsoup3-common package/, "a sibling's licence says so");
    assert.ok(!existsSync(join(root, "glib2", "WHERE-FROM.txt")), "a package's own licence needs no note");
    // What a person opening the AppImage reads is spelled one way family-wide: "License" (decided 2026-10-13).
    const shipped = ["README.txt", "SOURCE-OFFER.txt", "INDEX.tsv", "libsoup3/WHERE-FROM.txt"].map((f) => readFileSync(join(root, f), "utf8"));
    assert.match(shipped[0]!, /^Licenses of the system libraries bundled in this Linux AppImage\./);
    assert.match(shipped[2]!, /^object\tpackage\tversion\tarch\tlicense\t/);
    assert.match(shipped[3]!, /installs no license file of its own/);
    assert.deepEqual(shipped.filter((t) => /licence/i.test(t)), [], "a shipped AppImage file says 'licence'");

    const index = readFileSync(join(root, "INDEX.tsv"), "utf8").trim().split("\n");
    assert.equal(index.length, 5, "header + one line per bundled file");
    /* ⚠ `index` is an ARRAY of lines, so this is exact-element matching, not substring — the
       trailing "license text from" column must be spelled out or the row no longer matches. */
    assert.ok(index.includes("usr/lib/libgio-2.0.so\tglib2\t1.0-1\tx86_64\tLGPL-2.1-or-later\tglib2\t1.0-1\t/usr/lib64/libgio-2.0.so.0.8800.3\town"));

    const offer = readFileSync(join(root, "SOURCE-OFFER.txt"), "utf8");
    assert.match(offer, /^Amalgative Redline 0\.7\.5-beta — Linux AppImage\nSOURCE CODE FOR THE BUNDLED LIBRARIES\n/);
    assert.match(offer, /for at least three years[\s\S]*Amalgative LLC[\s\S]*Write to: support@amalgative\.com/);
    assert.match(offer, /Packages \(3\):/);
    assert.match(offer, /webkit2gtk4\.1 1\.0-1 \(x86_64\) — LGPL-2\.0-or-later AND BSD-3-Clause/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/* -- the source offer: the distribution's archive FIRST, the written offer as the fallback ----------- */
/**
 * ⛔ Decided 2026-10-07: point to the distributions' sources. The PRIMARY route to each bundled package's source is
 * the distribution's own archive, for the exact source package and version, derived from the package
 * manager at build time; the three-year written offer stays, worded as the FALLBACK. These drive it
 * end to end — a fake `rpm` and a fake `dpkg`, through the adapters, `collect`, the offer and the index.
 */

const META = { product: "Amalgative Redline", version: "0.7.5-beta", holder: "Amalgative LLC", contact: "support@amalgative.com" };

/** The package block for `name` in an offer: its line and the indented lines under it. */
const block = (offer: string, name: string) => {
  const lines = offer.split("\n");
  const at = lines.findIndex((l) => l.startsWith(`${name} `));
  assert.ok(at >= 0, `${name} is not in the offer`);
  const out = [lines[at]];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith("    ")) break;
    out.push(l);
  }
  return out.join("\n");
};

test("⛔ the offer: the distribution's archive is the PRIMARY route, the written offer the FALLBACK — in that order, and saying so", () => {
  const packages = new Map([["glib2", { pkg: pkg("glib2", { version: "2.88.3-1.fc44", sourceRpm: "glib2-2.88.3-1.fc44.src.rpm", sourceVersion: "2.88.3-1.fc44" }) }]]);
  const offer = sourceOffer({ ...META, distro: { id: "fedora", pretty: "Fedora Linux 44" }, packages });
  /* ⚠⚠ The heading names NO party on purpose: a Fedora DERIVATIVE gets Fedora's archive, so a
     heading built from the host's own name claimed Bazzite published Fedora's source RPMs. The
     publisher is named per package, in its `source:` lines, which is the only place that can be
     right for a mixed list. This assertion used to pin `FROM Fedora Linux 44 ITSELF`. */
  const primary = offer.indexOf("1. FROM THE DISTRIBUTION (the primary route)");
  const fallback = offer.indexOf("2. WRITTEN OFFER (the fallback, if you cannot obtain it there)");
  const list = offer.indexOf("Packages (1):");
  assert.ok(primary > 0 && fallback > primary && list > fallback, `primary ${primary}, fallback ${fallback}, list ${list}`);
  assert.match(offer.slice(primary, fallback), /published in the\nsource archive of the distribution that built it\. Each package is listed with the exact source\npackage and version it was built from/);
  assert.ok(!offer.slice(primary, fallback).includes("Fedora Linux 44 in its own source archive"), "the heading must not attribute the archive to the HOST's distribution");
  assert.match(offer.slice(fallback, list), /^2\. WRITTEN OFFER[^\n]*\n\nIf the distribution's copy is not available to you, then for at least three years from the\ndate you received this AppImage, Amalgative LLC will give anyone who asks a complete\nmachine-readable copy[\s\S]*Write to: support@amalgative\.com\n/);
});

test("⛔ Fedora, from a fake rpm: each package names its source RPM, Koji's copy of it, its dist-git and the download command", () => {
  const run = (cmd: string, args: string[]) => {
    assert.equal(cmd, "rpm");
    if (args[0] === "-qf" && args[3] === "/usr/lib64/libcairo-gobject.so.2.11804.4") return "cairo-gobject\t1.18.4-6.fc44\tx86_64\tLGPL-2.1-only OR MPL-1.1\tcairo-1.18.4-6.fc44.src.rpm\n";
    if (args[0] === "-qf" && args[3] === "/usr/lib64/libglib-2.0.so.0.8800.3") return "glib2\t2.88.3-1.fc44\tx86_64\tLGPL-2.1-or-later\tglib2-2.88.3-1.fc44.src.rpm\n";
    if (args[0] === "-qL") return `/usr/share/licenses/${args[1]}/COPYING\n`;
    throw new Error(`unexpected rpm ${args.join(" ")}`);
  };
  const a = rpmAdapter(run);
  const paths: Record<string, string> = { "usr/lib/libcairo-gobject.so.2": "/usr/lib64/libcairo-gobject.so.2.11804.4", "usr/lib/libglib-2.0.so.0": "/usr/lib64/libglib-2.0.so.0.8800.3" };
  const r = collect(Object.keys(paths), { resolve: (rel: string) => paths[rel], owner: (p: string) => a.owner(p), licences: (p: { name: string }) => a.licences(p) });
  assert.deepEqual(r.problems, []);
  const offer = sourceOffer({ ...META, distro: { id: "fedora", pretty: "Fedora Linux 44" }, packages: r.packages });
  assert.equal(
    block(offer, "cairo-gobject"),
    [
      "cairo-gobject 1.18.4-6.fc44 (x86_64) — LGPL-2.1-only OR MPL-1.1",
      "    source: source RPM cairo-1.18.4-6.fc44.src.rpm",
      "            https://kojipkgs.fedoraproject.org/packages/cairo/1.18.4/6.fc44/src/cairo-1.18.4-6.fc44.src.rpm",
      "            https://src.fedoraproject.org/rpms/cairo",
      "            dnf download --source cairo-1.18.4-6.fc44",
    ].join("\n"),
    "a subpackage points at the SOURCE RPM it was built from, not at its own name",
  );
  assert.match(block(offer, "glib2"), /kojipkgs\.fedoraproject\.org\/packages\/glib2\/2\.88\.3\/1\.fc44\/src\/glib2-2\.88\.3-1\.fc44\.src\.rpm/);
  const index = indexText(r.rows).split("\n");
  assert.ok(index.includes("usr/lib/libcairo-gobject.so.2\tcairo-gobject\t1.18.4-6.fc44\tx86_64\tLGPL-2.1-only OR MPL-1.1\tcairo\t1.18.4-6.fc44\t/usr/lib64/libcairo-gobject.so.2.11804.4\town"), "INDEX.tsv records the source package and its version");
});

test("⛔ Ubuntu, from a fake dpkg: the source package on Launchpad, its .dsc in the pool for a package in main, and apt-get source", () => {
  const db: Record<string, { pkg: string; q: string }> = {
    "/usr/lib/x86_64-linux-gnu/libglib-2.0.so.0.7200.4": { pkg: "libglib2.0-0:amd64", q: "2.72.4-0ubuntu2.6\tamd64\tglib2.0\t2.72.4-0ubuntu2.6\tlibs" },
    "/usr/lib/x86_64-linux-gnu/libzstd.so.1.4.8": { pkg: "libzstd1:amd64", q: "1.4.8+dfsg-3build1\tamd64\tlibzstd\t1.4.8+dfsg-3build1\tlibs" },
    "/usr/lib/x86_64-linux-gnu/libnss3.so": { pkg: "libnss3:amd64", q: "2:3.98-0ubuntu0.22.04.2\tamd64\tnss\t2:3.98-0ubuntu0.22.04.2\tlibs" },
    "/usr/lib/x86_64-linux-gnu/libayatana-appindicator3.so.1.0.0": { pkg: "libayatana-appindicator3-1:amd64", q: "0.5.90-7ubuntu2\tamd64\tlibayatana-appindicator\t0.5.90-7ubuntu2\tuniverse/libs" },
  };
  const run = (cmd: string, args: string[]) => {
    if (cmd === "dpkg" && db[args[1]]) return `${db[args[1]].pkg}: ${args[1]}\n`;
    if (cmd === "dpkg-query") {
      assert.equal(args[1], "-f=${Version}\\t${Architecture}\\t${source:Package}\\t${source:Version}\\t${Section}");
      const hit = Object.values(db).find((d) => d.pkg === args[2]);
      if (hit) return hit.q;
    }
    throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
  };
  const a = dpkgAdapter(run, () => true);
  const rels = Object.fromEntries(Object.keys(db).map((p) => [`usr/lib/${p.slice(p.lastIndexOf("/") + 1)}`, p]));
  const r = collect(Object.keys(rels), { resolve: (rel: string) => rels[rel], owner: (p: string) => a.owner(p), licences: (p: { name: string }) => a.licences(p) });
  assert.deepEqual(r.problems, []);
  const offer = sourceOffer({ ...META, distro: { id: "ubuntu", pretty: "Ubuntu 22.04.5 LTS" }, packages: r.packages });
  assert.match(offer, /1\. FROM THE DISTRIBUTION \(the primary route\)/);
  assert.equal(
    block(offer, "libglib2.0-0"),
    [
      "libglib2.0-0 2.72.4-0ubuntu2.6 (amd64)",
      "    source: source package glib2.0 2.72.4-0ubuntu2.6",
      "            https://launchpad.net/ubuntu/+source/glib2.0/2.72.4-0ubuntu2.6",
      "            http://archive.ubuntu.com/ubuntu/pool/main/g/glib2.0/glib2.0_2.72.4-0ubuntu2.6.dsc",
      "            apt-get source glib2.0=2.72.4-0ubuntu2.6",
    ].join("\n"),
  );
  assert.match(block(offer, "libzstd1"), /\n {12}http:\/\/archive\.ubuntu\.com\/ubuntu\/pool\/main\/libz\/libzstd\/libzstd_1\.4\.8\+dfsg-3build1\.dsc\n/, "a lib… source lives under pool/main/lib<letter>/");
  const nss = block(offer, "libnss3");
  assert.match(nss, /https:\/\/launchpad\.net\/ubuntu\/\+source\/nss\/2:3\.98-0ubuntu0\.22\.04\.2\n/, "Launchpad names the version WITH its epoch");
  assert.match(nss, /pool\/main\/n\/nss\/nss_3\.98-0ubuntu0\.22\.04\.2\.dsc\n/, "a pool file name carries no epoch");
  const aya = block(offer, "libayatana-appindicator3-1");
  assert.match(aya, /https:\/\/launchpad\.net\/ubuntu\/\+source\/libayatana-appindicator\/0\.5\.90-7ubuntu2/);
  assert.doesNotMatch(aya, /pool\//, "a binary in universe may come from a source in main — no pool path is guessed");
  assert.match(aya, /apt-get source libayatana-appindicator=0\.5\.90-7ubuntu2$/);
  const index = indexText(r.rows).split("\n");
  assert.ok(index.includes("usr/lib/libnss3.so\tlibnss3\t2:3.98-0ubuntu0.22.04.2\tamd64\t(see the package's copyright file)\tnss\t2:3.98-0ubuntu0.22.04.2\t/usr/lib/x86_64-linux-gnu/libnss3.so\town"), "INDEX.tsv records the source package and its version");
  assert.equal(indexText([]), "object\tpackage\tversion\tarch\tlicense\tsource package\tsource version\tcopied from\tlicense text from\n");
});

test("⛔ dpkg: owner from `dpkg -S` (trying the usr-merged spelling), licence = /usr/share/doc/<pkg>/copyright", () => {
  const calls: string[] = [];
  const run = (cmd: string, args: string[]) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd === "dpkg" && args[1] === "/usr/lib/x86_64-linux-gnu/libglib-2.0.so.0.7200.4") throw new Error("dpkg-query: no path found");
    if (cmd === "dpkg" && args[1] === "/lib/x86_64-linux-gnu/libglib-2.0.so.0.7200.4") return "diversion by x from: y\nlibglib2.0-0:amd64: /lib/x86_64-linux-gnu/libglib-2.0.so.0.7200.4\n";
    if (cmd === "dpkg-query") return "2.72.4-0ubuntu2.6\tamd64\tglib2.0\t2.72.4-0ubuntu2.6\tlibs";
    throw new Error("unexpected");
  };
  const a = dpkgAdapter(run, (f: string) => f === "/usr/share/doc/libglib2.0-0/copyright");
  const p = a.owner("/usr/lib/x86_64-linux-gnu/libglib-2.0.so.0.7200.4");
  assert.deepEqual(p, { name: "libglib2.0-0", version: "2.72.4-0ubuntu2.6", arch: "amd64", license: "", sourceName: "glib2.0", sourceVersion: "2.72.4-0ubuntu2.6", section: "libs" });
  assert.ok(calls.some((c) => c.startsWith("dpkg-query") && c.endsWith("libglib2.0-0:amd64")), "the arch-qualified name is queried");
  assert.deepEqual(a.licences(p), { files: ["/usr/share/doc/libglib2.0-0/copyright"], how: "own" });
  assert.deepEqual(a.licences({ ...p, name: "nolicence" }), { files: [], how: "none" });
  assert.equal(dpkgAdapter(() => { throw new Error("not owned"); }, () => true).owner("/opt/x.so"), null);
});

test("⛔ rpm: own %license files, else its docs, else a sibling from the same source RPM, else README (doc-fallback)", () => {
  const db: Record<string, { L: string[]; d: string[] }> = {
    glib2: { L: ["/usr/share/licenses/glib2/LGPL-2.1-or-later.txt"], d: [] },
    libXau: { L: [], d: ["/usr/share/doc/libXau/COPYING", "/usr/share/doc/libXau/README"] },
    "cairo-gobject": { L: [], d: [] },
    cairo: { L: ["/usr/share/licenses/cairo/COPYING", "/usr/share/licenses/cairo/COPYING-LGPL-2.1"], d: [] },
    "cairo-devel": { L: [], d: [] },
    hyphen: { L: [], d: ["/usr/share/doc/hyphen/AUTHORS", "/usr/share/doc/hyphen/README", "/usr/share/doc/hyphen/ChangeLog"] },
  };
  const run = (cmd: string, args: string[]) => {
    if (args[0] === "-qL") return (db[args[1]]?.L ?? ["(contains no files)"]).join("\n") + "\n";
    if (args[0] === "-qd") return db[args[1]].d.join("\n") + "\n";
    if (args[0] === "-qa") return "cairo-devel\tcairo-1.18.4-6.fc44.src.rpm\ncairo\tcairo-1.18.4-6.fc44.src.rpm\ncairo-gobject\tcairo-1.18.4-6.fc44.src.rpm\nglib2\tglib2-2.88.3-1.fc44.src.rpm\n";
    if (args[0] === "-qf") {
      /* ⚠ Six columns, vendor last — the fake answers the query `rpmAdapter` really sends. A
         five-column fake passed while the adapter read a sixth, which is a fixture that has
         drifted from its subject. */
      if (args[3] === "/usr/lib64/libcairo-gobject.so.2.11804.4") return "cairo-gobject\t1.18.4-6.fc44\tx86_64\tLGPL-2.1-only OR MPL-1.1\tcairo-1.18.4-6.fc44.src.rpm\tFedora Project\n";
      return "file /x is not owned by any package\n";
    }
    throw new Error(`unexpected ${cmd} ${args}`);
  };
  const a = rpmAdapter(run);
  const cg = a.owner("/usr/lib64/libcairo-gobject.so.2.11804.4");
  assert.deepEqual(cg, { name: "cairo-gobject", version: "1.18.4-6.fc44", arch: "x86_64", license: "LGPL-2.1-only OR MPL-1.1", sourceRpm: "cairo-1.18.4-6.fc44.src.rpm", vendor: "Fedora Project", sourceName: "cairo", sourceVersion: "1.18.4-6.fc44" });
  assert.equal(rpmAdapter(run).owner("/usr/lib64/libcairo-gobject.so.2.11804.4")?.vendor, "Fedora Project", "the vendor reaches sourceLocation, which decides on it");
  assert.equal(a.owner("/x"), null, "not owned");
  assert.deepEqual(a.licences({ name: "glib2" }), { files: ["/usr/share/licenses/glib2/LGPL-2.1-or-later.txt"], how: "own" });
  assert.deepEqual(a.licences({ name: "libXau" }), { files: ["/usr/share/doc/libXau/COPYING"], how: "own" }, "a COPYING in the docs is the package's own");
  assert.deepEqual(a.licences(cg), { files: ["/usr/share/licenses/cairo/COPYING", "/usr/share/licenses/cairo/COPYING-LGPL-2.1"], how: "the cairo package" }, "the sibling that HAS licence files, not cairo-devel");
  assert.deepEqual(a.licences({ name: "hyphen", sourceRpm: "hyphen-2.8.8-28.fc44.src.rpm" }), { files: ["/usr/share/doc/hyphen/AUTHORS", "/usr/share/doc/hyphen/README"], how: "doc-fallback" });
});

test("⛔ the tauri.mjs hook: only a Linux `build`, only AppImages written during this run", () => {
  const candidates = [
    { path: "/r/src-tauri/target/release/bundle/appimage/App_0.6.4_amd64.AppImage", mtimeMs: 2000 },
    { path: "/r/src-tauri/target/release/bundle/appimage/App_0.6.2_amd64.AppImage", mtimeMs: 500 },
    { path: "/r/src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/appimage/App_0.6.4_amd64.AppImage", mtimeMs: 1000 },
    { path: "/r/src-tauri/target/release/bundle/appimage/.licences-work/repacked.AppImage", mtimeMs: 3000 },
  ];
  const fresh = ["/r/src-tauri/target/release/bundle/appimage/App_0.6.4_amd64.AppImage", "/r/src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/appimage/App_0.6.4_amd64.AppImage"].sort();
  assert.deepEqual(appImagesToProcess({ platform: "linux", argv: ["build"], candidates, startedMs: 1000 }), fresh);
  assert.deepEqual(appImagesToProcess({ platform: "linux", argv: ["build", "--bundles", "appimage"], candidates, startedMs: 1000 }), fresh);
  assert.deepEqual(appImagesToProcess({ platform: "linux", argv: ["dev"], candidates, startedMs: 1000 }), [], "not dev");
  assert.deepEqual(appImagesToProcess({ platform: "linux", argv: ["signer", "sign", "x"], candidates, startedMs: 1000 }), [], "not signer");
  assert.deepEqual(appImagesToProcess({ platform: "darwin", argv: ["build"], candidates, startedMs: 1000 }), [], "not off Linux");
});

/*
 * ⚠⚠ The holder of the copyright in the SOURCE OFFER. Redline is at a different licence stage
 * from Sequence — beta agreement, no `copyright:` field — so the rule reads two shapes and this
 * pins both, plus the near-miss, plus the REAL file. The reasoning is at `copyrightHolder`.
 */
test("⛔⛔ the source offer's holder: the open-licence field first, else the agreement's own © line", () => {
  assert.equal(copyrightHolder('copyright: "Copyright © 2026 Amalgative LLC"'), "Amalgative LLC");
  assert.equal(copyrightHolder("© 2026 Amalgative LLC. All rights reserved.\n"), "Amalgative LLC");
  /* ⚠ Order is load-bearing: when Redline goes open source the FIELD must win with no edit to
     the tool, so a file carrying both resolves to the field's holder, not the agreement's. */
  assert.equal(
    copyrightHolder('copyright: "Copyright © 2027 Someone Else"\n© 2026 Amalgative LLC. All rights reserved.'),
    "Someone Else",
  );
});

test("⚠⚠ it returns null rather than guessing — and the Licensor line is NOT a match", () => {
  /*
   * ⚠⚠ The agreement names the same company twice, in two shapes. `copyrightHolder`'s comment
   * CLAIMS the `**Licensor:**` line is not matched; a claim like that rots silently, so it is
   * asserted. Were it matched, the offer would read "Amalgative LLC, an Oregon limited liability
   * company" — right company, wrong string, and nothing would have failed.
   */
  assert.equal(copyrightHolder("**Licensor:** Amalgative LLC, an Oregon limited liability company"), null);
  assert.equal(copyrightHolder("no licence line here at all"), null);
  assert.equal(copyrightHolder(""), null);
});

test("⛔⛔ THIS repo's real eula.ts yields a holder — the rule is pointed at the file the app ships", () => {
  /*
   * ⚠⚠ The three tests above are about the PATTERN; this one is about the FILE, and only this one
   * can fail when the hub re-vendors the agreement in a shape the pattern does not read. Without
   * it the pattern tests would stay green over an `eula.ts` that no longer matches — a guard
   * passing while the thing it guards is broken, which is this repo's commonest failure.
   * ⚠ `eula.ts` is VENDORED (`licensingDrift.test.ts` gates its bytes), so this asserts the
   * SHAPE the tool depends on, which that gate does not know about.
   */
  const eula = readFileSync(new URL("./licensing/eula.ts", import.meta.url), "utf8");
  assert.ok(eula.length > 1000, "read the real eula.ts, not an empty or missing file");
  const holder = copyrightHolder(eula);
  assert.ok(holder && holder.length > 2, `no copyright holder in src/licensing/eula.ts — the AppImage build FAILS on this, deliberately. Got: ${JSON.stringify(holder)}`);
  /* ⚠ Not pinned to a literal company name: the holder is the hub's to change, and a test that
     pins it would go red on a rename that is nobody's defect. The SHAPE is what this tool needs. */
  assert.doesNotMatch(holder, /All rights reserved|Licensor|\n/, "the holder should be just the company, not a clause around it");
});

/*
 * ⚠⚠ Where a library's SOURCE is published, on a Fedora DERIVATIVE and for a THIRD-PARTY repo.
 * Both measured on the Linux host 2026-10-18; `sourceLocation`'s comment carries the numbers.
 * Redline-specific: Sequence builds on Fedora proper and never met either case.
 */
test("⛔⛔ a Fedora derivative (ID_LIKE) gets Fedora's archive — keying on ID alone gave NO source url at all", () => {
  const bazzite = { id: "bazzite", like: "fedora", pretty: "Bazzite" };
  const pkg = { name: "zlib-ng-compat", sourceName: "zlib-ng", sourceVersion: "2.3.3-3.fc44", sourceRpm: "zlib-ng-2.3.3-3.fc44.src.rpm", vendor: "Fedora Project" };
  const loc = sourceLocation(bazzite, pkg);
  assert.match(loc.what, /zlib-ng-2\.3\.3-3\.fc44\.src\.rpm/);
  assert.ok(loc.urls.some((u: string) => u.startsWith("https://kojipkgs.fedoraproject.org/")), `expected Koji, got ${JSON.stringify(loc.urls)}`);
  assert.ok(loc.urls.some((u: string) => u.startsWith("https://src.fedoraproject.org/rpms/zlib-ng")), "and dist-git");
  assert.match(loc.command ?? "", /^dnf download --source zlib-ng-2\.3\.3-3/);
  /* ⚠ ID_LIKE can list several, space separated. */
  assert.deepEqual(sourceLocation({ id: "rocky", like: "rhel centos fedora", pretty: "R" }, pkg).urls, loc.urls);
});

test("⛔⛔⛔ a package from a THIRD-PARTY repo is NOT sent to Fedora's archive — a 404 that looks right is worse than no url", () => {
  /*
   * ⚠⚠ 233 of this host's installed packages are not Fedora's (negativo17.org, Terra, ublue-os
   * COPRs). Mapping the host to Fedora's archive would emit a plausible URL for every one of
   * them. The vendor decides, not /etc/os-release — and this holds on PURE Fedora too, where an
   * RPMFusion library would otherwise have been given a src.fedoraproject.org address.
   */
  const loc = sourceLocation(
    { id: "bazzite", like: "fedora", pretty: "Bazzite" },
    { name: "ffmpeg-libs", sourceName: "ffmpeg", sourceVersion: "7.1-1.fc44", sourceRpm: "ffmpeg-7.1-1.fc44.src.rpm", vendor: "negativo17.org" },
  );
  assert.deepEqual(loc.urls, [], "no Fedora url for a package Fedora did not build");
  assert.match(loc.what, /vendor: negativo17\.org/, "the vendor is NAMED, so the written offer is answerable");
  assert.ok(!loc.what.includes("Fedora"), "and it does not imply Fedora published it");
});

test("⚠ an UNKNOWN vendor keeps the old answer on a Fedora-like host — it degrades, never to a wronger url", () => {
  /* ⚠ A reader that cannot report vendors (or an older rpm) must not lose the archive it had.
     This is why the condition tests `vendor && vendor !== "Fedora Project"`, not `=== "Fedora Project"`. */
  const loc = sourceLocation({ id: "fedora", like: "", pretty: "Fedora Linux 44" }, { name: "glib2", sourceName: "glib2", sourceVersion: "2.88.3-1.fc44", sourceRpm: "glib2-2.88.3-1.fc44.src.rpm" });
  assert.ok(loc.urls.some((u: string) => u.startsWith("https://kojipkgs.fedoraproject.org/")), "unknown vendor on Fedora still gets Koji");
});

/*
 * ⚠⚠ A package that installs NO licence at all, answered by a text this repo already ships.
 * Redline-specific and measured: Fedora's `zlib-ng-compat` owns this host's `libz.so.1` and
 * installs neither a licence nor a README, while `tools/vendored.json` carries zlib-ng's own
 * LICENSE.md verbatim. The reasoning, and the boundary, are at the `vendoredText` call in
 * `bundledLicences.mjs`.
 */
const CREDIT = { name: "zlib and zlib-ng (libz)", claim: "libz", text: "Copyright (C) 1995-2022 Jean-loup Gailly\nzlib licence text.\n", wildcard: false };

test("⛔⛔ a package with NO licence file is answered by this repo's vendored credit, and LABELLED", () => {
  const io = fakeIo({ licences: { libsoup3: { files: [], how: "none" } } });
  const withCredit = collect(io.files, { ...io, vendoredText: () => CREDIT });
  assert.deepEqual(withCredit.problems, [], "the credit answers it, so it is not a refusal");
  assert.equal(withCredit.packages.get("libsoup3").how, "vendored-credit");
  assert.equal(withCredit.packages.get("libsoup3").vendored.name, CREDIT.name);

  /* ⚠⚠ The provenance must SHIP, not just exist in memory: the text goes in under a name that
     says whose it is, and WHERE-FROM states it is NOT the distribution's. A silent substitution
     here would be a right value under a false provenance in a legal notice. */
  const written: Record<string, string> = {};
  writeInto("/A", withCredit, { product: "P", version: "1", holder: "H", contact: "c@x", distro: { id: "fedora", pretty: "F" } }, { mkdir: () => {}, copy: () => {}, write: (f: string, t: string) => void (written[f] = t) });
  const dir = `/A/${LICENCE_DIR}/libsoup3`;
  assert.ok(Object.keys(written).some((f) => f.startsWith(`${dir}/LICENSE.from-`)), `no licence text written; got ${Object.keys(written).join(", ")}`);
  assert.match(written[`${dir}/WHERE-FROM.txt`], /NOT from the distribution/);
  assert.match(written[`${dir}/WHERE-FROM.txt`], /upstream text of "zlib and zlib-ng \(libz\)"/);
  assert.match(written[`${dir}/WHERE-FROM.txt`], /claims this library as "libz"/);
  /* ⚠ …and INDEX.tsv says it per object, because that is the file a reader scans. */
  assert.match(written[`/A/${LICENCE_DIR}/INDEX.tsv`], /\tthis repo's vendored credit \(the package installs none\)/);
});

test("⚠⚠ the credit must be a real TEXT, and no lookup at all still refuses", () => {
  const io = fakeIo({ licences: { libsoup3: { files: [], how: "none" } } });
  /* ⚠ An entry with no text would write an EMPTY licence file — compliance-shaped and empty,
     which is the one outcome this tool exists to prevent. */
  for (const lookup of [() => null, () => ({ name: "x", claim: "y", text: "" }), () => ({ name: "x", claim: "y" })]) {
    const r = collect(io.files, { ...io, vendoredText: lookup as never });
    assert.equal(r.problems.length, 1, `expected a refusal for ${JSON.stringify(lookup())}`);
    assert.match(r.problems[0], /has no licence file on this system/);
  }
  /* ⚠ And with NO vendoredText injected — upstream's behaviour — it still refuses. */
  assert.match(collect(io.files, io).problems[0], /has no licence file on this system/);
});

test("⛔⛔⛔ a file with NO OWNING PACKAGE is still refused, even though a credit claims it", () => {
  /*
   * ⚠⚠ THE BOUNDARY, AND IT IS THE POINT. This host's `libnghttp3.so.9` is owned by nothing
   * because its package was uninstalled AFTER the OCR tree was staged, and `tools/vendored.json`
   * does carry an `nghttp3` entry — so a credit lookup would gladly answer it. Answering it would
   * convert a staleness signal into a green build and hide the thing the OCR refresh fixes.
   * A missing TEXT is a gap in the distribution; a missing PACKAGE is a gap in our own staged
   * tree. Different questions, and only the first one is this fallback's business.
   */
  const unowned = fakeIo({ paths: { "usr/lib/libhand.so.1": "/usr/local/lib/libhand.so.1" } });
  const r = collect(unowned.files, { ...unowned, vendoredText: () => CREDIT });
  assert.equal(r.problems.length, 1, "the credit must NOT rescue an unowned file");
  assert.match(r.problems[0], /is owned by no distribution package/);
});

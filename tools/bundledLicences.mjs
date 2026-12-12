/**
 * The licences of the SYSTEM LIBRARIES a Linux AppImage carries — found, copied in, indexed, and
 * where each one's source is published (a written offer as the fallback) beside them. The rules as
 * pure functions over injected lookups, so a test can drive them with a fake AppDir and fake package
 * managers; `tools/appimage-licences.mjs` is the CLI.
 *
 * ⛔ **WHY (2026-10-07): the AppImage bundles ~165 shared objects from the build machine** —
 * WebKitGTK, GTK, GLib, GStreamer, libsoup, gnutls, libgcrypt, PulseAudio, librsvg, ICU, krb5,
 * libxml2… — mostly LGPL, copied in by linuxdeploy, and until now with NO licence text and NO source
 * offer anywhere in the file. LGPL-2.1 §6 / LGPL-3 §4 and GPL-2 §3 require both to travel with a
 * binary distribution. Help ▸ Acknowledgements covers what we BUILD (npm, cargo); this covers what the
 * packaging step COPIES from the distribution.
 *
 * ⚠⚠ **It FAILS rather than skips.** A bundled object whose system copy cannot be found, whose owning
 * distribution package cannot be named, or whose package has no licence file is a FAILURE — the same
 * premise as `notices.mjs`: a list that silently omits something looks like compliance and is not.
 * The one escape is `docFallback` in `tools/appimage-licences.config.json`: a named package, with a
 * reason, whose licence statement lives only in its README (Fedora's `hyphen` installs no COPYING).
 */

/** Where, inside the AppDir, the bundled libraries' licences go. */
export const LICENCE_DIR = "usr/share/licenses/amalgative-redline-bundled";

/**
 * Is `rel` (a path inside the AppDir) something linuxdeploy COPIED from the build system?
 * Shared objects anywhere, and the helper executables under usr/libexec (WebKit's network and web
 * processes) — which leaves out the application's own `usr/bin/` binary, linuxdeploy's `AppRun`, and
 * (explicitly) anything this tool wrote.
 */
export function isBundledObject(rel) {
  if (rel.startsWith(`${LICENCE_DIR}/`)) return false;
  return /\.so(\.[0-9][0-9.]*)?$/.test(rel) || rel.startsWith("usr/libexec/");
}

/**
 * The system path an AppDir file was copied from: the same path under `/` if it exists there (gtk,
 * gio and webkit modules keep their layout), else the one place the loader would find that name
 * (`byName`, built from ldconfig and the library directories). `realpath` follows a symlink — the
 * `.so` linuxdeploy copied is often a symlink owned by a `-devel` package, while the BYTES belong to
 * the runtime package that owns its target.
 */
export function resolveSystemPath(rel, { exists, byName, realpath }) {
  const direct = `/${rel}`;
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const found = exists(direct) ? direct : byName(base);
  return found ? realpath(found) : null;
}

/**
 * Collect: for each bundled object, its system path, owning package and the package's licence files.
 *
 * @param files AppDir-relative paths, already filtered by `isBundledObject`
 * @param io `{ resolve(rel) → abs|null, owner(abs) → pkg|null, licences(pkg) → { files: abs[], how } }`
 *           where `pkg` is `{ name, version, arch, license, sourceName, sourceVersion }`.
 * @param config `{ docFallback: { [name]: reason } }`
 * @returns `{ rows, packages, problems }` — `packages` is a Map name → { pkg, files, how, objects }
 */
export function collect(files, io, config = {}) {
  const rows = [];
  const packages = new Map();
  const problems = [];
  for (const rel of [...files].sort()) {
    const system = io.resolve(rel);
    if (!system) {
      problems.push(`${rel}: no copy of it on this system — cannot tell which package it came from`);
      continue;
    }
    const pkg = io.owner(system);
    if (!pkg) {
      problems.push(`${rel}: ${system} is owned by no distribution package — its licence cannot be established`);
      continue;
    }
    let p = packages.get(pkg.name);
    if (!p) {
      const lic = io.licences(pkg);
      p = { pkg, files: lic.files, how: lic.how, objects: [] };
      packages.set(pkg.name, p);
      /*
       * ⚠⚠ **A PACKAGE THAT INSTALLS NO LICENCE AT ALL may already be answered IN THIS REPO.**
       * Measured here 2026-10-18: this host's `libz.so.1` belongs to Fedora's `zlib-ng-compat`,
       * which installs no licence file and no README (`rpm -qL` and `-qd` both empty), so the
       * AppImage step refused. But `tools/vendored.json` already carries zlib-ng's own LICENSE.md
       * verbatim — fetched earlier the same day on the owner's explicit say-so, and already
       * shipped under Help ▸ Acknowledgements. Asking him to authorise fetching a text he has
       * already authorised, to satisfy a tool that is sitting on it, is a question not worth his
       * attention. `io.vendoredText` is that lookup, INJECTED so these rules stay portable.
       *
       * ⚠⚠ **THE PROVENANCE IS LABELLED, NEVER SILENTLY SUBSTITUTED.** The text is UPSTREAM
       * zlib-ng's; the shipped binary is Fedora's build of it. The licence is the same either way
       * so the text is accurate — but an INDEX.tsv saying "the package's own licence file" would
       * be a right value under a false provenance, which is the defect this very tool produced
       * twice on the day it was ported. So it gets its own `how`, a WHERE-FROM.txt and a column.
       *
       * ⚠⚠⚠ **IT DOES NOT COVER A FILE WITH NO OWNING PACKAGE, ON PURPOSE.** That branch is
       * above and stays a hard refusal. This host's `libnghttp3.so.9` is owned by nothing because
       * its package was uninstalled after the tree was staged — a STALENESS signal that the OCR
       * refresh fixes. `claimFor` would happily answer it (there is an `nghttp3` entry), and
       * answering it would hide exactly what needs fixing. A missing TEXT is a gap in the
       * distribution; a missing PACKAGE is a gap in our own staged tree, and they are not the
       * same question.
       */
      if (!lic.files.length) {
        const credit = io.vendoredText?.(pkg, rel);
        if (credit?.text) {
          p.how = "vendored-credit";
          p.vendored = credit;
        } else {
          problems.push(`${rel}: package ${pkg.name} ${pkg.version} has no licence file on this system`);
        }
      } else if (lic.how === "doc-fallback" && !config.docFallback?.[pkg.name]) {
        problems.push(
          `${rel}: package ${pkg.name} installs no licence file — only ${lic.files.join(", ")}. ` +
            `If that README is the licence statement, name the package in docFallback with a reason`,
        );
      }
    }
    p.objects.push(rel);
    rows.push({ rel, system, name: pkg.name, version: pkg.version, arch: pkg.arch, license: pkg.license ?? "", sourceName: pkg.sourceName, sourceVersion: pkg.sourceVersion, licenceFrom: p.how });
  }
  for (const name of Object.keys(config.docFallback ?? {})) {
    if (packages.get(name)?.how !== "doc-fallback") problems.push(`docFallback names ${name}, which no bundled object needs — remove it`);
  }
  return { rows, packages, problems };
}

/** A directory name that is safe for a package name (they are, but a `/` must never escape). */
export const packageDir = (name) => name.replace(/[^A-Za-z0-9._+-]/g, "_");

/** The index: one line per bundled object. Tab-separated, with a header. */
export function indexText(rows) {
  /* ⚠ "license text from" is LAST so every existing column keeps its position — a reader that
     splits on tabs and indexes by number is not broken by the addition. */
  const head = ["object", "package", "version", "arch", "license", "source package", "source version", "copied from", "license text from"];
  const lines = rows.map((r) =>
    [r.rel, r.name, r.version, r.arch, r.license || "(see the package's copyright file)", r.sourceName, r.sourceVersion, r.system, r.licenceFrom === "vendored-credit" ? "this repo's vendored credit (the package installs none)" : (r.licenceFrom ?? "own")].join("\t"),
  );
  return [head.join("\t"), ...lines].join("\n") + "\n";
}

/**
 * ⛔ WHERE A PACKAGE'S SOURCE IS PUBLISHED BY ITS DISTRIBUTION — the PRIMARY route (decided 2026-10-07:
 * point to the distributions' sources). Everything here is derived from what the package manager said at build
 * time (`rpm -qf --qf %{SOURCERPM}`; `dpkg-query` `${source:Package} ${source:Version} ${Section}`);
 * no URL is written down per package.
 *
 * - Fedora: the source RPM in Koji's archive (`kojipkgs…/packages/<name>/<version>/<release>/src/`,
 *   which keeps every build), and the package's history on src.fedoraproject.org.
 * - Ubuntu: the source package on Launchpad (every version ever published) and, for a package in
 *   `main`, its `.dsc` in archive.ubuntu.com's `pool/` (current versions).
 * - Debian: snapshot.debian.org (every version) and, for `main`, deb.debian.org's `pool/`.
 *
 * @param distro `{ id, pretty }` from /etc/os-release
 * @param pkg `{ name, version, sourceName, sourceVersion, sourceRpm?, section? }`
 * @returns `{ what, urls: string[], command? }` — what the source is called, where it is, how to fetch it
 */
export function sourceLocation(distro, pkg) {
  /*
   * ⚠⚠ **A FEDORA DERIVATIVE IS STILL FEDORA, AND A THIRD-PARTY REPO IS NOT** — both halves
   * measured on this host 2026-10-18, and each on its own would give a wrong answer.
   *
   * • `ID=bazzite`, `ID_LIKE="fedora"`: keying on `ID` alone sent every library to the generic
   *   branch with NO source URL at all, so a host-built AppImage's offer named nowhere to get
   *   any source and leaned entirely on the written offer. Legal, and much worse than CI's.
   * • But `rpm -qa` here reports 2903 packages from "Fedora Project" and **233 that are not**
   *   (negativo17.org 84, Terra 77, ublue-os COPRs 33, no vendor 39). Mapping the whole HOST to
   *   Fedora's archive would have emitted `src.fedoraproject.org/rpms/<name>` for those — a URL
   *   that looks right, resolves to nothing, and nobody would re-check. A right-looking value
   *   with a false provenance, which is worse than no URL.
   *
   * ▶ So the claim is "where is THIS package's source published", and the oracle is the
   * PACKAGE's own vendor — not /etc/os-release. A non-Fedora vendor falls through to the generic
   * branch, which names the vendor so the written offer is answerable.
   * ⚠ This also fixes the same bug on PURE Fedora, where an RPMFusion or COPR library would
   * have been given a src.fedoraproject.org URL. Reported upstream to Sequence, whose tool this
   * is ported from; it has the defect too.
   * ⚠ `vendor` UNKNOWN keeps the old behaviour on a Fedora-like host, so a reader that cannot
   * report vendors is not punished — it degrades to the pre-existing answer, never to a wronger
   * one.
   */
  const fedoraLike = distro.id === "fedora" || String(distro.like ?? "").split(/\s+/).includes("fedora");
  const foreignVendor = !!pkg.vendor && pkg.vendor !== "Fedora Project";
  if (fedoraLike && !foreignVendor) {
    const m = /^(.+)-([^-]+)-([^-]+)\.src\.rpm$/.exec(pkg.sourceRpm ?? "");
    if (!m) return { what: `source RPM ${pkg.sourceName}-${pkg.sourceVersion}`, urls: [`https://src.fedoraproject.org/rpms/${pkg.sourceName}`] };
    return {
      what: `source RPM ${pkg.sourceRpm}`,
      urls: [`https://kojipkgs.fedoraproject.org/packages/${m[1]}/${m[2]}/${m[3]}/src/${pkg.sourceRpm}`, `https://src.fedoraproject.org/rpms/${m[1]}`],
      command: `dnf download --source ${m[1]}-${m[2]}-${m[3]}`,
    };
  }
  const what = `source package ${pkg.sourceName} ${pkg.sourceVersion}${pkg.vendor && pkg.vendor !== "Fedora Project" ? ` (vendor: ${pkg.vendor})` : ""}`;
  const command = `apt-get source ${pkg.sourceName}=${pkg.sourceVersion}`;
  const pool = poolPath(pkg);
  if (distro.id === "ubuntu") {
    return { what, urls: [`https://launchpad.net/ubuntu/+source/${pkg.sourceName}/${pkg.sourceVersion}`, ...(pool ? [`http://archive.ubuntu.com/ubuntu/${pool}`] : [])], command };
  }
  if (distro.id === "debian") {
    return { what, urls: [`https://snapshot.debian.org/package/${pkg.sourceName}/${pkg.sourceVersion}/`, ...(pool ? [`https://deb.debian.org/debian/${pool}`] : [])], command };
  }
  return { what: `${what} from ${distro.pretty}`, urls: [] };
}

/**
 * `pool/main/<p>/<source>/<source>_<version without epoch>.dsc`, where `<p>` is the source name's first
 * letter, or `lib` + its fourth for a `lib…` name.
 *
 * ⚠ The pool path needs the SOURCE's component and dpkg only knows the BINARY's (its Section:
 * `universe/libs`; a plain `libs` is main). A binary in `main` means its source is in `main`; a binary
 * in `universe` may come from a source in `main` — so for anything but `main` no path is guessed
 * (Launchpad, listed first, has every version either way).
 */
export function poolPath(pkg) {
  if (!pkg.section || pkg.section.includes("/") || !pkg.sourceName) return null;
  const src = pkg.sourceName;
  const dir = src.startsWith("lib") && src.length > 3 ? src.slice(0, 4) : src[0];
  return `pool/main/${dir}/${src}/${src}_${pkg.sourceVersion.replace(/^\d+:/, "")}.dsc`;
}

/**
 * ⚠⚠ THE SOURCE OFFER. The PRIMARY route is the distribution's own source archive, for the exact source
 * package each bundled file was built from; the WRITTEN OFFER (three years — the period LGPL-2.1 §6(c)
 * and GPL-2 §3(b) name) is the FALLBACK, and says so. The licensor and contact are the EULA's
 * (`© Amalgative LLC`, `support@amalgative.com`) — passed in, not invented here.
 */
/**
 * The copyright holder for the source offer, from the app's compiled-in licence source — READ from
 * it, never written here, so the offer names whoever the agreement a user accepted names.
 *
 * ⚠⚠ **TWO SHAPES, BECAUSE THE APPS ARE AT DIFFERENT LICENCE STAGES**, and that is a fact about
 * the products rather than a style choice. Sequence's `eula.ts` has been the OPEN licence since its
 * 0.6.4 (2026-10-10) and carries a `copyright:` field the hub's build writes. Redline's is still
 * the vendored BETA AGREEMENT (`amalgative-redline-beta-2026-08`) with no such field — there the
 * holder appears exactly once, inside the agreement's own markdown, as
 * "© 2026 Amalgative LLC. All rights reserved.". Sequence read that same line until it opened, so
 * this is its earlier shape rather than a new invention.
 *
 * ⚠ **The open field is tried FIRST**, so when Redline goes open source the new field wins with no
 * edit here and the beta branch simply stops matching.
 * ⚠⚠ **A regex over PROSE is the cost, and this repo knows what prose does to a pattern.** Two
 * things make it safe rather than brittle: `eula.ts` is VENDORED from the hub, so
 * `licensingDrift.test.ts` already gates its bytes and the line cannot change unnoticed; and the
 * agreement's own `**Licensor:** Amalgative LLC, an Oregon limited liability company` line names
 * the same company in a different shape, which this pattern deliberately does NOT match (pinned by
 * a test, because "it does not match" is exactly the sort of claim that rots).
 * ⚠ Returns null rather than guessing. The caller FAILS the build: no holder, no AppImage.
 *
 * @param src the text of `src/licensing/eula.ts`
 * @returns the holder, or null if neither shape is present
 */
export function copyrightHolder(src) {
  return (
    /copyright: "Copyright © \d{4} ([^"]+)"/.exec(src)?.[1] ??
    /© \d{4} ([^.\\]+?)\. All rights reserved\./.exec(src)?.[1] ??
    null
  );
}

export function sourceOffer({ product, version, distro, packages, holder, contact, kind = "Linux AppImage" }) {
  /*
   * ⚠⚠ `kind` NAMES THE PACKAGE THIS OFFER TRAVELS IN, and it defaults to the AppImage so
   * nothing upstream changes. Added 2026-10-21, on the .deb/.rpm step's first real output: the
   * offer it generated opened "Amalgative Redline 0.7.4 — Linux AppImage" and said "This AppImage
   * contains …", inside a .deb. Every library, licence and source url in it was correct and the
   * document called itself the wrong package — the same true-value-under-a-false-label defect as
   * the "FROM Bazzite ITSELF" heading, found the same way: by reading the output rather than the
   * exit code.
   */
  const list = [...packages.values()].sort((a, b) => (a.pkg.name < b.pkg.name ? -1 : 1));
  const lines = [
    `${product} ${version} — ${kind}`,
    `SOURCE CODE FOR THE BUNDLED LIBRARIES`,
    ``,
    `This ${kind} contains shared libraries and helper programs copied from ${distro.pretty}`,
    `packages. The only change made to them is the library search path (RUNPATH) the packaging`,
    `tool sets so they find each other. Many are licensed under the GNU Lesser General Public License`,
    `or the GNU General Public License; each package's own license and copyright files are in`,
    `the directory beside this file, and INDEX.tsv names the package every bundled file came from`,
    `and the source package it was built from.`,
    ``,
    /*
     * ⚠⚠ **"THE DISTRIBUTION", NOT THE HOST'S NAME — a defect this introduced and then read.**
     * While `sourceLocation` keyed on `ID` alone, the host's name and the archive were always the
     * same party. Teaching it `ID_LIKE` (so a Fedora derivative gets Fedora's archive) broke that:
     * the first real run on the Linux host printed "FROM Bazzite ITSELF … published by Bazzite in
     * its own source archive" above a list of kojipkgs.fedoraproject.org URLs. Every URL was
     * right and the sentence over them was wrong — a true value under a false label, which is
     * this repo's commonest and quietest defect, in a legal notice of all places.
     * ▶ So the heading names no party: each package's own `source:` lines name the publisher,
     * which is the only place that can be accurate for a mixed list (Fedora's packages and a
     * third-party vendor's can both appear in one AppImage).
     */
    `1. FROM THE DISTRIBUTION (the primary route)`,
    ``,
    `The complete corresponding source code of every package listed below is published in the`,
    `source archive of the distribution that built it. Each package is listed with the exact source`,
    `package and version it was built from, where that source is published, and the command`,
    `that downloads it.`,
    ``,
    `2. WRITTEN OFFER (the fallback, if you cannot obtain it there)`,
    ``,
    `If the distribution's copy is not available to you, then for at least three years from the`,
    `date you received this AppImage, ${holder} will give anyone who asks a complete`,
    `machine-readable copy of the corresponding source code of any package listed below, for no`,
    `more than the cost of physically performing the distribution. Write to: ${contact}`,
    ``,
    `Packages (${list.length}):`,
    ``,
  ];
  for (const p of list) {
    const at = sourceLocation(distro, p.pkg);
    lines.push(`${p.pkg.name} ${p.pkg.version} (${p.pkg.arch})${p.pkg.license ? ` — ${p.pkg.license}` : ""}`);
    lines.push(`    source: ${at.what}`);
    for (const u of at.urls) lines.push(`            ${u}`);
    if (at.command) lines.push(`            ${at.command}`);
  }
  return lines.join("\n") + "\n";
}

/**
 * Write everything into the AppDir: each package's licence files under LICENCE_DIR/<package>/, the
 * index, the offer, and a README saying what this directory is.
 * @param io `{ mkdir(path), copy(from, to), write(path, text) }`
 */
export function writeInto(appDir, result, meta, io) {
  const root = `${appDir}/${LICENCE_DIR}`;
  io.mkdir(root);
  let copied = 0;
  for (const [name, p] of result.packages) {
    const dir = `${root}/${packageDir(name)}`;
    io.mkdir(dir);
    const used = new Set();
    for (const f of p.files) {
      // Two licence files with the same name (a package's own + a sibling's) must not overwrite.
      let base = f.slice(f.lastIndexOf("/") + 1);
      for (let n = 2; used.has(base); n++) base = `${f.slice(f.lastIndexOf("/") + 1)}.${n}`;
      used.add(base);
      io.copy(f, `${dir}/${base}`);
      copied++;
    }
    if (p.how === "vendored-credit" && p.vendored) {
      /* ⚠ Named after the entry that claimed the library, so the file itself says whose text it
         is rather than looking like something the distribution shipped. */
      io.write(`${dir}/LICENSE.from-${packageDir(p.vendored.name)}.txt`, p.vendored.text.endsWith("\n") ? p.vendored.text : `${p.vendored.text}\n`);
      copied++;
      io.write(
        `${dir}/WHERE-FROM.txt`,
        `This package installs no license file and no documentation carrying one, so this license text is NOT from the distribution.\n` +
          `It is the upstream text of "${p.vendored.name}", shipped in ${meta.product}'s own third-party notices, which claims this library as "${p.vendored.claim}".\n` +
          `The binary here is ${p.pkg.name} ${p.pkg.version} as built by the distribution; its license is ${p.pkg.license || "as stated in that text"}, the same license the text states.\n` +
          `Where that package's SOURCE is published is in SOURCE-OFFER.txt beside this file.\n`,
      );
    } else if (p.how !== "own") io.write(`${dir}/WHERE-FROM.txt`, `${p.how === "doc-fallback" ? "This package installs no license file; these are its own documentation files carrying its license statement." : `This package installs no license file of its own; these are from ${p.how}, built from the same source package.`}\n`);
  }
  io.write(`${root}/INDEX.tsv`, indexText(result.rows));
  io.write(`${root}/SOURCE-OFFER.txt`, sourceOffer({ ...meta, packages: result.packages }));
  io.write(
    `${root}/README.txt`,
    `Licenses of the system libraries bundled in this ${meta.kind ?? "Linux AppImage"}.\n\n` +
      `${meta.product}'s own third-party notices (the libraries it is built from) are under Help > Acknowledgements.\n` +
      `This directory covers what the AppImage additionally CARRIES from ${meta.distro.pretty}: ` +
      `${result.rows.length} files from ${result.packages.size} packages. INDEX.tsv lists them; SOURCE-OFFER.txt says where their source is.\n`,
  );
  return { copied };
}

/* -- package managers ----------------------------------------------------- */

/** A licence-looking file name, for a package's documentation files. */
const LICENCE_NAME = /^(COPYING|LICEN[CS]E|COPYRIGHT|NOTICE)([._-].*)?$/i;

/**
 * RPM (Fedora, the `editor-build` container — NOT `amdr-build`, which is Draft's). `run(cmd, args)` returns stdout or throws.
 * Licence files: the package's own `%license` files; else those of a package built from the same
 * source RPM (`cairo-gobject` has none, `cairo` has three); else its README/AUTHORS (`docFallback`).
 */
export function rpmAdapter(run) {
  /* ⚠ %{VENDOR} is appended LAST so the existing positions do not move. It decides whether a
     package is the distribution's own — see `sourceLocation`. */
  const Q = "%{NAME}\\t%{VERSION}-%{RELEASE}\\t%{ARCH}\\t%{LICENSE}\\t%{SOURCERPM}\\t%{VENDOR}\\n";
  let all = null;
  const lines = (s) => s.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("(contains no files)"));
  return {
    owner(path) {
      let out;
      try {
        out = run("rpm", ["-qf", "--qf", Q, path]);
      } catch {
        return null;
      }
      const [name, version, arch, license, sourceRpm, vendor] = lines(out)[0]?.split("\t") ?? [];
      if (!name || /not owned/.test(name)) return null;
      const m = /^(.+)-([^-]+-[^-]+)\.src\.rpm$/.exec(sourceRpm ?? "");
      return { name, version, arch, license, sourceRpm, vendor, sourceName: m?.[1] ?? name, sourceVersion: m?.[2] ?? version };
    },
    licences(pkg) {
      const own = lines(run("rpm", ["-qL", pkg.name]));
      if (own.length) return { files: own, how: "own" };
      const docs = lines(run("rpm", ["-qd", pkg.name])).filter((f) => LICENCE_NAME.test(f.slice(f.lastIndexOf("/") + 1)));
      if (docs.length) return { files: docs, how: "own" };
      all ??= lines(run("rpm", ["-qa", "--qf", "%{NAME}\\t%{SOURCERPM}\\n"])).map((l) => l.split("\t"));
      for (const [sib] of all.filter(([, s]) => s === pkg.sourceRpm).sort()) {
        const files = lines(run("rpm", ["-qL", sib]));
        if (files.length) return { files, how: `the ${sib} package` };
      }
      const readme = lines(run("rpm", ["-qd", pkg.name])).filter((f) => /\/(README|AUTHORS)[^/]*$/.test(f));
      return { files: readme, how: readme.length ? "doc-fallback" : "none" };
    },
  };
}

/**
 * dpkg (Debian/Ubuntu — the CI release build runs on ubuntu-22.04). Debian policy puts every
 * package's copyright and licence in `/usr/share/doc/<package>/copyright`, so that is the licence file.
 * ⚠ Ubuntu 22.04 is usr-merged: `/usr/lib/x86_64-linux-gnu/libfoo.so.1` may be registered by dpkg
 * as `/lib/x86_64-linux-gnu/libfoo.so.1`, so both spellings are asked.
 */
export function dpkgAdapter(run, exists) {
  return {
    owner(path) {
      const tries = [path];
      if (path.startsWith("/usr/lib/")) tries.push(path.slice(4));
      else if (path.startsWith("/lib/")) tries.push(`/usr${path}`);
      for (const p of tries) {
        let out;
        try {
          out = run("dpkg", ["-S", p]);
        } catch {
          continue;
        }
        // "libfoo1:amd64: /usr/lib/…" — skip diversion lines.
        const line = out.split("\n").find((l) => l && !l.startsWith("diversion"));
        const m = /^([^:\s]+)(?::([^:\s]+))?: /.exec(line ?? "");
        if (!m) continue;
        const name = m[1];
        // ⚠ Section carries the binary's component (`universe/libs`; a plain `libs` is main) — see poolPath.
        const [version, arch, sourceName, sourceVersion, section] = run("dpkg-query", ["-W", "-f=${Version}\\t${Architecture}\\t${source:Package}\\t${source:Version}\\t${Section}", `${name}${m[2] ? `:${m[2]}` : ""}`]).split("\t");
        return { name, version, arch, license: "", sourceName: sourceName || name, sourceVersion: sourceVersion || version, section: (section ?? "").trim() };
      }
      return null;
    },
    licences(pkg) {
      const f = `/usr/share/doc/${pkg.name}/copyright`;
      return exists(f) ? { files: [f], how: "own" } : { files: [], how: "none" };
    },
  };
}

/* -- the hook in tools/tauri.mjs -------------------------------------------- */

/**
 * Which AppImages a finished `tauri` run must post-process: on Linux, after `build`, every AppImage
 * under a `bundle/appimage/` directory written DURING this run. An older AppImage left in the target
 * directory is not this build's and is not touched; `tauri dev`, `tauri signer …` touch none.
 * @param candidates `[{ path, mtimeMs }]` — the `*.AppImage` files found under `src-tauri/target`
 */
export function appImagesToProcess({ platform, argv, candidates, startedMs }) {
  if (platform !== "linux" || argv[0] !== "build") return [];
  return candidates
    .filter((c) => /\/bundle\/appimage\/[^/]+\.AppImage$/.test(c.path) && c.mtimeMs >= startedMs)
    .map((c) => c.path)
    .sort();
}

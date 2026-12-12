#!/usr/bin/env node
/**
 * Third-party notices - generate `src/generated/notices.ts` for one app.
 *
 * ⚠⚠ **THIS IS A LICENCE OBLIGATION, NOT A COURTESY.** MIT, BSD-2/3-Clause and
 * Apache-2.0 all require the copyright notice and permission text to be
 * reproduced in a binary distribution. These apps ship pdf-lib, pdfjs-dist,
 * three, manifold-3d, rbush, dockview, React, Tauri, rusqlite, reqwest and their
 * transitive trees. Publishing a build without notices is a licence breach on
 * day one, quietly, for every one of them.
 *
 * ⚠ **It FAILS rather than warns when it cannot determine a licence.** A notices
 * screen that silently omits a dependency is worse than none: it looks like
 * compliance. The same run is therefore also the copyleft audit - anything
 * GPL/AGPL in a closed binary surfaces here.
 *
 * ⚠ **Runtime dependencies only** (`--omit=dev`). Vite, vitest and typescript do
 * not ship, so listing them would pad the screen with software the user does not
 * have.
 *
 * Usage:  node tools/notices.mjs [--npm-only] [--check]
 * Exit:   0 written / in sync | 1 a licence could not be determined, or drifted
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname } from "node:path";

const NPM_ONLY = process.argv.includes("--npm-only");
const CHECK = process.argv.includes("--check");
const OUT = "src/generated/notices.ts";

/** Licences that are fine to ship in a closed binary, given attribution. */
const PERMISSIVE =
  /^(MIT|ISC|BSD-2-Clause|BSD-3-Clause|Apache-2\.0|0BSD|Unlicense|CC0-1\.0|Zlib|BlueOak-1\.0\.0|MPL-2\.0|Python-2\.0|WTFPL|CC-BY-4\.0|OFL-1\.1|Unicode-3\.0|Unicode-DFS-2016|CDLA-Permissive-1\.0|CDLA-Permissive-2\.0|Apache-2\.0 WITH LLVM-exception|SCOWL|BSD-3-Clause-Modification|IJG|libpng-2\.0|libtiff|FTL|bzip2-1\.0\.6|HPND-sell-variant|MIT-Modern-Variant|BSD-3-Clause WITH PCRE2-exception|LicenseRef-Fedora-Public-Domain|BSD-Attribution-HPND-disclaimer|curl|OLDAP-2\.8)$/;
/*
 * ⚠ FOUR MORE joined 2026-10-13 with the FEDORA host's set, and they are Fedora's spellings
 * rather than new licences:
 *   `LicenseRef-Fedora-Public-Domain` — Fedora's identifier for a public-domain dedication
 *     (libselinux, and one term of libevent's expression). Nothing to comply with but
 *     attribution, which the entry carries.
 *   `BSD-Attribution-HPND-disclaimer` — Cyrus SASL. An HPND variant: use, copy and modify
 *     with the notice kept and no warranty.
 *   `curl` — libcurl's own licence, an MIT/X derivative, attribution only.
 *   `OLDAP-2.8` — the OpenLDAP Public License, three-clause-BSD-shaped.
 * ⚠ None is copyleft, and each entry reproduces the package's own text in full. They are here
 * because `classify` splits on AND and tests every term: one unknown term in a four-term
 * expression refuses the whole library, which is how libevent arrived — three recognised
 * terms and one Fedora spelling.
 */
/*
 * ⚠ `IJG`, `libpng-2.0` and `libtiff` joined 2026-10-13 with the OCR engine's image
 * libraries (libjpeg-turbo, libpng, LibTIFF). Each is a permissive licence with its own
 * SPDX identifier and its own text — attribution and a disclaimer, no copyleft — and each
 * text is reproduced in full from the package's own file, like every other entry.
 * ⚠ `FTL` (FreeType), `bzip2-1.0.6`, `HPND-sell-variant` and `MIT-Modern-Variant`
 * (Fontconfig, by Homebrew's reading of its COPYING) joined the same day with the libraries
 * the Windows and Ubuntu-built installers pack. Same test: attribution and a disclaimer.
 * ⚠ `BSD-3-Clause WITH PCRE2-exception` (PCRE2): the exception only RELAXES the binary
 * notice requirement for code its JIT compiler emits; the licence is BSD-3-Clause.
 */

/**
 * ⚠⚠ **Copyleft. `LGPL` must be matched EXPLICITLY.**
 *
 * The first version of this pattern read `(^|[^A-Za-z])(GPL-|AGPL-|…)`, and the
 * guard before `GPL-` is what broke it: in `LGPL-3.0-or-later` the `GPL-` is
 * preceded by an `L`, which is a letter, so neither alternative matched and two
 * LGPL packages fell through to "unrecognised" instead of "COPYLEFT". They were
 * still reported — the audit failed either way — but under the wrong heading,
 * which is how a real finding gets waved through as a formatting quirk.
 */
const COPYLEFT = /\b(LGPL|AGPL|GPL|SSPL|CDDL|EPL)-/i;

/**
 * ⚠ **`MIT/Apache-2.0` is a real and common spelling.** Older Rust crates and
 * some npm packages predate SPDX expressions and separate dual licences with a
 * slash rather than ` OR `. 29 of Draft's dependencies use it. Reading it as one
 * opaque licence name would fail every one of them.
 */
const OR_SEPARATOR = /\s+OR\s+|\s*\/\s*/;

const LICENSE_FILE = /^(LICEN[CS]E|COPYING|NOTICE)([.-].*)?$/i;

function licenseText(dir) {
  if (!dir || !existsSync(dir)) return null;
  for (const name of readdirSync(dir)) {
    if (!LICENSE_FILE.test(name)) continue;
    try {
      const body = readFileSync(join(dir, name), "utf8").trim();
      if (body) return body;
    } catch {
      /* unreadable - fall through to the next candidate */
    }
  }
  return null;
}

/** Normalise the several shapes a package.json `license` field takes. */
function licenseOf(pkg) {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(" OR ");
  return null;
}

/**
 * ⚠⚠ **THIS TOOL AUDITS THE DECLARED RUNTIME TREE, NOT THE BUNDLE.** For a
 * tree-shaken web app those differ a lot: Draft declares `manifold-3d`, which
 * pulls `@gltf-transform/functions` → `ndarray-pixels` → `sharp` → LGPL-licensed
 * libvips binaries — none of which reach `dist/`, because nothing imports that
 * path. Over-listing is the safe direction, but an LGPL entry nobody can act on
 * teaches people to ignore the report.
 *
 * So a package may be excluded WITH A REASON, and the exclusion is CHECKED: the
 * tool refuses an exclusion whose files are actually present in `dist/`. An
 * allowlist that cannot be wrong is not a control.
 */
const CONFIG_PATH = "tools/notices.config.json";
const config = existsSync(CONFIG_PATH) ? JSON.parse(readFileSync(CONFIG_PATH, "utf8")) : { exclude: {} };
const EXCLUDE = config.exclude ?? {};

function bundleMentions(name) {
  if (!existsSync("dist")) return false;
  const stack = ["dist"];
  const needle = name.replace(/^@[^/]+\//, "");
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(p);
      else if (/\.(js|mjs|cjs|html|css)$/.test(entry.name) && readFileSync(p, "utf8").includes(needle)) return true;
    }
  }
  return false;
}

const entries = new Map();
const problems = [];

/* -- npm ------------------------------------------------------------------ */
let tree;
try {
  tree = JSON.parse(
    execFileSync("npm", ["ls", "--all", "--json", "--omit=dev", "--long"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
} catch (e) {
  // `npm ls` exits non-zero on peer-dep warnings but still prints usable JSON.
  try {
    tree = JSON.parse(e.stdout);
  } catch {
    console.error("notices: could not read the npm dependency tree");
    process.exit(1);
  }
}

/**
 * ⚠⚠ **A PACKAGE RESTRICTED TO ONE OS OR CPU IS NOT LISTED — it made this file
 * differ between machines.** npm installs a platform binary only on its own platform
 * (`os`/`cpu` in its package.json), so `@napi-rs/canvas-darwin-arm64` appeared on the
 * Mac and `-linux-x64-gnu`/`-musl` on Linux: the Mac generated 669 entries, the Linux
 * host 670, from the same commit (measured 2026-09-14, the first release's dry run).
 * A `--check` that depends on which machine ran it cannot go in CI, and it is why a
 * 161-entry drift survived 18 days with only `release.mjs` looking.
 * ⚠ These are Node-side native binaries (here pdf.js's optional Node canvas); the
 * webview bundle never loads them. Their platform-neutral PARENT package is still
 * listed, so the attribution is not lost.
 */
const platformSpecific = (dep) => {
  try {
    const pkg = dep.path && existsSync(join(dep.path, "package.json")) ? JSON.parse(readFileSync(join(dep.path, "package.json"), "utf8")) : {};
    return Array.isArray(pkg.os) || Array.isArray(pkg.cpu);
  } catch {
    return false;
  }
};

(function walk(node) {
  for (const [name, dep] of Object.entries(node.dependencies ?? {})) {
    if (dep.version && !entries.has(`${name}@${dep.version}`) && !platformSpecific(dep)) {
      const lic = licenseOf(dep) ?? licenseOf(dep.path && existsSync(join(dep.path, "package.json")) ? JSON.parse(readFileSync(join(dep.path, "package.json"), "utf8")) : {});
      entries.set(`${name}@${dep.version}`, {
        name,
        version: dep.version,
        license: lic,
        text: licenseText(dep.path),
        source: "npm",
      });
    }
    walk(dep);
  }
})(tree);

/* -- cargo ---------------------------------------------------------------- */
if (!NPM_ONLY) {
  let meta;
  try {
    meta = JSON.parse(
      execFileSync("cargo", ["metadata", "--format-version", "1"], {
        cwd: "src-tauri",
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    );
  } catch {
    console.error(
      "notices: `cargo metadata` failed.\n" +
        "  The Rust dependencies ship in the binary and their notices are required.\n" +
        "  Run this inside the app's build container, or pass --npm-only and\n" +
        "  understand that the result is INCOMPLETE and must not be shipped.",
    );
    process.exit(1);
  }
  const root = meta.workspace_members ?? [];
  for (const p of meta.packages ?? []) {
    if (root.includes(p.id)) continue; // our own crate
    const key = `${p.name}@${p.version}`;
    if (entries.has(key)) continue;
    entries.set(key, {
      name: p.name,
      version: p.version,
      license: p.license ?? null,
      text: licenseText(p.manifest_path ? dirname(p.manifest_path) : null),
      source: "cargo",
    });
  }
}

/* -- audit ---------------------------------------------------------------- */
for (const [name, reason] of Object.entries(EXCLUDE)) {
  if (bundleMentions(name)) {
    problems.push(`${name} is EXCLUDED ("${reason}") but appears in dist/ — the exclusion is wrong`);
  }
}

/**
 * ⚠⚠ **OR IS A CHOICE; AND IS A CONJUNCTION.** `r-efi` is
 * `MIT OR Apache-2.0 OR LGPL-2.1-or-later` — you may take the MIT branch, so it
 * is not a copyleft problem at all. A check that flagged any expression merely
 * CONTAINING a copyleft name reported it as one, which is a false positive of
 * the worst kind here: it is indistinguishable from the real finding it exists
 * to surface, and two of them would be enough to train somebody to skim the
 * report.
 *
 * So: split on OR into branches, split each branch on AND into terms. The
 * package is acceptable if ANY branch has ALL terms permissive. Only when no
 * branch qualifies does a copyleft term actually bind.
 */
function classify(expr) {
  const branches = expr.split(OR_SEPARATOR).map((b) => b.trim().replace(/^[()]+|[()]+$/g, ""));
  const ok = branches.some((b) =>
    b
      .split(/\s+AND\s+/i)
      .every((term) => PERMISSIVE.test(term.trim().replace(/[()]/g, ""))),
  );
  if (ok) return "ok";
  return COPYLEFT.test(expr) ? "copyleft" : "unknown";
}

/* -- vendored ------------------------------------------------------------- */
/**
 * Files COMMITTED INTO THIS REPO THAT SHIP, which no package manager can see.
 *
 * ⚠⚠ **`host.ts` has declared this third `source` since 2026-08-20 and the
 * mechanism did not exist here** — it said *"declared in `tools/vendored.json`;
 * see `tools/notices.mjs`"*, and neither the file nor a single line of handling
 * was in this repo. Forward-ported from Sequence with the type but not the
 * implementation, so the contract described a feature the build did not have.
 *
 * ⚠⚠ **What it was missing was a real licence breach, not a tidiness gap.**
 * `src/generated/wordlist.ts` is ~107k words expanded from SCOWL, and it ships.
 * `build-wordlist.mjs` wrote both notices into the file's header believing that
 * discharged it; **Vite's minifier strips comments, so neither reached
 * `dist/`** — measured 2026-08-27, absent from every shipped file. SCOWL
 * requires its notice "in all copies", and the affix file's BSD requires the
 * conditions and disclaimer reproduced in BINARY form, which a one-line
 * "(BSD)" summary would not have satisfied even if it had survived.
 *
 * ⚠ Vendored entries go through the SAME audit as npm and cargo below — a
 * declared licence is still a licence that has to be permissive, and a
 * hand-written entry is exactly the kind that would otherwise never be checked.
 */
const VENDORED_PATH = "tools/vendored.json";
if (existsSync(VENDORED_PATH)) {
  const declared = JSON.parse(readFileSync(VENDORED_PATH, "utf8")).vendored ?? [];
  for (const v of declared) {
    if (!v.name || !v.license || !v.text) {
      problems.push(`${VENDORED_PATH}: an entry is missing name, license or text`);
      continue;
    }
    entries.set(`${v.name}@${v.version ?? ""}`, {
      name: v.name,
      version: v.version ?? "",
      license: v.license,
      text: v.text,
      source: "vendored",
      separateLibrary: Array.isArray(v.libraries) && v.libraries.length > 0,
      sourceUrl: v.sourceUrl ?? "",
      offer: v.offer === true,
    });
  }
}

/**
 * ⚠⚠ **THE ONE WAY A COPYLEFT ENTRY IS ACCEPTED — the owner, 2026-10-13: keep all 42 libraries, credit them and offer their source, and for Windows "Keep all 55, credit them".** The OCR engine's
 * installer directory holds LGPL and GPL libraries (libjbig, nettle, glib, pango, …). They
 * are not linked into anything of ours: each is a SEPARATE FILE beside a separate program
 * (`tesseract`), which the app starts as a process and talks to through files.
 *
 * So a copyleft entry passes only if ALL of these hold, and each is checkable here:
 * - it is a declared (`vendored`) entry that claims `libraries` — a file in the OCR
 *   directory. ⛔ An npm or cargo dependency NEVER qualifies: those are compiled into the
 *   application itself, which is the case this audit exists to stop;
 * - it names `sourceUrl`, where that library's source is published;
 * - the list carries the written offer (an entry with `offer: true`), which is what a
 *   reader is pointed at when the published source is not available to them.
 * ⚠ Not legal advice, and recorded as a question for the lawyer's read (`FAMILY_LOG.md`,
 * 2026-10-13). What this function guarantees is narrower: that nothing copyleft enters the
 * list by any OTHER road, and that none enters by this one without a source address.
 */
function separateCopyleftAccepted(e) {
  if (e.source !== "vendored" || !e.separateLibrary) return false;
  if (!/^https:\/\/\S+$/.test(e.sourceUrl)) {
    problems.push(`${e.name}: a copyleft library packed beside the app must name "sourceUrl" (https) — where its source is published`);
    return true;
  }
  if (![...entries.values()].some((o) => o.offer)) {
    problems.push(`${e.name}: copyleft libraries are packed, and tools/vendored.json has no entry with "offer": true — the written source offer`);
    return true;
  }
  return true;
}

for (const e of [...entries.values()]) {
  if (EXCLUDE[e.name]) {
    entries.delete(`${e.name}@${e.version}`);
    continue;
  }
  if (!e.license) {
    problems.push(`${e.name}@${e.version} (${e.source}): no licence declared`);
    continue;
  }
  // The written source offer is a notice of OURS, not a dependency with a licence to judge.
  if (e.offer) continue;
  const verdict = classify(e.license);
  if (verdict === "copyleft" && separateCopyleftAccepted(e)) continue;
  if (verdict === "copyleft")
    problems.push(`⚠ COPYLEFT with no permissive alternative — ${e.name}@${e.version}: ${e.license}`);
  else if (verdict === "unknown")
    problems.push(`${e.name}@${e.version}: unrecognised licence "${e.license}" — add it to PERMISSIVE or check it`);
}

if (problems.length) {
  console.error(`\nnotices FAILED — ${problems.length} dependency licence(s) need a decision\n`);
  for (const p of problems.sort()) console.error(`  * ${p}`);
  console.error("\nA build must not ship without notices for everything in it.\n");
  process.exit(1);
}

/*
 * The written offer LISTS what it covers, and the list is made here, not typed: every
 * copyleft library accepted above, with its licence and where its source is published.
 * A hand-kept list would be one more thing to forget when an entry is added.
 */
{
  const offer = [...entries.values()].find((e) => e.offer);
  const covered = [...entries.values()]
    .filter((e) => !e.offer && e.source === "vendored" && e.separateLibrary && classify(e.license) === "copyleft")
    .sort((a, b) => a.name.localeCompare(b.name));
  if (offer && covered.length) {
    offer.text += `\n\nLibraries (${covered.length}):\n\n` + covered.map((e) => `${e.name} — ${e.license}\n    source: ${e.sourceUrl}`).join("\n");
  } else if (offer) {
    problems.push(`${offer.name}: the written offer is declared and no copyleft library is — remove it, or it promises nothing`);
  }
  if (problems.length) {
    for (const p of problems) console.error(`  * ${p}`);
    process.exit(1);
  }
}

/* -- emit ----------------------------------------------------------------- */
const list = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));

/**
 * ⚠⚠ **Licence texts are DEDUPLICATED, and the ratio is why.** Draft's 456
 * texts are only 134 distinct documents — every MIT-licensed crate ships the
 * same permission text with a different copyright line, and hundreds of Rust
 * crates ship byte-identical Apache-2.0 files. Inlined naively that is 3.2 MB,
 * which would nearly DOUBLE a 3.9 MB bundle to satisfy an attribution
 * requirement. Deduplicated it is ~520 KB.
 *
 * ⚠ Dedup is by EXACT text, so a differing copyright line makes a distinct
 * entry — which is the part MIT actually requires be reproduced. Nothing is
 * summarised, normalised or truncated.
 */
const texts = [];
const indexOfText = new Map();
for (const e of list) {
  if (!e.text) continue;
  let i = indexOfText.get(e.text);
  if (i === undefined) {
    i = texts.length;
    texts.push(e.text);
    indexOfText.set(e.text, i);
  }
  e.textIndex = i;
}

const body = `// GENERATED by tools/notices.mjs — do not edit.
// Third-party notices. Regenerate with: npm run notices
//
// ⚠ Reproducing these is a LICENCE OBLIGATION under MIT, BSD and Apache-2.0,
// not a courtesy. See Help ▸ Acknowledgements.
//
// ⚠ IMPORT THIS LAZILY — \`await import("./generated/notices")\` — so Vite gives
// it its own chunk. It is large by nature and nothing needs it until somebody
// opens the Acknowledgements screen.

export interface Notice {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  /** Index into LICENSE_TEXTS, or null where the package ships no licence file. */
  readonly textIndex: number | null;
  readonly source: "npm" | "cargo" | "vendored";
}

/** The distinct licence documents, referenced by \`Notice.textIndex\`. */
export const LICENSE_TEXTS: readonly string[] = ${JSON.stringify(texts)};

export const NOTICES: readonly Notice[] = ${JSON.stringify(
  list.map((e) => ({ name: e.name, version: e.version, license: e.license, textIndex: e.textIndex ?? null, source: e.source })),
  null,
  1,
)};

export const NOTICE_COUNT = ${list.length};
`;

if (CHECK) {
  if (existsSync(OUT) && readFileSync(OUT, "utf8") === body) {
    console.log(`notices: in sync — ${list.length} dependencies`);
    process.exit(0);
  }
  console.error(`\nnotices: ${OUT} is stale. Run: npm run notices\n`);
  process.exit(1);
}

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, body);
const withText = list.filter((e) => e.text).length;
console.log(
  `notices: ${list.length} dependencies (${list.filter((e) => e.source === "npm").length} npm, ` +
    `${list.filter((e) => e.source === "cargo").length} cargo, ` +
    `${list.filter((e) => e.source === "vendored").length} vendored), ${withText} with licence text`,
);

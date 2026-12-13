/**
 * **What a release cuts — the version arithmetic and two refusals, as PURE
 * functions `release.mjs` calls and the test suite can drive.**
 *
 * `release.mjs` is a script that builds, commits and tags, so none of its logic
 * could be tested without cutting a release. The version switch was the part
 * most worth testing and the only part that could be lifted out cleanly, so it
 * lives here now. Imported by `release.mjs`; exercised by
 * `src/engine/testing/releasePlan.test.ts`.
 *
 * ## ⚠⚠ WHY `first` EXISTS — 2026-09-13
 *
 * `0.7.0 B1` was set in `version.json` and **never released**: no `v*` tag, a
 * CHANGELOG section headed *"0.7.0 B1 — unreleased"*, `releasedOn` a documented
 * placeholder, and an empty download directory. Every existing bump MOVES the
 * number — `beta` from `0.7.0-beta.1` gives `beta.2` — so there was no way to
 * publish the version the app, the CHANGELOG and every screenshot already
 * carry. The owner chose to release it as `0.7.0 B1`.
 *
 * ▶ `first` cuts the CURRENT version unchanged and stamps `releasedOn`.
 * ⚠⚠ It is refused the moment any `v*` tag exists: after the first release, a
 * "first" is a re-cut of a published version under a new date, which is exactly
 * what `release.mjs`'s *"a published version is never re-cut"* forbids.
 */

export const BUMPS = ["major", "minor", "patch", "beta", "rc", "release", "first"];

/*
 * ## ⚠⚠ THE TWO NAMES OF A VERSION — DEFINED ONCE, HERE
 *
 * `tools/version-sync.mjs` derived `canonical` and `display` inline, and this file
 * (lifted from `release.mjs`) carried a SECOND copy of `canonical` — which had
 * already drifted: it used `x.counter` raw while version-sync defaulted it to 1,
 * so a `version.json` without a counter would have been cut as
 * `0.7.0-beta.undefined`. Found 2026-09-13 when the owner asked for the changelog
 * heading to read `0.7.0 B1`, which needed the display rule in a THIRD place.
 * ▶ Both rules live here; version-sync and release.mjs import them.
 */
/*
 * ## ⚠⚠⚠ NO BETA COUNTER — owner's call, 2026-09-14, for all three apps
 *
 * versions run 0.5.0 B, 0.5.1 B and so on, with no b1, b2, b3 counters. Every beta that
 * reaches testers is a PATCH bump (the updater compares plain semver, so a B2 of the
 * same version was never offered — see RELEASE.md), and the counter left the names:
 *
 *   display  `0.7.1 B`,  `1.0.0 RC`,  `1.0.0 R`,  `0.7.0 D`
 *   tag      `v0.7.1-beta`, `v1.0.0-rc`, `v1.0.0`
 *
 * ⚠⚠ A `version.json` that still CARRIES a `counter` keeps the OLD shape — `0.7.0 B1`,
 * `0.7.0-beta.1`. That is not a compatibility shim to delete later: 0.7.0 B1 is
 * PUBLISHED under that name (tag `v0.7.0-beta.1`, `dl.amalgative.com/redline/
 * 0.7.0-beta.1/`, a CHANGELOG heading `## 0.7.0 B1`), and renaming the version the
 * tree already describes would call a released build unreleased. The next bump drops
 * the field, and every version after it has the new shape.
 * ⚠ This REVERSES the 2026-09-13 rule that a missing counter means counter 1.
 */
/* ⚠⚠ NOT DEAD CODE once no live version carries a counter. release.yml publishes with MAIN's
   tools over a TAG's version.json (2026-09-14), so main must still name every shipped tag —
   `v0.7.0-beta.1` has a counter, and re-publishing it runs this branch. Delete it and that
   tag is refused as "not v0.7.0-beta". The Linux session's review, 2026-09-14. */
const hasCounter = (x) => x.counter !== undefined && x.counter !== null;

/** Sortable, for tags and package.json: `0.7.1-beta`, `1.0.0-rc`, `1.0.0`, `0.7.0-dev` (legacy: `0.7.0-beta.1`). */
export const canonicalOf = (x) =>
  x.channel === "release" ? x.version
  : x.channel === "dev" ? `${x.version}-dev`
  : `${x.version}-${x.channel}${hasCounter(x) ? `.${Number(x.counter)}` : ""}`;

/** What a human reads, and what the app shows: `0.7.1 B`, `1.0.0 RC`, `1.0.0 R`, `0.7.0 D` (legacy: `0.7.0 B1`). */
export const displayOf = (x) =>
  x.channel === "release" ? `${x.version} R`
  : x.channel === "dev" ? `${x.version} D`
  : `${x.version} ${x.channel === "rc" ? "RC" : "B"}${hasCounter(x) ? Number(x.counter) : ""}`;

/**
 * Today's date in the STUDIO'S zone (America/Los_Angeles), `YYYY-MM-DD` — owner's call,
 * 2026-09-14: the local date where the build is made. Amalgative is Seattle and Portland.
 *
 * ⚠⚠ It was `new Date().toISOString().slice(0, 10)`, which is UTC: a build or a
 * release made on a Pacific evening was stamped TOMORROW (measured by the Sequence
 * session, 17:13 -07:00 → "2026-09-15").
 * ⚠⚠⚠ THE FIRST FIX READ THE MACHINE'S OWN ZONE, AND THAT FIXED NOTHING THAT SHIPS.
 * This comment said *"A CI runner's local zone is UTC, so CI is unchanged"* as though
 * that were fine — but the INSTALLERS are built on runners (`tauri build` →
 * `beforeBuildCommand` → `npm run build` → version-sync), so every published build
 * kept the UTC date. Found by Draft in its own published files, relayed by Sequence.
 * ▶ So the zone is pinned, and a laptop, the Linux host and a runner agree.
 *
 * ⚠ The trade, taken knowingly: this now needs ICU time-zone data, which the old
 * getFullYear/getMonth/getDate deliberately avoided. `formatToParts`, never a formatted
 * string — the SHAPE of a locale's rendering is locale data too. And the zone is PROVED
 * once per process: a runtime without the data must throw, never quietly fall back to
 * UTC, which would restore the original bug on exactly the machine nobody looks at.
 */
export const STUDIO_TIME_ZONE = "America/Los_Angeles";
let studioZoneProved = false;
export function localDate(d = new Date()) {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: STUDIO_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
  const ymd = (x) => {
    const p = Object.fromEntries(fmt.formatToParts(x).map((q) => [q.type, q.value]));
    return `${p.year}-${p.month}-${p.day}`;
  };
  if (!studioZoneProved) {
    // 03:00 UTC on the 15th is the evening of the 14th in Los Angeles, PDT or PST alike.
    const probe = ymd(new Date("2026-09-15T03:00:00Z"));
    if (probe !== "2026-09-14") {
      throw new Error(`localDate: this runtime cannot place a date in ${STUDIO_TIME_ZONE} (probe gave ${JSON.stringify(probe)}, expected "2026-09-14") — it needs full ICU time-zone data.`);
    }
    studioZoneProved = true;
  }
  const out = ymd(d);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out)) throw new Error(`localDate: ${JSON.stringify(out)} is not YYYY-MM-DD`);
  return out;
}

/**
 * Does a build date fall BEFORE the release date it carries — by more than the one
 * calendar day two honest clocks can disagree by?
 *
 * ⚠⚠ Both are LOCAL dates now (`localDate`), stamped on DIFFERENT machines: `releasedOn`
 * where the release was cut, `builtOn` where it is built. Across zones they differ by up
 * to a day with both clocks right — a release cut at 18:00 Pacific on a UTC host is the
 * 15th, a Mac building it at 18:30 Pacific is still the 14th, and a strict `<` refused
 * that build blaming the clock. The Sequence session found the same half-change in its
 * clock-behind-HEAD guard (2026-09-14): a local date compared with a UTC one.
 * ▶ Compared as whole days, so a month or year boundary is not a string accident.
 */
export function buildPredatesRelease(builtOn, releasedOn) {
  const day = (s) => Date.parse(`${s}T00:00:00Z`) / 86_400_000;
  return day(builtOn) < day(releasedOn) - 1;
}

/**
 * Why a `version.json` cannot ship because it still claims builds EXPIRE, or "" if it can.
 *
 * ⛔⛔ REDLINE'S BUILDS DO NOT EXPIRE — AND A KEY THAT SAYS THEY DO IS REFUSED, NOT IGNORED.
 * Decided 2026-10-10: the three applications go open source under Apache-2.0, with nothing at
 * start-up — no agreement, no beta expiry (Redline from 0.7.5 — owner, 2026-10-20). An open licence has no kill
 * switch (the licence module stops running it for an open product), so `expiryDays` and
 * `betaWave` left `version.json` and `EXPIRES_AT_MS` left the generated `version.ts`.
 * ⚠ Refused rather than silently dropped — Sequence's reasoning, which went first: the failure
 * left is somebody restoring `"expiryDays": 120` from an old branch, believing builds expire,
 * while nothing honours it. This rule spent three fixes making a WRONG expiry loud (`1e999`, an
 * absent key read as `null`, Draft's unusable Intl); the right expiry now is none, said by the
 * absence of both keys.
 */
export function expiryRefusal(v) {
  for (const key of ["expiryDays", "betaWave"]) {
    if (Object.prototype.hasOwnProperty.call(v, key)) {
      return `version.json has ${key}, but Redline's builds do not expire (open source, Apache-2.0) — delete the key; nothing reads it`;
    }
  }
  return "";
}

/**
 * The release a bump would cut. Throws an `Error` whose message is the refusal.
 *
 * @param {{version: string, channel: string, counter?: number, releasedOn?: string}} v  `version.json`
 * @param {string} bump  one of {@link BUMPS}
 * @param {string[]} releaseTags  existing `v*` tags
 * @param {string} today  `YYYY-MM-DD` — passed IN, never read off the clock here
 */
export function planRelease(v, bump, releaseTags, today) {
  if (!BUMPS.includes(bump)) throw new Error(`unknown bump "${bump}" — one of ${BUMPS.join(", ")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error(`today must be YYYY-MM-DD, got ${JSON.stringify(today)}`);
  const [maj, min, pat] = v.version.split(".").map(Number);
  const next = { ...v };
  /*
   * ## ⚠⚠⚠ A CHANNEL CHANGE ON A SHIPPED NUMBER MOVES THE PATCH — owner, 2026-09-14
   *
   * settle it now, of the problem RELEASE.md had recorded as OPEN: the
   * updater compares the PLAIN number (MSI forbids a pre-release label, and the family
   * chose no custom comparator), so `1.0.0 B` → `1.0.0 RC` → `1.0.0 R` are three equal
   * versions and no installed copy is ever offered the RC or the release.
   * ▶ So `beta`, `rc` and `release` take the next patch whenever ANY tag already
   * carries this number — a copy of it may be installed. On an unshipped number
   * (a dev build, a fresh `minor` never tagged) they keep it, which is what lets a
   * version be cut as an RC or a release without skipping a number nobody has.
   * ⚠ The cost, accepted: 1.0 ships as `1.0.N`, not `1.0.0`, when its betas were 1.0.
   * ⚠ The other half is publish.mjs writing an rc/release into the LOWER channels'
   * feeds (`feedsFor`), or a beta install would never even look at the RC's manifest.
   */
  const numberShipped = releaseTags.some((t) => t.replace(/^v/, "").split("-")[0] === v.version);
  const channelVersion = numberShipped ? `${maj}.${min}.${pat + 1}` : v.version;

  switch (bump) {
    // ⚠ Every bump that moves the version DROPS `counter` — the new shape (see above).
    case "major":
      Object.assign(next, { version: `${maj + 1}.0.0` });
      delete next.counter;
      break;
    case "minor":
      Object.assign(next, { version: `${maj}.${min + 1}.0` });
      delete next.counter;
      break;
    case "patch":
      Object.assign(next, { version: `${maj}.${min}.${pat + 1}` });
      delete next.counter;
      break;
    case "beta":
      /* ⚠⚠ REFUSED since 2026-09-14 (owner): a beta is a PATCH bump. The old `beta`
         bump made B2 of the same version — a build the updater never offers, because
         it compares plain semver — and the counter is gone from the names. */
      if (v.channel === "beta") {
        throw new Error(`"beta" no longer makes another build of ${v.version} — every beta is a new patch now. Use "patch" (→ ${maj}.${min}.${pat + 1} B).`);
      }
      Object.assign(next, { version: channelVersion, channel: "beta" });
      delete next.counter;
      break;
    case "rc":
      if (v.channel === "rc") {
        throw new Error(`"rc" no longer makes another candidate of ${v.version} — use "patch" for the next one.`);
      }
      Object.assign(next, { version: channelVersion, channel: "rc" });
      delete next.counter;
      break;
    case "release":
      Object.assign(next, { version: channelVersion, channel: "release" });
      delete next.counter;
      break;
    case "first":
      /* ⚠⚠ The refusal IS the feature. With a tag present this would re-cut a
         published version under a new releasedOn — restarting its expiry clock
         for builds testers already hold. */
      if (releaseTags.length > 0) {
        throw new Error(
          `"first" cuts the current version unchanged, and ${releaseTags.length} release tag(s) already exist ` +
            `(${releaseTags.slice(0, 3).join(", ")}${releaseTags.length > 3 ? ", …" : ""}). ` +
            "After the first release, bump instead — a published version is never re-cut.",
        );
      }
      if (v.channel === "dev") throw new Error(`"first" cannot release the dev channel — set a beta/rc/release channel first`);
      break;
  }
  // ⚠ TODAY, always. This starts the beta expiry clock and gates update
  // entitlement; a carried-over date silently shortens the window testers get.
  next.releasedOn = today;
  return { next, from: canonicalOf(v), to: canonicalOf(next), toDisplay: displayOf(next) };
}

/**
 * The update FEEDS a published build is written into — its own channel and every
 * LESS stable one. Owner, 2026-09-14 (the second half of the shipped-number rule above).
 *
 * ⚠⚠ Each build polls ONE feed, compiled in: `<product>/<its channel>/<target>.json`
 * (version-sync writes the endpoint from `version.json`). Written only into its own
 * feed, an RC is invisible to every beta install and a release to every beta and RC
 * install — testers would sit on an expiring beta while the release existed.
 * ▶ So a release reaches beta, rc and release feeds; an rc reaches beta and rc; a beta
 * only beta. A MORE stable install is never offered a less stable build.
 * ⚠ dev is its own feed only. ⚠ Not guarded: publishing an OLDER line into a feed that
 * holds a newer version. The updater only offers a HIGHER number, so installs already
 * past it are untouched — but an install below both would be offered the older one.
 * Cut releases in ladder order.
 */

/**
 * The updater endpoint with its CHANNEL segment set — `…/releases/download/updates-<channel>/{{target}}-{{arch}}.json`
 * (or legacy `feed-<channel>` / `…/<product>/<channel>/{{target}}-{{arch}}.json`). Anything else is returned unchanged.
 */
export function endpointForChannel(endpoint, channel) {
  const gh = endpoint.replace(/^(https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/)(feed|updates)-[^/]+(\/\{\{target\}\}-\{\{arch\}\}\.json)$/, `$1$2-${channel}$3`);
  if (gh !== endpoint) return gh;
  return endpoint.replace(/^(https:\/\/[^/]+\/[^/]+\/)[^/]+(\/\{\{target\}\}-\{\{arch\}\}\.json)$/, `$1${channel}$2`);
}

export function feedsFor(channel) {
  const ORDER = ["beta", "rc", "release"];
  const i = ORDER.indexOf(channel);
  return i < 0 ? [channel] : ORDER.slice(0, i + 1);
}

/**
 * The marker a DRAFTED changelog carries until a person has edited it.
 *
 * ⚠⚠ A drafted `## Unreleased` has real sentences in it, so `release.mjs`'s
 * "notes must not be empty" gate would PASS on it — an unreviewed draft would
 * ship as the release notes with nothing saying so. The draft carries this
 * line; the release refuses while it is there; the person editing it deletes it.
 */
export const DRAFT_MARKER = "DRAFT — NOT REVIEWED";

/**
 * The release NOTES in a changelog's `## Unreleased` section — what step 3 counts.
 *
 * ⚠⚠ **The first version counted the `---` separator as a note**, so an empty
 * section passed. So: drop `### Added`-style headings, horizontal rules, and lines
 * with no word characters.
 * ⚠⚠ **And a `>` NOTICE IS NOT A NOTE (2026-09-22).** The 0.7.2 section carried a
 * blockquote saying *"This will ship as 0.7.2 B"* over four empty headings, and it
 * counted — a release with nothing written would have passed step 3. A notice says
 * something ABOUT the release, never WHAT CHANGED for a tester. ⚠ The draft marker
 * lives in a blockquote too, and `unreleasedIsDraft` still sees it: that check reads
 * the raw section, not these notes.
 */
export function changelogNotes(changelog) {
  const unreleased = changelog.split(/^## Unreleased\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  return unreleased
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^#{1,4}\s/.test(l) && !/^-{3,}$/.test(l) && !l.startsWith(">") && /\w/.test(l))
    .join("\n")
    .trim();
}

/** Does a changelog's `## Unreleased` section still carry the draft marker? */
export function unreleasedIsDraft(changelog) {
  const unreleased = changelog.split(/^## Unreleased\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  return unreleased.includes(DRAFT_MARKER);
}

/*
 * ## ⚠⚠⚠ THE SURFACE CHECK IS A REPORT, NOT A GATE — owner, 2026-09-21
 *
 * every release is the next version number, whatever it contains — fixes or new scope (0.7.2, 0.7.3, 0.7.4 …). Every release is a `patch`, so the refusal
 * that used to stop a patch moving the surface would have stopped EVERY release
 * carrying a feature. `release.mjs` now prints this report and carries on.
 *
 * ⚠⚠ **ONE THING STILL STOPS A RELEASE: A REMOVAL THE CHANGELOG DOES NOT MENTION.**
 * The census had two jobs, and only the first went away. An addition is news; a
 * removal is a user's saved setting silently reset, a macro whose action name no
 * longer exists, a panel gone from their rail — and the changelog convention is
 * that `Removed` is the one section never skipped. A printed line in a long
 * release log is not loud: it is loud only if somebody reads it. So a removal
 * refuses **until `## Unreleased` ▸ `### Removed` says something** — which a
 * person writes after reading the list, and which is the fix. It does not ask for
 * a different bump: `patch` is the only one the policy allows, and a gate whose
 * only way out is a bump the owner has ruled out is a gate someone deletes.
 * ⚠ It checks that the section is non-empty, not that it names each id: ids like
 * `markup.setStyle` are not tester language, and the changelog is written for
 * testers. The report prints the ids beside the refusal, so the writer has them.
 * ⚠ A RENAME is a removal plus an addition, and is refused the same way — it is
 * exactly as breaking for the user who had the old name.
 */

/** The ids in one census key — an array's entries, or an object's keys. */
const idsOf = (x) => (Array.isArray(x) ? x : x && typeof x === "object" ? Object.keys(x) : []);

/**
 * What moved between two censuses, key by key: `added`, `removed`, and `changed`
 * for an id present in both whose VALUE differs (a panel's stage, a format's
 * version) — which the first `summarise` could not see at all, since it compared
 * keys only and printed "(shape changed)".
 */
export function surfaceDiff(before, after) {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  const sections = [];
  for (const key of keys) {
    const a = before?.[key];
    const b = after?.[key];
    const was = new Set(idsOf(a));
    const now = new Set(idsOf(b));
    const added = [...now].filter((x) => !was.has(x)).sort();
    const removed = [...was].filter((x) => !now.has(x)).sort();
    const changed = [];
    const valued = (x) => x && typeof x === "object" && !Array.isArray(x);
    if (valued(a) && valued(b)) {
      for (const id of [...now].filter((x) => was.has(x)).sort()) {
        if (JSON.stringify(a[id]) !== JSON.stringify(b[id])) changed.push({ id, from: a[id], to: b[id] });
      }
    }
    if (added.length || removed.length || changed.length) sections.push({ key, added, removed, changed });
  }
  return { sections, removals: sections.reduce((n, s) => n + s.removed.length, 0) };
}

/**
 * The report `release.mjs` prints. Every id is listed — this is what a person
 * writes the changelog from, and `(+40)` is not something anyone can write from.
 * ⚠ Removals FIRST and in capitals: they are the lines a reader must not skim.
 */
export function surfaceReport(diff, since) {
  if (!diff.sections.length) return `  Public surface unchanged since ${since}.`;
  const lines = [`  Public surface changed since ${since}:`];
  for (const s of diff.sections) {
    if (s.removed.length) lines.push(`    − REMOVED ${s.key} (${s.removed.length}): ${s.removed.join(", ")}`);
  }
  for (const s of diff.sections) {
    if (s.added.length) lines.push(`    + ${s.key} (${s.added.length}): ${s.added.join(", ")}`);
    for (const c of s.changed) lines.push(`    ~ ${s.key}.${c.id}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`);
  }
  return lines.join("\n");
}

/** The notes under `## Unreleased` ▸ `### Removed`, with release.mjs's own filter for what counts as a note. */
export function unreleasedRemovedNotes(changelog) {
  const unreleased = changelog.split(/^## Unreleased\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const removed = unreleased.split(/^### Removed\s*$/m)[1]?.split(/^(?:#{1,4}\s|-{3,}\s*$)/m)[0] ?? "";
  return removed
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && /\w/.test(l))
    .join("\n");
}

/** Why a release is refused over a surface REMOVAL, or `""`. See the section comment above. */
export function surfaceRemovalRefusal(diff, changelog) {
  if (!diff.removals) return "";
  if (unreleasedRemovedNotes(changelog)) return "";
  return (
    `the public surface LOST ${diff.removals} entr${diff.removals === 1 ? "y" : "ies"} (listed above), ` +
    "and CHANGELOG.md's ## Unreleased has nothing under ### Removed"
  );
}

/**
 * ## ⚠⚠⚠ THE FILES A RELEASE WRITES — AND ONLY THESE ARE COMMITTED
 *
 * `release.mjs` committed with `git add -A`. `CLAUDE.md` forbids that in this
 * working tree, because one `git add -A` swallowed another session's in-flight
 * file into an unrelated commit. Step 1 refuses a dirty tree, but the steps
 * after it run the whole test suite and a surface census for MINUTES before the
 * commit, and anything written in that window would have become part of a
 * tagged release. Found 2026-09-13 while preparing the first public beta.
 *
 * Measured against every writer the release runs, not guessed:
 *   step 5  `npm run surface`        → surface.json
 *   step 7  release.mjs              → version.json, CHANGELOG.md
 *   step 7  tools/version-sync.mjs   → package.json, src-tauri/tauri.conf.json,
 *                                      src-tauri/Cargo.toml, src/version.ts,
 *                                      .devenv/viewport.env (only if it exists)
 * ⚠ If a release step gains a writer, add its file here — or the release will
 * refuse to commit it, which is the safe direction to be wrong in.
 */
export const RELEASE_WRITES = [
  "version.json",
  "CHANGELOG.md",
  "surface.json",
  "package.json",
  "src-tauri/tauri.conf.json",
  "src-tauri/Cargo.toml",
  "src-tauri/Cargo.lock",
  "src/version.ts",
  ".devenv/viewport.env",
];

/**
 * Paths changed in a `git status --porcelain -z` output.
 *
 * ⚠ `-z`, not plain porcelain: plain porcelain QUOTES a path containing a space,
 * and this checkout's own path has one. NUL-separated entries are `XY path`; a
 * rename or copy (`R`/`C` in X) is followed by one more entry, the ORIGINAL path,
 * and both count as changed.
 */
export function porcelainPaths(statusZ) {
  const parts = statusZ.split("\0");
  const out = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    out.push(entry.slice(3));
    if (xy[0] === "R" || xy[0] === "C") {
      if (parts[i + 1]) out.push(parts[i + 1]);
      i++;
    }
  }
  return out;
}

/**
 * What to stage for the release commit, and what must stop it.
 * `unexpected` non-empty means REFUSE: something the release did not write changed
 * while it ran.
 */
export function releaseStaging(statusZ, allowed = RELEASE_WRITES) {
  const changed = [...new Set(porcelainPaths(statusZ))];
  return {
    stage: changed.filter((p) => allowed.includes(p)),
    unexpected: changed.filter((p) => !allowed.includes(p)),
  };
}

/**
 * ## ⚠⚠⚠ A RELEASE REFUSES MISSING FIXTURES — BECAUSE THE SUITE NO LONGER DOES
 *
 * Until 2026-09-14, eighteen redaction tests FAILED with ENOENT wherever
 * `BB_textpad`/`BB_dashes`/`BB_image` were absent, and `release.mjs` refuses a
 * failing suite — so a machine without the fixtures could not cut a release.
 * **That enforcement was an accident**, and it went away the day those tests were
 * made to skip properly (for CI). A skipped test and a passing one are the same
 * exit code, so `npm test` alone would now let a release through with the
 * redaction interop tests never having run.
 * ▶ So the release asks the fixture registry directly (`FIXTURES` in
 * `src/engine/testing/fixtures.ts`, read through a subprocess — this file runs
 * under bare node and cannot import TypeScript) and refuses on any absence.
 *
 * @param {string[]} missing  paths `missingFixtures()` reported
 * @param {string} fixtureDir the directory they were looked for in
 * @returns {string | null}   the refusal, or null when every fixture is present
 */
export function missingFixturesRefusal(missing, fixtureDir) {
  if (!Array.isArray(missing)) throw new Error("missingFixturesRefusal: expected the list missingFixtures() printed");
  if (missing.length === 0) return null;
  const shown = missing.slice(0, 8).map((m) => `    ${m}`).join("\n");
  const more = missing.length > 8 ? `\n    … and ${missing.length - 8} more` : "";
  return (
    `${missing.length} registered fixture(s) are absent from ${fixtureDir}/ — the tests that read them SKIP, ` +
    `and a skip passes npm test:\n${shown}${more}\n` +
    "  Put them there, or set AMED_FIXTURES to a directory that has them. There is no override."
  );
}

/**
 * ## Is this version released, and when was this binary built?
 *
 * Owner's call, 2026-09-14. `VERSION.full` read `0.7.0 B1 (012cae9+, 2026-08-18)`,
 * and 2026-08-18 was `releasedOn`'s PLACEHOLDER: nothing was released that day,
 * and 0.7.0 B1 has never been released at all. A bug report quoting it pointed at
 * a date that means nothing.
 *
 * ⚠⚠ **ONE MECHANISM FOR THE FAMILY (2026-09-14).** Redline first answered this with
 * `aboutDate`, a STRING. The licence module then gained `BuildInfo.builtOn` and
 * `isReleased` (amalgative-support 1b2710a) and renders "Built"/"Released" itself —
 * two mechanisms for one fact, which the Sequence session caught. The owner ruled
 * that each app syncs the module; this returns the module's two FACTS, and
 * `VERSION.full`'s date is derived from the same two, so About and a bug report
 * cannot disagree.
 *
 * ⚠⚠ "Released" is read from `CHANGELOG.md`, NOT from a git tag. `release.mjs`
 * writes the heading `## <display> — <releasedOn>` IN the release commit, so the
 * answer travels with the tree — and CI checks out a shallow clone with no tags,
 * where a tag lookup would call every release build "unreleased".
 * ⚠⚠ The heading may name the version as DISPLAY or CANONICAL (`0.5.0 B2` or
 * `0.5.0-beta.2`): Sequence's released heading is canonical, and a display-only
 * match read it as unreleased — found by the Sequence session. A heading whose date
 * is the literal word `unreleased` is a DIFFERENT fact from no heading, so it is
 * reported as such rather than falling out of a failed match.
 * ⚠ Display only. `releasedOn` still starts the beta expiry clock either way.
 *
 * @param {string} changelog  CHANGELOG.md's text
 * @param {{version: string, channel: string, counter?: number, releasedOn: string}} v  version.json
 * @param {string} today  YYYY-MM-DD, passed in — the BUILD date
 * @returns {{isReleased: boolean, builtOn: string, heading: "released" | "marked-unreleased" | "none", dateText: string}}
 */
export function releaseFacts(changelog, v, today) {
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = `(?:${esc(displayOf(v))}|${esc(canonicalOf(v))})`;
  const lines = [...changelog.matchAll(new RegExp(`^## ${names} — (\\S+)\\s*$`, "gm"))].map((m) => m[1]);
  const isReleased = lines.includes(v.releasedOn);
  const heading = isReleased ? "released" : lines.some((d) => /^unreleased$/i.test(d)) ? "marked-unreleased" : "none";
  return { isReleased, builtOn: today, heading, dateText: isReleased ? v.releasedOn : `built ${today}` };
}

/**
 * ## The updater key a release will ship — refused unless it is Redline's own
 *
 * ⚠⚠ Every build trusts exactly ONE public key, baked in at build time. Draft shipped
 * builds trusting a DEVELOPMENT key whose private half was never backed up
 * (fingerprint `a9844c6847878b4a`) and had to pull them from dl.amalgative.com
 * (2026-09-14). Redline's key was generated by `tools/setup-signing-key.sh` the same
 * day; owner's call: Redline has its OWN key, never Draft's.
 *
 * The fingerprint is `sha256(pubkey string).hex.slice(0, 16)` — Draft's convention.
 *
 * @param {{bundle?: {createUpdaterArtifacts?: unknown}, plugins?: {updater?: {pubkey?: string, endpoints?: string[]}}}} conf  tauri.conf.json
 * @param {(s: string) => string} fingerprint
 * @returns {string | null}  why the release is refused, or null
 */
export const FOREIGN_UPDATER_KEYS = {
  a9844c6847878b4a: "Draft's DEVELOPMENT key (its private half was never backed up)",
  "769e6e556f428029": "Draft's release key — Redline signs with its own",
};
export function updaterKeyRefusal(conf, fingerprint) {
  const pk = conf?.plugins?.updater?.pubkey ?? "";
  if (!pk) return "tauri.conf.json has no plugins.updater.pubkey — run tools/setup-signing-key.sh";
  const fp = fingerprint(pk);
  if (fp in FOREIGN_UPDATER_KEYS) return `the updater pubkey is ${FOREIGN_UPDATER_KEYS[fp]} (fingerprint ${fp})`;
  if (conf?.bundle?.createUpdaterArtifacts !== true) {
    return "bundle.createUpdaterArtifacts is not true — the build would not sign, and installed copies could never update to it";
  }
  if (!(conf?.plugins?.updater?.endpoints ?? []).length) return "plugins.updater.endpoints is empty — installed builds would have nowhere to look";
  return null;
}

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  BUMPS,
  STUDIO_TIME_ZONE,
  buildPredatesRelease,
  endpointForChannel,
  expiryRefusal,
  feedsFor,
  localDate,
  FOREIGN_UPDATER_KEYS,
  updaterKeyRefusal,
  canonicalOf,
  displayOf,
  changelogNotes,
  DRAFT_MARKER,
  missingFixturesRefusal,
  planRelease,
  porcelainPaths,
  releaseFacts,
  RELEASE_WRITES,
  releaseStaging,
  surfaceDiff,
  surfaceRemovalRefusal,
  surfaceReport,
  unreleasedIsDraft,
  unreleasedRemovedNotes,
  type VersionFile,
} from "../../../tools/releasePlan.mjs";
import { BB_DASHES, BB_TEXTPAD, FIXTURE_DIR } from "./fixtures.ts";

/**
 * `tools/releasePlan.mjs` — the arithmetic `release.mjs` cuts a release with,
 * and its two refusals. Pure, so this runs without cutting anything.
 *
 * ⚠ Written 2026-09-13 when `first` was added to release `0.7.0 B1` — a version
 * set and never released. Every bump that already existed is pinned first, so
 * lifting the switch out of `release.mjs` cannot have changed what it cuts.
 */

const TODAY = "2026-09-13";
const beta1: VersionFile = { version: "0.7.0", channel: "beta", counter: 1, releasedOn: "2026-08-18" };
const cut = (v: VersionFile, bump: string, tags: string[] = []) => planRelease(v, bump, tags, TODAY);

/*
 * ⚠⚠⚠ THE COUNTER-LESS SCHEME — owner, 2026-09-14: "0.5.0 b then 0.5.1 b, etc not b1,
 * b2, b3". From the published legacy 0.7.0 B1 (which still carries `counter`), every
 * bump drops the counter; `beta` on a beta is REFUSED (use patch).
 */
test("⚠⚠⚠ every bump from 0.7.0 B1 cuts the counter-less name — and `beta` on a beta is refused", () => {
  const table: [string, string, string][] = [
    ["major", "1.0.0-beta", "1.0.0 B"],
    ["minor", "0.8.0-beta", "0.8.0 B"],
    ["patch", "0.7.1-beta", "0.7.1 B"],
    /* ⚠⚠ 0.7.0 is TAGGED, so a channel change moves the patch — or no installed 0.7.0 B1
       would ever be offered the RC or the release (the updater compares plain numbers). */
    ["rc", "0.7.1-rc", "0.7.1 RC"],
    ["release", "0.7.1", "0.7.1 R"],
  ];
  /* SIZE FIRST — every bump except `first` (tested below) and `beta` (refused here). */
  assert.equal(table.length, BUMPS.length - 2, "the table no longer covers every bump");
  for (const [bump, want, wantDisplay] of table) {
    const { from, to, next, toDisplay } = cut(beta1, bump, ["v0.7.0-beta.1"]);
    assert.equal(from, "0.7.0-beta.1", "the published legacy version keeps its name");
    assert.equal(to, want, `${bump}: 0.7.0-beta.1 → ${to}, expected ${want}`);
    assert.equal(toDisplay, wantDisplay, `${bump}: display`);
    assert.equal("counter" in next, false, `${bump} carried the counter forward`);
    assert.equal(next.releasedOn, TODAY, `${bump} did not stamp releasedOn`);
  }
  assert.throws(() => cut(beta1, "beta", ["v0.7.0-beta.1"]), /Use "patch" \(→ 0\.7\.1 B\)/);
});

test("⚠ the ladder as it is really cut — every step TAGGED before the next, so every step is a higher number", () => {
  /* Tags accumulate exactly as release.mjs would leave them. */
  const tags = ["v0.7.0-beta.1"];
  const step = (v: VersionFile, bump: string) => {
    const r = cut(v, bump, [...tags]);
    tags.push(`v${r.to}`);
    return r;
  };
  const p1 = step(beta1, "patch");
  assert.equal(p1.toDisplay, "0.7.1 B");
  const p2 = step(p1.next, "patch");
  assert.equal(p2.toDisplay, "0.7.2 B");
  assert.equal(p2.to, "0.7.2-beta", "the TAG form has no counter either");
  const one = step(p2.next, "major");
  assert.equal(one.toDisplay, "1.0.0 B");
  const rc = step(one.next, "rc");
  assert.equal(rc.to, "1.0.1-rc", "1.0.0 B is installed, so the RC must be a higher number");
  assert.throws(() => cut(rc.next, "rc", [...tags]), /use "patch"/);
  const r = step(rc.next, "release");
  assert.equal(r.to, "1.0.2", "1.0.1 RC is installed, so the release must be a higher number");
  assert.equal(r.toDisplay, "1.0.2 R");
  /* SIZE FIRST, then the property the rule exists for: strictly increasing numbers. */
  const nums = [p1, p2, one, rc, r].map((x) => x.next.version.split(".").map(Number));
  assert.equal(nums.length, 5);
  for (let i = 1; i < nums.length; i++) {
    const [a, b] = [nums[i - 1], nums[i]];
    assert.ok(b[0] > a[0] || (b[0] === a[0] && (b[1] > a[1] || (b[1] === a[1] && b[2] > a[2]))), `step ${i}: ${a.join(".")} → ${b.join(".")} is not higher`);
  }
});

test("⚠ a channel change on a number NOBODY has keeps it — the rule moves only a shipped number", () => {
  const fresh: VersionFile = { version: "1.0.0", channel: "beta", releasedOn: "2026-09-01" };
  const tags = ["v0.9.3-beta", "v10.0.0", "v1.0.0-beta"];
  /* ⚠ The near-misses are the point: 10.0.0 and 0.9.3 are not 1.0.0. */
  assert.equal(cut(fresh, "rc", ["v0.9.3-beta", "v10.0.0"]).to, "1.0.0-rc");
  assert.equal(cut(fresh, "release", ["v0.9.3-beta", "v10.0.0"]).to, "1.0.0");
  /* …and one tag of 1.0.0 in ANY channel is enough to move it. */
  assert.equal(cut(fresh, "release", tags).to, "1.0.1");
  assert.equal(cut({ ...fresh, channel: "rc" }, "beta", ["v1.0.0-rc"]).to, "1.0.1-beta");
});

test("⚠⚠ feeds: a build reaches its own channel's installs and every LESS stable one, never a more stable one", () => {
  assert.deepEqual(feedsFor("beta"), ["beta"]);
  assert.deepEqual(feedsFor("rc"), ["beta", "rc"]);
  assert.deepEqual(feedsFor("release"), ["beta", "rc", "release"]);
  assert.deepEqual(feedsFor("dev"), ["dev"]);
});

test("⚠ the endpoint follows the channel — only the channel segment moves", () => {
  const upd = "https://github.com/amalgative/Redline/releases/download/updates-beta/{{target}}-{{arch}}.json";
  assert.equal(endpointForChannel(upd, "rc"), "https://github.com/amalgative/Redline/releases/download/updates-rc/{{target}}-{{arch}}.json");
  assert.equal(endpointForChannel(upd, "release"), "https://github.com/amalgative/Redline/releases/download/updates-release/{{target}}-{{arch}}.json");
  assert.equal(endpointForChannel(upd, "beta"), upd);
  const gh = "https://github.com/amalgative/Redline/releases/download/feed-beta/{{target}}-{{arch}}.json";
  assert.equal(endpointForChannel(gh, "rc"), "https://github.com/amalgative/Redline/releases/download/feed-rc/{{target}}-{{arch}}.json");
  assert.equal(endpointForChannel(gh, "release"), "https://github.com/amalgative/Redline/releases/download/feed-release/{{target}}-{{arch}}.json");
  assert.equal(endpointForChannel(gh, "beta"), gh);
  const ep = "https://dl.amalgative.com/redline/beta/{{target}}-{{arch}}.json";
  assert.equal(endpointForChannel(ep, "rc"), "https://dl.amalgative.com/redline/rc/{{target}}-{{arch}}.json");
  assert.equal(endpointForChannel(ep, "release"), "https://dl.amalgative.com/redline/release/{{target}}-{{arch}}.json");
  assert.equal(endpointForChannel(ep, "beta"), ep);
  /* A shape it does not recognise is left alone, for updaterConfig.test.ts to judge. */
  const odd = "https://example.com/feed.json";
  assert.equal(endpointForChannel(odd, "rc"), odd);
});

test("⚠⚠⚠ first: the CURRENT version, unchanged, with today's releasedOn — while no v* tag exists", () => {
  const { from, to, next } = cut(beta1, "first", []);
  assert.equal(to, "0.7.0-beta.1", "first moved the version");
  assert.equal(from, to);
  assert.equal(next.releasedOn, TODAY, "first did not stamp releasedOn — the expiry clock would never start");
  assert.equal(next.counter, 1);
  assert.equal(next.channel, "beta");
});

test("⚠⚠⚠ first is REFUSED once any v* tag exists — a published version is never re-cut", () => {
  assert.throws(() => cut(beta1, "first", ["v0.7.0-beta.1"]), /release tag\(s\) already exist/);
  /* ⚠ ANY tag, not only the current version's — "first" after 0.7.0 B1 shipped
     would re-date whatever the file says now. */
  assert.throws(() => cut(beta1, "first", ["v0.5.0-beta.3"]), /already exist/);
});

test("⚠ first refuses the dev channel, and unknown bumps and bad dates are refused", () => {
  assert.throws(() => cut({ ...beta1, channel: "dev" }, "first", []), /dev channel/);
  assert.throws(() => cut(beta1, "hotfix"), /unknown bump/);
  assert.throws(() => planRelease(beta1, "beta", [], "13/09/2026"), /YYYY-MM-DD/);
});

test("⚠⚠⚠ a DRAFTED changelog is refused while it carries the marker — the empty-notes check cannot see it", () => {
  const drafted = `# Changelog\n\n## Unreleased\n\n> ${DRAFT_MARKER}\n\n### Added\n\n- Real sentences.\n\n---\n\n## 0.7.0 B1 — unreleased\n`;
  const edited = drafted.replace(`> ${DRAFT_MARKER}\n\n`, "");
  assert.equal(unreleasedIsDraft(drafted), true, "a draft with the marker was not caught");
  assert.equal(unreleasedIsDraft(edited), false, "an edited changelog is still reported as a draft");
  /* ⚠ The marker in an OLDER, already-released section must not block a new release. */
  const markerElsewhere = `# Changelog\n\n## Unreleased\n\n- Real.\n\n## 0.6.0 B1 — 2026-01-01\n\n> ${DRAFT_MARKER}\n`;
  assert.equal(unreleasedIsDraft(markerElsewhere), false, "the marker in a released section blocked a new release");
});

/**
 * ⚠⚠⚠ THE RELEASE COMMIT STAGES ONLY WHAT THE RELEASE WROTE.
 *
 * Driven against REAL `git status --porcelain -z` output from a throwaway
 * repository, not strings typed to match what the parser expects — a parser
 * tested only against its author's idea of the format agrees with itself by
 * construction. The repo holds exactly the cases that break naive parsing: a path
 * with a SPACE (plain porcelain would quote it), a RENAME (two NUL entries), and an
 * UNTRACKED file (`??`).
 */
function realStatus(): { statusZ: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "amed-release-staging-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "t@example.invalid");
  git("config", "user.name", "t");
  mkdirSync(join(dir, "src-tauri"));
  mkdirSync(join(dir, "notes dir"));
  for (const f of ["version.json", "CHANGELOG.md", "src-tauri/Cargo.toml", "notes dir/old name.md", "keep.txt"]) {
    writeFileSync(join(dir, f), "before\n");
  }
  git("add", "-A");
  git("commit", "-qm", "base");
  /* what a release writes */
  writeFileSync(join(dir, "version.json"), "after\n");
  writeFileSync(join(dir, "CHANGELOG.md"), "after\n");
  writeFileSync(join(dir, "src-tauri/Cargo.toml"), "after\n");
  /* what ANOTHER session writes while the release runs */
  writeFileSync(join(dir, "keep.txt"), "someone else\n");
  writeFileSync(join(dir, "stray new file.txt"), "untracked\n");
  renameSync(join(dir, "notes dir/old name.md"), join(dir, "notes dir/new name.md"));
  git("add", "-A", "--", "notes dir"); // make git SEE the rename as a rename
  return { statusZ: git("status", "--porcelain", "-z"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("⚠⚠⚠ release staging: only the release's writes are staged, everything else REFUSES — real git output", () => {
  const { statusZ, cleanup } = realStatus();
  try {
    const paths = porcelainPaths(statusZ);
    /* SIZE FIRST — an empty parse would make both assertions below vacuous. */
    assert.ok(paths.length >= 6, `parsed only ${paths.length} paths from real git output: ${JSON.stringify(statusZ)}`);
    assert.ok(paths.includes("stray new file.txt"), `a path with a SPACE was not parsed intact: ${JSON.stringify(paths)}`);
    assert.ok(paths.includes("notes dir/new name.md") && paths.includes("notes dir/old name.md"), `a rename did not yield both paths: ${JSON.stringify(paths)}`);

    const { stage, unexpected } = releaseStaging(statusZ);
    assert.deepEqual([...stage].sort(), ["CHANGELOG.md", "src-tauri/Cargo.toml", "version.json"], "staged something the release did not write, or missed one it did");
    for (const f of ["keep.txt", "stray new file.txt", "notes dir/new name.md"]) {
      assert.ok(unexpected.includes(f), `⚠⚠⚠ ${f} changed during the release and would have been COMMITTED into it`);
    }
  } finally {
    cleanup();
  }
});

test("⚠ a release that wrote only its own files stages them and refuses nothing", () => {
  const z = " M version.json\0 M CHANGELOG.md\0 M src/version.ts\0";
  const { stage, unexpected } = releaseStaging(z);
  assert.deepEqual(unexpected, []);
  assert.equal(stage.length, 3);
  assert.ok(RELEASE_WRITES.includes("surface.json") && RELEASE_WRITES.includes("src/version.ts"), "a known release writer is missing from RELEASE_WRITES");
  /* ⚠ version-sync writes this crate's Cargo.lock entry since 0.7.1 B — unlisted, the release would refuse its own write. */
  assert.ok(RELEASE_WRITES.includes("src-tauri/Cargo.lock"), "version-sync writes src-tauri/Cargo.lock, so the release must stage it");
});

/**
 * ⚠⚠ A VERSION'S TWO NAMES, DEFINED ONCE. `version-sync.mjs` and `release.mjs` both
 * import them now; before 2026-09-13 there were two copies of `canonical`, and they had
 * drifted on a missing `counter`.
 */
test("⚠⚠ canonical and display, on every channel — the names testers and tags use", () => {
  const cases: [VersionFile, string, string][] = [
    [{ version: "0.7.1", channel: "beta" }, "0.7.1-beta", "0.7.1 B"],
    [{ version: "1.0.0", channel: "rc" }, "1.0.0-rc", "1.0.0 RC"],
    [{ version: "1.0.0", channel: "release" }, "1.0.0", "1.0.0 R"],
    [{ version: "0.7.0", channel: "dev" }, "0.7.0-dev", "0.7.0 D"],
    // ⚠ LEGACY — a version.json that still carries a counter keeps its published name.
    [{ version: "0.7.0", channel: "beta", counter: 1 }, "0.7.0-beta.1", "0.7.0 B1"],
    [{ version: "1.0.0", channel: "rc", counter: 2 }, "1.0.0-rc.2", "1.0.0 RC2"],
  ];
  for (const [v, canonical, display] of cases) {
    assert.equal(canonicalOf(v), canonical, `${v.channel}: canonical`);
    assert.equal(displayOf(v), display, `${v.channel}: display`);
  }
});

test("⚠⚠⚠ a version.json with NO counter has no counter in its names — REVERSED 2026-09-14 (it used to mean counter 1)", () => {
  const noCounter: VersionFile = { version: "0.7.1", channel: "beta" };
  assert.equal(canonicalOf(noCounter), "0.7.1-beta", "never `0.7.1-beta.undefined` — and no longer `.1`");
  assert.equal(displayOf(noCounter), "0.7.1 B");
});

test("⚠⚠ localDate is the STUDIO's calendar (Los Angeles) on every machine — a Pacific evening is still today, even on a UTC runner", () => {
  /* PINNED UTC instants, so the answer cannot depend on this machine's zone or the time of day. */
  assert.equal(STUDIO_TIME_ZONE, "America/Los_Angeles");
  assert.equal(localDate(new Date("2026-09-15T00:13:00Z")), "2026-09-14", "17:13 PDT on the 14th — UTC says the 15th");
  assert.equal(localDate(new Date("2026-09-15T06:59:00Z")), "2026-09-14", "23:59 PDT");
  assert.equal(localDate(new Date("2026-09-15T07:00:00Z")), "2026-09-15", "00:00 PDT — the day turns here, not at UTC midnight");
  assert.equal(localDate(new Date("2026-01-01T07:59:00Z")), "2025-12-31", "PST (winter, -8): 23:59 on New Year's Eve");
  assert.equal(localDate(new Date("2026-01-01T08:00:00Z")), "2026-01-01", "…and midnight");
  assert.match(localDate(), /^\d{4}-\d{2}-\d{2}$/);
});

test("⚠⚠ the zone really is pinned — the same instant gives the same date whatever TZ the process runs in", () => {
  const code = 'import { localDate } from "./tools/releasePlan.mjs"; console.log(localDate(new Date("2026-09-15T03:00:00Z")));';
  const zones = ["UTC", "Pacific/Kiritimati", "Etc/GMT+12", "America/Los_Angeles"];
  const got = zones.map((tz) => execFileSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: { ...process.env, TZ: tz } }).trim());
  /* SIZE FIRST, then every one. */
  assert.equal(got.length, 4);
  assert.deepEqual(got, ["2026-09-14", "2026-09-14", "2026-09-14", "2026-09-14"], JSON.stringify(Object.fromEntries(zones.map((z, i) => [z, got[i]]))));
});

test("⚠⚠ a build a day 'before' its release is two zones, not a wrong clock — two days is a wrong clock", () => {
  /* PINNED strings, never the clock: the bug this guards was time-of-day dependent. */
  assert.equal(buildPredatesRelease("2026-09-14", "2026-09-14"), false, "same day");
  assert.equal(buildPredatesRelease("2026-09-15", "2026-09-14"), false, "after");
  assert.equal(buildPredatesRelease("2026-09-14", "2026-09-15"), false, "cut at 18:00 Pacific on a UTC host, built at 18:30 Pacific");
  assert.equal(buildPredatesRelease("2026-08-31", "2026-09-01"), false, "…across a month boundary");
  assert.equal(buildPredatesRelease("2025-12-31", "2026-01-01"), false, "…across a year boundary");
  /* The known negatives, so the fix cannot be "delete the check". */
  assert.equal(buildPredatesRelease("2026-09-13", "2026-09-15"), true, "two days behind is a clock");
  assert.equal(buildPredatesRelease("2026-08-30", "2026-09-01"), true, "…across a month boundary too");
});

test("⛔⛔ builds do not expire — an expiryDays or betaWave key is REFUSED by name, not ignored", () => {
  const base = { version: "0.7.6", channel: "beta", releasedOn: "2026-10-20" };
  assert.equal(expiryRefusal(base), "", "an open product's version.json carries neither key");
  for (const key of ["expiryDays", "betaWave"]) {
    for (const value of [120, null, 1]) {
      assert.match(expiryRefusal({ ...base, [key]: value }), new RegExp(`version\\.json has ${key}, but Redline's builds do not expire`), `${key}: ${value} was accepted`);
    }
  }
  /* …and the real file passes, and the generated version.ts carries no expiry. */
  assert.equal(expiryRefusal(JSON.parse(readFileSync("version.json", "utf8"))), "");
  assert.doesNotMatch(readFileSync("src/version.ts", "utf8"), /EXPIRES_AT_MS|expiryDays|betaWave/);
});

test("⚠ the changelog heading reads what the app shows — `first` on 0.7.0 B1 is `0.7.0 B1`", () => {
  const { to, toDisplay } = cut(beta1, "first", []);
  assert.equal(to, "0.7.0-beta.1", "the TAG form must stay canonical — tags have to sort");
  assert.equal(toDisplay, "0.7.0 B1", "the HEADING form is not what the About box shows");
});

test("⚠⚠ the GENERATED src/version.ts agrees with the one definition — version-sync is actually using it", () => {
  const v = JSON.parse(readFileSync("version.json", "utf8")) as VersionFile;
  const ts = readFileSync("src/version.ts", "utf8");
  const canonical = /canonical:\s*"([^"]+)"/.exec(ts)?.[1];
  const display = /display:\s*"([^"]+)"/.exec(ts)?.[1];
  /* SIZE FIRST — a regex that matched nothing would compare undefined to undefined. */
  assert.ok(canonical && display, "could not read canonical/display out of src/version.ts — its shape changed");
  assert.equal(canonical, canonicalOf(v), "src/version.ts canonical disagrees with releasePlan — run npm run version:sync");
  assert.equal(display, displayOf(v), "src/version.ts display disagrees with releasePlan — run npm run version:sync");
});

test("⚠⚠⚠ a release REFUSES while any fixture is absent — the suite stopped doing it when those tests learned to skip", () => {
  assert.equal(missingFixturesRefusal([], "fixtures"), null, "every fixture present must not refuse");
  const r = missingFixturesRefusal([BB_TEXTPAD, BB_DASHES], FIXTURE_DIR);
  assert.ok(r, "two absent fixtures did not refuse");
  assert.match(r, /2 registered fixture/);
  assert.match(r, /BB_textpad\.pdf/);
  assert.match(r, /AMED_FIXTURES/, "the refusal must say how to satisfy it");
  assert.throws(() => missingFixturesRefusal(undefined as unknown as string[], "fixtures"), /expected the list/, "a probe that printed nothing must not read as 'nothing missing'");
});

test("⚠⚠ release.mjs actually CALLS it, before the gate's receipt is read — a helper nothing calls guards nothing", () => {
  const src = readFileSync("tools/release.mjs", "utf8");
  const call = src.indexOf("missingFixturesRefusal(missing");
  // ⚠ The step used to RUN `npm test`. Since 2026-10-06 (owner) it reads the local gate's
  // receipt instead — `npm run gate` is the suite, the build, the audit and the Rust half.
  const gate = src.indexOf("receiptRefusal(receipt");
  const dryExit = src.indexOf("release: DRY RUN — every check passed");
  assert.ok(call > 0, "release.mjs does not call missingFixturesRefusal");
  assert.ok(gate > 0, "release.mjs does not read the gate receipt — nothing stands between a red suite and a cut");
  // ⚠ Calling it is not obeying it. A mutant that kept the call and dropped the refusal
  // (`if (false) fail(…)`) SURVIVED the first version of this test.
  assert.match(src.slice(gate, gate + 260), /\n\s*if \(refusal\) fail\(refusal,/, "release.mjs asks for the gate's verdict and then cuts whatever it says");
  assert.ok(call < gate, "the fixture refusal must come BEFORE the receipt is trusted");
  assert.ok(gate < dryExit, "the receipt must be checked in a DRY RUN too — before the dry-run exit, not after it");
  assert.ok(!src.includes('run("npm", ["test"]'), "release.mjs runs the suite itself again — then which result is the cut based on, that one or the receipt's?");
  // ⚠ The receipt is judged against the siblings AS THEY ARE NOW (2026-10-07): the gate's
  // drift tests read other repos, and a receipt taken before one of them moved is a pass on a
  // question nobody is asking any more.
  assert.match(src.slice(gate, gate + 140), /siblings: siblingsNow, recheck \}/, "release.mjs does not tell receiptRefusal where the siblings are now, or what the re-run found — a moved sibling cannot refuse the cut");
  // ⚠ A moved sibling is answered by RE-RUNNING the tests that read it, and the answer must
  // be the real run's: a `recheck` built any other way would let every moved sibling through.
  const rerun = src.indexOf("recheck = recheckSiblingTests(process.cwd());");
  assert.ok(rerun > 0 && rerun < gate, "release.mjs does not re-run the sibling-reading tests before judging the receipt");
  assert.equal(src.split("recheck = ").length - 1, 2, "`recheck` is assigned somewhere besides its null start and the real re-run");
  assert.match(src, /let recheck = null;/, "`recheck` must start as null — 'nobody re-ran them' is a refusal, not a pass");
  assert.ok(src.indexOf("readSiblings(process.cwd(), { fetch: true })") > 0 && src.indexOf("readSiblings(process.cwd(), { fetch: true })") < gate, "the siblings must be FETCHED and read before the receipt is judged");
  // ⚠ And the mutations start AFTER it: nothing is written before the gate has vouched.
  assert.ok(gate < src.indexOf('writeFileSync("version.json"'), "the version is written before the gate's receipt is checked");
});

test("⚠⚠ About shows the BUILD date until this version is released, then the release date", () => {
  const v = { version: "0.7.0", channel: "beta", counter: 1, releasedOn: "2026-08-18" };
  const date = (log: string) => releaseFacts(log, v, TODAY).dateText;
  const unreleased = "# Changelog\n\n## Unreleased\n\n- things\n";
  assert.equal(date(unreleased), `built ${TODAY}`, "a never-released version must not show its placeholder releasedOn");
  /* exactly the heading release.mjs writes */
  const released = `# Changelog\n\n## Unreleased\n\n---\n\n## 0.7.0 B1 — 2026-08-18\n\n- things\n`;
  assert.equal(date(released), "2026-08-18");
  /* ⚠ an OLDER release of a different version, or this version with a different date, is not this release */
  assert.equal(date("## 0.6.0 B1 — 2026-08-18\n"), `built ${TODAY}`);
  assert.equal(date("## 0.7.0 B1 — 2026-07-01\n"), `built ${TODAY}`, "a stale heading must not vouch for today's releasedOn");
  assert.equal(date("## 0.7.0 B12 — 2026-08-18\n"), `built ${TODAY}`, "B1 must not match B12");
});

test("⚠⚠ the module's facts: isReleased + builtOn, and the heading may be CANONICAL — Sequence's released heading", () => {
  const v = { version: "0.7.0", channel: "beta", counter: 1, releasedOn: "2026-08-18" };
  assert.deepEqual(releaseFacts("## 0.7.0 B1 — 2026-08-18\n", v, TODAY), { isReleased: true, builtOn: TODAY, heading: "released", dateText: "2026-08-18" });
  /* ⚠⚠ Sequence writes `## 0.5.0-beta.2 — 2026-08-27` — a display-only match called it unreleased */
  const seq = { version: "0.5.0", channel: "beta", counter: 2, releasedOn: "2026-08-27" };
  assert.equal(releaseFacts("## Unreleased\n## 0.5.0-beta.2 — 2026-08-27\n## 0.5.0 B1 — unreleased\n", seq, TODAY).isReleased, true);
  /* a literal `unreleased` date is its OWN answer, not a failed match */
  const b1 = { version: "0.5.0", channel: "beta", counter: 1, releasedOn: "2026-08-18" };
  assert.deepEqual(releaseFacts("## 0.5.0 B1 — unreleased\n", b1, TODAY), { isReleased: false, builtOn: TODAY, heading: "marked-unreleased", dateText: `built ${TODAY}` });
  assert.equal(releaseFacts("## Unreleased\n", b1, TODAY).heading, "none");
  /* ⚠⚠ Forms REDLINE never writes, carried here so agreement is a guarantee, not a snapshot
     (Draft PM 61, 2026-09-14: Draft's two wrong answers were latent because its CHANGELOG
     only ever met "## Unreleased"). Capitalised, in canonical form: */
  assert.deepEqual(releaseFacts("## 0.5.0-beta.1 — Unreleased\n", b1, TODAY), { isReleased: false, builtOn: TODAY, heading: "marked-unreleased", dateText: `built ${TODAY}` });
  /* a DIFFERENT version's release heading must not make this build released (the control) */
  assert.equal(releaseFacts("## 0.4.0-beta.1 — 2026-08-18\n## 0.4.0 B1 — 2026-08-18\n", b1, TODAY).isReleased, false);
  /* ⚠ canonical must not over-match either: beta.1 is not beta.12 */
  assert.equal(releaseFacts("## 0.7.0-beta.12 — 2026-08-18\n", v, TODAY).isReleased, false);
});

test("⚠ release.mjs's heading and releaseFacts agree — the release commit must read as released", () => {
  const src = readFileSync("tools/release.mjs", "utf8");
  assert.match(src, /const heading = `## \$\{toDisplay\} — \$\{next\.releasedOn\}`;/, "release.mjs's changelog heading changed shape — releaseFacts would call every release unreleased");
});

test("⚠⚠ a release refuses an updater key that is missing, Draft's, or not wired to sign and fetch", () => {
  const fp = (k: string) => k.startsWith("DEV") ? "a9844c6847878b4a" : k.startsWith("DRAFT") ? "769e6e556f428029" : "2b1360916ee4b1d6";
  const good = { bundle: { createUpdaterArtifacts: true }, plugins: { updater: { pubkey: "REDLINE", endpoints: ["https://github.com/amalgative/Redline/releases/download/updates-beta/{{target}}-{{arch}}.json"] } } };
  assert.equal(updaterKeyRefusal(good, fp), null, "Redline's own, signing, with an endpoint — the control");
  assert.match(updaterKeyRefusal({}, fp) ?? "", /no plugins\.updater\.pubkey/);
  assert.match(updaterKeyRefusal({ ...good, plugins: { updater: { ...good.plugins.updater, pubkey: "DEV" } } }, fp) ?? "", /DEVELOPMENT/);
  assert.match(updaterKeyRefusal({ ...good, plugins: { updater: { ...good.plugins.updater, pubkey: "DRAFT" } } }, fp) ?? "", /Draft's release key/);
  assert.match(updaterKeyRefusal({ ...good, bundle: { createUpdaterArtifacts: "v1Compatible" } }, fp) ?? "", /createUpdaterArtifacts/);
  assert.match(updaterKeyRefusal({ ...good, plugins: { updater: { pubkey: "REDLINE", endpoints: [] } } }, fp) ?? "", /endpoints is empty/);
  assert.equal(Object.keys(FOREIGN_UPDATER_KEYS).length, 2);
});

test("⚠⚠ THE REAL tauri.conf.json passes the release's updater-key check", () => {
  const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const why = updaterKeyRefusal(conf, (s) => createHash("sha256").update(s).digest("hex").slice(0, 16));
  assert.equal(why, null, `the next release would refuse: ${why}`);
});

/*
 * ⚠⚠⚠ THE SURFACE CHECK IS A REPORT — owner, 2026-09-21: every release is a `patch`.
 * An addition is REPORTED and does not refuse; a removal refuses until the changelog's
 * `### Removed` says something. See `surfaceRemovalRefusal` in releasePlan.mjs.
 */
const SURF_0 = {
  panels: { ai: "shipped", pages: "shipped" },
  tools: ["line", "pen"],
  actions: ["doc.list", "markup.add"],
  settings: ["units.system"],
  formats: { markups: 4 },
};
const EMPTY_LOG = "# Changelog\n\n## Unreleased\n\n### Added\n\n- A thing.\n\n### Removed\n\n---\n\n## 0.7.1 B — 2026-09-14\n\n### Removed\n\n- An old thing.\n";

test("⚠⚠⚠ a PATCH that ADDS to the surface is reported and NOT refused — every release is a patch now", () => {
  const now = {
    ...SURF_0,
    panels: { ...SURF_0.panels, "3d-model": "preview" },
    actions: [...SURF_0.actions, "batch.macro", "hotfolder.start"],
    settings: [...SURF_0.settings, "colorPalettes"],
  };
  const d = surfaceDiff(SURF_0, now);
  assert.ok(d.sections.length > 0, "an addition produced no diff at all — the report would read 'unchanged'");
  assert.equal(d.removals, 0);
  assert.equal(surfaceRemovalRefusal(d, EMPTY_LOG), "", "an ADDITION refused a release — that is the gate the owner retired");
  const r = surfaceReport(d, "v0.7.1-beta");
  assert.match(r, /Public surface changed since v0\.7\.1-beta/);
  assert.match(r, /\+ actions \(2\): batch\.macro, hotfolder\.start/);
  assert.match(r, /\+ panels \(1\): 3d-model/);
  assert.match(r, /\+ settings \(1\): colorPalettes/);
  assert.doesNotMatch(r, /REMOVED/);
});

test("⚠⚠ the report lists EVERY id — the changelog is written from it, and `(+40)` cannot be written from", () => {
  const many = Array.from({ length: 12 }, (_, i) => `a.n${String(i).padStart(2, "0")}`);
  const r = surfaceReport(surfaceDiff(SURF_0, { ...SURF_0, actions: [...SURF_0.actions, ...many] }), "v0.7.1-beta");
  for (const id of many) assert.ok(r.includes(id), `${id} missing from the report`);
});

test("⚠⚠⚠ a REMOVAL refuses until ### Removed says something — and is printed FIRST, in capitals", () => {
  const now = { ...SURF_0, actions: ["doc.list"], settings: [] };
  const d = surfaceDiff(SURF_0, now);
  assert.equal(d.removals, 2);
  const why = surfaceRemovalRefusal(d, EMPTY_LOG);
  assert.match(why, /LOST 2 entries/);
  assert.match(why, /### Removed/);
  const r = surfaceReport(d, "v0.7.1-beta");
  assert.match(r.split("\n")[1], /− REMOVED actions \(1\): markup\.add/, "a removal must be the first line of the report");
  /* ⚠ A note under an OLDER release's ### Removed must not satisfy this one. */
  assert.match(EMPTY_LOG, /## 0\.7\.1 B[^]*### Removed\n\n- An old thing/);
  const written = EMPTY_LOG.replace("### Removed\n\n---", "### Removed\n\n- The Foo setting is gone; it had no effect.\n\n---");
  assert.equal(unreleasedRemovedNotes(written), "- The Foo setting is gone; it had no effect.");
  assert.equal(surfaceRemovalRefusal(d, written), "", "a removal the changelog DOES mention still refused");
});

test("⚠ ### Removed ends at the next heading or rule — a note under ### Fixed after it is not a removal note", () => {
  const log = "## Unreleased\n\n### Removed\n\n### Fixed\n\n- A fix.\n\n---\n";
  assert.equal(unreleasedRemovedNotes(log), "");
  assert.equal(unreleasedRemovedNotes("## Unreleased\n\n### Added\n\n- x\n"), "", "no ### Removed heading at all");
});

test("⚠⚠ a VALUE change is reported — a panel's stage, a format version — which comparing keys alone never saw", () => {
  const now = { ...SURF_0, panels: { ai: "shipped", pages: "preview" }, formats: { markups: 5 } };
  const d = surfaceDiff(SURF_0, now);
  assert.equal(d.removals, 0);
  const r = surfaceReport(d, "v0.7.1-beta");
  assert.match(r, /~ panels\.pages: "shipped" → "preview"/);
  assert.match(r, /~ formats\.markups: 4 → 5/);
  assert.equal(surfaceReport(surfaceDiff(SURF_0, structuredClone(SURF_0)), "v0.7.1-beta"), "  Public surface unchanged since v0.7.1-beta.");
});

test("⚠⚠⚠ release.mjs no longer refuses a PATCH for moving the surface — and calls the removal refusal", () => {
  const src = readFileSync("tools/release.mjs", "utf8");
  const step5 = src.slice(src.indexOf('step(5, "public surface")'), src.indexOf("/* -- the tests"));
  assert.ok(step5.length > 500, "could not find step 5 — the shape of release.mjs changed");
  assert.doesNotMatch(step5, /bump\s*===\s*"patch"/, "step 5 branches on `patch` again — the owner retired that gate on 2026-09-21");
  assert.match(step5, /surfaceRemovalRefusal\(diff, changelog\)/, "step 5 does not call the removal refusal");
  assert.match(step5, /console\.log\(surfaceReport\(diff/, "step 5 does not print the report");
  /* ⚠ The dry-run restore must EXIST and precede the refusal, or a refused dry run leaves the regenerated file
     behind. ⚠ Mutation-found 2026-09-21: this asserted only the ORDER, and deleting the restore outright passed —
     `indexOf` of a missing block is -1, which is "before" everything. */
  const restore = step5.indexOf('if (DRY) {\n    if (before === null) rmSync("surface.json");\n    else writeFileSync("surface.json", before);');
  assert.ok(restore > 0, "step 5 no longer restores surface.json on a dry run");
  assert.ok(restore < step5.indexOf("surfaceRemovalRefusal(diff"), "the dry-run restore sits after the refusal");
});

test("⚠⚠⚠ the COMMITTED baseline is in the census's current shape — or the first report calls everything new", () => {
  const base = JSON.parse(readFileSync("surface.json", "utf8"));
  assert.deepEqual(Object.keys(base), ["panels", "tools", "actions", "settings", "formats"], "surface.json's keys are not what tools/surface.mjs writes");
  assert.ok(base.panels && !Array.isArray(base.panels) && Object.values(base.panels).every((s) => typeof s === "string"), "panels must be { id: stage }");
  assert.ok(base.actions.length >= 100 && base.settings.length >= 150, "the baseline is below the census's own floors — it was built by a census that could not see");
});

/**
 * ⚠⚠⚠ **A `>` NOTICE IS NOT A RELEASE NOTE, and the hole it left was live.**
 * `## Unreleased` carried a blockquote — *"This will ship as 0.7.2 B"* — over four
 * EMPTY headings, and step 3 counted it: a release with nothing written for a tester
 * would have passed the check whose whole job is to stop that. A notice says
 * something ABOUT the release; a note says what CHANGED.
 * ⚠ The draft marker lives in a blockquote too and must still be caught —
 * `unreleasedIsDraft` reads the raw section, not these notes, and the last
 * assertion here is what keeps the two rules from being "fixed" into one.
 */
test("⚠⚠⚠ step 3's notes: a notice-only Unreleased section is EMPTY", () => {
  const head = "# Changelog\n\n## Unreleased\n\n";
  const tail = "\n### Added\n\n### Changed\n\n### Fixed\n\n### Removed\n\n---\n\n## 0.7.1 B — 2026-09-14\n";
  const noticeOnly = `${head}> ⚠ **This will ship as 0.7.2 B.** Every release is the next number.\n${tail}`;
  assert.equal(changelogNotes(noticeOnly), "", "a `>` notice counts as a release note — step 3 passes on an empty changelog");
  /* The control: real notes are still counted, so the rule above cannot pass by
     counting NOTHING. */
  const written = `${head}### Added\n\n- Edit the drawing's own text.\n- Fonts installed on your computer.\n${tail}`;
  const notes = changelogNotes(written);
  assert.equal(notes.split("\n").length, 2, `real notes were dropped — ${JSON.stringify(notes)}`);
  /* Both together: a notice ABOVE real notes leaves the notes. */
  const both = `${head}> ⚠ ships as 0.7.2 B\n\n### Added\n\n- Edit the drawing's own text.\n${tail}`;
  assert.equal(changelogNotes(both), "- Edit the drawing's own text.");
  /* ⚠ And the draft marker is still caught although it sits in a blockquote. */
  assert.equal(unreleasedIsDraft(`${head}> ${DRAFT_MARKER}\n\n### Added\n\n- A sentence.\n${tail}`), true);
});

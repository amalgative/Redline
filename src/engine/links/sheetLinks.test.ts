import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { importPageLinks, type RawLinkAnnot } from "./importLinks.ts";
import {
  normalizeSheetKey,
  parseMulticoreLink,
  parseSheetLabel,
  resolveSheetTarget,
  sheetIndex,
  targetContext,
  type MulticoreTarget,
  type SheetRef,
} from "./sheetLinks.ts";
import { fixtureAbsent, FHES , wrongFixture } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_FHES = fixtureAbsent(FHES);

/**
 * Following `MULTICORELINK:` cross-sheet references.
 *
 * ⚠ Everything the policy rests on is MEASURED from
 * `FHES_Bid_Set_Drawings.pdf` here rather than asserted from memory —
 * because the previous session's real-file link test pinned a wrong reading of
 * this very file and passed for a year of sessions. Each structural claim below
 * is a test that fails if the file stops supporting it.
 */

const FIXTURE = FHES;

/** Page labels + every distinct MULTICORELINK target, with the page it sits on. */
async function readFixture() {
  const d = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(FIXTURE)) }).promise;
  const labels = ((await d.getPageLabels()) ?? []) as string[];
  const links: { page: number; url: string }[] = [];
  for (let p = 1; p <= d.numPages; p++) {
    for (const a of (await (await d.getPage(p)).getAnnotations({ intent: "display" })) as Record<string, unknown>[]) {
      const u = typeof a.unsafeUrl === "string" ? a.unsafeUrl : "";
      if (a.subtype === "Link" && /^MULTICORELINK:/i.test(u)) links.push({ page: p - 1, url: u });
    }
  }
  await d.loadingTask.destroy();
  return { labels, links };
}

/* ── the label parser ────────────────────────────────────────────────────── */

test("⚠ every one of the 86 real page labels yields a sheet number", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // The separator is NOT consistent — this set mixes "G-001 - COVER SHEET" with
  // "C-100 DEMOLITION PLAN". A matcher that split on " - " alone reported a
  // confident and WRONG 0/11 in an earlier session, so this checks all of them.
  const { labels } = await readFixture();
  assert.equal(labels.length, 86);
  const missing = labels.filter((l) => !parseSheetLabel(l).number);
  assert.deepEqual(missing, [], `labels with no parseable sheet number: ${missing.join(" | ")}`);
});

test("both label separators, and a suffixed sheet number", () => {
  assert.deepEqual(parseSheetLabel("G-001 - COVER SHEET"), { number: "G-001", title: "COVER SHEET" });
  assert.deepEqual(parseSheetLabel("C-100 DEMOLITION PLAN"), { number: "C-100", title: "DEMOLITION PLAN" });
  assert.deepEqual(parseSheetLabel("P-121A - L01 FLOOR PLAN -PLUMBING"),
    { number: "P-121A", title: "L01 FLOOR PLAN -PLUMBING" });
  assert.deepEqual(parseSheetLabel("just a title"), { number: "", title: "just a title" });
});

test("dotted sheet numbers and normalizeSheetKey handle hyphenless/spaced forms", () => {
  assert.deepEqual(parseSheetLabel("A4.01 - WALL SECTIONS"), { number: "A4.01", title: "WALL SECTIONS" });
  assert.deepEqual(parseSheetLabel("S-2.10A FRAMING DETAIL"), { number: "S-2.10A", title: "FRAMING DETAIL" });
  assert.equal(normalizeSheetKey("A-401"), normalizeSheetKey("a 401"));
  assert.equal(normalizeSheetKey("A-401"), normalizeSheetKey("A401"));
  assert.equal(normalizeSheetKey("A-4.01"), "A4.01");
  assert.notEqual(normalizeSheetKey("A4.01"), normalizeSheetKey("A401"));
});

/* ── the two facts the whole policy rests on ─────────────────────────────── */

test("⚠⚠ sheet NUMBERS are unique in the real set — which is why they win", { skip: NO_FHES }, async () => {
  const { labels } = await readFixture();
  const seen = new Map<string, number>();
  for (const [i, l] of labels.entries()) {
    const n = parseSheetLabel(l).number;
    assert.ok(!seen.has(n), `"${n}" is on both p${(seen.get(n) ?? 0) + 1} and p${i + 1}`);
    seen.set(n, i);
  }
});

test("⚠⚠ …and TITLES are not — which is why they cannot", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // If this ever came back clean the policy would be arbitrary rather than
  // reasoned, so it is asserted in the positive direction.
  const { labels } = await readFixture();
  const byTitle = new Map<string, number[]>();
  for (const [i, l] of labels.entries()) {
    const t = parseSheetLabel(l).title.toUpperCase();
    byTitle.set(t, [...(byTitle.get(t) ?? []), i]);
  }
  const shared = [...byTitle].filter(([, ps]) => ps.length > 1);
  assert.ok(shared.length >= 5, `expected several shared titles, got ${shared.length}`);
  assert.ok(
    shared.some(([t]) => t === "STANDARD DETAILS"),
    "STANDARD DETAILS is the one the C-500 links land on",
  );
});

test("⚠⚠ the links sit on the INDEX sheet — so the leading number is the TARGET", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // The hypothesis that had to be killed before any of this was built: if the
  // leading fields named the SOURCE sheet, resolving on them would navigate to
  // the page you are already on. 22 of 23 are on one page, the civil index.
  const { labels, links } = await readFixture();
  assert.equal(links.length, 23);
  const pages = new Map<number, number>();
  for (const l of links) pages.set(l.page, (pages.get(l.page) ?? 0) + 1);
  const [topPage, count] = [...pages].sort((a, b) => b[1] - a[1])[0];
  assert.equal(count, 22, "22 of the 23 share one page");
  assert.match(labels[topPage], /^C-010\b/, "and it is the civil sheet index, C-010 GENERAL NOTES");
  // The targets name OTHER sheets, not C-010.
  for (const l of links) {
    const t = parseMulticoreLink(l.url);
    assert.ok(t, `unparsed: ${l.url}`);
    assert.notEqual(t!.number, "C-010", "no target names the index it is printed on");
  }
});

/* ── the target parser ───────────────────────────────────────────────────── */

test("every real target parses into a number and a tail", { skip: NO_FHES }, async () => {
  const { links } = await readFixture();
  for (const l of links) {
    const t = parseMulticoreLink(l.url);
    assert.ok(t, `failed to parse ${l.url}`);
    assert.match(t!.number, /^[A-Z]-\d+$/, `odd number in ${l.url}`);
    assert.ok(t!.tail.length > 0, `empty tail in ${l.url}`);
  }
});

test("the four-field shape, and a looser fallback", () => {
  const t = parseMulticoreLink("MULTICORELINK:703400-C-310-FIRE-EXISTING CONDITIONS PLAN")!;
  assert.equal(t.project, "703400");
  assert.equal(t.number, "C-310");
  assert.equal(t.code, "FIRE");
  assert.equal(t.tail, "EXISTING CONDITIONS PLAN");
  // A producer that does not use the project/code fields still resolves.
  assert.equal(parseMulticoreLink("MULTICORELINK:C-300 SITE PLAN")!.number, "C-300");
  assert.equal(parseMulticoreLink("https://example.com"), null, "other schemes are not ours");
  assert.equal(parseMulticoreLink("MULTICORELINK:"), null, "an empty target is not a target");
});

/* ── the resolver, on synthetic sheets ───────────────────────────────────── */

const SHEETS: SheetRef[] = [
  { page: 0, number: "C-100", title: "DEMOLITION PLAN" },
  { page: 1, number: "C-200", title: "GRADING PLAN" },
  { page: 2, number: "C-500", title: "STANDARD DETAILS" },
  { page: 3, number: "C-510", title: "STANDARD DETAILS" },
];
const target = (number: string, tail: string): MulticoreTarget => ({ raw: "", number, tail });

test("an exact sheet number wins", () => {
  assert.deepEqual(resolveSheetTarget(target("C-200", "anything"), SHEETS),
    { kind: "page", page: 1, by: "number" });
});

test("⚠ a STALE number falls through to the title rather than failing", () => {
  // C-110 does not exist in the set; the sheet was published as C-100.
  assert.deepEqual(resolveSheetTarget(target("C-110", "DEMOLITION PLAN"), SHEETS),
    { kind: "page", page: 0, by: "title" });
});

test("⚠⚠ a title matching two sheets is REPORTED, never picked", () => {
  const r = resolveSheetTarget(target("C-999", "STANDARD DETAILS"), SHEETS);
  assert.equal(r.kind, "ambiguous");
  assert.deepEqual(r.kind === "ambiguous" ? r.pages : null, [2, 3]);
});

test("a target matching nothing is unresolved, not guessed", () => {
  assert.deepEqual(resolveSheetTarget(target("Z-999", "NOTHING LIKE THIS"), SHEETS), { kind: "unresolved" });
});

test("⚠⚠ a number/tail DISAGREEMENT is a conflict, not a winner", () => {
  // Both readings are defensible from the string alone. Navigating to a
  // confidently wrong sheet on a bid set is the failure to avoid.
  const r = resolveSheetTarget(target("C-100", "C-200"), SHEETS);
  assert.equal(r.kind, "ambiguous");
  assert.equal(r.kind === "ambiguous" ? r.why : null, "conflict");
  assert.deepEqual(r.kind === "ambiguous" ? r.pages : null, [0, 1]);
});

test("a tail that AGREES with the number is not a conflict", () => {
  assert.deepEqual(resolveSheetTarget(target("C-200", "C-200"), SHEETS),
    { kind: "page", page: 1, by: "number" });
});

/* ── the document context ────────────────────────────────────────────────── */

test("⚠⚠ a tail used by several different numbers is not a target", () => {
  // Measured: "C-300" is the tail of C-200-GRAD-, C-300-SITE- and C-400-UTIL-.
  // Reading it as a target sends Grading and Utility to the Site plan.
  const targets = [target("C-100", "C-200"), target("C-200", "C-200"), target("C-500", "C-200")];
  const ctx = targetContext(targets);
  assert.ok(!ctx.discriminating.has("C-200"), "shared across three numbers");
  assert.deepEqual(resolveSheetTarget(targets[0], SHEETS, ctx),
    { kind: "page", page: 0, by: "number" }, "so the number wins instead of conflicting");
});

test("⚠ a tail used by ONE number stays discriminating", () => {
  const targets = [target("C-100", "C-200"), target("C-500", "STANDARD DETAILS")];
  const ctx = targetContext(targets);
  assert.ok(ctx.discriminating.has("C-200"));
  assert.equal(resolveSheetTarget(targets[0], SHEETS, ctx).kind, "ambiguous", "the conflict still fires");
});

/* ── the real set, end to end ────────────────────────────────────────────── */

test("⚠⚠ the real 11 targets: 10 resolve, 1 is reported, 0 mis-navigate", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // The number that matters, and what it MEANS: every resolution below was
  // checked against the published sheet, not just counted.
  const { labels, links } = await readFixture();
  const sheets = sheetIndex(labels);
  const distinct = [...new Set(links.map((l) => l.url))];
  assert.equal(distinct.length, 11);

  const parsed = distinct.map((u) => parseMulticoreLink(u)!);
  const ctx = targetContext(parsed);
  const got = parsed.map((t) => ({ number: t.number, tail: t.tail, r: resolveSheetTarget(t, sheets, ctx) }));

  const label = (p: number) => labels[p];
  const resolved = got.filter((g) => g.r.kind === "page");
  const reported = got.filter((g) => g.r.kind !== "page");
  assert.equal(resolved.length, 10, `expected 10 resolved, got ${resolved.length}`);
  assert.equal(reported.length, 1);

  // Each one lands on the sheet a reader would expect.
  const expected: Record<string, string> = {
    "C-110|DEMOLITION PLAN": "C-100 DEMOLITION PLAN",
    "C-200|C-300": "C-200 GRADING PLAN",
    "C-300|C-300": "C-300 SITE PLAN",
    "C-310|EXISTING CONDITIONS PLAN": "C-310 FIRE ACCESS PLAN",
    "C-400|C-300": "C-400 UTILITY PLAN",
    "C-500|STANDARD DETAILS": "C-500 STANDARD DETAILS",
    "C-500|STANDARD DETAILS 3": "C-500 STANDARD DETAILS",
    "C-500|STANDARD DETAILS 4": "C-500 STANDARD DETAILS",
    "L-100|L-100": "L-100 LANDSCAPE PLANTING PLAN",
    "L-200|L-200": "L-200 IRRIGATION PLAN",
  };
  for (const g of resolved) {
    const key = `${g.number}|${g.tail}`;
    assert.ok(key in expected, `unexpected resolution for ${key}`);
    assert.equal(label(g.r.kind === "page" ? g.r.page : -1), expected[key], `${key} landed wrong`);
  }

  // ⚠ The one reported case, named: the authoring number says L-100 and the
  // tail says L-110, and both are real landscape sheets.
  const only = reported[0];
  assert.equal(only.number, "L-100");
  assert.equal(only.tail, "L-110");
  assert.equal(only.r.kind, "ambiguous");
  assert.equal(only.r.kind === "ambiguous" ? only.r.why : null, "conflict");
});

test("⚠ …and NONE of them resolves to the index sheet they are printed on", { skip: NO_FHES }, async () => {
  // The blunt regression for the killed hypothesis: a rule that read the leading
  // fields as the SOURCE would send all 22 back to page 10, which "works" in the
  // sense that every link goes somewhere.
  const { labels, links } = await readFixture();
  const sheets = sheetIndex(labels);
  const parsed = [...new Set(links.map((l) => l.url))].map((u) => parseMulticoreLink(u)!);
  const ctx = targetContext(parsed);
  for (const t of parsed) {
    const r = resolveSheetTarget(t, sheets, ctx);
    if (r.kind === "page") assert.ok(!/^C-010\b/.test(labels[r.page]), `${t.raw} resolved to the index`);
  }
});

/* ── through the real importer ───────────────────────────────────────────── */

test("⚠⚠ the index sheet's links become followable page jumps", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  // The whole point, end to end. The self-check below is what makes the number
  // mean something: without the resolver these must still be skipped.
  const d = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(FIXTURE)) }).promise;
  const labels = ((await d.getPageLabels()) ?? []) as string[];
  const sheets = sheetIndex(labels);
  const INDEX = 10; // 1-based; C-010 GENERAL NOTES
  const pg = await d.getPage(INDEX);
  const annots = (await pg.getAnnotations({ intent: "display" })) as unknown as RawLinkAnnot[];
  const [x0, y0, x1, y1] = pg.view as number[];
  const geometry = { box: { x0, y0, x1, y1 }, rotate: (pg.rotate ?? 0) as 0 | 90 | 180 | 270 };

  const parsedAll = new Map<string, MulticoreTarget>();
  for (let p = 1; p <= d.numPages; p++) {
    for (const a of (await (await d.getPage(p)).getAnnotations({ intent: "display" })) as Record<string, unknown>[]) {
      const u = typeof a.unsafeUrl === "string" ? a.unsafeUrl : "";
      if (!u || parsedAll.has(u)) continue;
      const t = parseMulticoreLink(u);
      if (t) parsedAll.set(u, t);
    }
  }
  await d.loadingTask.destroy();
  const ctx = targetContext([...parsedAll.values()]);
  const follow = (url: string) => {
    const t = parsedAll.get(url) ?? parseMulticoreLink(url);
    return t ? resolveSheetTarget(t, sheets, ctx) : null;
  };

  let n = 0;
  const run = (followSheetLink?: typeof follow) =>
    importPageLinks(
      { page: INDEX - 1, annotations: annots, geometry, resolveDest: async () => null, followSheetLink },
      () => `id${n++}`,
    );

  // ⚠ Self-check FIRST: with no resolver the old behaviour must return, or the
  // improvement below is being measured against nothing.
  const before = await run();
  assert.equal(before.hyperlinks.length, 0, "nothing followed before");
  assert.equal(before.skipped.filter((s) => /MULTICORELINK/.test(s.reason)).length, 22);

  const after = await run(follow);
  const jumps = after.hyperlinks.filter((h) => h.action.kind === "jumpPage");
  assert.equal(jumps.length, 20, `expected 20 followable, got ${jumps.length}`);
  assert.equal(after.skipped.filter((s) => /MULTICORELINK/.test(s.reason)).length, 0,
    "no link is still reported as an unreadable scheme");

  // ⚠ And none of them jumps to the index sheet they are printed on.
  for (const j of jumps) {
    const page = (j.action as { page: number }).page;
    assert.ok(!/^C-010\b/.test(labels[page]), `a link on the index resolved back to the index`);
  }

  // The two that stay skipped say WHY, and it is the conflict, not our gap.
  const conflicts = after.skipped.filter((s) => /names two different sheets/.test(s.reason));
  assert.equal(conflicts.length, 2);
  assert.match(conflicts[0].reason, /pages 19 and 20/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import type { DocFlags } from "../flags/flags.ts";
import type { DocLinks } from "../links/links.ts";
import type { DocSpaces } from "../spaces/spaces.ts";
import type { DocStitch } from "./stitchDoc.ts";
import { solveStitch } from "./stitch.ts";
import {
  describeSubsetLosses,
  pageIndexMap,
  remapToPageSubset,
  subsetLostAnything,
} from "./pageSubset.ts";

/**
 * Defect 31 — Extract Pages and Split Document produced a page subset and took
 * nothing page-indexed with them, silently.
 *
 * ⚠ The order of this file is deliberate. **The stitch-pair-whose-other-end-died
 * case is FIRST**, because it is the one that produces a layout the solver
 * silently drops rather than an obviously missing thing: every other type leaves a
 * visible hole, and this one leaves a composed view that looks finished and is
 * short a sheet.
 */

const mkLine = (id: string, page: number): Markup =>
  ({ id, type: "line", page, x1: 0, y1: 0, x2: 10, y2: 10 }) as unknown as Markup;

const line = (id: string, page: number, name: string) => ({ id, page, name, a: { x: 0, y: 0 }, b: { x: 10, y: 0 } });

/* ── the case this module exists for ─────────────────────────────────────── */

test("⚠⚠ a stitch PAIR whose other end did not survive is DROPPED, not carried", () => {
  const stitch: DocStitch = {
    regions: [
      { id: "r1", page: 1, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
      { id: "r2", page: 2, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
    ],
    matchlines: [line("m1", 1, "A"), line("m2", 2, "A")],
    pairs: [{ fromId: "m1", toId: "m2" }],
    includeMarkups: true,
  };

  // Extract page 1 only: m2 goes with page 2, so the pairing names a matchline
  // that is not in the file.
  const { data, report } = remapToPageSubset({ stitch }, [1]);
  assert.deepEqual(data.stitch!.matchlines.map((m) => m.id), ["m1"]);
  assert.deepEqual(data.stitch!.pairs, [], "the half-pairing came along");
  assert.equal(report.pairs, 1);
  assert.equal(report.matchlines, 1);
  assert.equal(data.stitch!.matchlines[0].page, 0, "the surviving matchline moved to the new page 0");
});

test("⚠⚠ …and the solver is why: a kept half-pairing answers `unknown-matchline`", () => {
  // This is the test that makes the one above more than a preference. It asserts
  // on the SOLVER, not on the shape of the data — the half-pairing is not untidy,
  // it is a stitching document the engine cannot solve.
  const kept: DocStitch = {
    regions: [{ id: "r1", page: 0, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }],
    matchlines: [line("m1", 0, "A")],
    pairs: [{ fromId: "m1", toId: "m2" }], // m2 died with its page
    includeMarkups: true,
  };
  const problems = solveStitch(kept.matchlines, kept.pairs, 0).problems;
  assert.ok(
    problems.some((p) => p.kind === "unknown-matchline"),
    `expected unknown-matchline, got ${JSON.stringify(problems)}`,
  );

  // And with the pairing dropped, the same subset solves cleanly.
  const fixed = remapToPageSubset({ stitch: kept }, [0]).data.stitch!;
  assert.deepEqual(fixed.pairs, []);
  assert.deepEqual(
    solveStitch(fixed.matchlines, fixed.pairs, 0).problems,
    [],
    "the remapped subset should have nothing left to complain about",
  );
});

test("a pair whose BOTH ends survive is kept, and both ends move", () => {
  const stitch: DocStitch = {
    regions: [],
    matchlines: [line("m1", 1, "A"), line("m2", 3, "A")],
    pairs: [{ fromId: "m1", toId: "m2" }],
    includeMarkups: true,
  };
  const { data, report } = remapToPageSubset({ stitch }, [1, 3]);
  assert.deepEqual(data.stitch!.pairs, [{ fromId: "m1", toId: "m2" }]);
  assert.deepEqual(data.stitch!.matchlines.map((m) => m.page), [0, 1]);
  assert.equal(report.pairs, 0);
  // ⚠ Two distinct source pages always land on two distinct output pages, so a
  // cross-page pairing cannot become the solver's `same-page` problem.
  assert.notEqual(data.stitch!.matchlines[0].page, data.stitch!.matchlines[1].page);
});

/* ── one test per page-indexed type ──────────────────────────────────────── */

test("markups on dropped pages go; the rest are re-paged", () => {
  const markups = [mkLine("a", 0), mkLine("b", 2), mkLine("c", 5)];
  const { data, report } = remapToPageSubset({ markups }, [2, 5]);
  assert.deepEqual(data.markups!.map((m) => [m.id, m.page]), [["b", 0], ["c", 1]]);
  assert.equal(report.markups, 1);
});

test("spaces follow their page", () => {
  const spaces: DocSpaces = {
    spaces: [
      { id: "s1", name: "Office", page: 4, points: [{ x: 0, y: 0 }], color: "#2e9e4f" },
      { id: "s2", name: "Lobby", page: 9, points: [{ x: 0, y: 0 }], color: "#1e88e5" },
    ],
  };
  const { data, report } = remapToPageSubset({ spaces }, [9]);
  assert.deepEqual(data.spaces!.spaces.map((s) => [s.name, s.page]), [["Lobby", 0]]);
  assert.equal(report.spaces, 1);
});

test("places follow their page, and a hyperlink whose PAGE goes is dropped", () => {
  const links: DocLinks = {
    places: [
      { id: "p1", name: "Detail 3", page: 1, x: 0, y: 0 },
      { id: "p2", name: "Gone", page: 7, x: 0, y: 0 },
    ],
    hyperlinks: [
      { id: "h1", page: 1, x: 0, y: 0, width: 10, height: 10, action: { kind: "hyperlink", url: "https://example.com" } },
      { id: "h2", page: 7, x: 0, y: 0, width: 10, height: 10, action: { kind: "hyperlink", url: "https://example.com" } },
    ],
  } as DocLinks;
  const { data, report } = remapToPageSubset({ links }, [1]);
  assert.deepEqual(data.links!.places.map((p) => [p.name, p.page]), [["Detail 3", 0]]);
  assert.deepEqual(data.links!.hyperlinks.map((h) => h.id), ["h1"]);
  assert.equal(report.places, 1);
  assert.equal(report.hyperlinks, 1);
});

test("⚠ a hyperlink whose TARGET page is gone is dropped too — a dead rectangle swallows clicks", () => {
  const links: DocLinks = {
    places: [],
    hyperlinks: [
      { id: "h1", page: 0, x: 0, y: 0, width: 10, height: 10, action: { kind: "jumpPage", page: 4 } },
      { id: "h2", page: 0, x: 0, y: 0, width: 10, height: 10, action: { kind: "jumpPage", page: 1 } },
    ],
  } as DocLinks;
  const { data, report } = remapToPageSubset({ links }, [0, 1]);
  assert.deepEqual(data.links!.hyperlinks.map((h) => [h.id, h.action.page]), [["h2", 1]],
    "the surviving link's target must be re-paged, not left pointing at the source's index");
  assert.equal(report.hyperlinks, 1);
});

test("⚠ a hyperlink pointing at a Place or Space that did not survive is dropped", () => {
  const spaces: DocSpaces = { spaces: [{ id: "s1", name: "Lobby", page: 3, points: [{ x: 0, y: 0 }], color: "#2e9e4f" }] };
  const links: DocLinks = {
    places: [{ id: "p1", name: "Detail 3", page: 3, x: 0, y: 0 }],
    hyperlinks: [
      { id: "byPlace", page: 0, x: 0, y: 0, width: 1, height: 1, action: { kind: "jumpPlace", place: "Detail 3" } },
      { id: "bySpace", page: 0, x: 0, y: 0, width: 1, height: 1, action: { kind: "jumpSpace", space: "Lobby" } },
      { id: "byUrl", page: 0, x: 0, y: 0, width: 1, height: 1, action: { kind: "hyperlink", url: "https://example.com" } },
    ],
  } as DocLinks;
  // Page 3 is not in the subset, so both the Place and the Space go with it.
  const { data, report } = remapToPageSubset({ links, spaces }, [0]);
  assert.deepEqual(data.links!.hyperlinks.map((h) => h.id), ["byUrl"],
    "a URL action names no page and must never be dropped");
  assert.equal(report.hyperlinks, 2);
});

/* ── flags: the asymmetric rule, and §1634's precedent ───────────────────── */

test("⚠⚠ a FLAG whose target page is gone KEEPS ITS ROW and loses its jump", () => {
  // The asymmetry with hyperlinks is deliberate: a flag is a titled row worth
  // keeping, and §1634 already converts a jump-to-Space rather than deleting the
  // flag. A hyperlink is only its jump.
  const flags: DocFlags = {
    unlinked: [
      { id: "f1", title: "See detail", color: "#e53935", page: 0, action: { kind: "jumpPage", page: 6 } },
      { id: "f2", title: "Gone", color: "#e53935", page: 6, action: { kind: "location" } },
      { id: "f3", title: "Fine", color: "#e53935", page: 1, action: { kind: "jumpPage", page: 0 } },
    ],
    linkedStyle: {},
    order: [],
  };
  const { data, report } = remapToPageSubset({ flags }, [0, 1]);
  assert.deepEqual(
    data.flags!.unlinked.map((f) => [f.id, f.page, f.action.kind, f.action.page ?? null]),
    [["f1", 0, "location", null], ["f3", 1, "jumpPage", 0]],
  );
  assert.equal(report.flags, 1, "f2's own page went");
  assert.equal(report.retargeted, 1, "f1 kept its row and lost its jump");
});

test("a LINKED flag's style and the saved order follow the markups", () => {
  const markups = [mkLine("m-live", 0), mkLine("m-dead", 5)];
  const flags: DocFlags = {
    unlinked: [{ id: "u1", title: "u", color: "#e53935", page: 0, action: { kind: "location" } }],
    linkedStyle: { "m-live": { bold: true }, "m-dead": { italic: true } },
    order: ["m:m-dead", "u:u1", "m:m-live", "u:gone"],
  };
  const { data } = remapToPageSubset({ markups, flags }, [0]);
  assert.deepEqual(Object.keys(data.flags!.linkedStyle), ["m-live"]);
  assert.deepEqual(data.flags!.order, ["u:u1", "m:m-live"], "dead keys are dropped, live order is kept");
});

/* ── the map itself, and the report ──────────────────────────────────────── */

test("⚠ pageIndexMap: output order, not source order — and a repeat follows the FIRST copy", () => {
  assert.deepEqual([...pageIndexMap([5, 2, 9]).entries()], [[5, 0], [2, 1], [9, 2]]);
  assert.deepEqual([...pageIndexMap([3, 3]).entries()], [[3, 0]], "a duplicated page cannot duplicate a Space");
  assert.deepEqual([...pageIndexMap([-1, 4]).entries()], [[4, 1]], "an invalid index claims no slot");
});

test("page labels are re-indexed positionally", () => {
  const { data } = remapToPageSubset({ pageLabels: ["A-101", "A-102", "A-103", "A-104"] }, [3, 1]);
  assert.deepEqual(data.pageLabels, ["A-104", "A-102"]);
});

test("nothing lost means nothing said", () => {
  const { report } = remapToPageSubset({ markups: [mkLine("a", 0)] }, [0]);
  assert.equal(subsetLostAnything(report), false);
  assert.equal(describeSubsetLosses(report), null, "a notice reading '0 items' is noise");
});

test("⚠ the notice names the THINGS, not a total", () => {
  const msg = describeSubsetLosses({
    markups: 0, flags: 1, places: 0, hyperlinks: 2, spaces: 1,
    regions: 0, matchlines: 1, pairs: 1, retargeted: 3,
  })!;
  assert.match(msg, /1 flag, 2 hyperlinks, 1 space, 1 matchline and 1 matchline pairing were dropped/);
  assert.match(msg, /3 flag actions pointed outside these pages/);

  // Singular reads as English, because a sentence a user cannot parse is the same
  // as no report at all.
  const one = describeSubsetLosses({ ...{ markups: 0, flags: 0, places: 0, hyperlinks: 0, spaces: 1, regions: 0, matchlines: 0, pairs: 0, retargeted: 1 } })!;
  assert.match(one, /1 space was dropped/);
  assert.match(one, /1 flag action pointed .* now shows the flag's own location/);
});

test("an absent type stays absent — no empty objects invented", () => {
  const { data } = remapToPageSubset({}, [0, 1]);
  assert.deepEqual(Object.keys(data), [], "a caller with no Spaces must not get an empty DocSpaces");
});

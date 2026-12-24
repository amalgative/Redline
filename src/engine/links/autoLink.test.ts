import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAutoLinkRegex,
  collectAutoLinkTargets,
  extractTitleBlockTargets,
  hyperlinksFromAutoHits,
  pairStackedCalloutHits,
  type AutoLinkOptions,
} from "./autoLink.ts";
import type { SearchHit } from "../search/textSearch.ts";

const ALL_ON: AutoLinkOptions = { sheets: true, pageRefs: true, places: true, urls: true };

function hit(page: number, match: string, x = 10, y = 20, w = 40, h = 10, source: "page" | "markup" = "page"): SearchHit {
  return {
    id: `${page}:${match}:${x}`,
    docId: "d1",
    page,
    source,
    match,
    snippet: match,
    snippetStart: 0,
    snippetEnd: match.length,
    rects: [{ minX: x, minY: y, maxX: x + w, maxY: y + h }],
    bounds: { minX: x, minY: y, maxX: x + w, maxY: y + h },
  };
}

test("collectAutoLinkTargets extracts sheet codes from labels + bookmarks and filters plain numbers", () => {
  const targets = collectAutoLinkTargets({
    pageCount: 5,
    pageLabels: ["1", "A-101 Floor Plan", "A-102 - Ceiling Plan", undefined, "S201"],
    outline: [
      { title: "Cover", pageIndex: 0 },
      { title: "M-301 HVAC", pageIndex: 3, children: [{ title: "A-101 Duplicate Ignored", pageIndex: 4 }] },
      { title: "Invalid", pageIndex: 99 },
    ],
    places: [
      { id: "p1", name: "ab", page: 0, x: 0, y: 0 }, // too short (< 3 chars)
      { id: "p2", name: "Typical Footing", page: 4, x: 100, y: 200 },
    ],
  });

  assert.deepEqual(
    targets.sheets.map((s) => [s.key, s.page]),
    [
      ["A-101", 1],
      ["A-102", 2],
      ["S201", 4],
      ["M-301", 3],
    ],
  );
  assert.deepEqual(
    targets.places.map((p) => p.name),
    ["Typical Footing"],
  );
});

test("buildAutoLinkRegex prefers longest sheet match and enforces boundaries", () => {
  const targets = collectAutoLinkTargets({
    pageCount: 3,
    pageLabels: ["A-10", "A-101", "A-102"],
    places: [{ id: "p1", name: "North Stair", page: 2, x: 0, y: 0 }],
  });
  const re = buildAutoLinkRegex(targets, ALL_ON);
  assert.ok(re);

  const sample = "See A-101. Also A-101B, https://example.com/A-101, Sheet 2, and North Stair!";
  const matches = [...sample.matchAll(re)].map((m) => m[0]);
  assert.deepEqual(matches, ["A-101", "https://example.com/A-101", "Sheet 2", "North Stair"]);
  assert.equal(buildAutoLinkRegex({ sheets: [], places: [] }, { sheets: true, pageRefs: false, places: true, urls: false }), null);
});

test("hyperlinksFromAutoHits builds jumpPage/jumpPlace/hyperlink actions, skips self/markups/duplicates", () => {
  const targets = collectAutoLinkTargets({
    pageCount: 4,
    pageLabels: ["G-001", "A-101", "S-201"],
    places: [{ id: "p1", name: "Pump Detail", page: 3, x: 50, y: 60 }],
  });

  const hits: SearchHit[] = [
    hit(0, "a-101", 10, 10),
    hit(1, "A-101", 10, 10), // self-link on page 1 -> skippedSelf
    hit(0, "Page 3", 80, 10), // -> page index 2
    hit(2, "Sheet 3", 80, 10), // self-link on page 2 -> skippedSelf
    hit(0, "Page 9", 80, 30), // out of range -> ignored
    hit(0, "Pump Detail", 10, 50),
    hit(0, "www.amalgative.com", 10, 70),
    hit(0, "A-101", 10, 90, 40, 10, "markup"), // markup source -> ignored
    hit(0, "A-101", 12, 12), // overlaps first hit -> duplicate
  ];

  let seq = 0;
  const res = hyperlinksFromAutoHits(hits, targets, 4, [], () => `id-${++seq}`, ALL_ON);

  assert.equal(res.links.length, 4);
  assert.equal(res.skippedSelf, 2);
  assert.equal(res.duplicates, 1);
  assert.deepEqual(res.counts, { sheets: 1, pageRefs: 1, places: 1, urls: 1 });

  assert.deepEqual(res.links[0]!.action, { kind: "jumpPage", page: 1, zoom: "inherit" });
  assert.deepEqual(res.links[1]!.action, { kind: "jumpPage", page: 2, zoom: "inherit" });
  assert.deepEqual(res.links[2]!.action, { kind: "jumpPlace", place: "Pump Detail" });
  assert.deepEqual(res.links[3]!.action, { kind: "hyperlink", url: "https://www.amalgative.com" });

  // Running a second time with existing links skips all 5 matching page hits (4 created + 1 overlapping).
  const second = hyperlinksFromAutoHits(hits, targets, 4, res.links, () => `id-${++seq}`, ALL_ON);
  assert.equal(second.links.length, 0);
  assert.equal(second.duplicates, 5);
});

test("autoLink matches detail/section callout bubbles and extracts title-block targets", () => {
  const targets = {
    sheets: extractTitleBlockTargets(["", "A-501 Structural Details", "S-201 Framing Plan"]),
    places: [],
  };
  assert.deepEqual(targets.sheets.map((s) => [s.key, s.page]), [["A-501", 1], ["S-201", 2]]);

  const opts: AutoLinkOptions = { sheets: true, pageRefs: false, places: false, urls: false, detailCallouts: true };
  const rx = buildAutoLinkRegex(targets, opts)!;
  assert.ok(rx);
  const found = "See detail 3/A-501 and SEC B/S-201 on sheet.".match(rx);
  assert.deepEqual(found, ["detail 3/A-501", "SEC B/S-201"]);

  const res = hyperlinksFromAutoHits(
    [
      hit(0, "3/A-501", 10, 10, 50, 12),
      hit(0, "SEC B/S-201", 80, 10, 70, 12),
    ],
    targets,
    3,
    [],
    (() => { let n = 0; return () => `c-${++n}`; })(),
    opts,
  );
  assert.equal(res.links.length, 2);
  assert.equal(res.links[0]?.title, "Detail 3 → A-501");
  assert.equal(res.links[1]?.title, "Detail B → S-201");
});

test("autoLink matches hyphenless callouts, elevation/section markers, modifiers, and stacked bubbles", () => {
  const targets = collectAutoLinkTargets({
    pageCount: 4,
    pageLabels: ["G-001 Cover", "A-401 Details", "A-201 Elevations", "A-301 Sections"],
  });
  const opts: AutoLinkOptions = { sheets: true, pageRefs: false, places: false, urls: false, detailCallouts: true };
  const rx = buildAutoLinkRegex(targets, opts)!;
  const sample = "See 3/A401, ELEV 2/A201 SIM, A-A/A-301, and N/A-201.";
  const found = [...sample.matchAll(rx)].map((m) => m[0]);
  assert.deepEqual(found, ["See 3/A401", "ELEV 2/A201 SIM", "A-A/A-301", "N/A-201"]);

  const stackedHits = pairStackedCalloutHits(
    [
      { str: "3", x: 108, y: 500, width: 8, height: 10 },
      { str: "A-401", x: 96, y: 486, width: 32, height: 10 },
      { str: "A-201", x: 200, y: 500, width: 32, height: 10 },
      { str: "A-301", x: 200, y: 486, width: 32, height: 10 },
    ],
    "doc1",
    0,
    targets,
    opts,
  );
  assert.equal(stackedHits.length, 1);
  assert.equal(stackedHits[0]?.match, "3/A-401");

  const linked = hyperlinksFromAutoHits(
    [
      hit(0, "3/A401", 10, 10, 40, 12),
      hit(0, "ELEV 2/A201 SIM", 60, 10, 90, 12),
      ...stackedHits,
    ],
    targets,
    4,
    [],
    (() => { let n = 0; return () => `x-${++n}`; })(),
    opts,
  );
  assert.equal(linked.links.length, 3);
  assert.deepEqual(linked.links[0]?.action, { kind: "jumpPage", page: 1, zoom: "inherit" });
  assert.equal(linked.links[0]?.title, "Detail 3 → A-401");
  assert.equal(linked.links[1]?.title, "Elevation 2 (SIM) → A-201");
  assert.deepEqual(linked.links[2]?.action, { kind: "jumpPage", page: 1, zoom: "inherit" });
});

test("autoLink matches Draft 0.9.21 See index/sheet back-reference callouts", () => {
  const targets = collectAutoLinkTargets({
    pageCount: 3,
    pageLabels: ["A-101 Floor Plan", "A-201 Elevations", "S-102 Framing"],
  });
  const opts: AutoLinkOptions = { sheets: true, pageRefs: false, places: false, urls: false, detailCallouts: true };
  const rx = buildAutoLinkRegex(targets, opts)!;
  const sample = "See 1/A-201 and See 3 / S-102 for coordination.";
  const found = [...sample.matchAll(rx)].map((m) => m[0]);
  assert.deepEqual(found, ["See 1/A-201", "See 3 / S-102"]);

  const linked = hyperlinksFromAutoHits(
    [
      hit(0, "See 1/A-201", 10, 10, 70, 12),
      hit(0, "See 3 / S-102", 90, 10, 80, 12),
    ],
    targets,
    3,
    [],
    (() => { let n = 0; return () => `br-${++n}`; })(),
    opts,
  );
  assert.equal(linked.links.length, 2);
  assert.deepEqual(linked.links[0]?.action, { kind: "jumpPage", page: 1, zoom: "inherit" });
  assert.deepEqual(linked.links[1]?.action, { kind: "jumpPage", page: 2, zoom: "inherit" });
});

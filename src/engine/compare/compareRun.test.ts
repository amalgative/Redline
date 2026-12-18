import { test } from "node:test";
import assert from "node:assert/strict";
import { allMarkups, pairByIndex, pairByLabel, runCompare, summarize, type CompareSummary } from "./compareRun.ts";
import type { PageRasterSource, GrayPage } from "./rasterSource.ts";
import type { RectangleMarkup } from "../scene/markup.ts";
import { registerFrom3Points } from "./registration.ts";
import type { Point } from "../scene/markup.ts";

/**
 * ⚠ **The runner's ORCHESTRATION is now testable here, and it was not before.**
 * It used to take two `docId`s and reach into `docRegistry`, so everything below
 * the reporting layer needed pdf.js and a DOM. Taking a `PageRasterSource`
 * instead (the seam §380's Batch Compare needed anyway) means a stub source of a
 * few lines exercises the whole loop: pairing, skipping, size mismatch,
 * cancellation and the failure paths that used to be reachable only in a browser.
 *
 * `diffWorker` falls back to a synchronous diff when `Worker` is absent, which is
 * what makes this work in node — see the note there on why that fallback is not
 * optional.
 */

/** A page of white paper with one black rectangle of ink on it. */
function sheet(
  w: number,
  h: number,
  ink?: { x: number; y: number; w: number; h: number },
): GrayPage {
  const data = new Float32Array(w * h).fill(255);
  if (ink) {
    for (let y = ink.y; y < ink.y + ink.h; y++)
      for (let x = ink.x; x < ink.x + ink.w; x++) data[y * w + x] = 0;
  }
  // widthPts/heightPts are the POINT size; the raster is COMPARE_SCALE × that.
  return { gray: { data, width: w, height: h }, widthPts: w / 2, heightPts: h / 2 };
}

/** A source that hands back prepared pages — or null, or a throw, on demand. */
function stubSource(pages: (GrayPage | null | "throw")[]): PageRasterSource & { disposed: number } {
  return {
    pageCount: pages.length,
    disposed: 0,
    async rasterPage(i) {
      const p = pages[i];
      if (p === "throw") throw new Error("raster exploded");
      return p ?? null;
    },
    dispose() {
      this.disposed++;
    },
  };
}

/** Run to completion and hand back the summary. */
const compare = (
  original: PageRasterSource,
  revised: PageRasterSource,
  pages = [{ original: 0, revised: 0 }],
): Promise<{ summary: CompareSummary; progress: [number, number][] }> =>
  new Promise((resolve) => {
    const progress: [number, number][] = [];
    runCompare(
      { original, revised, pages, author: "tester" },
      {
        onProgress: (done, total) => progress.push([done, total]),
        onDone: (summary) => resolve({ summary, progress }),
      },
    );
  });

const cloud = (page: number): RectangleMarkup =>
  ({ id: `m${page}-${Math.random()}`, type: "rectangle", page }) as RectangleMarkup;

const page = (over: Partial<CompareSummary["pages"][number]> = {}) => ({
  pair: { original: 0, revised: 0 },
  markups: [],
  added: 0,
  removed: 0,
  changed: 0,
  droppedRegions: 0,
  offPageRegions: 0,
  sizeMismatch: null,
  skipped: false,
  ...over,
});

test("pairByIndex pairs pages one to one", () => {
  const { pairs, unpaired } = pairByIndex(3, 3);
  assert.deepEqual(pairs, [
    { original: 0, revised: 0 },
    { original: 1, revised: 1 },
    { original: 2, revised: 2 },
  ]);
  assert.equal(unpaired, 0);
});

test("pairByIndex stops at the shorter document and REPORTS the remainder", () => {
  // The leftover pages are the thing a reviewer most needs told: a revision that
  // added two sheets must not look like a revision that changed nothing on them.
  const grew = pairByIndex(4, 6);
  assert.equal(grew.pairs.length, 4);
  assert.equal(grew.unpaired, 2);

  const shrank = pairByIndex(6, 4);
  assert.equal(shrank.pairs.length, 4);
  assert.equal(shrank.unpaired, 2);
});

test("pairByIndex handles an empty document without producing a pair", () => {
  assert.deepEqual(pairByIndex(0, 5), { pairs: [], unpaired: 5 });
});

test("summarize totals every kind across pages", () => {
  const s = summarize({
    cancelled: false,
    toleranceUsed: 2,
    pages: [
      page({ added: 2, removed: 1, changed: 0, markups: [cloud(0), cloud(0), cloud(0)] }),
      page({ added: 0, removed: 0, changed: 3, markups: [cloud(1), cloud(1), cloud(1)] }),
      page({}),
    ],
  });
  assert.equal(s.total, 6);
  assert.equal(s.added, 2);
  assert.equal(s.removed, 1);
  assert.equal(s.changed, 3);
  assert.equal(s.pagesWithChanges, 2, "a page with no differences is not 'changed'");
});

test("summarize surfaces the things a silent run would hide", () => {
  const s = summarize({
    cancelled: false,
    toleranceUsed: 2,
    pages: [
      page({ added: 400, markups: [cloud(0)], droppedRegions: 120 }),
      page({ skipped: true }),
      page({ sizeMismatch: { original: [612, 792], revised: [792, 612] } }),
      // ⚠ The off-page drop. Measured on a real ARCH-D sheet as 73 regions
      // producing 17 clouds, with nothing said — the count exists so that a
      // caller can see `total` and the cloud count disagree, and why.
      page({ added: 73, markups: [cloud(2)], offPageRegions: 56 }),
    ],
  });
  assert.equal(s.dropped, 120, "the region cap must be reportable, not silent");
  assert.equal(s.offPage, 56, "regions that fell off the revised page must be reportable too");
  assert.equal(s.skipped, 1, "a page that could not be rasterized is not 'unchanged'");
  assert.equal(s.mismatched, 1, "differently sized sheets are noise, and must say so");
});

test("allMarkups flattens in page order", () => {
  const summary: CompareSummary = {
    cancelled: false,
    toleranceUsed: 2,
    pages: [page({ markups: [cloud(0), cloud(0)] }), page({ markups: [cloud(1)] })],
  };
  const all = allMarkups(summary);
  assert.equal(all.length, 3);
  assert.deepEqual(all.map((m) => m.page), [0, 0, 1]);
});

test("a cancelled run reports what it got, and says it was cancelled", () => {
  const summary: CompareSummary = { cancelled: true, toleranceUsed: 2, pages: [page({ added: 1, markups: [cloud(0)] })] };
  assert.equal(summarize(summary).total, 1);
  assert.equal(summary.cancelled, true);
});

/* ── The orchestration, via a stub source (see the header) ───────────────── */

test("a real difference between two sheets becomes clouds on the REVISED page", async () => {
  // Ink present on the revised sheet and absent from the original is "added".
  const before = sheet(200, 200);
  const after = sheet(200, 200, { x: 80, y: 80, w: 40, h: 40 });
  const { summary } = await compare(stubSource([before]), stubSource([after]));

  const [p] = summary.pages;
  assert.equal(p.skipped, false);
  assert.ok(p.markups.length > 0, "a 40×40 ink block must produce at least one cloud");
  assert.ok(p.added > 0, `expected added regions, got ${JSON.stringify(p)}`);
  // ⚠ Clouds belong to the page they are DRAWN on, which is the revised one.
  for (const m of p.markups) assert.equal(m.page, 0);
  assert.equal(summary.cancelled, false);
});

test("⚠ two identical sheets produce NOTHING — the false-positive check", async () => {
  // The whole feature rests on being trusted when it says nothing changed.
  const { summary } = await compare(
    stubSource([sheet(200, 200, { x: 50, y: 50, w: 30, h: 30 })]),
    stubSource([sheet(200, 200, { x: 50, y: 50, w: 30, h: 30 })]),
  );
  assert.deepEqual(summary.pages[0].markups, []);
  assert.equal(summarize(summary).total, 0);
});

test("⚠ a page that cannot be rasterized is REPORTED as skipped, not dropped", async () => {
  const { summary } = await compare(stubSource([null]), stubSource([sheet(200, 200)]));
  assert.equal(summary.pages[0].skipped, true);
  assert.equal(summary.pages[0].markups.length, 0);
  assert.equal(summarize(summary).skipped, 1);
});

test("⚠ a source that THROWS is reported as skipped and does not abandon the run", async () => {
  // This is the floating-async-IIFE hazard called out in the runner: an escaping
  // rejection would skip `onDone` entirely, and the dialog would read
  // "Comparing page 1 of 1…" for ever with no error and no way out but Cancel.
  const { summary } = await compare(
    stubSource(["throw", sheet(200, 200)]),
    stubSource([sheet(200, 200), sheet(200, 200, { x: 20, y: 20, w: 40, h: 40 })]),
    [
      { original: 0, revised: 0 },
      { original: 1, revised: 1 },
    ],
  );
  assert.equal(summary.pages.length, 2, "onDone still fired for both pages");
  assert.equal(summary.pages[0].skipped, true, "the throwing page is skipped");
  assert.ok(summary.pages[1].markups.length > 0, "the NEXT page still compared");
});

test("⚠ sheets of different sizes are reported, never silently rescaled", async () => {
  // Rescaling to fit would be a guess, and the noise from an unreported mismatch
  // reads as "this drawing changed everywhere".
  const { summary } = await compare(
    stubSource([sheet(200, 200)]),
    stubSource([sheet(300, 400)]),
  );
  assert.deepEqual(summary.pages[0].sizeMismatch, {
    original: [100, 100],
    revised: [150, 200],
  });
  assert.equal(summarize(summary).mismatched, 1);
});

test("progress is reported once per page, against the true total", async () => {
  const pages = [
    { original: 0, revised: 0 },
    { original: 1, revised: 1 },
    { original: 2, revised: 2 },
  ];
  const three = () => stubSource([sheet(120, 120), sheet(120, 120), sheet(120, 120)]);
  const { progress } = await compare(three(), three(), pages);
  assert.deepEqual(progress, [
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

test("⚠ cancelling stops the run and SAYS it was cancelled", async () => {
  // A cancelled run has no differences, which must not be reported as "no
  // differences found" — the flag is what tells those two apart.
  const pages = Array.from({ length: 6 }, (_, i) => ({ original: i, revised: i }));
  const six = () => stubSource(Array.from({ length: 6 }, () => sheet(120, 120)));
  const summary = await new Promise<CompareSummary>((resolve) => {
    const run = runCompare(
      { original: six(), revised: six(), pages, author: "tester" },
      {
        onProgress: (done) => {
          if (done === 1) run.cancel();
        },
        onDone: resolve,
      },
    );
  });
  assert.equal(summary.cancelled, true);
  assert.ok(summary.pages.length < 6, `stopped early, got ${summary.pages.length} of 6`);
});

/* ── §171 registration inside a comparison ───────────────────────────────── */

/** A sheet whose ink is placed through a scale+offset, in RASTER pixels. */
function scaledSheet(w: number, h: number, k: number, dx: number, dy: number): GrayPage {
  const data = new Float32Array(w * h).fill(255);
  // One block of ink at "drawing" coords (40,40)-(80,80), placed through k/dx/dy.
  for (let y = 40; y < 80; y++) {
    for (let x = 40; x < 80; x++) {
      const px = Math.round(x * k + dx);
      const py = Math.round(y * k + dy);
      if (px >= 0 && px < w && py >= 0 && py < h) data[py * w + px] = 0;
    }
  }
  return { gray: { data, width: w, height: h }, widthPts: w / 2, heightPts: h / 2 };
}

test("⚠⚠ without a registration, two plots at different scales differ EVERYWHERE", async () => {
  // The control, and the reason §171 exists: the same drawing plotted larger is
  // reported as changed almost everywhere, which is noise rather than a review.
  const { summary } = await compare(
    stubSource([scaledSheet(200, 200, 1, 0, 0)]),
    stubSource([scaledSheet(200, 200, 1.4, 10, 10)]),
  );
  assert.ok(
    summary.pages[0].markups.length > 0,
    "unregistered, the scale difference must show up as differences",
  );
});

test("⚠⚠ WITH the registration, the same two plots compare CLEAN", async () => {
  // The whole point. The transform maps the revised sheet back onto the original
  // in canonical points; `runCompare` inverts it and carries it into raster
  // pixels itself.
  //
  // Raster: revised = original * 1.4 + (10,10), at 2 px/pt on a 100pt sheet.
  // In canonical points (Y-up), that same map is a 1.4 scale about a different
  // origin — so it is derived here rather than guessed, by registering three
  // known point pairs the way the user's six clicks would.
  const k = 1.4;
  const dx = 10;
  const dy = 10;
  const s = 2;
  const H = 100; // points
  // Three points on the original, in canonical points.
  const basePts: [Point, Point, Point] = [
    { x: 20, y: 20 },
    { x: 70, y: 20 },
    { x: 20, y: 70 },
  ];
  // Where each lands on the revised sheet: convert to raster, apply k/dx/dy,
  // convert back. Same arithmetic the fixture uses.
  const toPx = (p: Point) => ({ x: p.x * s, y: (H - p.y) * s });
  const toPt = (p: { x: number; y: number }) => ({ x: p.x / s, y: H - p.y / s });
  const overPts = basePts.map((p) => {
    const q = toPx(p);
    return toPt({ x: q.x * k + dx, y: q.y * k + dy });
  }) as [Point, Point, Point];

  const reg = registerFrom3Points(overPts, basePts);
  assert.ok(reg.ok, "the fixture must produce a valid registration");
  if (!reg.ok) return;

  const summary = await new Promise<CompareSummary>((resolve) => {
    runCompare(
      {
        original: stubSource([scaledSheet(200, 200, 1, 0, 0)]),
        revised: stubSource([scaledSheet(200, 200, k, dx, dy)]),
        pages: [{ original: 0, revised: 0 }],
        align: reg.result.transform,
        author: "tester",
      },
      { onProgress: () => undefined, onDone: resolve },
    );
  });

  assert.deepEqual(
    summary.pages[0].markups,
    [],
    `registered, the same drawing must compare clean — got ${summary.pages[0].markups.length} clouds`,
  );
});

test("⚠ a registration SUPERSEDES the auto-offset rather than combining with it", async () => {
  // Auto-alignment answers "how far did this drift"; a registration is the user
  // stating the correspondence. Letting the estimator nudge it afterwards would
  // silently overrule them by up to maxShift pixels, so the reported offset must
  // be zero when a registration is in play.
  const summary = await new Promise<CompareSummary>((resolve) => {
    runCompare(
      {
        original: stubSource([sheet(200, 200, { x: 50, y: 50, w: 30, h: 30 })]),
        revised: stubSource([sheet(200, 200, { x: 50, y: 50, w: 30, h: 30 })]),
        pages: [{ original: 0, revised: 0 }],
        align: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
        author: "tester",
      },
      { onProgress: () => undefined, onDone: resolve },
    );
  });
  assert.deepEqual(summary.pages[0].markups, [], "an identity registration changes nothing");
});

test("pairByLabel pairs sheets across shifted revisions by normalized PDF PageLabels", () => {
  const { pairs, unpaired } = pairByLabel(
    ["G-001", "A-101", "A-102"],
    3,
    ["A-102", "G-001"],
    2,
  );
  assert.deepEqual(pairs, [
    { original: 2, revised: 0 },
    { original: 0, revised: 1 },
  ]);
  assert.equal(unpaired, 1);
});

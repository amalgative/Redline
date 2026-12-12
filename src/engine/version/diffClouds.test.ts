import { test } from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import { COMPARE_SUBJECT, DEFAULT_CLOUD_STYLE } from "../compare/compareMarkups.ts";
import { VERSION_DIFF_SUBJECT, versionDiffClouds } from "./diffClouds.ts";
import type { VisualDiff } from "./repo.ts";

/**
 * §H2.4's visual diff on the canvas.
 *
 * The requirement being tested is not "clouds appear" — it is that they come
 * out of the SAME machinery §275 Compare uses, so the two cannot diverge in how
 * a difference looks.
 */

const CTX = {
  page: 0,
  widthPts: 612,
  heightPts: 792,
  layerId: null,
  author: "dev",
  createdAt: 1_700_000_000_000,
};

function rect(id: string, x: number, y = 100, page = 0): Markup {
  return {
    id,
    type: "rectangle",
    page,
    layerId: null,
    x,
    y,
    width: 40,
    height: 30,
    strokeColor: "#000000",
    strokeWidth: 1,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
  } as unknown as Markup;
}

const empty: VisualDiff = { added: [], deleted: [], modified: [] };

// ── The requirement: ONE highlight path ──────────────────────────────────

test("⚠⚠ §H2.4 — the clouds use the SAME style as Compare, not a parallel one", () => {
  const r = versionDiffClouds(
    { ...empty, added: [rect("a", 100)], deleted: [rect("d", 200)], modified: [{ before: rect("m", 300), after: rect("m", 320) }] },
    CTX,
  );
  assert.equal(r.clouds.length, 3);
  const byColour = Object.fromEntries(r.clouds.map((c) => [c.subject, c.strokeColor]));
  // §H2.4: added → green, deleted → red, modified → orange. These values come
  // from DEFAULT_CLOUD_STYLE, so a change there moves BOTH features together.
  assert.equal(byColour[VERSION_DIFF_SUBJECT.added], DEFAULT_CLOUD_STYLE.added);
  assert.equal(byColour[VERSION_DIFF_SUBJECT.removed], DEFAULT_CLOUD_STYLE.removed);
  assert.equal(byColour[VERSION_DIFF_SUBJECT.changed], DEFAULT_CLOUD_STYLE.changed);
  // …and every one is a cloud, like a compare cloud.
  for (const c of r.clouds) {
    assert.equal(c.lineStyle, "cloud");
    assert.equal(c.type, "rectangle");
    assert.equal(c.strokeWidth, DEFAULT_CLOUD_STYLE.strokeWidth);
    assert.equal(c.fillColor, null);
  }
});

test("⚠ the SUBJECT is NOT Compare's — the two must group separately", () => {
  const r = versionDiffClouds({ ...empty, added: [rect("a", 100)] }, CTX);
  assert.equal(r.clouds[0].subject, VERSION_DIFF_SUBJECT.added);
  assert.notEqual(r.clouds[0].subject, COMPARE_SUBJECT.added);
  // Subject is the grouping key in the Markups List: sharing it would merge a
  // version diff with a sheet comparison into one indistinguishable group.
  for (const k of ["added", "removed", "changed"] as const) {
    assert.notEqual(VERSION_DIFF_SUBJECT[k], COMPARE_SUBJECT[k]);
    assert.match(VERSION_DIFF_SUBJECT[k], /^Version — /);
  }
});

// ── Geometry ─────────────────────────────────────────────────────────────

test("a cloud is PADDED outward, so the change stays legible under it", () => {
  const r = versionDiffClouds({ ...empty, added: [rect("a", 100, 100)] }, CTX);
  const c = r.clouds[0];
  const p = DEFAULT_CLOUD_STYLE.padding;
  assert.equal(c.x, 100 - p);
  assert.equal(c.y, 100 - p);
  assert.equal(c.width, 40 + 2 * p);
  assert.equal(c.height, 30 + 2 * p);
});

test("⚠⚠ a MODIFIED markup is clouded around before AND after, not just after", () => {
  // A moved markup: clouding only the destination hides where it came from,
  // which is the half a reviewer actually needs.
  const r = versionDiffClouds(
    { ...empty, modified: [{ before: rect("m", 100), after: rect("m", 300) }] },
    CTX,
  );
  assert.equal(r.clouds.length, 1);
  const c = r.clouds[0];
  const p = DEFAULT_CLOUD_STYLE.padding;
  assert.equal(c.x, 100 - p, "must start at the BEFORE position");
  assert.equal(c.x + c.width, 340 + p, "must reach the AFTER position");
});

test("⚠ a change at the sheet edge is CLAMPED to the page, not left hanging off it", () => {
  // A markup outside the CropBox exports as an annotation that disappears.
  const r = versionDiffClouds({ ...empty, added: [rect("a", 0, 0)] }, CTX);
  const c = r.clouds[0];
  assert.equal(c.x, 0, "clamped to the left edge");
  assert.equal(c.y, 0, "clamped to the bottom edge");
  assert.ok(c.x + c.width <= CTX.widthPts);
  assert.ok(c.y + c.height <= CTX.heightPts);
});

test("⚠ a change that clamps away entirely is COUNTED, never silently dropped", () => {
  // Entirely off the right edge of the page.
  const far = rect("a", CTX.widthPts + 500);
  const r = versionDiffClouds({ ...empty, added: [far] }, CTX);
  assert.equal(r.clouds.length, 0);
  assert.equal(r.offPage, 1, "the drop must be reported — a silent one looks like 'few changes'");
});

// ── Pages ────────────────────────────────────────────────────────────────

test("⚠ only markups on THIS page are clouded; the rest are counted", () => {
  const r = versionDiffClouds(
    { ...empty, added: [rect("here", 100, 100, 0), rect("there", 100, 100, 3)] },
    CTX,
  );
  assert.equal(r.clouds.length, 1);
  assert.equal(r.otherPages, 1);
});

test("⚠ a markup MOVED between pages clouds on both — as removed here, added there", () => {
  const diff: VisualDiff = { ...empty, modified: [{ before: rect("m", 100, 100, 0), after: rect("m", 100, 100, 1) }] };
  const p0 = versionDiffClouds(diff, CTX);
  const p1 = versionDiffClouds(diff, { ...CTX, page: 1 });
  assert.equal(p0.clouds.length, 1, "page 0 shows where it left");
  assert.equal(p1.clouds.length, 1, "page 1 shows where it arrived");
  // Neither side is counted as "another page" — both were clouded somewhere.
  assert.equal(p0.otherPages, 0);
  assert.equal(p1.otherPages, 0);
});

test("a modified pair entirely on another page is counted once, not twice", () => {
  const diff: VisualDiff = { ...empty, modified: [{ before: rect("m", 100, 100, 5), after: rect("m", 120, 100, 5) }] };
  const r = versionDiffClouds(diff, CTX);
  assert.equal(r.clouds.length, 0);
  assert.equal(r.otherPages, 1);
});

// ── Degenerate ───────────────────────────────────────────────────────────

test("an empty diff produces nothing and reports nothing", () => {
  assert.deepEqual(versionDiffClouds(empty, CTX), { clouds: [], offPage: 0, otherPages: 0 });
});

test("every cloud carries the author and page it was asked for", () => {
  const r = versionDiffClouds({ ...empty, added: [rect("a", 100), rect("b", 200)] }, CTX);
  assert.equal(r.clouds.length, 2);
  for (const c of r.clouds) {
    assert.equal(c.author, "dev");
    assert.equal(c.page, 0);
    assert.equal(c.createdAt, CTX.createdAt);
  }
  // ⚠ Distinct ids, or inserting them collides in the scene store.
  assert.equal(new Set(r.clouds.map((c) => c.id)).size, 2);
});

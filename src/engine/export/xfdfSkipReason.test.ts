import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TIER_A, TIER_B, TIER_C, NOT_XFDF, exportXfdf } from "./xfdf.ts";
import type { Markup, MarkupType } from "../scene/markup.ts";

/**
 * What we TELL the user about a markup we could not export.
 *
 * ⚠⚠ The reason came from a two-branch ternary whose `else` read *"Tier C —
 * needs an AP stream (count / symbol / flag carry app semantics)"*. `redaction`
 * is in no tier, so it fell through and was reported with a sentence naming
 * three types that exclude it — **wrong in 100% of the cases where it fired for
 * that type**, which is exactly the `MULTICORELINK` misdiagnosis again ("carries
 * no destination" on 23 links that all had one).
 *
 * ⚠ So the guard is not "redaction says the right thing" — that is one instance
 * of a class. It is: **no type may be handed a reason that claims membership of
 * a set it is not in**, checked against every type in the model. A new markup
 * type added tomorrow cannot quietly inherit somebody else's explanation.
 */

const ALL_TYPES: MarkupType[] = [
  "arc", "area", "arrow", "callout", "count", "ellipse", "flag", "highlight",
  "image", "legend", "length", "lengthdim", "line", "model3d", "note", "pen", "polygon",
  "polylength", "polyline", "rectangle", "redaction", "symbol", "text",
];

/** The types this sweep expects to come out the other side — everything that is
 *  not excluded by decision. See `NOT_XFDF` in `xfdf.ts` for why `model3d` is. */
const EXPORTED_TYPES = ALL_TYPES.filter((t) => !NOT_XFDF.includes(t));

/** A minimally-shaped markup of the given type — enough to reach the tier gate. */
function stub(type: MarkupType): Markup {
  const base = {
    id: `m-${type}`, page: 0, layerId: null, type,
    x: 10, y: 10, width: 100, height: 50,
    x1: 10, y1: 10, x2: 60, y2: 40, mx: 35, my: 25,
    cx: 50, cy: 50, rx: 20, ry: 10,
    points: [{ x: 10, y: 10 }, { x: 60, y: 40 }],
    content: "", leaders: [], fontSize: 10, lineHeight: 1.2,
    textColor: "#000000", symbolId: "north-arrow",
    strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
    fillColor: null, fillOpacity: 1, lineStyle: "solid",
    author: "test", createdAt: 0, subject: type,
  };
  return base as unknown as Markup;
}

test("⚠ the model's type list here matches the union — or this sweep tests a stale set", () => {
  // A source read, deliberately: if a type is added to `markup.ts` and not to
  // ALL_TYPES, every test below silently stops covering it.
  const src = readFileSync(fileURLToPath(new URL("../scene/markup.ts", import.meta.url)), "utf8");
  const union = src.slice(src.indexOf("export type Markup ="), src.indexOf("export type MarkupType"));
  /**
   * ⚠⚠⚠ **`[A-Za-z]+` WAS BLIND TO A TYPE NAME CONTAINING A DIGIT, AND THAT IS
   * A GUARD THAT CANNOT FAIL.** `Model3DMarkup` does not match `\|\s*([A-Za-z]+)Markup`
   * at all — the `3` breaks the run of letters, so the union member was not
   * merely mis-read, it was INVISIBLE. `names.length` then equalled the stale
   * `ALL_TYPES.length` and this census passed while covering one type fewer
   * than the model has. Found 2026-09-19 by adding `model3d`; the count
   * happened to still match, which is precisely why nothing would have fired.
   * ▶ `[A-Za-z0-9]` — a type name is an identifier, not a word.
   */
  const names = [...union.matchAll(/\|\s*([A-Za-z0-9]+)Markup/g)].map((m) => m[1].toLowerCase());
  assert.equal(names.length, ALL_TYPES.length, `union has ${names.length} members, ALL_TYPES has ${ALL_TYPES.length}`);
  for (const n of names) {
    assert.ok(ALL_TYPES.includes(n as MarkupType), `${n} is in the union but not in ALL_TYPES`);
  }
});

test("⚠⚠ no skipped type is told it is Tier C unless it IS Tier C", () => {
  // The defect, stated as the invariant it violated.
  for (const type of ALL_TYPES) {
    const { skipped } = exportXfdf([stub(type)], {});
    for (const s of skipped) {
      if (/Tier C/.test(s.reason)) {
        assert.ok(
          TIER_C.includes(s.type),
          `"${s.type}" was told: ${s.reason}\n  — but TIER_C is [${TIER_C.join(", ")}]`,
        );
      }
    }
  }
});

test("⚠ and the reason never names a tier the type is absent from", () => {
  // The general form. A reason mentioning "Tier A"/"Tier B"/"Tier C" is a claim
  // about membership, and a claim has to hold.
  const tiers: [RegExp, readonly MarkupType[]][] = [
    [/Tier A/, TIER_A], [/Tier B/, TIER_B], [/Tier C/, TIER_C],
  ];
  for (const type of ALL_TYPES) {
    for (const s of exportXfdf([stub(type)], {}).skipped) {
      for (const [re, list] of tiers) {
        if (re.test(s.reason)) {
          assert.ok(list.includes(s.type), `"${s.type}" reason claims ${re.source}: ${s.reason}`);
        }
      }
    }
  }
});

test("every skipped type gets a non-empty reason that points somewhere", () => {
  for (const type of ALL_TYPES) {
    for (const s of exportXfdf([stub(type)], {}).skipped) {
      assert.ok(s.reason.length > 10, `${s.type}: reason too thin — "${s.reason}"`);
      assert.match(s.reason, /XFDF_CONFORMANCE\.md/, `${s.type}: the reason must point at the doc`);
    }
  }
});

test("⚠⚠ redaction is EXPORTED now — conformance item 8, decided 2026-08-04", () => {
  /**
   * This test used to assert the opposite, and correctly: redaction was in no
   * tier, so it was reported with an accurate "Not classified" reason and
   * nothing of it reached the XML. The report was the only signal a whole
   * redaction QUEUE had just been dropped.
   *
   * ⚠ Item 8 named two candidates and asked for a decision. Tier C won on the
   * cost of the alternative — the queue IS the feature — so the honest report
   * is replaced by the mark actually surviving.
   *
   * ⚠ The old reason string is gone with it. A message that can no longer fire
   * is a claim nobody can check, and this file exists because of a reason that
   * was wrong every time it fired.
   */
  const { skipped, xml } = exportXfdf([stub("redaction")], {});
  assert.deepEqual(skipped, [], "redaction is Tier C now and must not be reported as skipped");
  assert.match(xml, /amed:type="redaction"/, "the mark itself must reach the XML");
});

test("⚠⚠ EVERY type exports — and the sweep is not vacuous", () => {
  /**
   * ⚠⚠ **The skip list is now EMPTY, and that is the finding.** This assertion
   * has been rewritten twice as types left the list — `count` when Tier C was
   * wired, then `arc` / `callout` / `highlight` / `redaction` on 2026-08-04
   * when conformance items 2, 3, 5 and 8 were finally implemented. Every one of
   * those had a resolution written in the doc and not done, and until it was
   * done that markup was DROPPED from every export.
   *
   * ⚠ An empty `skipped` is exactly what a vacuous test looks like, so the
   * non-vacuity anchor moved: it is no longer "we saw a skip" but "we saw every
   * type come out the other side". If `stub()` ever produces something
   * `exportXfdf` rejects before the tier gate, the XML count drops and this
   * fails.
   *
   * ⚠ The reason machinery stays and stays tested above. A type added tomorrow
   * arrives with no tier, and the day it does, this is what tells you.
   */
  const res = exportXfdf(EXPORTED_TYPES.map(stub), {});
  assert.deepEqual(res.skipped.map((s) => s.type).sort(), [], "a type is being dropped from XFDF");
  const written = (res.xml.match(/<(square|circle|line|polyline|polygon|ink|freetext|text|stamp|highlight)\b/g) ?? []).length;
  assert.equal(written, EXPORTED_TYPES.length, `${written} elements for ${EXPORTED_TYPES.length} types — the stubs did not all reach the gate`);
  // ⚠ And the excluded set is excluded BY DECISION, not by having been
  // forgotten: each one is reported, with a reason that points at the doc.
  assert.ok(NOT_XFDF.length > 0, "NOT_XFDF is empty — this half of the sweep is vacuous");
  for (const type of NOT_XFDF) {
    const one = exportXfdf([stub(type)], {});
    assert.deepEqual(one.skipped.map((s) => s.type), [type], `${type} must be REPORTED, not silently dropped`);
    assert.match(one.skipped[0].reason, /XFDF_CONFORMANCE\.md/);
  }
});

const XFDF_DOC = fileURLToPath(new URL("../../../docs/XFDF_CONFORMANCE.md", import.meta.url));

test("⚠ the conformance doc records the DECISION, not just the type", { skip: existsSync(XFDF_DOC) ? false : "docs/XFDF_CONFORMANCE.md is excluded in the public snapshot" }, () => {
  // Being outside every tier was a decision someone had to make, and what made
  // it invisible was that no list mentioned it. Now that it is made, the doc
  // has to say so — a resolved item that still reads as open sends the next
  // session to re-decide it.
  const doc = readFileSync(XFDF_DOC, "utf8");
  const outOfSpec = doc.slice(doc.indexOf("## Out of spec"));
  assert.match(outOfSpec, /`redaction`/, "redaction must still appear under Out of spec");
  assert.match(outOfSpec, /RESOLVED/, "item 8 must record that the decision was taken");
});

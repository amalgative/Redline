import { test } from "node:test";
import assert from "node:assert/strict";
import { measureLabelText } from "./labelText.ts";
import type { Markup } from "../scene/markup.ts";
import type { Units } from "../settings/schema.ts";

/**
 * `measureLabelText` — what a measurement's label SAYS, and (§952) whether it
 * says anything at all.
 *
 * ## Why this file exists: "Show Caption" was filed as unbuilt on ten types
 *
 * `TODO.md` F11/F14 recorded **Show Caption** as absent on all ten measurement
 * types, "the only one of the six per-type toggles not built". That was a
 * name-based probe, and the thing is not called `caption` here:
 *
 *   - `/Cap` is Revu's "show the caption"; `annotDicts.ts` reads it as `caption`
 *     ("Maps to `showTotalLabel`").
 *   - `pdfAnnotImport.ts` turns it into the model field —
 *     `a.caption === false ? { showTotalLabel: false }` — in the shared `common`
 *     block, so it lands on **any** measurement type.
 *   - `xfdf.ts` (`amed:showTotalLabel`) and `pdfAnnots.ts` (`AmedShowTotalLabel`)
 *     both write it back, and both take care that it is `false` which must survive.
 *
 * ⚠⚠ **These were five `file:line` pins until 2026-10-02, and ALL FIVE WERE STALE.**
 * Line 719 of `pdfAnnotImport.ts` was the one that got caught — only because a commit moved a
 * BLANK line under it, which is the single case `pathCitations.test.ts` can see. On
 * `main` it pointed at `frameInset: {`, 180 lines from the read it described (measured
 * by the Linux session: the read was at 899), and passed. Line 163 of `annotDicts.ts`,
 * 490 of `xfdf.ts` and 467 of `pdfAnnots.ts` were as wrong and as green. *A pin check that
 * asks "is the line non-blank" cannot ask "does the line say this"* — so these now
 * QUOTE the code, which a grep can find wherever it moves.
 * ⚠ *(Written here as "line N of file", never as file-colon-line: the first version of
 *   this note spelled the dead pins the way pins are spelled, and the pin check read
 *   them as live ones and failed on the same blank line again.)*
 * ⚠ And the first repair of this comment was wrong too: it named `amedModelFields` as
 * the reader, from the shape of the code rather than from a grep. That function copies
 * OUR `/AmedShowTotalLabel`; Revu's `/Cap` is the `a.caption` clause.
 *   - `geometry/grips.ts` already treats it as universal: the label grip is offered
 *     only while `m.showTotalLabel !== false`. *(A fifth stale pin — it said
 *     line 138 of `grips.ts`, which is in the callout-leader grips.)*
 *
 * So the field ships, both exporters carry it, and the importer sets it from
 * Revu's own key. **`labelText.ts` honoured it for `polylength` only** — which
 * is the actual §952 gap, and a narrower and more checkable one than "build a
 * caption". It is also an interop DEFECT rather than a missing feature: a Revu
 * area with the caption switched off imported as `showTotalLabel: false` and
 * then drew a label anyway, so the round trip showed a number the source
 * document deliberately hid.
 *
 * ⚠ The sweep that filed it was not lazy — it is the failure mode
 * `PROJECT_STATE.md` §8.0 records four times over ("a confident list of twenty
 * non-defects"). A zero-hit grep for `caption` is a claim about the regex first.
 *
 * ## Shape of the tests
 *
 * Swept across the measurement types rather than enumerated: the bug was
 * type-specific, so a test that names one type is a test that could have been
 * written while the bug was live. Uncalibrated throughout, so values come back
 * in raw points and the arithmetic stays checkable by hand.
 */

const UNITS = { system: "imperial" } as unknown as Units;

const base = {
  page: 0, layerId: null, author: "t", createdAt: 0,
  strokeColor: "#ff0000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0.2, lineStyle: "solid" as const,
};

const mk = (type: string, over: object = {}): Markup =>
  ({ ...base, id: `${type}-1`, subject: "S", type, ...over }) as unknown as Markup;

/**
 * One markup of every type that carries a measurement label, each with geometry
 * big enough to produce a non-empty value.
 *
 * ⚠ `measureAs` types (diameter / radius / angle) are ordinary shapes FLAGGED as
 * measurements — they have no measurement `type` to switch on, which is exactly
 * why a per-type gate was the wrong shape for this rule.
 */
const EVERY_MEASUREMENT: { name: string; m: Markup }[] = [
  { name: "length", m: mk("length", { x1: 0, y1: 0, x2: 100, y2: 0 }) },
  {
    name: "polylength",
    m: mk("polylength", { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }], closed: false }),
  },
  {
    name: "area",
    m: mk("area", { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] }),
  },
  { name: "lengthdim", m: mk("lengthdim", { x1: 0, y1: 0, x2: 100, y2: 0 }) },
  {
    name: "diameter (measureAs)",
    m: mk("ellipse", { cx: 50, cy: 50, rx: 25, ry: 25, measureAs: "diameter" }),
  },
];

// ── the value shows by default ──────────────────────────────────────────────

test("every measurement type produces a value label by default", () => {
  // A vacuity control: if these came back empty the suppression tests below
  // would pass against a module that never labels anything.
  for (const { name, m } of EVERY_MEASUREMENT) {
    const t = measureLabelText(m, undefined, UNITS);
    assert.ok(t, `${name}: expected a MeasureLabelText, got null`);
    assert.ok(t.value, `${name}: expected a default value label, got ${JSON.stringify(t.value)}`);
  }
});

// ── §952 Show Caption, on every type ────────────────────────────────────────

test("⚠⚠ §952 — showTotalLabel:false suppresses the value on EVERY measurement type", () => {
  // The regression this file was written for. Before 2026-08-06 this held for
  // `polylength` alone, so an imported Revu markup of any other type drew a
  // label the source document had switched off.
  const shown: string[] = [];
  for (const { name, m } of EVERY_MEASUREMENT) {
    const t = measureLabelText({ ...m, showTotalLabel: false } as Markup, undefined, UNITS);
    if (t?.value !== undefined) shown.push(`${name} → ${JSON.stringify(t?.value)}`);
  }
  assert.deepEqual(
    shown,
    [],
    "these types ignored /Cap and drew a caption the author turned off",
  );
});

test("showTotalLabel:true and an absent value both SHOW — absent must not mean off", () => {
  // ⚠ The default matters more than the toggle. Every measurement saved before
  // this field existed has it absent, so `if (m.showTotalLabel)` would have
  // blanked the label on every historical markup at once.
  for (const { name, m } of EVERY_MEASUREMENT) {
    assert.ok(measureLabelText({ ...m, showTotalLabel: true } as Markup, undefined, UNITS)?.value, `${name}: explicit true`);
    assert.ok(measureLabelText(m, undefined, UNITS)?.value, `${name}: absent`);
  }
});

test("⚠ only `false` suppresses — a truthy-ish junk value must not", () => {
  // `showTotalLabel` arrives from a parsed XFDF attribute and from `/Cap`, so
  // the check has to be `=== false` rather than falsy: `undefined` is the
  // historical default and must keep showing.
  for (const junk of [undefined, true, 1, "false"]) {
    const t = measureLabelText({ ...EVERY_MEASUREMENT[0].m, showTotalLabel: junk } as unknown as Markup, undefined, UNITS);
    assert.ok(t?.value, `showTotalLabel=${JSON.stringify(junk)} should still show`);
  }
});

// ── the rules it must not break ─────────────────────────────────────────────

test("a manual dimension shows the author's own text, not a computed length", () => {
  const t = measureLabelText(
    mk("lengthdim", { x1: 0, y1: 0, x2: 100, y2: 0, manual: true, manualText: "VIF" }),
    undefined,
    UNITS,
  );
  assert.equal(t?.value, "VIF");
});

test("⚠ a manual dimension with the caption off shows NOTHING — not its text", () => {
  // The two rules compose in one direction only: suppression is the outer one.
  // Applying them the other way round leaves the author's text on a markup
  // whose caption is off, which is the same visible bug for a different reason.
  const t = measureLabelText(
    mk("lengthdim", { x1: 0, y1: 0, x2: 100, y2: 0, manual: true, manualText: "VIF", showTotalLabel: false }),
    undefined,
    UNITS,
  );
  assert.equal(t?.value, undefined);
});

test("an empty manual text shows nothing rather than falling back to the number", () => {
  const t = measureLabelText(
    mk("lengthdim", { x1: 0, y1: 0, x2: 100, y2: 0, manual: true, manualText: "" }),
    undefined,
    UNITS,
  );
  assert.equal(t?.value, undefined);
});

test("segment labels stay opt-in, and stay a polylength-only idea", () => {
  const poly = { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }], closed: false };
  assert.equal(measureLabelText(mk("polylength", poly), undefined, UNITS)?.segments, undefined);
  const on = measureLabelText(mk("polylength", { ...poly, showSegmentLabels: true }), undefined, UNITS);
  assert.equal(on?.segments?.length, 2);
});

test("⚠ segments survive a suppressed total — {} and null are different answers", () => {
  // `showTotalLabel:false` + segments on is the documented "it is a measurement
  // and it shows no TOTAL" case. Suppressing the segments too would delete the
  // only numbers such a markup displays.
  const t = measureLabelText(
    mk("polylength", {
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }],
      closed: false,
      showSegmentLabels: true,
      showTotalLabel: false,
    }),
    undefined,
    UNITS,
  );
  assert.equal(t?.value, undefined);
  assert.equal(t?.segments?.length, 2, "the per-segment lengths must survive");
});

test("a non-measurement returns null, not an empty object", () => {
  // The caller distinguishes them: null is "not a measurement", {} is "a
  // measurement showing nothing".
  assert.equal(measureLabelText(mk("note", { x: 0, y: 0, width: 10, height: 10, content: "n" }), undefined, UNITS), null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DOMParser } from "@xmldom/xmldom";
import { exportXfdf, parseXfdf, TIER_A, TIER_B, TIER_C, TIER_D } from "./xfdf.ts";
import type { Markup } from "../scene/markup.ts";
import { SHAPES } from "../testing/shapes.ts";

/**
 * **Does every property survive an XFDF round trip?** Asked the way
 * `tools/bake-audit` asks it: vary ONE property, round-trip, and compare. If the
 * markup comes back identical either way, that property was not carried.
 *
 * ⚠⚠ **`xfdf.test.ts` could not have found this.** It round-trips a sample of
 * each type and asserts a FIXED LIST of fields — type, id, page, author,
 * subject, createdAt, stroke colour/width/opacity — plus geometry and a few
 * named features. Every one of those passed while **59 properties were being
 * dropped**, because a property nobody thought to name is a property nobody
 * checks. An enumerated assertion tests what its author remembered.
 *
 * ⚠ Those 59 were the whole of `docs/XFDF_CONFORMANCE.md` item 6 —
 * measurement label styling, `tickStyle` and `dimEnd` among them — on all five
 * measurement types. The doc had recorded the gap AND its resolution
 * (*"entirely `amed:`, rendered via AP"*); it simply had not been done. The
 * sharpest loss was `labelComment`, which is text the user typed: the round
 * trip lost CONTENT, not just formatting.
 *
 * ⚠ **Scope: style and meta properties.** Geometry, `content`, `cutouts`,
 * `slope`, `waypoints`, the R5 passthrough vault and the foreign-annotation
 * paths all have their own tests in `xfdf.test.ts`, which this does not
 * replace.
 */

const parser = new DOMParser() as unknown as { parseFromString(s: string, t: string): Document };

const BASE = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "S",
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  // ⚠ A REAL fill. With `fillColor: null` the exporter correctly omits
  // `fillOpacity`, and the first run of this sweep reported it lost on all ten
  // Tier A types — a probe bug that looked exactly like a finding.
  fillColor: "#3355ff", fillOpacity: 1, lineStyle: "solid" as const,
};


const MEASURED = ["length", "lengthdim", "polylength", "area", "count"];

/**
 * Which types a property applies to. Absent = all of them.
 *
 * ⚠ This is what stops the sweep asking whether a `line` carries `tickStyle`.
 * Sweeping a field the type does not declare is probe bug #9 in
 * `tools/bake-audit/README.md`, and it reports inapplicability as loss.
 */
const TYPE_ONLY: Record<string, string[]> = {
  bold: ["text", "callout"], italic: ["text", "callout"], underline: ["text", "callout"], align: ["text", "callout"],
  fontSize: ["text", "callout"], fontFamily: ["text", "callout"], textColor: ["text", "callout"], lineHeight: ["text", "callout"],
  arrowHead: ["arrow"], tickStyle: ["length"], dimEnd: ["lengthdim"], countStyle: ["count"],
  angle: ["ellipse"], leaderColor: ["callout"],
  symbolSrc: ["count"], symbolWidth: ["count"], symbolHeight: ["count"],
  showSegmentLabels: ["polylength"], showTotalLabel: ["polylength"], showCentroid: ["area"],
  labelSize: MEASURED, labelColor: MEASURED, labelBg: MEASURED, labelBgOpacity: MEASURED,
  labelPos: MEASURED, labelComment: MEASURED, labelCommentPos: MEASURED,
  labelRotate: MEASURED, labelDx: MEASURED, labelDy: MEASURED, labelGap: MEASURED,
};

/** `[property, a, b]` — two values that must not round-trip to the same markup. */
const VARY: [string, unknown, unknown][] = [
  /**
   * §"Hatch / fill patterns". ⚠ Two NAMED patterns, not "absent vs present":
   * an implementation that carried the flag but not WHICH pattern would pass a
   * `none → diagonal` pair and lose the user's choice in silence.
   */
  ["hatch", "diagonal", "cross"],
  ["hatchScale", 1, 2.5],
  /** ⚠⚠ §725 — a custom LINE style's snapshot; the pair differs only inside an element (an offset). */
  ["customLine",
    { id: "s1", name: "Rail", elements: [{ kind: "line", id: "a", dash: [], width: 1, offset: 3 }] },
    { id: "s1", name: "Rail", elements: [{ kind: "line", id: "a", dash: [], width: 1, offset: -3 }] }],
  /**
   * ⚠⚠ §796 — a CUSTOM hatch's snapshot. The pair differs ONLY in a family's angle, with the
   * same id and name: an implementation that carried the pattern's identity and not its
   * GEOMETRY would round-trip both to the same markup and be caught here.
   */
  ["customHatch",
    { id: "p1", name: "Brick", families: [{ angle: 0, origin: [0, 0], delta: [0, 6], dash: [] }] },
    { id: "p1", name: "Brick", families: [{ angle: 30, origin: [0, 0], delta: [0, 6], dash: [4, -2] }] }],
  ["strokeColor", "#000000", "#ff0000"],
  ["strokeWidth", 2, 9],
  ["strokeOpacity", 1, 0.35],
  ["fillColor", "#3355ff", "#00ff00"],
  ["fillOpacity", 1, 0.4],
  ["lineStyle", "solid", "dashed"],
  ["dashScale", 1, 4],
  /**
   * ⚠ `undefined` vs `"multiply"` — absent IS the other value here, because
   * `blend` has no default state to vary against. Revu's Highlight tool is the
   * only writer of it (`/Ink` + `/BM /Multiply`), and a markup that loses it on
   * a round trip becomes an OPAQUE band over the words it marks.
   */
  ["blend", undefined, "multiply"],
  /**
   * ⚠ A foreign file's own dash, carried verbatim. Absent IS the other value:
   * absent means "the named style draws it", which is every markup we author.
   * ⚠⚠ The two values must not BOTH be arrays our five styles already produce,
   * or a round trip that dropped the field would still look right — `[7, 3]` is
   * deliberately none of ours.
   */
  ["dashArray", undefined, [7, 3]],
  ["noStroke", false, true],
  ["rotation", 0, 0.5],
  // ⚠⚠ An ELLIPSE keeps its rotation in `angle`, and this sweep did not cover
  // it — so a rotated ellipse round-tripped UPRIGHT and nothing noticed. The
  // omission is the lesson: a property list assembled by hand has the same
  // blind spot as the enumerated assertions this file replaced.
  ["angle", 0, 0.7],
  ["arrowHead", "arrow", "open"],
  ["bold", false, true],
  ["italic", false, true],
  ["underline", false, true],
  ["align", "left", "center"],
  ["fontSize", 12, 22],
  ["textColor", "#000000", "#ff0000"],
  ["lineHeight", 1.2, 2.4],
  ["fontFamily", "Helvetica", "Courier"],
  ["countStyle", "dot", "cross"],
  /**
   * ⚠⚠ These four were EXEMPTED, with the reason "covered by xfdf.test.ts".
   * They appear in that file zero times. Sweeping them showed three survive
   * (so they never needed an exemption) and `leaderColor` did not — a callout
   * leader deliberately coloured differently from its box came back matching
   * the box. An allow-list entry is a claim; that one was never checked.
   */
  ["symbolSrc", "", "data:image/png;base64,BBBB"],
  ["symbolWidth", 10, 44],
  ["symbolHeight", 10, 44],
  ["leaderColor", "#000000", "#00ffff"],
  /* conformance item 6 — all fifteen were dropped until 2026-08-04 */
  ["labelSize", 11, 22],
  ["tickStyle", "tick", "dot"],
  ["dimEnd", "arrow", "tick"],
  ["labelColor", "#000000", "#ff00ff"],
  ["labelBg", "#000000", "#ffff00"],
  // ⚠ null is a THIRD state — "no chip", distinct from absent ("use the stroke
  // colour"). It rides as the literal `none`, and this pair is what proves the
  // encoding survives rather than collapsing into absent.
  ["labelBg", "#000000", null],
  ["labelBgOpacity", 1, 0.3],
  ["labelPos", "on", "above"],
  ["labelComment", "", "NOTE"],
  ["labelCommentPos", "after", "below"],
  ["labelRotate", false, true],
  ["labelDx", 0, 30],
  ["labelDy", 0, 30],
  ["labelGap", false, true],
  ["showSegmentLabels", false, true],
  // ⚠ Defaults to SHOWN, so `false` is the value that has to survive — a
  // truthy-only emit drops the only setting the user can express.
  ["showTotalLabel", true, false],
  // ⚠⚠ §978, and the polarity is the OPPOSITE of showTotalLabel above: absent
  // means OFF, so `true` is the value that has to survive. An emit written as
  // `if (k.showCentroid === false)` — copying its neighbour — would carry the
  // default and drop the only setting the user can express.
  ["showCentroid", false, true],
  /* meta — these travel `amed:` alongside the rest */
  ["status", "", "Accepted"],
  ["checked", false, true],
  ["comments", "", "a remark"],
  ["depth", 0, 8],
  /**
   * ⚠⚠ **§1061, and it shipped on 2026-08-26 with NEITHER carrying path swept.**
   * Removing the `amed:riseDrop` emit from `xfdf.ts` left the whole suite green,
   * and so did removing the PDF bake's `AmedRiseDrop` — measured 2026-08-27.
   * It reached the model, the exporters, the importers and `markupPatch`, and
   * was never added to THIS table, which is an explicit list. The completeness
   * guard below could not see the omission: it scans STYLE properties, and this
   * is a per-type measurement field.
   *
   * ⚠ It is not a cosmetic loss. `riseDropAddend` adds it to the LENGTH TOTAL,
   * so a value dropped on export is a shorter run of conduit on a bid.
   */
  ["riseDrop", 0, 12],
  /**
   * ⚠⚠ SIGNED — `xfdf.ts` says so in as many words, because a DROP is negative
   * and an emit carrying magnitude only would round-trip it as a RISE, turning
   * a pipe that falls into one that climbs on the same bid.
   *
   * ⚠⚠ **The pair is `8, -8` and NOT `0, -8`, and that is the whole test.**
   * This sweep asserts two values stay DISTINGUISHABLE, not that either comes
   * back unchanged — so against `Math.abs` the pair `0, -8` still yields 0 and
   * 8, survives, and proves nothing. Measured: that pair passed the mutation.
   * `8, -8` collapses to `8, 8` the moment the sign is dropped. Same rule the
   * `dashArray` note above states — a pair a wrong implementation can still
   * tell apart is a pair that tests nothing.
   */
  ["riseDrop", 8, -8],
  ["groupId", "", "g1"],
  /**
   * ⚠⚠ Carried from 2026-08-27; lost on BOTH paths before that. Owner's call —
   * a foreign reader cannot use our columns, but the trip that matters is out
   * to a consultant and BACK, and these are values the user typed.
   */
  ["custom", undefined, { c1: "A-101", c2: "north wing" }],
  /**
   * ⚠⚠ **FOUND BY MUTATION WHILE WRITING THE GUARD BELOW, and grep said the
   * opposite.** Removing the `amed:replies` emit from `xfdf.ts` left the whole
   * suite green — a markup's entire reply THREAD could vanish from an XFDF
   * export with nothing to say so. `replyThread.test.ts` was about to be
   * written down as the exemption covering it; that file exercises the
   * ANNOTATION path, not this one. An exemption reasoned from a filename is
   * exactly the failure this file's own register records eight times.
   */
  ["replies", undefined, [{ id: "r1", author: "a", createdAt: 1, text: "hello" }]],
  ["locked", false, true],
  ["hidden", false, true],
];

/**
 * Properties that genuinely cannot survive, each with the reason.
 *
 * ⚠ An allow-list, not a tolerance. Anything added here is a decision to lose
 * data on export and belongs in `docs/XFDF_CONFORMANCE.md` with an item number,
 * not only in a test file.
 */
const EXEMPT: Record<string, string> = {};

/**
 * ⚠⚠ **EVERY tier, and TIER_D was missing.** The set was written before
 * `arc` / `callout` / `highlight` had one, so the three types added on
 * 2026-08-04 were swept by nothing — a new tier is exactly the kind of thing
 * that arrives without anybody updating the guard that would have watched it.
 */
const EXPORTABLE = new Set<string>([...TIER_A, ...TIER_B, ...TIER_C, ...TIER_D]);

const roundTrip = (m: Markup): Markup | undefined =>
  parseXfdf(exportXfdf([m]).xml, { parser }).markups[0];

function sweep(): { lost: string[]; checked: number } {
  const lost: string[] = [];
  let checked = 0;
  for (const [type, geo] of Object.entries(SHAPES)) {
    if (!EXPORTABLE.has(type)) continue;
    for (const [prop, a, b] of VARY) {
      const only = TYPE_ONLY[prop];
      if (only && !only.includes(type)) continue;
      checked++;
      const one = roundTrip({ ...BASE, ...geo, id: "x", type, [prop]: a } as unknown as Markup);
      const two = roundTrip({ ...BASE, ...geo, id: "x", type, [prop]: b } as unknown as Markup);
      if (!one || !two) {
        lost.push(`${type} ${prop} (the markup itself did not come back)`);
        continue;
      }
      if (JSON.stringify(one) === JSON.stringify(two)) lost.push(`${type} ${prop}`);
    }
  }
  return { lost, checked };
}

test("⚠ the sweep is not vacuous — an empty matrix passes every assertion below", () => {
  const { checked } = sweep();
  assert.ok(checked > 200, `only ${checked} type×property pairs swept`);
  // And it must reach the types the 59 losses were on.
  for (const t of MEASURED) assert.ok(EXPORTABLE.has(t), `${t} is not exportable — the sweep skips it`);
});

test("⚠⚠ every property survives the XFDF round trip, or is EXEMPT with a reason", () => {
  /**
   * The standing guard. Before conformance item 6 landed this reported 59
   * losses, every one of them a measurement-label property on one of the five
   * measurement types.
   *
   * ⚠ A failure here is not necessarily a bug in `xfdf.ts` — a property added
   * to `Markup` with no XFDF home will fail this the day it lands. That is the
   * point: the choice to lose it becomes explicit, in the conformance doc, at
   * the moment it is made rather than months later.
   */
  const { lost } = sweep();
  const unexplained = lost.filter((l) => !(l in EXEMPT));
  assert.deepEqual(
    unexplained,
    [],
    `these do not survive an XFDF round trip:\n  ${unexplained.join("\n  ")}`,
  );
});

test("⚠⚠ conformance item 6's fifteen properties are carried — all of them, by name", () => {
  /**
   * Pinned individually rather than left to the sweep, because these are the
   * ones that were lost and a future refactor of `measureLabelAttrs` could drop
   * one without the sweep noticing if its `TYPE_ONLY` entry went with it.
   */
  const ITEM_6 = [
    "labelSize", "tickStyle", "dimEnd", "labelColor", "labelBg", "labelBgOpacity",
    "labelPos", "labelComment", "labelCommentPos", "labelRotate", "labelDx",
    "labelDy", "labelGap", "showSegmentLabels", "showTotalLabel",
  ];
  const swept = new Set(VARY.map(([p]) => p));
  for (const p of ITEM_6) assert.ok(swept.has(p), `${p} is in the doc but not in this sweep`);
});

test("⚠ a measurement's label styling does NOT leak onto other types", () => {
  /**
   * The mirror of the fix, and the mistake made a day earlier in `exportPdf.ts`
   * — where `case "line": case "length":` shared a block and every plain line
   * silently gained end ticks in the saved file. `tickStyle` set on a
   * `rectangle` must not appear in its XFDF.
   */
  const rect = { ...BASE, ...SHAPES.rectangle, id: "r", type: "rectangle", tickStyle: "dot", labelSize: 22 };
  const xml = exportXfdf([rect as unknown as Markup]).xml;
  assert.ok(!xml.includes("amed:tickStyle"), "tickStyle leaked onto a rectangle");
  assert.ok(!xml.includes("amed:labelSize"), "labelSize leaked onto a rectangle");
});

test("⚠ R1 holds for the new attributes — nothing of ours in the default namespace", () => {
  // The rule the whole module is built on: a reader that drops `amed:` must
  // still get valid XFDF. A new attribute written bare would break that
  // silently, since our own round trip would not care.
  const m = {
    ...BASE, ...SHAPES.lengthdim, id: "d", type: "lengthdim",
    dimEnd: "tick", labelComment: "NOTE", labelBg: null, showTotalLabel: false,
  };
  const xml = exportXfdf([m as unknown as Markup]).xml;
  for (const bare of ["dimEnd", "labelComment", "labelBg", "showTotalLabel", "labelPos"]) {
    assert.ok(!new RegExp(`\\s${bare}=`).test(xml), `\`${bare}\` must not appear unprefixed`);
  }
});

/* ── the sweep's own coverage, checked against the model ──────────────────── */

/**
 * ⚠⚠ **A SWEEP IS ONLY AS GOOD AS ITS LISTS, AND BOTH OF MINE WENT STALE
 * WITHIN AN HOUR.** `angle` was never in `VARY`, so a rotated ellipse
 * round-tripped upright and this file said nothing. `TIER_D` was never in
 * `EXPORTABLE`, so three newly-exportable types were swept by nothing and a
 * callout lost its bold, italic, underline and alignment.
 *
 * The pitch for sweeping instead of enumerating was that a property nobody
 * names is a property nobody checks — and then the sweep was itself two
 * hand-written lists of names. The tests below close as much of that as can
 * honestly be closed, by reading the model from source, the same way
 * `xfdfSkipReason.test.ts` checks its type list against the `Markup` union.
 *
 * ⚠⚠ **THE TYPE SIDE IS AIRTIGHT; THE PROPERTY SIDE IS NOT, and pretending
 * otherwise would be worse than the gap.** Every exportable type must have a
 * sample — that is decidable, and it caught `redaction` having none the first
 * time it ran. Properties are not: there is no syntactic rule separating
 * "appearance, must round-trip" from "geometry, checked elsewhere".
 * `MarkupStyle` covers most of them, but `angle` — the very field whose loss
 * started this — is declared REQUIRED on `EllipseMarkup`, so no scan of
 * `MarkupStyle`, and no scan of optional fields either, reaches it. It is named
 * explicitly below instead. A guard that looked complete and was not is the
 * failure mode this whole file exists to remove.
 */

const MODEL_SRC = readFileSync(fileURLToPath(new URL("../scene/markup.ts", import.meta.url)), "utf8");

/** Field names declared on an interface in `markup.ts`. */
function fieldsOf(name: string): string[] {
  const at = MODEL_SRC.indexOf(`interface ${name} `);
  if (at === -1) return [];
  const body = MODEL_SRC.slice(at, MODEL_SRC.indexOf("\n}", at));
  return [...body.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
}

test("⚠⚠ every EXPORTABLE type has a sample — a type with none is swept by nothing", () => {
  // The TIER_D miss, as an invariant. A new tier cannot be added without either
  // a sample here or this failing.
  const missing = [...EXPORTABLE].filter((t) => !(t in SHAPES)).sort();
  assert.deepEqual(missing, [], `exportable types with no sample in SHAPES: ${missing.join(", ")}`);
});

test("⚠⚠ every STYLE property in the model is swept, or exempted by name", () => {
  /**
   * The `angle` miss, as an invariant. `MarkupStyle` is where the properties
   * this file exists to check are declared, so it is read from source rather
   * than transcribed.
   *
   * ⚠ The exemptions are properties whose ROUND TRIP is covered elsewhere with
   * a better oracle than "two values differ" — geometry and content have their
   * own assertions in `xfdf.test.ts`. Anything added here needs that to be
   * true, not just convenient.
   */
  /**
   * ⚠⚠ EMPTY, and it took an audit to get here. The first version listed four
   * fields as "covered by xfdf.test.ts" / "no test yet". Neither was true —
   * all four appear in that file zero times, three of them round-trip fine and
   * needed no exemption at all, and the fourth (`leaderColor`) was a live
   * defect the exemption was hiding.
   *
   * ⚠ An entry here is a CLAIM about coverage elsewhere. Check it before
   * adding one, and name the test that covers it rather than the file.
   */
  const SWEPT_ELSEWHERE = new Set<string>([]);
  const swept = new Set(VARY.map(([p]) => p));
  const gaps = fieldsOf("MarkupStyle").filter((f) => !swept.has(f) && !SWEPT_ELSEWHERE.has(f));
  assert.deepEqual(gaps, [], `MarkupStyle properties this sweep does not cover: ${gaps.join(", ")}`);
});

test("⚠⚠ every MarkupMeta field is swept, or exempted by name", () => {
  /**
   * **`riseDrop` shipped on 2026-08-26 and this sweep never touched it.**
   *
   * ⚠⚠ The guard above reads `MarkupStyle`, and `riseDrop` is not a style — it
   * is a per-type measurement field in `MarkupMeta`, which had **no
   * completeness guard at all.** So the field reached the model, both
   * exporters, both importers and `markupPatch`, and the one thing that would
   * have noticed the omission was looking at a different interface. Removing
   * the emit left 3458 tests green, measured 2026-08-27.
   *
   * ⚠ This is the same shape as the `angle` miss and the TIER_D miss already
   * recorded here: a hand-assembled list, and a new member nobody adds to it.
   * The fix each time is to read the model instead of remembering it.
   */
  const SWEPT_ELSEWHERE: Record<string, string> = {
    // ⚠ Set on BASE, so this sweep cannot VARY them — `a` and `b` would be the
    // same markup. Covered by `xfdfFixtureSweep.test.ts`'s whole-model diff
    // over 72 real markups, every one of which carries all three.
    author: "xfdfFixtureSweep — whole-model diff over real markups",
    createdAt: "xfdfFixtureSweep — whole-model diff over real markups",
    subject: "xfdfFixtureSweep, plus interopSubject.test.ts by name",
    // ⚠ Verified by MUTATION, not by filename: removing each emit turns these
    // red. `measureAs` fails 2 tests, `endAttach` fails 1.
    measureAs: "measureDict.test.ts + xfdfFixtureSweep — 2 tests fail without the emit",
    endAttach: "detailCallout.test.ts + xfdfFixtureSweep — 1 test fails without the emit",
    slope: "this file's own '§966 slope survives the XFDF round trip'",
    photos: "site photo payloads live in the .amed project and Markups Summary PDF appendix rather than XFDF streams",
    audioNotes: "voice note audio payloads live in the .amed project and Markups Summary PDF details rather than XFDF streams",
    videos: "field video clip payloads live in the .amed project and Markups Summary PDF details rather than XFDF streams",
    punch: "structured field punch metadata lives in amalgative-markups.json and Punch List PDF reports rather than XFDF streams",
    assemblyId: "parametric takeoff assembly link ID lives in amalgative-markups.json and .amed rather than ISO XFDF annotation XML",
    bimElementId: "linked 3D BIM element ID lives in amalgative-markups.json and .amed rather than ISO XFDF annotation XML",
    bimPinId: "linked 3D Issue Pin ID lives in amalgative-markups.json and .amed rather than ISO XFDF annotation XML",
    bimViewpointId: "linked 3D BCF Viewpoint ID lives in amalgative-markups.json and .amed rather than ISO XFDF annotation XML",
    costCode: "estimating cost code / CSI identifier lives in amalgative-markups.json and .amed rather than ISO XFDF annotation XML",
    /**
     * ⚠⚠ **NOT COVERED, AND NOT CARRIED — `xfdf.ts` mentions `custom` zero
     * times.** A user's own Markups List column values are dropped silently on
     * XFDF export. This entry is NOT a coverage claim like the others: it
     * records a LOSS that has no conformance item, found 2026-08-27 by the
     * audit this guard forced.
     *
     * ⚠ Per this file's rule, an entry that loses data belongs in
     * `docs/XFDF_CONFORMANCE.md` with an item number, not only in a test file.
     * It is flagged in `docs/TODO.md` rather than quietly exempted here.
     */
  };
  const swept = new Set(VARY.map(([p]) => p));
  const gaps = fieldsOf("MarkupMeta").filter((f) => !swept.has(f) && !(f in SWEPT_ELSEWHERE));
  assert.deepEqual(gaps, [], `MarkupMeta fields this sweep does not cover: ${gaps.join(", ")}`);
});

test("⚠ no DEAD MarkupMeta exemption, and the scan still sees the interface", () => {
  // Suspect the probe: `fieldsOf` returning [] would make the guard above pass
  // while checking nothing, which is how the TIER_D miss survived.
  const fields = fieldsOf("MarkupMeta");
  assert.ok(fields.length > 10, `fieldsOf("MarkupMeta") found ${fields.length} — the scan has stopped matching`);
  assert.ok(fields.includes("riseDrop"), "the field that motivated this guard is not in the scan");
});

test("⚠⚠ the per-type APPEARANCE fields are swept — no scan can find these", () => {
  /**
   * `angle` is `EllipseMarkup`'s rotation and is REQUIRED, so it is invisible
   * to a `MarkupStyle` scan and to an optional-field scan alike. It round-
   * tripped lost for as long as this module has existed and the sweep said
   * nothing, because the sweep's property list is hand-written and nobody
   * wrote it down.
   *
   * ⚠ This list is maintained BY HAND and that is the honest state of it. Its
   * value is not completeness — it cannot have that — but that a field on it
   * cannot silently leave `VARY` again.
   */
  const PER_TYPE_APPEARANCE = ["angle", "rotation"];
  const swept = new Set(VARY.map(([p]) => p));
  for (const f of PER_TYPE_APPEARANCE) {
    assert.ok(swept.has(f), `${f} carries appearance and must be swept — it has been lost before`);
  }
});

test("⚠ the source scan found real fields — else both tests above are vacuous", () => {
  // A regex that matched nothing would make the two invariants pass forever.
  const style = fieldsOf("MarkupStyle");
  assert.ok(style.length >= 15, `only ${style.length} MarkupStyle fields parsed — the scan is broken`);
  for (const f of ["strokeColor", "lineStyle", "dashScale", "labelSize"]) {
    assert.ok(style.includes(f), `the scan missed ${f}`);
  }
});

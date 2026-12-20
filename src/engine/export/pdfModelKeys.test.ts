import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * **The two export paths disagreed about what is worth preserving.**
 *
 * `export/xfdf.ts` has carried `amed:depth`, `amed:checked` and
 * `amed:dashScale` since it was written, and gained conformance item 6's
 * fifteen measurement-label properties on 2026-08-04. The PDF annotation path —
 * which is the DEFAULT save — carried none of the eighteen. A takeoff kept its
 * label styling through an XFDF export and lost it through a save.
 *
 * ⚠⚠ **Scope, stated because the raw number overstates it.** A property sweep
 * of this round trip reports 134 losses out of 261 pairs; most are geometric or
 * have no standard home, and at least one (`groupId`) was a probe artifact —
 * grouping is formed ACROSS markups sharing an id, and a sweep that exports one
 * markup at a time has nothing to group. This file fixes only the eighteen that
 * are ours, have no standard home, and are trivially expressible as a private
 * key — the same device `/AmedStrokeOpacity` already uses.
 *
 * ⚠ **Reopening your own document was never affected.** `finishOpen` prefers
 * the embedded markup JSON, and `.amed` stores the model as JSON, so this was
 * never "the user loses work on reopen". It is the AEC round trip that actually
 * happens: out to a consultant, back from another tool, re-imported. `depth` is
 * the sharp one — it drives volume and wall-area takeoff, so losing it lost a
 * QUANTITY rather than a colour.
 */

const BASE = {
  page: 0, layerId: null, author: "t", createdAt: 0, subject: "S",
  strokeColor: "#000000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: "#3355ff", fillOpacity: 1, lineStyle: "solid" as const,
};

const SHAPES: Record<string, Record<string, unknown>> = {
  rectangle: { x: 10, y: 20, width: 100, height: 50 },
  length: { x1: 5, y1: 6, x2: 105, y2: 106 },
  lengthdim: { x1: 5, y1: 6, x2: 105, y2: 106, offset: 20 },
  polylength: { points: [{ x: 1, y: 2 }, { x: 30, y: 40 }, { x: 60, y: 15 }], closed: false },
  area: { points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 25, y: 40 }] },
  count: { x: 40, y: 40 },
};

const MEASURED = ["length", "lengthdim", "polylength", "area", "count"];
const TYPE_ONLY: Record<string, string[]> = {
  tickStyle: ["length"], dimEnd: ["lengthdim"],
  showSegmentLabels: ["polylength"], showTotalLabel: ["polylength"], showCentroid: ["area"],
  labelSize: MEASURED, labelColor: MEASURED, labelBg: MEASURED, labelBgOpacity: MEASURED,
  labelPos: MEASURED, labelComment: MEASURED, labelCommentPos: MEASURED,
  labelRotate: MEASURED, labelDx: MEASURED, labelDy: MEASURED, labelGap: MEASURED,
};

/** `[property, a, b]` — two values that must not round-trip to the same markup. */
const VARY: [string, unknown, unknown][] = [
  ["depth", 0, 8],
  /**
   * ⚠⚠ §"Hatch / fill patterns" — SWEPT, not exempted, because a hatch is a
   * property of the markup a user set and expects back. Two named patterns
   * rather than "none vs one": an implementation that stored the flag but not
   * WHICH pattern would survive `none → diagonal` and be caught here.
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
  /**
   * ⚠⚠ **§1061, and this path is the DEFAULT SAVE.** Rise/Drop shipped
   * 2026-08-26 carried by both exporters and swept by neither: removing the
   * `AmedRiseDrop` write here left the whole suite green, measured 2026-08-27.
   * `depth` is the neighbour this file's own header calls "the sharp one"
   * because it drives a quantity — `riseDrop` is added straight to the LENGTH
   * TOTAL, so losing it shortens a run of conduit on a bid.
   */
  ["riseDrop", 0, 12],
  // ⚠⚠ SIGNED, and the pair must be one a wrong implementation CANNOT tell
  // apart. This sweep asserts two values stay distinguishable, not that either
  // returns unchanged, so `0, -8` survives `Math.abs` and proves nothing —
  // measured on the XFDF twin. `8, -8` collapses the moment the sign is lost.
  ["riseDrop", 8, -8],
  ["checked", false, true],
  /**
   * ⚠⚠ **§966. `xfdf.ts` carries this and says why in as many words — "a
   * declared slope changes every quantity, so losing it on export would
   * silently change the numbers a reviewer reads back." `pdfAnnots.ts` does
   * not mention it.** This pair is here to MEASURE that rather than infer it
   * from a grep, on the path that is the DEFAULT SAVE.
   */
  ["slope", undefined, { unit: "pitch", value: 6 }],
  /**
   * ⚠ The rest of `MarkupStyle` / `MarkupMeta`, swept rather than exempted on
   * reasoning. Every one of these was MEASURED to survive before it was added —
   * an entry that merely looks safe is the exemption problem wearing a
   * different hat.
   */
  ["strokeColor", "#000000", "#ff0000"],
  ["strokeWidth", 2, 7],
  ["strokeOpacity", 1, 0.4],
  ["fillColor", "#3355ff", "#00ff00"],
  ["fillOpacity", 1, 0.3],
  ["lineStyle", "solid", "dashed"],
  ["dashArray", undefined, [7, 3]],
  ["blend", undefined, "multiply"],
  ["author", "t", "someone else"],
  ["createdAt", 0, 1755000000000],
  ["replies", undefined, [{ id: "r1", author: "a", createdAt: 1, text: "hello" }]],
  ["status", "", "Accepted"],
  ["locked", false, true],
  ["hidden", false, true],
  ["comments", "", "a remark"],
  /**
   * ⚠⚠ Carried from 2026-08-27; lost on BOTH paths before that. Owner's call —
   * a foreign reader cannot use our columns, but the trip that matters is out
   * to a consultant and BACK, and these are values the user typed.
   */
  ["custom", undefined, { c1: "A-101", c2: "north wing" }],
  // ⚠ §533's detail-callout attachment. Carried by XFDF since it was written,
  // and lost on the DEFAULT SAVE until 2026-08-27.
  ["endAttach", undefined, ["a", null]],
  ["dashScale", 1, 4],
  ["labelSize", 11, 22],
  ["tickStyle", "tick", "dot"],
  ["dimEnd", "arrow", "tick"],
  ["labelColor", "#000000", "#ff00ff"],
  ["labelBg", "#000000", "#ffff00"],
  // ⚠ null is a THIRD state — "no chip", distinct from absent ("use the stroke
  // colour") — so it rides as the word `none` and this pair proves it does not
  // collapse into absent.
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
  // ⚠ Defaults to SHOWN, so `false` is the value that has to survive.
  ["showTotalLabel", true, false],
  // ⚠⚠ §978, and the polarity is the OPPOSITE of showTotalLabel above: absent
  // means OFF, so `true` is the value that has to survive. An emit written as
  // `if (k.showCentroid === false)` — copying its neighbour — would carry the
  // default and drop the only setting the user can express.
  ["showCentroid", false, true],
];

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Export as real annotations, then import the way a foreign file is imported. */
async function roundTrip(m: Markup): Promise<Record<string, unknown> | undefined> {
  const out = await exportAnnotatedPdf(await blank(), [m], { markupOutput: "annotations" });
  const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  await doc.loadingTask.destroy();
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const annots = raw.map((x: Record<string, unknown>) => ({ ...x, ...(dicts.get(x.id as string) ?? {}) }));
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => "re",
    layerId: null,
  });
  return markups[0] as unknown as Record<string, unknown>;
}

async function sweep(): Promise<{ lost: string[]; checked: number }> {
  const lost: string[] = [];
  let checked = 0;
  for (const [type, geo] of Object.entries(SHAPES)) {
    for (const [prop, a, b] of VARY) {
      const only = TYPE_ONLY[prop];
      if (only && !only.includes(type)) continue;
      checked++;
      const one = await roundTrip({ ...BASE, ...geo, id: "x", type, [prop]: a } as unknown as Markup);
      const two = await roundTrip({ ...BASE, ...geo, id: "x", type, [prop]: b } as unknown as Markup);
      if (!one || !two) {
        lost.push(`${type} ${prop} (the markup itself did not come back)`);
        continue;
      }
      if (JSON.stringify(one) === JSON.stringify(two)) lost.push(`${type} ${prop}`);
    }
  }
  return { lost, checked };
}

test("⚠⚠ every model field we chose to carry survives the PDF round trip", async () => {
  // Before the private keys landed this reported all 82 pairs lost.
  const { lost, checked } = await sweep();
  assert.ok(checked > 60, `only ${checked} pairs swept — the matrix is too small to mean anything`);
  assert.deepEqual(lost, [], `these do not survive:\n  ${lost.join("\n  ")}`);
});

test("⚠⚠ `depth` survives — it is a QUANTITY, not a style", async () => {
  /**
   * Pinned by name and by VALUE, unlike the sweep above which only asks whether
   * two settings differ. `depth` drives volume and wall-area takeoff: a round
   * trip that returned some *other* number would satisfy a difference test and
   * still be catastrophic.
   */
  const m = { ...BASE, ...SHAPES.area, id: "a", type: "area", depth: 8.25 };
  const back = await roundTrip(m as unknown as Markup);
  assert.equal(back?.depth, 8.25, "a wall-area takeoff came back with a different depth");
});

test("⚠⚠ a hostile `custom` is DROPPED, not put on the model in the wrong shape", async () => {
  /**
   * ⚠⚠ **Added because the mutation did not fire.** The reader in
   * `annotDicts.ts` checks that the decoded JSON is a plain object of strings,
   * and I had written a comment claiming that check was load-bearing —
   * mutation-testing showed nothing exercised it, because the sweep only ever
   * feeds a well-formed map. A guard nothing drives is a guard nobody knows is
   * broken.
   *
   * ⚠ Both shapes reach the reader through the REAL writer, so this is a round
   * trip and not a unit test of a private function: `Object.keys` on an array
   * is non-empty, so an array-valued `custom` passes the writer's emptiness
   * test and arrives as `["a","b"]` for the reader to refuse. The non-string
   * case arrives as `{"a":5}`.
   *
   * ⚠ The stake is not cosmetic. `custom` is spread onto the markup, so a bad
   * shape here puts a field on the model that `MarkupMeta` does not declare —
   * invisible to every whitelist downstream, which is the exact defect class
   * these keys were audited for.
   */
  const hostile = [
    ["an ARRAY where a map belongs", ["a", "b"]],
    ["a NON-STRING value", { a: 5 }],
  ] as const;
  for (const [what, value] of hostile) {
    const m = { ...BASE, ...SHAPES.rectangle, id: "h", type: "rectangle", custom: value };
    const back = await roundTrip(m as unknown as Markup);
    assert.ok(back, `${what}: the markup itself must still come back`);
    assert.equal(back.custom, undefined, `${what}: was accepted onto the model`);
  }
});

test("⚠ `labelBg: null` comes back NULL, not absent — three states, three encodings", async () => {
  // Absent means "use the stroke colour"; null means "no chip". Collapsing one
  // into the other silently restyles every label that had the chip turned off.
  const none = await roundTrip({ ...BASE, ...SHAPES.length, id: "l", type: "length", labelBg: null } as unknown as Markup);
  assert.equal(none?.labelBg, null, "no-chip came back as something else");
  const absent = await roundTrip({ ...BASE, ...SHAPES.length, id: "l", type: "length" } as unknown as Markup);
  assert.equal(absent?.labelBg, undefined, "a label with no setting gained one");
});

test("⚠ the private keys do NOT leak onto a type that has no such property", async () => {
  /**
   * The mistake made in `exportPdf.ts` a day earlier, where a shared switch case
   * gave every plain line end ticks in the file. A rectangle has no
   * `tickStyle`, so setting one must not reach the PDF.
   */
  const m = { ...BASE, ...SHAPES.rectangle, id: "r", type: "rectangle", tickStyle: "dot", labelSize: 22 };
  const out = await exportAnnotatedPdf(await blank(), [m as unknown as Markup], { markupOutput: "annotations" });
  const raw = Buffer.from(out).toString("latin1");
  assert.ok(!raw.includes("AmedTickStyle"), "tickStyle leaked onto a rectangle");
  assert.ok(!raw.includes("AmedLabelSize"), "labelSize leaked onto a rectangle");
});

test("⚠ a reader that ignores /Amed* still gets a conforming annotation", async () => {
  // The whole point of a private key: additive, never a replacement. The
  // standard subtype and rectangle must be untouched by any of this.
  const m = { ...BASE, ...SHAPES.area, id: "a", type: "area", depth: 3, labelComment: "NOTE" };
  const out = await exportAnnotatedPdf(await blank(), [m as unknown as Markup], { markupOutput: "annotations" });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const raw = await (await doc.getPage(1)).getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  assert.equal(raw.length, 1);
  assert.equal((raw[0] as { subtype?: string }).subtype, "Polygon", "the standard subtype changed");
  const rect = (raw[0] as { rect?: number[] }).rect ?? [];
  assert.ok(rect[2] - rect[0] > 1 && rect[3] - rect[1] > 1, "the annotation lost its box");
});

const MODEL_SRC = readFileSync(fileURLToPath(new URL("../scene/markup.ts", import.meta.url)), "utf8");

/** Field names declared on an interface in `markup.ts`. */
function fieldsOf(name: string): string[] {
  const at = MODEL_SRC.indexOf(`interface ${name} `);
  if (at === -1) return [];
  const body = MODEL_SRC.slice(at, MODEL_SRC.indexOf("\n}", at));
  return [...body.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]);
}

/**
 * Model fields this sweep does not vary, each with the reason.
 *
 * ⚠⚠ **This file had NO completeness guard at all** — no reference to
 * `MarkupStyle`, `MarkupMeta` or the model source — while `xfdfSweep.test.ts`
 * had one for `MarkupStyle`. So the DEFAULT SAVE path, the one a real round
 * trip actually takes, was the less guarded of the two. `slope` was lost here
 * and carried by XFDF, and nothing asked why.
 *
 * ⚠ **A "loss" here is not automatically a defect** — this file's own header
 * records that a raw sweep of this round trip reports 134 losses out of 261
 * pairs, most geometric or with no standard home, and names `groupId` as an
 * outright probe artifact. The guard therefore demands a REASON, not a pass.
 */
const NOT_SWEPT: Record<string, string> = {
  /* type-specific: no sample of a type that HAS these in SHAPES */
  arrowHead: "only arrow/line types carry one; SHAPES has no such sample",
  leaderColor: "a callout's leader — SHAPES has no callout sample. ✅ CARRIED since 2026-10-02 as /AmedLeaderColor and pinned by calloutLeaderRoundTrip.test.ts, which drives a real callout; this entry is about the sweep's samples, no longer about a loss",
  measureAs: "diameter/radius/angle, on types SHAPES does not sample",
  noStroke: "survives on a FILLED rectangle, not on the line types — needs a TYPE_ONLY entry and a decision, not a blanket pair. ⚠ Until 2026-10-02 this said 'survives on rectangle' and it did NOT: the importer's fill-only rule read a field pdf.js never sets. calloutLeaderRoundTrip.test.ts pins the filled case end to end",
  /* structural, and documented as such */
  subject: "the exporter substitutes the Revu TOOL NAME — interopSubject.test.ts owns this behaviour by name",
  groupId: "⚠ a PROBE ARTIFACT, per this file's own header: grouping is formed ACROSS markups sharing an id, and a sweep exporting one markup at a time has nothing to group",
  photos: "site photo payloads (compressed JPEG data URLs) live in the .amed sidecar and Markups Summary PDF appendix rather than inside PDF annotation dictionaries",
  audioNotes: "voice note audio data URLs live in the .amed sidecar and Markups Summary PDF details rather than inside PDF annotation dictionaries",
  videos: "field video clip data URLs live in the .amed sidecar and Markups Summary PDF details rather than inside PDF annotation dictionaries",
  punch: "structured field punch metadata lives in the embedded amalgative-markups.json payload and Punch List PDF appendix rather than standard PDF annotation dictionaries",
  assemblyId: "parametric takeoff assembly link ID lives in the embedded amalgative-markups.json payload and .amed sidecar rather than standard PDF annotation dictionaries",
  bimElementId: "linked 3D BIM element ID lives in the embedded amalgative-markups.json payload and .amed sidecar rather than standard PDF annotation dictionaries",
  bimPinId: "linked 3D Issue Pin ID lives in the embedded amalgative-markups.json payload and .amed sidecar rather than standard PDF annotation dictionaries",
  bimViewpointId: "linked 3D BCF Viewpoint ID lives in the embedded amalgative-markups.json payload and .amed sidecar rather than standard PDF annotation dictionaries",
  costCode: "estimating cost code / CSI identifier lives in the embedded amalgative-markups.json payload and .amed sidecar rather than standard PDF annotation dictionaries",
};

for (const iface of ["MarkupStyle", "MarkupMeta"] as const) {
  test(`⚠⚠ every ${iface} field is swept on the PDF path, or has a reason`, () => {
    const swept = new Set(VARY.map(([p]) => p));
    const gaps = fieldsOf(iface).filter((f) => !swept.has(f) && !(f in NOT_SWEPT));
    assert.deepEqual(gaps, [], `${iface} fields the DEFAULT SAVE path neither carries nor explains: ${gaps.join(", ")}`);
  });
}

test("⚠ the model scan works, and no NOT_SWEPT entry has gone stale", () => {
  // Vacuity control: `fieldsOf` returning [] would make both guards pass while
  // reading nothing at all.
  const all = [...fieldsOf("MarkupStyle"), ...fieldsOf("MarkupMeta")];
  assert.ok(all.length > 30, `the model scan found ${all.length} fields — it has stopped matching`);
  assert.ok(all.includes("slope"), "the field that motivated these guards is not in the scan");
  const dead = Object.keys(NOT_SWEPT).filter((k) => !all.includes(k));
  assert.deepEqual(dead, [], `NOT_SWEPT names fields the model no longer has: ${dead.join(", ")}`);
});

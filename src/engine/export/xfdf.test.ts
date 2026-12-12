import { test } from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "@xmldom/xmldom";
import { exportXfdf, parseXfdf, TIER_A, XFDF_NS, AMED_NS, type PageSpace } from "./xfdf.ts";
import type { Markup, MarkupType } from "../scene/markup.ts";
import type { PdfBox } from "./pageTransform.ts";

/**
 * XFDF Tier A round trip — rule **R6** of docs/XFDF_CONFORMANCE.md: `export →
 * import → export` must be stable, as a test gate rather than a manual check.
 *
 * The other rule under test here is **R1** (never invent in the default
 * namespace): everything of ours is `amed:`-prefixed, so a reader that drops our
 * namespace still gets valid XFDF.
 */

const parser = new DOMParser() as unknown as { parseFromString(s: string, t: string): Document };

const base = {
  page: 0,
  layerId: null,
  author: "tester",
  createdAt: Date.UTC(2026, 6, 24, 12, 0, 0),
  subject: "Subj",
  strokeColor: "#ff3b30",
  strokeWidth: 2,
  strokeOpacity: 0.8,
  fillColor: null,
  fillOpacity: 0.2,
  lineStyle: "solid" as const,
};

/** One markup of every Tier A type, each with something distinctive to lose. */
const SAMPLES: Markup[] = [
  { ...base, id: "r1", type: "rectangle", x: 10, y: 20, width: 100, height: 50, fillColor: "#00ff00" },
  { ...base, id: "e1", type: "ellipse", cx: 200, cy: 300, rx: 40, ry: 25, angle: 0 },
  { ...base, id: "l1", type: "line", x1: 5, y1: 6, x2: 105, y2: 106 },
  { ...base, id: "a1", type: "arrow", x1: 10, y1: 10, x2: 90, y2: 70, arrowHead: "open" },
  { ...base, id: "pl1", type: "polyline", points: [{ x: 1, y: 2 }, { x: 30, y: 40 }, { x: 60, y: 15 }] },
  { ...base, id: "pg1", type: "polygon", points: [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 25, y: 40 }] },
  { ...base, id: "pn1", type: "pen", points: [{ x: 3, y: 4 }, { x: 9, y: 12 }, { x: 15, y: 8 }] },
  {
    ...base, id: "t1", type: "text", x: 20, y: 30, width: 160, height: 40,
    content: "Hello <&> world", fontFamily: "Helvetica", fontSize: 14, textColor: "#111111",
    bold: true, italic: false, underline: false, align: "center", lineHeight: 1.2,
  },
  { ...base, id: "n1", type: "note", x: 70, y: 80, width: 22, height: 22, content: "A note", expanded: true },
  { ...base, id: "i1", type: "image", x: 5, y: 5, width: 60, height: 40, src: "data:image/png;base64,AAAA" },
] as Markup[];

/** A page with an offset CropBox, to prove geometry goes through the transform. */
const CROP: PdfBox = { x0: 72, y0: 100, x1: 540, y1: 700 };
const croppedSpace: PageSpace = () => ({ box: CROP, rotate: 0 });

const roundTrip = (markups: Markup[], space?: PageSpace) =>
  parseXfdf(exportXfdf(markups, { pageSpace: space }).xml, { pageSpace: space, parser }).markups;

const byId = (ms: Markup[]) => new Map(ms.map((m) => [m.id, m]));

test("every Tier A type survives a round trip", () => {
  const out = byId(roundTrip(SAMPLES));
  assert.equal(out.size, SAMPLES.length, "no type was dropped");
  for (const src of SAMPLES) {
    const got = out.get(src.id);
    assert.ok(got, `${src.type} came back`);
    assert.equal(got.type, src.type, `${src.id} kept its type`);
    assert.equal(got.id, src.id, "R4: identity travels in `name`");
    assert.equal(got.page, src.page);
    assert.equal(got.author, src.author);
    assert.equal(got.subject, src.subject);
    assert.equal(got.createdAt, src.createdAt, `${src.type} kept its creation date`);
    assert.equal(got.strokeColor, src.strokeColor.toLowerCase());
    assert.equal(got.strokeWidth, src.strokeWidth);
    assert.ok(Math.abs(got.strokeOpacity - src.strokeOpacity) < 1e-6);
  }
});

test("geometry survives, to the point", () => {
  const out = byId(roundTrip(SAMPLES));
  const near = (a: number, b: number, what: string) =>
    assert.ok(Math.abs(a - b) < 1e-3, `${what}: ${a} vs ${b}`);

  const r = out.get("r1") as Extract<Markup, { type: "rectangle" }>;
  near(r.x, 10, "rect x"); near(r.y, 20, "rect y");
  near(r.width, 100, "rect w"); near(r.height, 50, "rect h");
  assert.equal(r.fillColor, "#00ff00", "interior-color round-trips");

  const e = out.get("e1") as Extract<Markup, { type: "ellipse" }>;
  near(e.cx, 200, "ellipse cx"); near(e.cy, 300, "ellipse cy");
  near(e.rx, 40, "ellipse rx"); near(e.ry, 25, "ellipse ry");

  const l = out.get("l1") as Extract<Markup, { type: "line" }>;
  near(l.x1, 5, "line x1"); near(l.y2, 106, "line y2");

  const a = out.get("a1") as Extract<Markup, { type: "arrow" }>;
  near(a.x2, 90, "arrow head x");
  assert.equal(a.arrowHead, "open", "arrowhead maps through /LE");

  const pl = out.get("pl1") as Extract<Markup, { type: "polyline" }>;
  assert.equal(pl.points.length, 3);
  near(pl.points[1].x, 30, "polyline vertex");

  const pn = out.get("pn1") as Extract<Markup, { type: "pen" }>;
  assert.equal(pn.points.length, 3, "ink gesture round-trips");

  const t = out.get("t1") as Extract<Markup, { type: "text" }>;
  assert.equal(t.content, "Hello <&> world", "XML-escaped content survives");
  assert.equal(t.fontSize, 14);
  assert.equal(t.bold, true);
  assert.equal(t.align, "center");

  const nt = out.get("n1") as Extract<Markup, { type: "note" }>;
  assert.equal(nt.content, "A note");
  assert.equal(nt.expanded, true, "expanded → /Open");

  const im = out.get("i1") as Extract<Markup, { type: "image" }>;
  assert.equal(im.src, "data:image/png;base64,AAAA", "image data survives our own round trip");
});

test("R6: export → import → export is stable", () => {
  const first = exportXfdf(SAMPLES).xml;
  const second = exportXfdf(parseXfdf(first, { parser }).markups).xml;
  assert.equal(second, first, "a second pass produces identical XFDF");
});

test("geometry goes through the page transform, not around it", () => {
  const cropped = exportXfdf(SAMPLES, { pageSpace: croppedSpace }).xml;
  const plain = exportXfdf(SAMPLES).xml;
  assert.notEqual(cropped, plain, "an offset CropBox changes the emitted coordinates");
  // A rect at canonical (10,20) sits at user (82,120) on this page.
  assert.ok(cropped.includes('rect="82,120,182,170"'), `expected shifted rect, got:\n${cropped}`);
  // …and comes back to canonical on import.
  const back = byId(roundTrip(SAMPLES, croppedSpace)).get("r1") as Extract<Markup, { type: "rectangle" }>;
  assert.ok(Math.abs(back.x - 10) < 1e-3 && Math.abs(back.y - 20) < 1e-3, "import undoes the offset");
});

test("R1: nothing of ours appears in the default namespace", () => {
  const xml = exportXfdf(SAMPLES, { href: "sheet.pdf" }).xml;
  assert.ok(xml.includes(`xmlns="${XFDF_NS}"`), "declares the XFDF namespace");
  assert.ok(xml.includes(`xmlns:amed="${AMED_NS}"`), "declares ours");
  // Every attribute carrying our own concepts must be prefixed.
  for (const ours of ["lineStyle", "fillOpacity", "layerId", "groupId", "depth", "src", "rotation"]) {
    const bare = new RegExp(`[\\s]${ours}=`);
    assert.ok(!bare.test(xml), `\`${ours}\` must not appear unprefixed`);
  }
});

test("⚠ NOTHING is skipped any more — and a skip would still say why", () => {
  /**
   * ⚠⚠ This test has now lost its subject twice, and each loss was the point.
   * `count` left the skipped list when Tier C was wired; `arc` left it on
   * 2026-08-04 when conformance item 2 was finally implemented — along with
   * `callout` (item 3), `highlight` (item 5) and `redaction` (item 8). Every
   * markup type in the model now exports.
   *
   * ⚠ The reason machinery stays and stays tested: `xfdfSkipReason.test.ts`
   * proves no type can be handed a reason claiming membership of a set it is
   * not in. A future type will arrive with no tier, and the day it does this
   * assertion is what tells you.
   */
  const extras = [
    { ...base, id: "ar1", type: "arc", x1: 0, y1: 0, mx: 5, my: 5, x2: 10, y2: 0 },
  ] as unknown as Markup[];
  const res = exportXfdf([...SAMPLES, ...extras]);
  assert.deepEqual(res.skipped.map((s) => s.type).sort(), []);
  for (const s of res.skipped) assert.ok(s.reason.length > 0, `${s.type} says why`);
});

test("Tier A is exactly the conformance doc's list", () => {
  assert.deepEqual(
    [...TIER_A].sort(),
    (["rectangle", "ellipse", "line", "arrow", "polyline", "polygon", "pen", "text", "note", "image"] as MarkupType[]).sort(),
  );
});

test("locked and hidden ride the standard annotation flags", () => {
  const m = [{ ...SAMPLES[0], id: "f1", locked: true, hidden: true }] as Markup[];
  const xml = exportXfdf(m).xml;
  assert.ok(/flags="[^"]*locked/.test(xml), "locked is a standard flag, not amed:");
  assert.ok(/flags="[^"]*hidden/.test(xml), "hidden is a standard flag, not amed:");
  const back = parseXfdf(xml, { parser }).markups[0];
  assert.equal(back.locked, true);
  assert.equal(back.hidden, true);
});

test("a foreign annotation with no name still imports, with an id minted", () => {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n<xfdf xmlns="${XFDF_NS}">\n<annots>\n` +
    `<square page="2" rect="10,10,60,60" color="#0000ff" width="3"/>\n` +
    `</annots>\n</xfdf>`;
  const { markups } = parseXfdf(xml, { parser, newId: () => "minted" });
  assert.equal(markups.length, 1);
  assert.equal(markups[0].id, "minted");
  assert.equal(markups[0].page, 2);
  assert.equal(markups[0].strokeColor, "#0000ff");
  assert.equal(markups[0].strokeWidth, 3);
});

// ── R5: the passthrough vault ────────────────────────────────────────────────

/** An XFDF carrying two annotations we model and two we do not. */
const FOREIGN_XFDF =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<xfdf xmlns="${XFDF_NS}" xml:space="preserve">\n` +
  `  <annots>\n` +
  `    <square name="ours-1" page="0" rect="10,10,50,50" color="#ff0000"/>\n` +
  `    <caret name="theirs-1" page="0" rect="60,60,70,70" color="#00ff00" title="Reviewer"/>\n` +
  `    <fileattachment name="theirs-2" page="0" rect="80,80,90,90" icon="Paperclip">` +
  `<contents>see the spec</contents></fileattachment>\n` +
  `    <circle name="ours-2" page="0" rect="20,20,60,60" color="#0000ff"/>\n` +
  `  </annots>\n` +
  `</xfdf>\n`;

test("R5 — an annotation we can't model is KEPT, not destroyed", () => {
  const r = parseXfdf(FOREIGN_XFDF, { parser });
  assert.equal(r.markups.length, 2, "the square and circle import");
  // Still reported: preserved is not the same as understood.
  assert.deepEqual(
    r.skipped.map((s) => s.tag).sort(),
    ["caret", "fileattachment"],
    "and the foreign ones are named to the user",
  );
  assert.equal(r.foreign.length, 2, "both foreign subtrees are vaulted");
  assert.ok(r.foreign.some((f) => f.includes("theirs-1")), "the caret");
  assert.ok(r.foreign.some((f) => f.includes("theirs-2")), "the file attachment");
  // The vault holds the subtree, not just the tag — child elements included.
  assert.ok(
    r.foreign.some((f) => f.includes("see the spec")),
    "including its children, or the data is preserved in name only",
  );
});

test("R5 — a full round trip returns a third party's annotations intact", () => {
  const first = parseXfdf(FOREIGN_XFDF, { parser });
  const out = exportXfdf(first.markups, { foreign: first.foreign }).xml;

  // The foreign annotations are back in the document...
  assert.ok(out.includes("theirs-1"), "the caret survived the round trip");
  assert.ok(out.includes("theirs-2"), "the attachment survived");
  assert.ok(out.includes("see the spec"), "with its contents");

  // ...and re-importing yields the same markups AND the same vault, so a second
  // cycle is stable rather than degrading a little each time.
  const second = parseXfdf(out, { parser });
  assert.equal(second.markups.length, 2);
  assert.equal(second.foreign.length, 2);
  assert.equal(
    exportXfdf(second.markups, { foreign: second.foreign }).xml,
    out,
    "export → import → export is a fixed point",
  );
});

test("R5 — without the vault the same round trip DELETES them", () => {
  // The negative control: this is what shipped before, and what makes the vault
  // worth its complexity. If someone removes the `foreign` plumbing, the tests
  // above fail and this one still passes — which is the point.
  const first = parseXfdf(FOREIGN_XFDF, { parser });
  const withoutVault = exportXfdf(first.markups).xml;
  assert.ok(!withoutVault.includes("theirs-1"), "gone");
  assert.ok(!withoutVault.includes("theirs-2"), "gone");
});

test("R5 — an empty vault changes nothing", () => {
  // The vault is additive: a document with nothing foreign in it must serialize
  // exactly as it did before R5 existed.
  const markups = [SAMPLES[0]];
  assert.equal(exportXfdf(markups, { foreign: [] }).xml, exportXfdf(markups).xml);
  assert.equal(exportXfdf(markups, { foreign: ["  ", ""] }).xml, exportXfdf(markups).xml,
    "and blank entries are not emitted as empty lines");
});

// ── Tier B: measurements no longer vanish ───────────────────────────────────

const MEASURES: Markup[] = [
  { ...base, id: "ln1", type: "length", x1: 0, y1: 0, x2: 100, y2: 0 },
  { ...base, id: "ar1", type: "area", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
  { ...base, id: "pll", type: "polylength", points: [{ x: 0, y: 0 }, { x: 5, y: 5 }], closed: false },
  { ...base, id: "ld1", type: "lengthdim", x1: 0, y1: 0, x2: 20, y2: 0 },
] as Markup[];

test("⚠ measurements used to be DROPPED entirely; they now export as geometry", () => {
  // Before this, exporting a takeoff to XFDF silently lost every measurement on
  // the sheet — the worst class of interop bug, because the file looks fine.
  const { xml, skipped } = exportXfdf(MEASURES, {});
  const lost = skipped.find((s) =>
    ["length", "area", "polylength", "lengthdim"].includes(s.type),
  );
  assert.equal(lost, undefined, `no measurement may be skipped: ${JSON.stringify(skipped)}`);
  assert.ok(xml.includes("<line"), "length + lengthdim emit <line>");
  assert.ok(xml.includes("<polygon"), "area emits <polygon>");
  assert.ok(xml.includes("<polyline"), "an open polylength emits <polyline>");
});

test("⚠ no dimension INTENT is emitted without a scale", () => {
  // An intent tells a reader "this is a dimension", and it would then display a
  // value computed in DEFAULT units — a confidently wrong number on a takeoff.
  // Until <measure> can be emitted correctly, these stay plain shapes.
  const { xml } = exportXfdf(MEASURES, {});
  assert.ok(!/PolygonDimension|LineDimension|PolyLineDimension/.test(xml));
  assert.ok(!xml.includes("<measure"), "and no half-built <measure> element");
});

test("a measurement round-trips as a measurement, not a plain shape", () => {
  const back = byId(roundTrip(MEASURES));
  assert.equal(back.get("ln1")?.type, "length");
  assert.equal(back.get("ar1")?.type, "area");
  assert.equal(back.get("pll")?.type, "polylength");
  assert.equal(back.get("ld1")?.type, "lengthdim");
});

test("a CLOSED polylength survives the polygon it travels as", () => {
  const src = [
    { ...base, id: "pc", type: "polylength", closed: true,
      points: [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: 8 }] },
  ] as Markup[];
  const back = roundTrip(src)[0] as Markup & { closed?: boolean };
  assert.equal(back.type, "polylength");
  assert.equal(back.closed, true);
});

test("⚠ amed:type cannot re-badge incompatible geometry", () => {
  // A foreign writer can put anything in an attribute. A <square> claiming to be
  // an area would produce a markup with no `points` for the renderer to crash on.
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<xfdf xmlns="${XFDF_NS}" xmlns:amed="${AMED_NS}">` +
    `<annots><square page="0" rect="0,0,10,10" amed:type="area"/></annots></xfdf>`;
  const back = parseXfdf(xml, { parser }).markups;
  assert.equal(back[0]?.type, "rectangle", "the claim is ignored, the geometry believed");
});

test("§966 slope survives the XFDF round trip", () => {
  // A declared slope changes every quantity; losing it would silently change the
  // numbers a reviewer reads back.
  const src = [
    { ...base, id: "sl", type: "area", slope: { unit: "pitch", value: 6 },
      points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] },
  ] as Markup[];
  const back = roundTrip(src)[0] as Markup & { slope?: unknown };
  assert.deepEqual(back.slope, { unit: "pitch", value: 6 });
});

test("§645 cutouts survive the XFDF round trip", () => {
  // No standard XFDF element expresses a polygon with holes, so they ride in
  // amed:. Dropping them would silently INCREASE the measured area on export —
  // a bigger number than the takeoff, which is the dangerous direction.
  const src = [
    {
      ...base, id: "cut", type: "area",
      points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
      cutouts: [[{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }, { x: 20, y: 30 }]],
    },
  ] as Markup[];
  const back = roundTrip(src)[0] as Markup & { cutouts?: { x: number; y: number }[][] };
  assert.equal(back.type, "area");
  assert.equal(back.cutouts?.length, 1);
  assert.equal(back.cutouts?.[0].length, 4);
});

test("an area with no cutouts emits no amed:cutouts at all", () => {
  const { xml } = exportXfdf(
    [{ ...base, id: "plain", type: "area", points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }] }] as Markup[],
    {},
  );
  assert.ok(!xml.includes("amed:cutouts"));
});

// ── Tier C: app-semantic markers ────────────────────────────────────────────

const TIER_C_SAMPLES: Markup[] = [
  { ...base, id: "cnt", type: "count", x: 120, y: 140, countStyle: "checkmark" },
  { ...base, id: "sym", type: "symbol", x: 20, y: 30, width: 40, height: 40, symbolId: "door", label: "D1" },
  { ...base, id: "flg", type: "flag", x: 200, y: 220, width: 60, height: 20, label: "RFI 7" },
] as Markup[];

test("⚠ count / symbol / flag were DROPPED entirely; they now export", () => {
  // For a count this is the worst case in the file: on a takeoff the tally marks
  // ARE the quantity, so losing them on export loses the number itself.
  const { xml, skipped } = exportXfdf(TIER_C_SAMPLES, {});
  const lost = skipped.find((s) => ["count", "symbol", "flag"].includes(s.type));
  assert.equal(lost, undefined, `nothing may be skipped: ${JSON.stringify(skipped)}`);
  assert.equal((xml.match(/<stamp/g) ?? []).length, 3, "each goes out as a <stamp>");
});

test("every Tier C marker round-trips as itself, not as an image", () => {
  const back = byId(roundTrip(TIER_C_SAMPLES));
  assert.equal(back.get("cnt")?.type, "count");
  assert.equal(back.get("sym")?.type, "symbol");
  assert.equal(back.get("flg")?.type, "flag");
});

test("⚠ a count comes back as a POINT, where the marker was", () => {
  // A count is a point, not a box. Reading it back as a box would put a stamp
  // where a tally mark belongs.
  const back = byId(roundTrip(TIER_C_SAMPLES)).get("cnt") as Markup & { x: number; y: number };
  assert.ok(Math.abs(back.x - 120) < 1, `x ${back.x}`);
  assert.ok(Math.abs(back.y - 140) < 1, `y ${back.y}`);
});

test("a count keeps its style, so the marker still looks like itself", () => {
  const back = byId(roundTrip(TIER_C_SAMPLES)).get("cnt") as Markup & { countStyle?: string };
  assert.equal(back.countStyle, "checkmark");
});

test("a symbol keeps its glyph id and label", () => {
  const back = byId(roundTrip(TIER_C_SAMPLES)).get("sym") as Markup & { symbolId?: string; label?: string };
  assert.equal(back.symbolId, "door");
  assert.equal(back.label, "D1");
});

test("a flag keeps its caption", () => {
  const back = byId(roundTrip(TIER_C_SAMPLES)).get("flg") as Markup & { label?: string };
  assert.equal(back.label, "RFI 7");
});

test("Tier C geometry survives an offset CropBox like everything else", () => {
  const back = byId(roundTrip(TIER_C_SAMPLES, croppedSpace)).get("cnt") as Markup & { x: number; y: number };
  assert.ok(Math.abs(back.x - 120) < 1, `x ${back.x}`);
  assert.ok(Math.abs(back.y - 140) < 1, `y ${back.y}`);
});

test("⚠ a symbol with no glyph id is REPORTED, not turned into a blank box", () => {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<xfdf xmlns="${XFDF_NS}" xmlns:amed="${AMED_NS}">` +
    `<annots><stamp page="0" rect="0,0,10,10" amed:type="symbol"/></annots></xfdf>`;
  const res = parseXfdf(xml, { parser });
  assert.equal(res.markups.length, 0);
  // Import reports by ELEMENT tag; export reports by markup type.
  assert.ok(res.skipped.some((s) => s.tag === "stamp"), JSON.stringify(res.skipped));
});

test("a foreign stamp still imports as nothing and is vaulted, as before", () => {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<xfdf xmlns="${XFDF_NS}" xmlns:amed="${AMED_NS}">` +
    `<annots><stamp page="0" rect="0,0,10,10" name="foreign"/></annots></xfdf>`;
  const res = parseXfdf(xml, { parser });
  assert.equal(res.markups.length, 0, "we do not fake a stamp we cannot draw");
});

/* ── conformance item 8 — redaction is Tier C ─────────────────────────────── */

/**
 * ⚠⚠ **`redaction` was in NO tier**, so every mark was dropped from an export.
 * That is not one markup lost: the redaction QUEUE is the feature, and a
 * reviewer who round-trips a drawing through XFDF got it back with nothing
 * marked for removal — silently, and in the direction that matters.
 *
 * ⚠ Carrying the mark is NOT carrying a removal. Our redaction only covers
 * content; applying one (§179) is not built. A foreign reader shows an empty
 * stamp in the right place, exactly as it does for `image`.
 */
const redaction = (extra: Record<string, unknown> = {}): Markup =>
  ({ ...base, id: "rd1", type: "redaction", x: 40, y: 50, width: 120, height: 30, ...extra }) as Markup;

test("⚠⚠ a redaction SURVIVES the round trip — it used to be dropped entirely", () => {
  const out = roundTrip([redaction()]);
  assert.equal(out.length, 1, "the redaction was dropped");
  assert.equal(out[0].type, "redaction", "it came back as something else");
  assert.equal(out[0].id, "rd1", "R4: identity travels in `name`");
});

test("⚠⚠ the queue's CONTENT survives, not just the box", () => {
  // `coveredText` is what the panel shows a reviewer so they can see WHAT is
  // queued without hunting for it on the sheet. A queue that lost it would
  // list boxes rather than findings; `overlayText` is what the mark says.
  const out = roundTrip([redaction({ overlayText: "CONFIDENTIAL", coveredText: "Owner: J. Smith" })]);
  assert.equal((out[0] as { overlayText?: string }).overlayText, "CONFIDENTIAL");
  assert.equal((out[0] as { coveredText?: string }).coveredText, "Owner: J. Smith");
});

test("⚠ its geometry survives — a redaction in the wrong place is worse than none", () => {
  const out = roundTrip([redaction()]);
  const got = out[0] as unknown as { x: number; y: number; width: number; height: number };
  for (const [k, want] of [["x", 40], ["y", 50], ["width", 120], ["height", 30]] as const) {
    assert.ok(Math.abs(got[k] - want) < 1e-6, `${k} moved: ${got[k]} vs ${want}`);
  }
});

test("⚠ it is no longer REPORTED as skipped — the reason for it is gone too", () => {
  // The skip reason was accurate but is now dead. A message that can never fire
  // is a claim nobody can check.
  const res = exportXfdf([redaction()]);
  assert.deepEqual(res.skipped, [], `still reported as skipped: ${JSON.stringify(res.skipped)}`);
  assert.ok(!/no tier yet/.test(res.xml));
});

test("⚠⚠ R1 still holds — the redaction says nothing in the default namespace", () => {
  // Everything of ours is `amed:`-prefixed, so a reader that drops our namespace
  // still gets valid XFDF with a correctly-placed stamp.
  const xml = exportXfdf([redaction({ overlayText: "X", coveredText: "Y" })]).xml;
  for (const bare of ["overlayText", "coveredText"]) {
    assert.ok(!new RegExp(`\\s${bare}=`).test(xml), `\`${bare}\` must not appear unprefixed`);
  }
  assert.match(xml, /<stamp/, "Tier C goes out as a stamp");
});

/* ── conformance items 2, 3 and 5 — the out-of-spec three ─────────────────── */

/**
 * ⚠⚠ **All three were DROPPED from every export.** Each doc entry already named
 * its resolution and none had been done — the same shape as items 6 and 8.
 */

test("⚠⚠ an ARC survives, and comes back as an ARC not a polyline", () => {
  /**
   * The flattening is for foreign readers; restoring from those 64 chords would
   * give an arc whose three defining points are two chord ends and a midpoint
   * that is NEARLY the original. It would look right and edit wrong. The exact
   * six numbers ride in `amed:arc`.
   */
  const arc = { ...base, id: "ar1", type: "arc", x1: 10, y1: 10, x2: 110, y2: 10, mx: 60, my: 60 } as Markup;
  const out = roundTrip([arc]);
  assert.equal(out.length, 1, "the arc was dropped");
  assert.equal(out[0].type, "arc", "it came back as a polyline");
  const got = out[0] as unknown as Record<string, number>;
  for (const [k, want] of [["x1", 10], ["y1", 10], ["x2", 110], ["y2", 10], ["mx", 60], ["my", 60]] as const) {
    assert.ok(Math.abs(got[k] - want) < 1e-6, `${k} drifted: ${got[k]} vs ${want}`);
  }
  assert.equal(got.points, undefined, "the flattening must not survive as geometry");
});

test("⚠ a foreign reader still gets the CURVE — the polyline is real", () => {
  // If the vertices were dropped once `amed:arc` existed, every other tool
  // would show nothing. Both halves have to be there.
  const arc = { ...base, id: "ar1", type: "arc", x1: 10, y1: 10, x2: 110, y2: 10, mx: 60, my: 60 } as Markup;
  const xml = exportXfdf([arc]).xml;
  assert.match(xml, /<polyline/, "no standard element for a foreign reader");
  const verts = /vertices="([^"]+)"/.exec(xml)?.[1] ?? "";
  assert.ok(verts.split(";").length > 8, `only ${verts.split(";").length} chords — that is not a curve`);
});

test("⚠⚠ a CALLOUT survives with every bend — the standard attribute holds three points", () => {
  // The standard `callout` is ONE leader of at most three points; ours allows N
  // with arbitrary bends. Emitting only the standard form would silently
  // straighten every callout in the drawing.
  const callout = {
    ...base, id: "co1", type: "callout", x: 200, y: 200, width: 120, height: 40,
    content: "note", fontFamily: "Helvetica", fontSize: 10, textColor: "#000000",
    bold: false, italic: false, underline: false, align: "left", lineHeight: 1.2,
    leaders: [[{ x: 10, y: 10 }, { x: 40, y: 60 }, { x: 90, y: 90 }, { x: 200, y: 200 }]],
  } as unknown as Markup;
  const out = roundTrip([callout]);
  assert.equal(out[0]?.type, "callout", "the callout was dropped or demoted to text");
  const leaders = (out[0] as unknown as { leaders?: { x: number; y: number }[][] }).leaders ?? [];
  assert.equal(leaders.length, 1);
  assert.equal(leaders[0].length, 4, "a bend was lost — the standard form keeps only three points");
  assert.ok(Math.abs(leaders[0][1].x - 40) < 1e-6 && Math.abs(leaders[0][1].y - 60) < 1e-6);
});

test("⚠⚠ a REGION highlight is a <square>; a TEXT one is a <highlight>", () => {
  /**
   * Item 5, and the PDF path's rule already (`pdfAnnots.ts`'s `isTextAnchored`).
   * A dragged box emitted as `<highlight>` needs fabricated QuadPoints, which
   * claims a text selection that never happened — the annotation would join
   * every text-markup workflow in a foreign reader under false pretences.
   */
  const region = { ...base, id: "h1", type: "highlight", x: 10, y: 10, width: 80, height: 20 } as Markup;
  const anchored = { ...base, id: "h2", type: "highlight", x: 10, y: 10, width: 80, height: 20,
    anchorX: 50, anchorY: 20, maxWidth: 80 } as unknown as Markup;
  assert.match(exportXfdf([region]).xml, /<square/, "a dragged region must not claim a text selection");
  assert.ok(!/<highlight/.test(exportXfdf([region]).xml));
  assert.match(exportXfdf([anchored]).xml, /<highlight/, "a text-anchored highlight IS a text markup");
  assert.match(exportXfdf([anchored]).xml, /coords="/, "…and carries its quads");
});

test("⚠ both kinds of highlight round-trip as highlights, keeping which kind they are", () => {
  const region = { ...base, id: "h1", type: "highlight", x: 10, y: 10, width: 80, height: 20 } as Markup;
  const anchored = { ...base, id: "h2", type: "highlight", x: 10, y: 10, width: 80, height: 20,
    anchorX: 50, anchorY: 20, maxWidth: 80 } as unknown as Markup;
  const out = byId(roundTrip([region, anchored]));
  assert.equal(out.get("h1")?.type, "highlight", "a region highlight came back as a rectangle");
  assert.equal(out.get("h2")?.type, "highlight");
  assert.equal((out.get("h1") as unknown as { anchorX?: number }).anchorX, undefined, "a region gained an anchor");
  assert.equal((out.get("h2") as unknown as { anchorX?: number }).anchorX, 50, "the text anchor was lost");
});

// ── §1426-1432 the four text markups ────────────────────────────────────────

/**
 * ⚠ Swept across all four styles rather than checked on one. The four share a
 * model type and differ only in the tag, which is exactly the shape where a
 * three-arm mapping quietly loses its fourth arm.
 */
const TEXT_STYLES = [
  { style: undefined, tag: "highlight" },
  { style: "highlight", tag: "highlight" },
  { style: "underline", tag: "underline" },
  { style: "strikeout", tag: "strikeout" },
  { style: "squiggly", tag: "squiggly" },
] as const;

const textMarkup = (style: string | undefined) =>
  ({
    ...base, id: "t1", type: "highlight", x: 10, y: 10, width: 80, height: 20,
    anchorX: 50, anchorY: 20, maxWidth: 80,
    ...(style ? { textStyle: style } : {}),
  }) as unknown as Markup;

test("§1426-1432 — each text-markup style writes its OWN element", () => {
  for (const { style, tag } of TEXT_STYLES) {
    const xml = exportXfdf([textMarkup(style)]).xml;
    assert.match(xml, new RegExp(`<${tag}[ /]`), `${style ?? "absent"} did not write <${tag}>`);
    assert.match(xml, /coords="/, `${style ?? "absent"} lost its quads`);
  }
});

test("⚠⚠ each style ROUND-TRIPS back to itself", () => {
  // The loss that matters: an underline that returns as a highlight has been
  // silently restyled, and nothing in the document says so.
  for (const { style, tag } of TEXT_STYLES) {
    const [out] = roundTrip([textMarkup(style)]);
    assert.equal(out?.type, "highlight", `${tag}: type changed`);
    const got = (out as unknown as { textStyle?: string }).textStyle;
    assert.equal(got ?? "highlight", style ?? "highlight", `${tag}: style changed to ${got}`);
  }
});

test("⚠ an ABSENT style stays absent — it must not be written back explicitly", () => {
  // Every highlight saved before this field existed has no textStyle. Writing
  // one back would make a re-export differ from a file this app never touched,
  // for no behavioural gain.
  const [out] = roundTrip([textMarkup(undefined)]);
  assert.equal((out as unknown as { textStyle?: string }).textStyle, undefined);
});

test("⚠⚠ a REGION underline is still a <square> — a text markup needs a selection", () => {
  // The dragged-box rule is unchanged by the new styles: /Underline with no
  // quads is a shape no viewer draws sensibly, and claiming a text selection
  // that never happened is the same lie for all four.
  const region = { ...base, id: "u1", type: "highlight", textStyle: "underline",
    x: 10, y: 10, width: 80, height: 20 } as unknown as Markup;
  const xml = exportXfdf([region]).xml;
  assert.match(xml, /<square/);
  assert.ok(!/<underline/.test(xml), "a dragged region claimed a text selection");
});

/**
 * §722 Convert Control Point through XFDF.
 *
 * ⚠⚠ Before this, a curved poly exported to XFDF and came back STRAIGHT, with
 * nothing warning anyone — the arc flags simply were not written. That is the
 * silent half of a lossy round trip: the file opens, the markup is there, and
 * only the shape is wrong.
 *
 * The design follows `amed:arc`: `vertices` carries the FLATTENED curve so a
 * foreign reader draws the right shape (PDF's /Polygon and /PolyLine have no
 * per-vertex curvature to lose it to), and the CONTROL vertices ride verbatim
 * in `amed:poly` with `amed:arcs` naming which are arcs.
 */

const CURVED: Markup[] = [
  {
    ...base, id: "cpl", type: "polyline",
    points: [{ x: 0, y: 0 }, { x: 100, y: 100, arc: true }, { x: 200, y: 0 }],
  },
  {
    ...base, id: "cpg", type: "polygon",
    points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 100, y: 100, arc: true }],
  },
] as Markup[];

test("⚠⚠ §722: an arc vertex SURVIVES the XFDF round trip", () => {
  const out = byId(roundTrip(CURVED));
  for (const src of CURVED) {
    const got = out.get(src.id) as unknown as { points: { x: number; y: number; arc?: boolean }[] };
    assert.ok(got, `${src.id} came back`);
    const srcPts = (src as unknown as { points: { arc?: boolean }[] }).points;
    assert.equal(got.points.length, srcPts.length, `${src.id}: the CONTROL vertices came back, not the flattening`);
    assert.deepEqual(
      got.points.map((p) => !!p.arc),
      srcPts.map((p) => !!p.arc),
      `${src.id}: which vertices are arcs must survive`,
    );
  }
});

test("⚠ §722: the control vertices come back at their exact coordinates", () => {
  const got = byId(roundTrip(CURVED)).get("cpl") as unknown as { points: { x: number; y: number }[] };
  const want = [{ x: 0, y: 0 }, { x: 100, y: 100 }, { x: 200, y: 0 }];
  got.points.forEach((p, i) => {
    assert.ok(Math.abs(p.x - want[i].x) < 1e-6 && Math.abs(p.y - want[i].y) < 1e-6,
      `vertex ${i} came back at (${p.x}, ${p.y}), wanted (${want[i].x}, ${want[i].y})`);
  });
});

test("⚠⚠ §722: `vertices` carries the FLATTENED curve, for readers that are not us", () => {
  // The half a round-trip test cannot see. If `vertices` held the control
  // points, every other PDF tool would draw the straight-chord shape — the
  // wrong picture, silently.
  const xml = exportXfdf(CURVED).xml;
  const doc = parser.parseFromString(xml, "application/xml");
  const el = Array.from(doc.getElementsByTagName("polyline")).find(
    (e) => (e as unknown as Element).getAttribute("name") === "cpl",
  ) as unknown as Element;
  assert.ok(el, "the polyline element is there");
  const drawn = (el.getAttribute("vertices") ?? "").split(";").filter(Boolean);
  assert.ok(drawn.length > 10, `vertices has ${drawn.length} points — that is the chord, not the curve`);
  const control = (el.getAttribute("amed:poly") ?? "").split(";").filter(Boolean);
  assert.equal(control.length, 3, "amed:poly holds exactly the control vertices");
  assert.equal(el.getAttribute("amed:arcs"), "1", "amed:arcs names the middle vertex");
});

test("⚠ §722: a poly with NO arc gains no attributes — old output is byte-identical", () => {
  // polyChain is the identity for a straight poly, so this is not a nicety:
  // it is what keeps every XFDF this repo has ever written unchanged.
  const xml = exportXfdf([SAMPLES.find((m) => m.id === "pl1")!]).xml;
  assert.ok(!xml.includes("amed:poly"), "a straight polyline must not carry amed:poly");
  assert.ok(!xml.includes("amed:arcs"), "…nor amed:arcs");
});

test("⚠ §722: a FOREIGN poly (no amed: attributes) still imports as it always did", () => {
  // The fallback path. A file from Revu or Acrobat has `vertices` and nothing
  // else, and those vertices ARE its control points.
  const foreign =
    `<?xml version="1.0"?><xfdf xmlns="${XFDF_NS}"><annots>` +
    `<polyline page="0" vertices="1,2;30,40;60,15" color="#ff0000"/>` +
    `</annots></xfdf>`;
  const out = parseXfdf(foreign, { parser }).markups;
  assert.equal(out.length, 1, "the foreign polyline imported");
  const pts = (out[0] as unknown as { points: { arc?: boolean }[] }).points;
  assert.equal(pts.length, 3, "its vertices are its control points");
  assert.ok(!pts.some((p) => p.arc), "and none of them is an arc");
});

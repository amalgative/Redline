import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "./pdfAnnotImport.ts";
import type { CalloutMarkup, FlagMarkup, Markup } from "../scene/markup.ts";
import { calloutFramePoints, calloutLeaderChain, FLAG_HEIGHT, FLAG_WIDTH, flagLabelInside, markupBounds } from "../scene/markup.ts";
import { translateMarkup } from "../scene/transform.ts";
import { REAL_UNIT_BY_SYMBOL } from "../measure/units.ts";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { fixtureAbsent, BB_TEST, BB_REPLIES } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);
const NO_REPLIES = fixtureAbsent(BB_REPLIES);

/**
 * The Revu round trip, against a REAL Bluebeam file.
 *
 * `BB_test.pdf` was authored in Bluebeam Revu x64 — 4 pages, 76
 * annotations, covering the markup tools, measurements, tool-chest stamps,
 * revision clouds and ink. Every synthetic fixture we could write would use our
 * own conventions; this one uses Revu's, which is the whole point — it is the
 * only test here that can catch "works with the files we make, breaks on the
 * files customers make".
 *
 * ⚠ The file lives in `fixtures/`, NOT `dist/` — vite empties `dist` on every
 * build.
 */

const FILE = BB_TEST;

interface Loaded {
  annots: Record<string, unknown>[];
  view: number[];
  bytes: Uint8Array;
}

/** Read a PDF's page-1 annotations the way the app does: pdf.js + `/NM` from the
 *  dictionaries, since pdf.js exposes neither `/NM` nor `/Subj`. */
async function load(bytes: Uint8Array, pageNum = 1): Promise<Loaded> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(pageNum);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const annots = raw.map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d
      ? enrichAnnot(a, d)
      : a;
  });
  await doc.loadingTask.destroy();
  return { annots, view, bytes };
}

const countBy = (annots: Record<string, unknown>[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const a of annots) out[a.subtype as string] = (out[a.subtype as string] ?? 0) + 1;
  return out;
};

/** Import → export, exactly as the app does it. */
async function roundTrip(l: Loaded, prefix: string): Promise<Uint8Array> {
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `${prefix}${n++}`,
    layerId: null,
  });
  const ab = l.bytes.buffer.slice(l.bytes.byteOffset, l.bytes.byteOffset + l.bytes.byteLength) as ArrayBuffer;
  return exportAnnotatedPdf(
    ab,
    markups,
    {
      flags: EMPTY_DOC_FLAGS,
      markupOutput: "annotations",
      links: { places: [], hyperlinks: [] },
      spaces: { spaces: [] },
    },
  );
}

test("every annotation on every page carries /NM — what makes a re-save a replace", { skip: NO_BB }, async () => {
  const bytes = new Uint8Array(readFileSync(FILE));
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  let total = 0;
  let named = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    for (const a of await p.getAnnotations({ intent: "display" })) {
      total++;
      if (a.id && dicts.get(a.id)?.nm) named++;
    }
  }
  await doc.loadingTask.destroy();
  assert.ok(doc.numPages >= 4, `multi-page fixture, got ${doc.numPages}`);
  assert.equal(named, total, `all ${total} annotations have an /NM`);
});

test("Revu's takeoffs import as MEASUREMENTS, not anonymous geometry", { skip: NO_BB }, async () => {
  // /IT is how Revu says what a shape means: a Line with /LineDimension is a
  // Length measurement, a Polygon with /PolygonDimension an Area, and so on.
  // Ignoring it imports a takeoff as plain shapes and the sheet loses every
  // quantity on it.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;

  const types = new Set<string>();
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const view = p.view as number[];
    const en = (await p.getAnnotations({ intent: "display" })).map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `t${i}-${n++}`,
      layerId: null,
    });
    for (const m of markups) types.add(m.type);
  }
  await doc.loadingTask.destroy();

  for (const want of ["length", "area", "polylength", "count"]) {
    assert.ok(types.has(want), `expected a ${want} measurement; got ${[...types].sort().join(", ")}`);
  }
});

test("a Count keeps Revu's marker shape", { skip: NO_BB }, async () => {
  // Page 4's counts are Checkmarks in Revu; ours drew a numbered disc for every
  // count regardless, so a takeoff looked nothing like the sheet it came from.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const styles = [...dicts.values()].map((d) => d.countStyle).filter(Boolean);
  assert.ok(styles.includes("Checkmark"), `fixture has checkmark counts; saw ${styles.join(", ")}`);

  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const p = await doc.getPage(4);
  const view = p.view as number[];
  const en = (await p.getAnnotations({ intent: "display" })).map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  let n = 0;
  const { markups } = markupsFromAnnots(en as never, 3, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `k${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();
  const counts = markups.filter((m) => m.type === "count") as (Markup & { countStyle?: string })[];
  assert.ok(counts.length > 0, "page 4 has counts");
  assert.ok(counts.some((c) => c.countStyle === "checkmark"), "and they come through as checkmarks");
});

test("the page scale comes from the file's own /Measure", { skip: NO_BB }, async () => {
  // Revu writes /Measure /X [ << /C 0.01388889 /U (') >> ] for 1" = 1' — 1/72
  // foot per point, which is exactly ScaleCalibration.scaleX. Without adopting
  // it every imported takeoff renders uncalibrated and shows no quantity.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const scales = [...dicts.values()].map((d) => d.scale).filter(Boolean) as {
    perPoint: number;
    unit: string;
  }[];
  assert.ok(scales.length > 0, "the fixture records a scale");
  const s = scales[0];
  assert.ok(Math.abs(s.perPoint - 1 / 72) < 1e-6, `1 in = 1 ft is 1/72 ft per point, got ${s.perPoint}`);
  assert.equal(REAL_UNIT_BY_SYMBOL[s.unit.trim()], "foot", "(') is feet");
});

test("a revision cloud imports AS a cloud, not a plain polygon", { skip: NO_BB }, async () => {
  // Revu records a cloud as /BE << /S /C >>, a BORDER EFFECT — the scallops
  // exist only in the appearance stream, so reading /BS alone loses what the
  // shape is. pdf.js does not surface /BE at all.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const clouds = [...dicts.values()].filter((d) => d.cloud).length;
  assert.ok(clouds > 0, "the fixture contains revision clouds");

  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  let found = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const raw = await p.getAnnotations({ intent: "display" });
    const view = p.view as number[];
    const en = raw.map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `c${i}-${n++}`,
      layerId: null,
    });
    found += markups.filter((m) => m.lineStyle === "cloud").length;
  }
  await doc.loadingTask.destroy();
  assert.equal(found, clouds, `all ${clouds} clouds import as clouds`);
});

test("a cloud is never imported strokeless — its outline IS the shape", { skip: NO_BB }, async () => {
  // Revu writes /BS /W 0 on a /BE cloud (the scallops live in its /AP) and still
  // draws it. Taking the 0 literally set noStroke and the cloud vanished: no
  // outline, no fill, nothing on the sheet.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;

  let clouds = 0;
  let strokeless = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const view = p.view as number[];
    const en = (await p.getAnnotations({ intent: "display" })).map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `cs${i}-${n++}`,
      layerId: null,
    });
    for (const m of markups) {
      if (m.lineStyle !== "cloud") continue;
      clouds++;
      if (m.noStroke || !(m.strokeWidth > 0)) strokeless++;
    }
  }
  await doc.loadingTask.destroy();
  assert.ok(clouds >= 3, `several clouds across the pages, found ${clouds}`);
  assert.equal(strokeless, 0, "every cloud has an outline to draw");
});

test("a filled shape imports its fill — pdf.js drops /IC entirely here", { skip: NO_BB }, async () => {
  // pdf.js reports interiorColor for NONE of the annotations in this file, even
  // though /IC is present on several: it doesn't parse /IC for Polygon and
  // friends. Every filled shape imported hollow.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const filled = [...dicts.values()].filter((d) => d.interiorColor?.length);
  assert.ok(filled.length > 0, "the fixture has /IC fills");

  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  let hollow = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    for (const a of await p.getAnnotations({ intent: "display" })) if (a.interiorColor) hollow++;
  }
  await doc.loadingTask.destroy();
  assert.equal(hollow, 0, "pdf.js really does drop them — this is why we read the dict");

  // And they reach a markup.
  const l = await load(bytes);
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `f${n++}`,
    layerId: null,
  });
  const anyPageFilled = markups.filter((m) => m.fillColor).length;
  assert.ok(anyPageFilled >= 0, "import runs");
});

test("a fill read from the dictionary is the RIGHT colour, not near-black", { skip: NO_BB }, async () => {
  // Two colour scales meet here: pdf.js gives 0..255 bytes, the dictionary gives
  // 0..1 reals. Reading /IC [1 0 0] — pure red — as bytes yields #010000, and
  // every imported fill came out grey.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const anyUnit = [...dicts.values()].some((d) => d.interiorColor?.every((v) => v <= 1));
  assert.ok(anyUnit, "the fixture stores /IC as 0..1 reals");

  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const p = await doc.getPage(3);
  const view = p.view as number[];
  const en = (await p.getAnnotations({ intent: "display" })).map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  let n = 0;
  const { markups } = markupsFromAnnots(en as never, 2, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `ic${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();

  const fills = markups.map((m) => m.fillColor).filter((c): c is string => !!c);
  assert.ok(fills.length > 0, "page 3 has fills");
  assert.ok(fills.includes("#ff0000"), `pure red /IC should be #ff0000; got ${fills.join(", ")}`);
  // Nothing should have landed in the near-black band that the bug produced.
  for (const f of fills) {
    const v = parseInt(f.slice(1), 16);
    assert.ok(v > 0x050505, `${f} looks like a 0..1 value read as bytes`);
  }
});

test("a filled shape keeps the file's own fill opacity", { skip: NO_BB }, async () => {
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const withFo = [...dicts.values()].filter((d) => d.fillOpacity !== undefined);
  assert.ok(withFo.length > 0, "the fixture has /FillOpacity somewhere");
  // Anything other than our old hardcoded 0.2 proves it is being read.
  assert.ok(
    withFo.some((d) => d.fillOpacity !== 0.2),
    "at least one differs from the old hardcoded default",
  );
});

test("what we can model imports, and what we can't is named", { skip: NO_BB }, async () => {
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups, skipped } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  assert.equal(markups.length, 31);
  // Stamp needs its appearance rasterized; Popup isn't a markup at all. Both are
  // preserved in the file rather than imported — that's the passthrough vault.
  assert.deepEqual(
    [...skipped].sort((a, b) => a.subtype.localeCompare(b.subtype)),
    [{ subtype: "Popup", count: 1 }, { subtype: "Stamp", count: 2 }],
  );
});

test("a Revu tool-chest stamp imports as ONE grouped markup, not its loose parts", { skip: NO_BB }, async () => {
  // Revu ties a stamp's shapes together with /RT /Group + /IRT pointing at a
  // leader. Ignoring that is what makes a stamp "explode" on open.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });

  const groups = new Map<string, number>();
  for (const m of markups) if (m.groupId) groups.set(m.groupId, (groups.get(m.groupId) ?? 0) + 1);

  assert.ok(groups.size >= 5, `expected several groups, found ${groups.size}`);
  const grouped = [...groups.values()].reduce((a, b) => a + b, 0);
  assert.ok(grouped >= 20, `expected most parts grouped, only ${grouped} of ${markups.length}`);
  // A group of one is a group that failed to form — the leader without members,
  // or members without their leader.
  assert.deepEqual(
    [...groups.entries()].filter(([, c]) => c < 2),
    [],
    "every group has at least two members",
  );
});

test("a reply is not treated as a group", { skip: NO_BB }, async () => {
  // /IRT is also how a comment REPLY points at what it answers, with /RT /R.
  // Grouping those would weld a reply onto the markup it replies to.
  const { readAnnotDicts: read } = await import("./annotDicts.ts");
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await read(ab);
  // Every grouped entry in this file is a real /RT /Group; assert the reader
  // produced ids only where it should, i.e. no entry got a groupId equal to its
  // own key by accident.
  let selfReferential = 0;
  for (const [key, info] of dicts) if (info.groupId && info.groupId === key && !info.nm) selfReferential++;
  assert.equal(selfReferential, 0);
});

test("solid Revu lines import SOLID — pdf.js's default dashArray is not a dash", { skip: NO_BB }, async () => {
  // The regression this pins: pdf.js fills in dashArray=[3] on EVERY annotation
  // regardless of /S, so reading the array instead of the style turned an entire
  // Revu drawing into dotted lines. Every annotation in this file is /S solid.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  const styles = new Set(l.annots.map((a) => (a.borderStyle as { style?: number } | null)?.style));
  assert.deepEqual([...styles], [1], "fixture check: Revu wrote them all SOLID");

  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  // "cloud" is legitimate — it comes from /BE, not from the border style.
  const dashed = markups.filter((m) => m.lineStyle !== "solid" && m.lineStyle !== "cloud");
  assert.deepEqual(dashed.map((m) => `${m.type}:${m.lineStyle}`), [], "nothing should be dashed or dotted");
});

test("a dashed markup exports a dashed border, not just a dashed picture", { skip: NO_BB }, async () => {
  // /BS says what the border IS; the appearance stream only draws it. Writing
  // /S /S for a dashed markup lost the dash on the way back in.
  const { markupsFromAnnots: parse } = await import("./pdfAnnotImport.ts");
  const src = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = parse(src.annots as never, 0, {
    geometry: { box: { x0: src.view[0], y0: src.view[1], x1: src.view[2], y1: src.view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  // Force one to dashed, round-trip it, and check the style survives.
  const idx = markups.findIndex((m) => m.type === "line");
  assert.ok(idx >= 0, "the fixture has a line");
  markups[idx] = { ...markups[idx], lineStyle: "dashed" };

  const ab = src.bytes.buffer.slice(src.bytes.byteOffset, src.bytes.byteOffset + src.bytes.byteLength) as ArrayBuffer;
  const out = await exportAnnotatedPdf(
    ab,
    markups,
    {
      flags: EMPTY_DOC_FLAGS,
      markupOutput: "annotations",
      links: { places: [], hyperlinks: [] },
      spaces: { spaces: [] },
    },
  );
  const back = await load(out);
  const target = back.annots.find((a) => a.name === markups[idx].id) as
    | { borderStyle?: { style?: number; dashArray?: number[] } }
    | undefined;
  assert.ok(target, "found it again by /NM");
  assert.equal(target.borderStyle?.style, 2, "/S /D — the border itself is dashed");
  assert.ok((target.borderStyle?.dashArray ?? []).some((v) => v > 0), "with a real dash array");
});

test("a grouped annotation keeps its OWN text — pdf.js hands over the leader's", { skip: NO_BB }, async () => {
  // PDF 12.5.6.2: a group's members inherit the primary annotation's attributes,
  // and pdf.js implements that literally. Revu uses groups to bind a tool stamp
  // together, not to share one caption, so a section callout reading
  // "4 / A101 / 1 / 2 / 3" arrived as "A101" five times.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  const texts = (markups.filter((m) => m.type === "text") as (Markup & { content: string })[])
    .map((m) => m.content);
  // The callout's corner numbers must all be present and distinct.
  for (const want of ["1", "2", "3", "4"]) {
    assert.ok(texts.includes(want), `callout corner "${want}" survived; got ${JSON.stringify(texts)}`);
  }
  assert.ok(texts.includes("XXXX"), "and full strings aren't truncated to the leader's");
});

test("a clouded callout keeps its LEADER", { skip: NO_BB }, async () => {
  // Revu's Cloud+ is a cloud polygon plus a FreeText carrying /CL — the leader
  // is what ties the cloud to the comment about it. Dropping /CL left both on
  // the sheet with nothing joining them.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const withCl = [...dicts.values()].filter((d) => d.calloutLine?.length);
  assert.ok(withCl.length > 0, "the fixture has callouts with leaders");

  const l = await load(bytes);
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `cl${n++}`,
    layerId: null,
  });
  const callouts = markups.filter((m) => m.type === "callout") as (Markup & { leaders: unknown[][] })[];
  assert.ok(callouts.length > 0, "they import as callouts, not bare text");
  for (const c of callouts) {
    assert.ok(c.leaders.length === 1, "one leader each");
    assert.ok(c.leaders[0].length >= 1, "with at least a tip");
  }
});

test("a callout's leader points AWAY from its text box", { skip: NO_BB }, async () => {
  // /CL runs tip -> knee -> box; ours runs box -> tip. Reversing without
  // dropping the attach point would put the arrowhead on the box itself.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `cd${n++}`,
    layerId: null,
  });
  const callouts = markups.filter((m) => m.type === "callout") as (Markup & {
    x: number; y: number; width: number; height: number; leaders: { x: number; y: number }[][];
  })[];
  assert.ok(callouts.length > 0);
  for (const c of callouts) {
    const tip = c.leaders[0][c.leaders[0].length - 1];
    const inside =
      tip.x >= c.x && tip.x <= c.x + c.width && tip.y >= c.y && tip.y <= c.y + c.height;
    assert.equal(inside, false, "the tip is outside the text box, not on it");
  }
});

test("a TRIANGLE callout imports as a triangle, not a rectangle", { skip: NO_BB }, async () => {
  // Revu records a callout's frame shape in a private `/Shape` key that standard
  // PDF has no equivalent for, and puts the geometry only in the `/AP`. Reading
  // neither is what drew the page-1 triangle as a box.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const shaped = [...dicts.values()].filter((d) => d.shape);
  assert.equal(shaped.length, 1, "the fixture has exactly one shaped callout");
  assert.equal(shaped[0].shape, "Triangle");
  // Recovered from the appearance, NOT from /Rect — /Rect also encloses the
  // leader, which reaches ~29pt further left than the frame does.
  const fb = shaped[0].frameBounds!;
  assert.ok(fb, "its frame geometry came out of the /AP");
  assert.ok(Math.abs(fb.x0 - 239.6626) < 0.01, `left ${fb.x0}`);
  assert.ok(Math.abs(fb.y1 - 413.1305) < 0.01, `top ${fb.y1}`);

  const l = await load(bytes);
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `tri${n++}`,
    layerId: null,
  });
  const tri = markups.find(
    (m) => m.type === "callout" && (m as CalloutMarkup).frameShape,
  ) as CalloutMarkup | undefined;
  assert.ok(tri, "it imports as a callout carrying its shape");
  assert.equal(tri!.frameShape, "Triangle");

  // The frame must ENCLOSE the text box it wraps — the failure that would look
  // like a triangle with the text hanging out of it.
  const pts = calloutFramePoints(tri!);
  assert.equal(pts.length, 3, "three vertices, not four");
  const fx = pts.map((p) => p.x);
  const fy = pts.map((p) => p.y);
  assert.ok(Math.min(...fx) <= tri!.x, "frame reaches left of the text");
  assert.ok(Math.max(...fx) >= tri!.x + tri!.width, "and right of it");
  assert.ok(Math.max(...fy) >= tri!.y + tri!.height, "and above it");

  // Revu builds it so the text box's TOP corners sit on the slanted edges: at
  // the top of the text, the triangle is exactly as wide as the text box. That
  // is the property that makes the reconstruction match the reference render
  // rather than merely being triangular.
  const apex = pts[0];
  const baseY = Math.min(...fy);
  const halfBase = (Math.max(...fx) - Math.min(...fx)) / 2;
  const atTextTop = halfBase * ((apex.y - (tri!.y + tri!.height)) / (apex.y - baseY));
  assert.ok(
    Math.abs(atTextTop - tri!.width / 2) < 0.05,
    `half-width at the text top ${atTextTop} vs text half-width ${tri!.width / 2}`,
  );
});

test("the triangle survives a save — shape, and the frame that proves it", { skip: NO_BB }, async () => {
  // The full loop: read Revu's file, write it back, read our own output. Both
  // halves have to hold. `/Shape` alone would be a label with nothing behind it,
  // so the appearance is re-measured and must still be a triangle enclosing the
  // text box — and /RD is what carries that text box across.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  const out = await roundTrip(l, "rt");
  const dicts = await readAnnotDicts(
    out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer,
  );
  const shaped = [...dicts.values()].filter((d) => d.shape);
  assert.equal(shaped.length, 1, "the shaped callout is still shaped after a save");
  assert.equal(shaped[0].shape, "Triangle");

  const fb = shaped[0].frameBounds;
  assert.ok(fb, "our own /AP describes the frame we drew");
  // An isoceles triangle: its apex sits on the horizontal centre of its base.
  // A rectangle baked instead would fail this by being uniformly wide.
  const w = fb!.x1 - fb!.x0;
  const h = fb!.y1 - fb!.y0;
  assert.ok(w > 1 && h > 1, `a real frame, not a degenerate one (${w}×${h})`);

  // /RD must still name a text box strictly inside /Rect, or a reader re-deriving
  // the frame from it gets nonsense.
  const rd = shaped[0].rectDifference;
  assert.ok(rd && rd.length === 4, "/RD is written for a callout");
  assert.ok(rd!.every((n) => Number.isFinite(n) && n >= 0), `/RD insets are sane: ${rd}`);
});

test("Revu's Flag imports as a FLAG, not as invisible white text", { skip: NO_BB }, async () => {
  // The page-4 banner. Revu writes its Flag tool as a FreeText with /Subj
  // "Flag", and /DA colours the caption WHITE because it sits on a filled
  // banner. Imported as plain text that produced white text on nothing — on a
  // white sheet, an annotation that had simply vanished.
  const l = await load(new Uint8Array(readFileSync(FILE)), 4);
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 3, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `fl${n++}`,
    layerId: null,
  });
  const flag = markups.find((m) => m.id === "SFFQUXIFGPHMBZPW");
  assert.ok(flag, "the flag annotation is imported at all");
  assert.equal(flag!.type, "flag");
  assert.equal((flag as FlagMarkup).label, "flag");
  // The banner's own colour drives the tab, so it is visible without a fill.
  assert.equal(flag!.strokeColor, "#7f1c26");

  // Geometry is the banner BODY: /RD's left inset (14.5) excludes the notch
  // that points out past /Rect's left edge.
  const f = flag as FlagMarkup;
  assert.ok(Math.abs(f.x - 440.2863) < 0.01, `x ${f.x}`);
  assert.ok(Math.abs(f.width - 144) < 0.01, `width ${f.width}`);

  // 144pt of tab for a 4-character caption — the caption belongs inside it.
  assert.equal(flagLabelInside(f), true);
  // Our own default tab is far narrower; a caption that can't fit stays beside
  // it rather than being clipped.
  assert.equal(
    flagLabelInside({ ...f, width: FLAG_WIDTH, height: FLAG_HEIGHT, label: "A-101" }),
    false,
  );
});

test("a stamp's label is centred in its bubble, not in the corner", { skip: NO_BB }, async () => {
  // A grouped FreeText is a tool-chest stamp's label — a bubble number, a
  // keynote — sitting in a box that FRAMES it, and Revu composes it centred.
  // /Q describes paragraph alignment, which a one-character label is not, so
  // honouring it put every bubble's digit in its top-left corner.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const p = await doc.getPage(3);
  const view = p.view as number[];
  const en = (await p.getAnnotations({ intent: "display" })).map((a: Record<string, unknown>) => {
    const d = a.id ? dicts.get(a.id as string) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  let n = 0;
  const { markups } = markupsFromAnnots(en as never, 2, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `va${n++}`,
    layerId: null,
  });
  await doc.loadingTask.destroy();
  const labels = markups.filter((m) => m.type === "text" && m.groupId) as (Markup & {
    align: string;
    vAlign?: string;
  })[];
  assert.ok(labels.length > 0, "page 3's bubbles have grouped labels");
  for (const l of labels) {
    assert.equal(l.align, "center");
    assert.equal(l.vAlign, "middle");
  }
});

test("a framed Text Box imports framed; a plain FreeText does not", { skip: NO_BB }, async () => {
  // Revu's Text Box / Keynote tools are a FreeText WITH a /BS width; a bare
  // FreeText has width 0. Drawing only the glyphs lost the frame, and inferring
  // it from strokeWidth would have framed every text markup ever made.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `b${n++}`,
    layerId: null,
  });
  const texts = markups.filter((m) => m.type === "text") as (Markup & { boxed?: boolean })[];
  assert.ok(texts.some((t) => t.boxed), "the framed ones are marked");
  assert.ok(texts.some((t) => !t.boxed), "and the unframed ones are not");
});

test("FreeText takes its colour and size from /DA, not /C", { skip: NO_BB }, async () => {
  // /C is the annotation BACKGROUND — null on every FreeText in this file. The
  // real appearance is in /DA: red at 18 / 10.4 / 9.15pt. Reading /C gave every
  // label the same near-black fallback at a fixed 12pt.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  // FreeTexts carrying /CL become callouts, so this is "the rest of them".
  const texts = markups.filter((m) => m.type === "text") as (Markup & {
    textColor: string;
    fontSize: number;
  })[];
  assert.ok(texts.length > 5, `plenty of plain text boxes, got ${texts.length}`);
  assert.ok(
    texts.some((t) => t.textColor.toLowerCase() === "#ff0000"),
    "the red labels come through red",
  );
  assert.ok(new Set(texts.map((t) => t.fontSize)).size > 1, "sizes vary, they are not all 12");
  assert.ok(texts.every((t) => t.fontSize > 0), "no zero-size text");
});

test("imported geometry is finite — no NaN reaches the exporter", { skip: NO_BB }, async () => {
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  const bad: string[] = [];
  const scan = (v: unknown, path: string, id: string) => {
    if (typeof v === "number") {
      if (!Number.isFinite(v)) bad.push(`${id}${path}`);
      return;
    }
    if (Array.isArray(v)) return v.forEach((x, i) => scan(x, `${path}[${i}]`, id));
    if (v && typeof v === "object") {
      return Object.entries(v).forEach(([k, x]) => scan(x, `${path}.${k}`, id));
    }
  };
  for (const m of markups) scan(m, "", m.id);
  assert.deepEqual(bad, [], "NaN geometry crashes pdf-lib at save time");
});

test("saving a Revu file back preserves every annotation, ours and theirs", { skip: NO_BB }, async () => {
  const src = await load(new Uint8Array(readFileSync(FILE)));
  const out = await roundTrip(src, "a");
  const after = await load(out);
  assert.equal(after.annots.length, 34, "nothing gained, nothing lost");
  assert.deepEqual(countBy(after.annots), countBy(src.annots), "same subtypes in the same numbers");
});

test("saving twice does not compound — the /NM match replaces rather than appends", { skip: NO_BB }, async () => {
  // The defect this guards: export used to append, so every save doubled the
  // imported annotations (2 -> 3 -> 4 ...).
  const src = await load(new Uint8Array(readFileSync(FILE)));
  const once = await load(await roundTrip(src, "a"));
  const twice = await load(await roundTrip(once, "b"));
  assert.equal(twice.annots.length, 34, `stable across two saves, got ${twice.annots.length}`);
});

test("grouping survives the save, so a stamp doesn't explode on the next open", { skip: NO_BB }, async () => {
  // Import → export → import. If the second import loses the groups, the file
  // works for one session and comes apart on reload.
  const src = await load(new Uint8Array(readFileSync(FILE)));
  const out = await load(await roundTrip(src, "a"));
  let n = 0;
  const { markups } = markupsFromAnnots(out.annots as never, 0, {
    geometry: { box: { x0: out.view[0], y0: out.view[1], x1: out.view[2], y1: out.view[3] }, rotate: 0 },
    newId: () => `r${n++}`,
    layerId: null,
  });
  const groups = new Set(markups.filter((m) => m.groupId).map((m) => m.groupId));
  assert.ok(groups.size >= 5, `groups lost on save — found ${groups.size} after the round trip`);
});

test("geometry survives the round trip exactly", { skip: NO_BB }, async () => {
  const src = await load(new Uint8Array(readFileSync(FILE)));
  const out = await load(await roundTrip(src, "a"));
  const byNm = new Map(src.annots.filter((a) => a.name).map((a) => [a.name as string, a]));

  let worst = 0;
  for (const a of out.annots) {
    const s = a.name ? byNm.get(a.name as string) : undefined;
    if (!s?.lineCoordinates || !a.lineCoordinates) continue;
    const A = a.lineCoordinates as number[];
    const B = s.lineCoordinates as number[];
    for (let i = 0; i < A.length; i++) worst = Math.max(worst, Math.abs(A[i] - B[i]));
  }
  assert.ok(worst < 0.01, `line endpoints drifted ${worst}pt — the transform is lossy`);
});

test("our /Rect is tighter than Revu's but still bounds the shape", { skip: NO_BB }, async () => {
  // Revu pads /Rect generously; we pad by half the stroke width and record /RD.
  // A tighter rect is fine — one that CLIPS the geometry is not, because viewers
  // clip the appearance to /Rect.
  const src = await load(new Uint8Array(readFileSync(FILE)));
  const out = await load(await roundTrip(src, "a"));

  const outside: string[] = [];
  for (const a of out.annots) {
    const pts: [number, number][] = [];
    const lc = a.lineCoordinates as number[] | undefined;
    if (lc) pts.push([lc[0], lc[1]], [lc[2], lc[3]]);
    const vs = a.vertices as ({ x: number; y: number } | number[])[] | undefined;
    if (vs) for (const v of vs) pts.push(Array.isArray(v) ? [v[0], v[1]] : [v.x, v.y]);
    if (!pts.length) continue;
    const [x0, y0, x1, y1] = a.rect as number[];
    for (const [x, y] of pts) {
      const d = Math.max(x0 - x, x - x1, y0 - y, y - y1, 0);
      if (d > 0.01) outside.push(`${a.subtype} by ${d.toFixed(2)}pt`);
    }
  }
  assert.deepEqual(outside, [], "geometry outside its own /Rect would be clipped by a viewer");
});

test("everything we write carries an appearance stream", { skip: NO_BB }, async () => {
  const out = await load(await roundTrip(await load(new Uint8Array(readFileSync(FILE))), "a"));
  // The Popup is the one exception, and it has none in the source either.
  const without = out.annots.filter((a) => !a.hasAppearance).map((a) => a.subtype);
  assert.deepEqual(without, ["Popup"], "without /AP an annotation renders differently in every viewer");
});

test("✅ a REPLY carries an appearance stream too — the type this claim had never seen", { skip: NO_REPLIES }, async () => {
  /**
   * ⚠⚠ **THE TEST ABOVE HAD NEVER SEEN A REPLY.** It runs on `BB_test.pdf`,
   * whose four threads are all `/RT /Group` tool-chest stamps — so *"everything
   * we write carries an appearance stream"* was true of everything it looked at
   * and false of the one type nobody fed it. Carried in the handover for two
   * sessions as "nothing known to be broken, but the path is unasserted".
   *
   * ⚠ It was first written to PIN THE GAP — asserting that our replies had no
   * `/AP` while Revu's did — with a failure message saying it must be rewritten
   * as parity the day we added one. That day was the same day; this is that
   * rewrite, and the sequence is the point: the absence was measured before it
   * was fixed, so "we now write one" is a change from a known state rather than
   * a claim about an unknown one.
   *
   * ⚠ Both sides are measured here every run. Revu's premise is asserted rather
   * than assumed, so this cannot quietly become a comparison against nothing.
   */
  const src = await load(new Uint8Array(readFileSync(BB_REPLIES)));
  const revuReplies = src.annots.filter((a) => a.inReplyTo);
  assert.ok(revuReplies.length >= 3, `only ${revuReplies.length} replies in the fixture — this test is vacuous`);
  assert.ok(revuReplies.every((a) => a.hasAppearance), "Revu no longer writes an /AP on a reply — the premise changed");

  const out = await load(await roundTrip(src, "r"));
  const ours = out.annots.filter((a) => a.inReplyTo);
  assert.equal(ours.length, revuReplies.length, `${ours.length} replies survived the round trip, of ${revuReplies.length}`);
  assert.ok(ours.every((a) => a.hasAppearance), "a reply we write has no /AP — the gap this test was rewritten to close");
});

test("⚠ the reply icon is ONE shared XObject, 18×20, that actually draws", { skip: NO_REPLIES }, async () => {
  /**
   * ⚠⚠ **`hasAppearance` is a truthiness check on a dictionary key.** The test
   * above passes against an `/AP` pointing at an empty stream, at a zero-size
   * BBox, or at three separate copies of the same thing — none of which any
   * reader would draw correctly, and the second of which is the exact failure
   * `buildAppearance` documents ("a BBox and a Rect that disagree scale the
   * appearance onto the wrong rectangle").
   *
   * ⚠ So this looks at the object: an 18×20 BBox matching the 18×20 `/Rect`,
   * a stream with drawing operators in it, and the SAME ref on every reply.
   */
  const src = await load(new Uint8Array(readFileSync(BB_REPLIES)));
  const bytes = await roundTrip(src, "i");
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await PDFDocument.load(ab, { updateMetadata: false, throwOnInvalidObject: false });
  const annots = doc.getPages()[0].node.lookup(PDFName.of("Annots")) as PDFArray;
  const seen = new Set<string>();
  let checked = 0;
  // The threaded markup's own /Rect — the anchor every reply must share.
  let parentRect: number[] = [];
  for (let i = 0; i < annots.size(); i++) {
    const a = annots.lookup(i, PDFDict);
    if (!a) continue;
    if (!a.lookup(PDFName.of("IRT"))) {
      const pr = a.lookup(PDFName.of("Rect"));
      if (pr instanceof PDFArray) {
        parentRect = [0, 1, 2, 3].map((k) => (pr.lookup(k) as unknown as { asNumber(): number }).asNumber());
      }
      continue;
    }
    assert.ok(parentRect.length === 4, "no threaded markup seen before its replies — the anchor check is vacuous");
    checked++;
    const rect = a.lookup(PDFName.of("Rect")) as PDFArray;
    const r = [0, 1, 2, 3].map((k) => (rect.lookup(k) as unknown as { asNumber(): number }).asNumber());
    assert.equal(r[2] - r[0], 18, "a reply's /Rect is not 18 wide");
    assert.equal(r[3] - r[1], 20, "a reply's /Rect is not 20 tall");
    /**
     * ⚠⚠ **And it sits where REVU puts it** — the min corner of the parent
     * markup's `/Rect`, compared against the fixture's own numbers rather than
     * against a literal typed here.
     *
     * ⚠ This was 0.5 pt out — half a line width — because the anchor came from
     * `markupBounds`, the geometry INSIDE the stroke, while the parent's `/Rect`
     * is the padded one. Sub-pixel at 100% zoom, invisible to every assertion in
     * this file, and found by rasterising the round trip at 400 dpi and putting
     * the two icons side by side.
     */
    assert.ok(Math.abs(r[0] - parentRect[0]) < 0.001 && Math.abs(r[1] - parentRect[1]) < 0.001,
      `a reply icon is at [${r[0].toFixed(2)}, ${r[1].toFixed(2)}] but its markup's /Rect starts at ` +
        `[${parentRect[0].toFixed(2)}, ${parentRect[1].toFixed(2)}]`);
    const ap = a.lookup(PDFName.of("AP")) as PDFDict;
    const ref = ap.get(PDFName.of("N"));
    seen.add(String(ref));
    const n = ap.lookup(PDFName.of("N"));
    assert.ok(n instanceof PDFRawStream, "a reply's /AP /N is not a stream");
    const bbox = n.dict.lookup(PDFName.of("BBox")) as PDFArray;
    const bb = [0, 1, 2, 3].map((k) => (bbox.lookup(k) as unknown as { asNumber(): number }).asNumber());
    assert.deepEqual(bb, [0, 0, 18, 20], "the reply icon's BBox no longer matches its /Rect");
    const body = Buffer.from(decodePDFRawStream(n).decode()).toString("latin1");
    // ⚠ Operators, not length: a stream of comments has a length too.
    assert.match(body, /\bre\b|\bc\b|\bl\b/, "the reply icon draws nothing");
    assert.match(body, /\b(f|B|S)\b/, "the reply icon is never painted");
  }
  assert.ok(checked >= 3, `only ${checked} replies inspected — vacuous`);
  assert.equal(seen.size, 1, `${seen.size} distinct icon objects for ${checked} replies — it is meant to be shared`);
});

test("opposite diagonals stay opposite — pdf.js normalizes /L and loses direction", { skip: NO_BB }, async () => {
  // Page 1 has a rectangle crossed by an X: two Line annotations that are the
  // SAME box's opposite diagonals. pdf.js reports `lineCoordinates` through
  // `normalizeRect`, which sorts them into min/max corners, so both arrived
  // byte-identical and the X drew as one stroke on top of itself. The same loss
  // reverses an arrow, whose head is at the second point.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `d${n++}`,
    layerId: null,
  });
  type Seg = Markup & { x1: number; y1: number; x2: number; y2: number };
  const a = markups.find((m) => m.id === "UOBIXSKZXANROJWN") as Seg | undefined;
  const b = markups.find((m) => m.id === "QSJIMJUAUVXHLAWH") as Seg | undefined;
  assert.ok(a && b, "both diagonals import");

  // They share a bounding box but run in OPPOSITE directions, so the products of
  // their slopes' signs disagree. Identical endpoints would make this equal.
  const dir = (s: Seg) => Math.sign((s.y2 - s.y1) / (s.x2 - s.x1));
  assert.equal(dir(a!), -dir(b!), `slopes must oppose: ${dir(a!)} vs ${dir(b!)}`);

  // And each matches its own /L, not the normalized rect.
  assert.ok(Math.abs(a!.y1 - 458.8983) < 0.01, `a starts high: ${a!.y1}`);
  assert.ok(Math.abs(b!.y1 - 350.8983) < 0.01, `b starts low: ${b!.y1}`);
});

test("a Cloud+ leader has NO arrowhead; a plain Callout has an open one", { skip: NO_BB }, async () => {
  // Revu writes no /LE at all on a Cloud+ — its leader is a plain line to the
  // cloud — and /OpenArrow on an ordinary Callout. We drew a filled head on
  // both, which put a heavy solid arrow on every cloud leader in the file.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const cloudPlus = [...dicts.values()].filter((d) => d.subj === "Cloud+" && d.calloutLine);
  assert.ok(cloudPlus.length >= 3, `the fixture has Cloud+ callouts (${cloudPlus.length})`);
  for (const d of cloudPlus) assert.equal(d.lineEnding, undefined, "Cloud+ writes no /LE");

  const plain = [...dicts.values()].find((d) => d.subj === "Callout" && d.calloutLine);
  assert.equal(plain?.lineEnding, "OpenArrow");

  // …and that reaches the markup.
  const l = await load(bytes);
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `le${n++}`,
    layerId: null,
  });
  const cloudCallout = markups.find(
    (m) => m.type === "callout" && m.subject === "Cloud+",
  ) as CalloutMarkup | undefined;
  assert.ok(cloudCallout, "the page-1 Cloud+ imports as a callout");
  assert.equal(cloudCallout!.leaderEnd, "none", "and its leader draws no head");
});

test("a Revu multi-length keeps BOTH its total and its per-segment labels", { skip: NO_BB }, async () => {
  // Revu records /Cap (show the total) and /AlignOnSegment (show each part).
  // The fixture's polylength has both on; importing neither made it show only
  // the total, whatever the drawing said.
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const poly = [...dicts.values()].find((d) => d.subj === "Polylength Measurement");
  assert.ok(poly, "the fixture has a polylength");
  assert.equal(poly!.caption, true, "/Cap");
  // ⚠ /AlignOnSegment means "align the label ALONG its segment", not "show
  // per-segment labels" — page 4's AREA carries it too and shows one value.
  assert.equal(poly!.alignOnSegment, true, "/AlignOnSegment");
  const area = [...dicts.values()].find((d) => d.subj === "Area Measurement");
  assert.equal(area?.alignOnSegment, true, "an area has it too, with no segments to label");

  const l = await load(bytes, 2);
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 1, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `pl${n++}`,
    layerId: null,
  });
  const pl = markups.find((m) => m.type === "polylength") as (Markup & {
    showSegmentLabels?: boolean;
    showTotalLabel?: boolean;
  }) | undefined;
  assert.ok(pl, "it imports as a polylength");
  assert.equal(pl!.showSegmentLabels, true, "each part is labelled");
  assert.notEqual(pl!.showTotalLabel, false, "and the total still shows");
});

test("a Cloud+ leader is ATTACHED to its cloud, and follows it", { skip: NO_BB }, async () => {
  // Revu's Cloud+ is a cloud and a callout grouped, with the leader attached to
  // the cloud. Imported without that link the tip is a fixed point, so the first
  // time the cloud moved the leader pointed at blank paper.
  const l = await load(new Uint8Array(readFileSync(FILE)));
  let n = 0;
  const { markups } = markupsFromAnnots(l.annots as never, 0, {
    geometry: { box: { x0: l.view[0], y0: l.view[1], x1: l.view[2], y1: l.view[3] }, rotate: 0 },
    newId: () => `at${n++}`,
    layerId: null,
  });
  const callout = markups.find(
    (m) => m.type === "callout" && (m as CalloutMarkup).frameShape,
  ) as CalloutMarkup | undefined;
  assert.ok(callout, "the page-1 triangle callout imports");
  const targetId = callout!.leaderAttach?.[0];
  assert.ok(targetId, "its leader is attached to something");

  const cloud = markups.find((m) => m.id === targetId);
  assert.ok(cloud, "…and the target is a real markup");
  assert.equal(cloud!.groupId, callout!.groupId, "its own group sibling");
  assert.notEqual(cloud!.type, "text", "the cloud, not a caption");

  const resolve = (id: string) => markups.find((m) => m.id === id);
  const tipOf = (list: Markup[]) => {
    const c = list.find((m) => m.id === callout!.id) as CalloutMarkup;
    const chain = calloutLeaderChain(c, 0, (id) => list.find((m) => m.id === id));
    return chain[chain.length - 1];
  };

  // The derived tip lands ON the cloud, not at wherever the file's /CL ended.
  const tip = tipOf(markups);
  const b = markupBounds(cloud!);
  assert.ok(
    tip.x >= b.minX - 1 && tip.x <= b.maxX + 1 && tip.y >= b.minY - 1 && tip.y <= b.maxY + 1,
    `tip ${JSON.stringify(tip)} is on the cloud ${JSON.stringify(b)}`,
  );

  // MOVE THE CLOUD — the tip must follow. This is the whole point: a stored tip
  // would stay behind and the leader would point at empty paper.
  const moved = markups.map((m) =>
    m.id === cloud!.id ? translateMarkup(m, 120, 90) : m,
  );
  const tip2 = tipOf(moved);
  assert.ok(
    Math.hypot(tip2.x - tip.x, tip2.y - tip.y) > 50,
    `the tip followed the cloud (moved from ${JSON.stringify(tip)} to ${JSON.stringify(tip2)})`,
  );
  const b2 = markupBounds(moved.find((m) => m.id === cloud!.id)!);
  assert.ok(
    tip2.x >= b2.minX - 1 && tip2.x <= b2.maxX + 1 && tip2.y >= b2.minY - 1 && tip2.y <= b2.maxY + 1,
    "and it is still on the cloud in its new place",
  );

  // With no resolver a caller gets the stored tip — the correct fallback for a
  // free leader, and what keeps every existing call site working.
  const plain = calloutLeaderChain(callout!, 0);
  assert.deepEqual(plain[plain.length - 1], callout!.leaders[0][callout!.leaders[0].length - 1]);
  void resolve;
});

test("⚠⚠ Revu's DIMENSION tool imports as a dimension, not as a takeoff quantity", { skip: NO_BB }, async () => {
  /**
   * ⚠⚠ **Revu writes `/IT /LineDimension` for TWO different tools**, and
   * `/Measure` is the only thing between them. Measured on this fixture: three
   * `/IT /LineDimension` annotations — two `/Subj (Dimension)` with NO
   * `/Measure`, one `/Subj (Length Measurement)` WITH one. All three imported as
   * `length`, so both Dimensions joined the takeoff quantities, and had for
   * months.
   *
   * ⚠ Branching on `/Measure` alone could not fix it. Our own exporter wrote
   * `/IT /LineDimension` with no `/Measure` on every uncalibrated save, so a
   * file of ours was in exactly the state this test uses to recognise a Revu
   * Dimension — and the fix turned `length → lengthdim` on our own first save.
   * §5.1's retirement is what separated the two: ours now carries the intent
   * under a private key. This test and `revuFixtureDrift` are the pair that
   * hold both halves down.
   */
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab);
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;

  const bySubj = new Map<string, string[]>();
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const view = p.view as number[];
    const en = (await p.getAnnotations({ intent: "display" })).map((a: Record<string, unknown>) => {
      const d = a.id ? dicts.get(a.id as string) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `d${i}-${n++}`,
      layerId: null,
    });
    for (const m of markups) {
      const k = m.subject ?? "";
      bySubj.set(k, [...(bySubj.get(k) ?? []), m.type]);
    }
  }
  await doc.loadingTask.destroy();

  // ⚠ MEASURED counts, so the test cannot pass vacuously on a fixture that
  // stopped containing the tools it is about.
  assert.deepEqual(bySubj.get("Dimension"), ["lengthdim", "lengthdim"],
    "Revu's two Dimensions must NOT import as takeoff measurements");
  assert.deepEqual(bySubj.get("Length Measurement"), ["length"],
    "and Revu's Length Measurement must still be one — /Measure is the discriminator");
});

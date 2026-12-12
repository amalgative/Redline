import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DOMParser } from "@xmldom/xmldom";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { exportXfdf, parseXfdf } from "./xfdf.ts";
import type { Markup } from "../scene/markup.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * **The XFDF round trip over REAL Revu markups, not constructed ones.**
 *
 * ⚠⚠ **`xfdfSweep.test.ts` already sweeps every property, and it missed nine.**
 * It builds its own samples, and a constructed sample only carries what its
 * author thought to set — so a property that only ever arrives from a real file
 * is invisible to it no matter how thorough the sweep over the rest. Feeding it
 * the 72 markups of `BB_test.pdf` found:
 *
 * | lost | what it cost |
 * |---|---|
 * | `fringe` (XFDF's `/RD`) never written | **every callout's text box** — 35×27 pt came back 107×68 and 51 pt to the left, because `rect` encloses the leader |
 * | `fillOpacity` gated on `fillColor` | 55 of 72 markups changed opacity; an **area takeoff went from 1 to 0** — opaque to invisible |
 * | `vAlign` | 13 text boxes lost their vertical alignment |
 * | `measureAs` | a diameter, an angle and two radii demoted to plain shapes — a takeoff losing its QUANTITY |
 * | `leaderEnd`, `frameShape`, `frameInset` | a callout's arrowhead and its frame |
 * | `leaderAttach`, `endAttach` | which sibling an endpoint is bound to — nothing moves on export, and the drawing comes apart on the NEXT edit |
 * | `boxed`, `closed` | a text box's frame; a polylength measuring a perimeter |
 *
 * ⚠ Two of those — `fringe` and the `fillOpacity` gate — are the SAME defect
 * `pdfAnnots.ts` had, reached independently in the other exporter. The two paths
 * reasoning separately about one markup is a cost this repo has now paid three
 * times.
 *
 * ⚠ `noStroke` is the one remaining difference and it is NOT a loss: the XFDF
 * importer normalises `width="0"` to `noStroke: true` (`docs/INVISIBLE_MARKUPS.md`)
 * where the PDF importer leaves it undefined. `strokeWidth` survives either way.
 * It is exempted BY NAME below rather than by a tolerance, so a second
 * normalisation cannot hide behind it.
 */

const parser = new DOMParser() as unknown as { parseFromString(s: string, t: string): Document };

/** Fields whose difference is normalisation between the two importers, with why. */
const EXEMPT: Record<string, string> = {
  noStroke:
    "the XFDF importer normalises width=0 to noStroke:true (docs/INVISIBLE_MARKUPS.md); " +
    "the PDF importer leaves it undefined. strokeWidth survives both ways.",
};

async function realMarkups(): Promise<Markup[]> {
  const bytes = new Uint8Array(readFileSync(BB_TEST));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const out: Markup[] = [];
  let n = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const raw = await page.getAnnotations({ intent: "display" });
    const view = page.view as number[];
    const annots = raw.map((a: Record<string, unknown>) =>
      enrichAnnot(a, a.id ? dicts.get(a.id as string) : undefined));
    const { markups } = markupsFromAnnots(annots as never, i - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `r${n++}`,
      layerId: null,
    });
    out.push(...markups);
  }
  await doc.loadingTask.destroy();
  return out;
}

/** ⚠ `id`/`page`/`layerId` are the importer's to mint; everything else must survive. */
function diff(a: unknown, b: unknown, path = "", out: string[] = []): string[] {
  if (/(^|\.)(id|page|layerId)$/.test(path)) return out;
  if (EXEMPT[path.split(".").pop() ?? ""]) return out;
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > 1e-3) out.push(`${path}: ${a} → ${b}`);
    return out;
  }
  if (a === b) return out;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    out.push(`${path || "<root>"}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`);
    return out;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return (out.push(`${path}: array-ness changed`), out);
  const keys = Array.isArray(a)
    ? [...Array(Math.max(a.length, (b as unknown[]).length)).keys()].map(String)
    : [...new Set([...Object.keys(a), ...Object.keys(b as object)])];
  for (const k of keys) diff((a as never)[k], (b as never)[k], path ? `${path}.${k}` : k, out);
  return out;
}

let cached: Markup[][] | null = null;
let cachedXml = "";

async function generations(): Promise<Markup[][]> {
  if (cached) return cached;
  const gens: Markup[][] = [await realMarkups()];
  for (let g = 0; g < 3; g++) {
    const xml = exportXfdf(gens[g]).xml;
    if (g === 0) cachedXml = xml;
    let n = 0;
    gens.push(parseXfdf(xml, { parser, newId: () => `x${g}_${n++}` }).markups);
  }
  cached = gens;
  return gens;
}

/** Same-type, same-order pairing; the writer preserves input order. */
function pairs(a: Markup[], b: Markup[]): [Markup, Markup][] {
  const group = (ms: Markup[]) => {
    const m = new Map<string, Markup[]>();
    for (const x of ms) (m.get(x.type) ?? m.set(x.type, []).get(x.type)!).push(x);
    return m;
  };
  const ga = group(a), gb = group(b);
  const out: [Markup, Markup][] = [];
  for (const [t, list] of ga) {
    const other = gb.get(t) ?? [];
    for (let i = 0; i < Math.min(list.length, other.length); i++) out.push([list[i], other[i]]);
  }
  return out;
}

test("⚠ the sweep is not vacuous — 72 real markups make the trip, none skipped", { skip: NO_BB }, async () => {
  const gens = await generations();
  assert.equal(gens[0].length, 72, "the fixture's markups did not import");
  const res = exportXfdf(gens[0]);
  assert.deepEqual(res.skipped, [], "a real markup was not exportable at all");
  assert.equal(gens[1].length, gens[0].length, `${gens[0].length} out, ${gens[1].length} back`);
  // And the sample really covers the types this file's findings are about.
  const types = new Set(gens[0].map((m) => m.type));
  for (const t of ["callout", "text", "area", "polylength", "ellipse", "note", "flag"]) {
    assert.ok(types.has(t as Markup["type"]), `no ${t} in the sample`);
  }
});

test("⚠⚠ nothing is lost through XFDF — the whole model, over REAL markups", { skip: NO_BB }, async () => {
  const gens = await generations();
  const lost: string[] = [];
  for (const [a, b] of pairs(gens[0], gens[1])) {
    for (const d of diff(a, b)) lost.push(`${a.type}.${d}`);
  }
  assert.deepEqual(
    lost,
    [],
    `lost by one XFDF export/import of a real Revu file:\n  ${lost.slice(0, 20).join("\n  ")}`,
  );
});

test("⚠⚠ and nothing DRIFTS — a second trip changes nothing further", { skip: NO_BB }, async () => {
  // gen1 has paid every one-time cost; anything still moving is unbounded.
  const gens = await generations();
  const moving: string[] = [];
  for (const [a, b] of pairs(gens[1], gens[2])) {
    for (const d of diff(a, b)) moving.push(`${a.type}.${d}`);
  }
  assert.deepEqual(moving, [], `these keep changing on every XFDF trip:\n  ${moving.join("\n  ")}`);
});

test("⚠⚠ the nine attributes really reach the XML — the check that found them", { skip: NO_BB }, async () => {
  /**
   * ⚠ The diff above can be satisfied two ways: by writing a property, or by
   * both sides defaulting to the same thing. This asserts the first — that the
   * attribute is genuinely in the document a foreign reader receives.
   *
   * It is also the exact probe that separated the real losses from the noise:
   * `fillOpacity` appeared 16 times (only where there was a fill colour) while
   * `vAlign`, `boxed`, `measureAs`, `leaderEnd`, `frameShape` and `closed`
   * appeared **zero** times. A count of zero is not an opinion.
   */
  await generations();
  const seen = (a: string) => (cachedXml.match(new RegExp(a.replace(/[:.]/g, "\\$&"), "g")) ?? []).length;
  for (const a of [
    "fringe", "amed:vAlign", "amed:boxed", "amed:measureAs",
    "amed:leaderEnd", "amed:frameShape", "amed:frameInset", "amed:leaderAttach",
  ]) {
    assert.ok(seen(a) > 0, `${a} reaches the exported XFDF zero times — it is not being written`);
  }
  // ⚠ And `fillOpacity` on more than the ones with a fill colour, which is the
  // gate that lost it: 16 of 72 had `/IC`, so anything near 16 means the gate
  // is back.
  assert.ok(seen("amed:fillOpacity") > 50, `amed:fillOpacity written only ${seen("amed:fillOpacity")}× — the fillColor gate is back`);
});

test("⚠ every EXEMPT entry is still needed and still true", { skip: NO_BB }, async () => {
  /**
   * An exemption nobody re-checks becomes folklore — the lesson of the twelve
   * allow-lists audited in this repo, eight of which were wrong. So: the field
   * must still differ (or the entry is dead) and `strokeWidth`, the thing the
   * reason claims survives, must actually survive.
   */
  const gens = await generations();
  for (const field of Object.keys(EXEMPT)) {
    const differs = pairs(gens[0], gens[1]).some(
      ([a, b]) =>
        (a as unknown as Record<string, unknown>)[field] !==
        (b as unknown as Record<string, unknown>)[field],
    );
    assert.ok(differs, `EXEMPT.${field} no longer differs — delete the entry`);
  }
  /**
   * The reason's own claim, checked.
   *
   * ⚠ To the same 1e-3 the diff above uses, and NOT tighter: the XFDF writer
   * serialises numbers to four decimals, so a Revu stroke of 8.607872 pt comes
   * back 8.6079. That is the format's precision, not a loss — but a 1e-6
   * assertion here failed on it, which is worth leaving recorded, because the
   * tempting reading of that failure was "the exemption is wrong" rather than
   * "the assertion is tighter than the serialisation".
   */
  for (const [a, b] of pairs(gens[0], gens[1])) {
    assert.ok(
      Math.abs((a.strokeWidth ?? 0) - (b.strokeWidth ?? 0)) < 1e-3,
      `strokeWidth changed ${a.strokeWidth} → ${b.strokeWidth} on a ${a.type}, so the noStroke exemption's reason is false`,
    );
  }
});

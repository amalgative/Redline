import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseMarkupsPayload } from "./exportPdf.ts";

/**
 * Everything the `.amed` envelope WRITES, the payload reader must READ.
 *
 * ⚠⚠ It did not, and the gap destroyed data. `markupsEnvelope` in `App.tsx` had
 * been writing a `stitch` key for as long as stitching has existed;
 * `parseMarkupsPayload` never read it. `App.tsx`'s reopen guards on
 * `payload?.stitch`, so that guard was permanently `undefined` and the restore
 * its own comment promises — *"Without this the panel is empty after every
 * reopen"* — never ran. The autosave then wrote the empty store back over the
 * file.
 *
 * ✅ Measured on `:97`: a region and a matchline sat in the `.amed` before the
 * document was closed, were **still there after the close**, and were **gone a
 * few seconds after reopening it**. Opening the document is what deleted them.
 *
 * ⚠ `MarkupsPayload.stitch` is declared OPTIONAL for a real reason — a file
 * written before the key existed has none — and the cost of that is exactly
 * this: leaving it out of a reader or a writer compiles in silence. Two writers
 * are still missing it (`attachPayload`'s call sites, so a save-to-PDF round
 * trip drops stitching); that is recorded in `HANDOFF.md` and not yet measured.
 *
 * The first test is behavioural. The second binds the reader to the WRITER's own
 * source, because a hand-written fixture drifting from the real writer is the
 * failure this file exists to catch.
 */

const APP = readFileSync(fileURLToPath(new URL("../../ui/App.tsx", import.meta.url)), "utf8");
const EXPORT = readFileSync(fileURLToPath(new URL("./pdf/payloadData.ts", import.meta.url)), "utf8");

test("⚠⚠ a payload carrying stitching parses back with it", () => {
  const raw = {
    version: 5,
    markups: [],
    layers: [],
    activeLayerId: null,
    stitch: {
      regions: [{ id: "r1", page: 0, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }],
      matchlines: [{ id: "m1", page: 0, name: "East seam", a: { x: 0, y: 0 }, b: { x: 0, y: 10 } }],
      pairs: [{ fromId: "m1", toId: "m2" }],
      includeMarkups: false,
    },
  };
  const p = parseMarkupsPayload(JSON.parse(JSON.stringify(raw)));
  assert.ok(p, "the payload should parse");
  assert.equal(p.stitch?.regions.length, 1, "the region came back");
  assert.equal(p.stitch?.matchlines.length, 1, "the matchline came back");
  assert.equal(p.stitch?.pairs.length, 1, "the pairing came back");
  assert.equal(p.stitch?.includeMarkups, false, "an explicit false is not overwritten by the default");
});

test("⚠ a payload with no stitch key is EMPTY_STITCH, not undefined — and §1757 defaults ON", () => {
  const p = parseMarkupsPayload({ markups: [] });
  assert.ok(p);
  assert.deepEqual(p.stitch, { regions: [], matchlines: [], pairs: [], includeMarkups: true });
});

test("⚠⚠ stitching written before the includeMarkups key comes back with §1757 ON", () => {
  // ⚠ The discriminating fixture. The two tests above both pass against a parse
  // that reads `o.includeMarkups === true` — one supplies the key explicitly and
  // the other has no `stitch` at all, so neither exercises the FALLBACK. This is
  // the only shape that does: real stitching, no preference recorded. Getting it
  // wrong silently turns §1757 off on every older file.
  const p = parseMarkupsPayload({
    markups: [],
    stitch: { regions: [{ id: "r", page: 0, points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }] }] },
  });
  assert.equal(p?.stitch?.regions.length, 1, "the region came back");
  assert.equal(p?.stitch?.includeMarkups, true, "§1757 defaults ON when the file records no preference");
});

/** The keys `markupsEnvelope` puts in the `.amed`. */
function envelopeKeys(): string[] {
  const at = APP.indexOf("function markupsEnvelope(");
  assert.notEqual(at, -1, "markupsEnvelope not found in App.tsx");
  const open = APP.indexOf("JSON.stringify({", at);
  assert.notEqual(open, -1, "markupsEnvelope no longer stringifies an object literal");
  let depth = 0;
  let end = open;
  const start = APP.indexOf("{", open);
  for (let i = start; i < APP.length; i++) {
    if (APP[i] === "{") depth++;
    else if (APP[i] === "}" && --depth === 0) { end = i; break; }
  }
  const body = APP.slice(start + 1, end);
  // Top-level keys only: the literal's values are calls, never nested literals.
  return [...new Set([...body.matchAll(/^\s{4}(\w+):/gm)].map((m) => m[1]))].sort();
}

/**
 * The keys `parseMarkupsPayload` reads off the parsed object.
 *
 * ⚠ Including the ones it reads through a HELPER. `calibration` is taken by
 * `readCalibration(o)`, so a scan of the function body alone reports it as
 * dropped — a false positive that would have taught the next reader to distrust
 * this file. Helpers called with the raw object are followed one level.
 */
function parsedKeys(): string[] {
  const at = EXPORT.indexOf("export function parseMarkupsPayload(");
  assert.notEqual(at, -1, "parseMarkupsPayload not found");
  const body = EXPORT.slice(at, EXPORT.indexOf("\n}", at));
  const keys = [...body.matchAll(/\bo\.(\w+)/g)].map((m) => m[1]);

  for (const call of body.matchAll(/\b(\w+)\s*\(\s*o\s*\)/g)) {
    const helperAt = EXPORT.indexOf(`function ${call[1]}(`);
    if (helperAt === -1) continue;
    const helper = EXPORT.slice(helperAt, EXPORT.indexOf("\n}", helperAt));
    keys.push(...[...helper.matchAll(/\bo\.(\w+)/g)].map((m) => m[1]));
  }
  return [...new Set(keys)].sort();
}

test("the parse finds both key sets — neither is vacuously empty", () => {
  assert.ok(envelopeKeys().length >= 8, `envelope keys: ${envelopeKeys().join(", ")}`);
  assert.ok(parsedKeys().length >= 1, `parsed keys: ${parsedKeys().join(", ")}`);
  assert.ok(envelopeKeys().includes("stitch"), "the envelope should still write stitch");
});

test("⚠⚠ every key the .amed envelope writes is read back by parseMarkupsPayload", () => {
  // `version` is informational — `parseMarkupsPayload`'s own comment says
  // nothing reads it to decide what to parse — so it is the one exemption.
  const written = envelopeKeys().filter((k) => k !== "version");
  /**
   * ⚠⚠ **POSITIVE CONTROL — an empty `written` is also what a BROKEN PARSE
   * returns, and it passes this test silently.** `envelopeKeys` anchors on
   * `markupsEnvelope(` and on its `JSON.stringify({`, so a renamed or deleted
   * function fails loudly; what it does NOT survive is the literal being
   * re-indented, because the key regex is `/^\s{4}(\w+):/gm` — exactly four
   * spaces. Nest that literal one level deeper, or run a formatter over it, and
   * the scan returns nothing, `dropped` is empty, and "no key is lost" is
   * reported about a list of no keys.
   *
   * ⚠ `parsedKeys` needs no such control: if IT returned nothing, every written
   * key would count as dropped and this test would fail as loudly as possible.
   * The asymmetry is the whole reason only one side is guarded.
   *
   * ⚠ Nine keys today (`activeLayerId calibration flags layers links markups
   * spaces stitch version`). The floor is deliberately well below that — this
   * catches a scan that broke, not a genuine change to what the envelope holds.
   */
  assert.ok(
    written.length >= 5,
    `envelopeKeys() found ${written.length} keys — the scan is broken, not the envelope. ` +
      `It reads App.tsx's markupsEnvelope literal with a FOUR-SPACE indent regex; re-indenting ` +
      `that literal returns nothing and makes every assertion below vacuous.`,
  );
  const read = new Set(parsedKeys());
  const dropped = written.filter((k) => !read.has(k));
  assert.deepEqual(
    dropped,
    [],
    `${dropped.join(", ")} ${dropped.length === 1 ? "is" : "are"} written into the .amed and never read ` +
      `back. Whatever the app keeps in ${dropped[0] ?? "that store"} is silently lost on reopen — and if ` +
      `the autosave then writes the empty store back, opening the document DELETES it.`,
  );
});

/** Each `exportAnnotatedPdf(...)` options literal in `App.tsx`. */
/**
 * ⚠⚠ **`exportOptionsFor` IS A CALL SITE NOW.** `saveDocument` and
 * `saveDocumentAs` carried an identical 24-line options literal each; when a
 * THIRD caller arrived (the close prompt's bake, 2026-09-08) they were merged
 * into one builder, so the keys this guard is about moved out of the
 * `exportAnnotatedPdf(` argument list.
 * ▶ Scanning the builder as well as the call sites makes this STRONGER, not
 * weaker: there is now one place a key can be dropped from instead of two, and
 * this test failing was how the move announced itself.
 */
function exportCallOptionKeys(): string[][] {
  const out: string[][] = [];
  for (const anchor of ["async function exportOptionsFor("]) {
    const at = APP.indexOf(anchor);
    if (at === -1) continue;
    const open = APP.indexOf("options: {", at);
    if (open === -1) continue;
    const brace = APP.indexOf("{", open + "options:".length);
    let depth = 0;
    let end = brace;
    for (let i = brace; i < APP.length; i++) {
      if (APP[i] === "{") depth++;
      else if (APP[i] === "}" && --depth === 0) { end = i; break; }
    }
    out.push([...new Set([...APP.slice(brace + 1, end).matchAll(/^\s+(\w+):/gm)].map((m) => m[1]!))].sort());
  }
  let from = 0;
  for (;;) {
    const at = APP.indexOf("exportAnnotatedPdf(", from);
    if (at === -1) break;
    from = at + 1;
    const open = APP.indexOf("{", at);
    if (open === -1) continue;
    let depth = 0;
    let end = open;
    for (let i = open; i < APP.length; i++) {
      if (APP[i] === "{") depth++;
      else if (APP[i] === "}" && --depth === 0) { end = i; break; }
    }
    out.push([...new Set([...APP.slice(open + 1, end).matchAll(/^\s+(\w+):/gm)].map((m) => m[1]))].sort());
  }
  return out;
}

test("⚠⚠ every export call passes the document data the .amed envelope keeps", () => {
  // ⚠ The THIRD layer of defect 29, and the one a round-trip test cannot see:
  // `exportAnnotatedPdf` gaining a `stitch` option does nothing until a caller
  // names it. All three layers compiled — the payload field is optional, the
  // option was absent, and the call sites did not pass it.
  //
  // Only the stores the sidecar envelope ALSO keeps are required here. The rest
  // of an export's options (pageModel, sources, pageLabels, bookmarks, legend…)
  // are export-only and have nothing to do with what a document carries.
  const carried = new Set(envelopeKeys());
  const required = ["calibration", "flags", "links", "spaces", "stitch"].filter((k) => carried.has(k));
  assert.ok(required.length >= 5, `the envelope stopped carrying one of them: ${required.join(", ")}`);

  // ⚠⚠ Only the calls that SAVE THIS DOCUMENT, identified by `markupOutput` —
  // the option that exists to decide how this document's markups are written.
  // Extract Pages and Split Document also call the exporter, and they are
  // deliberately excluded: their output is a PAGE SUBSET, so a Space on page 5
  // or a matchline pairing pages 2 and 3 would be wrong or dangling in a
  // two-page extract. Copying it there naively would be worse than dropping it.
  // ⚠ What SHOULD happen to page-indexed data in a subset is undecided and is
  // recorded in HANDOFF — those two drop flags, links, spaces and stitching
  // today, silently, and nobody has ruled on it.
  const all = exportCallOptionKeys();
  assert.ok(all.length >= 4, `only ${all.length} exportAnnotatedPdf call sites parsed — vacuous`);
  // ⚠ `App.tsx` only. The conductor has a THIRD save-shaped call site
  // (`export.pdf`, the AI / MCP / Action Wizard route), and `actions.test.ts`
  // already pins that one against Save's key set — which is how it caught the
  // half-fix that gave Save its stitching and left the conductor without it.
  // The two scans are complementary; neither alone is enough.
  const calls = all.filter((keys) => keys.includes("markupOutput"));
  /**
   * ⚠⚠ **ONE now, and it used to be two.** `saveDocument` and `saveDocumentAs`
   * each carried an identical options literal; a third caller (the close
   * prompt's bake, 2026-09-08) made that untenable and they were merged into
   * `exportOptionsFor`. **The count is not the property** — the property is that
   * every save-shaped call carries the document data, and one shared builder
   * satisfies it more strongly than two copies did. ▶ `>= 1`, with the reason,
   * rather than a number nobody can justify later.
   */
  assert.ok(calls.length >= 1, `no SAVE call site found — the \`markupOutput\` marker moved`);
  const missing = calls.flatMap((keys, i) =>
    required.filter((k) => !keys.includes(k)).map((k) => `save call ${i + 1}: ${k}`),
  );
  assert.deepEqual(
    missing,
    [],
    `a saved PDF would silently drop ${missing.join(", ")} — the option existing is not a caller passing it`,
  );
});

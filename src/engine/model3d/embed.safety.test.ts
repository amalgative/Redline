import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  FORM_FIELDS_PDF,
  LINKS_PDF,
  MODEL3D_PDF,
  MODEL_GLB,
  MODEL_U3D,
  MULTIPAGE,
  SAMPLE,
} from "../testing/fixtures.ts";
import { model3DStreams } from "../documents/model3d.ts";
import { findEmbeddedModels } from "./embedded.ts";
import { embed3DContent } from "./embed.ts";

/**
 * **THE FIRST DUTY: AN EXISTING PDF IS NEVER DAMAGED — AND IT IS PROVED BY A
 * PARSER THAT IS NOT OURS.**
 *
 * ## ⚠⚠⚠ WHY pdf.js AND NOT pdf-lib
 *
 * `embed.ts` writes with **pdf-lib**. Checking the result with pdf-lib is one
 * instrument agreeing with itself, and `CLAUDE.md` is explicit that *"two
 * instruments agreeing is not coverage if both are pointed the same way"*.
 * **pdf.js is a genuinely independent implementation** — its own lexer, its own
 * xref reconstruction, its own page tree, its own content-stream interpreter and
 * font machinery — and it is already a dependency here, so this runs in every
 * clone rather than skipping where a CLI tool is absent.
 *
 * ⚠ A third instrument was also used, once, by hand and not in this gate:
 * **`qpdf --check`** (qpdf 12, homebrew) over the written files. It is recorded
 * in the commit message rather than here, because a test that skips when qpdf is
 * absent would put a dark gate in the suite for a tool most clones do not have —
 * and `CLAUDE.md` is equally clear that a dark gate cannot be triaged as
 * low-risk.
 *
 * ## ⚠⚠ WHAT THE ORACLE DISTINGUISHES, AND WHAT WOULD STILL PASS IT
 *
 * For each fixture it compares, before and after, read back through pdf.js:
 *
 * - the **page count**,
 * - the **text of every page**, extracted item by item — which exercises the
 *   content streams, the resources and the fonts, not merely the object graph,
 * - **every pre-existing annotation** as (page, subtype, rect), as a multiset,
 * - the **hash of every 3D stream and embedded model** the file already carried.
 *
 * ▶ So it catches: a dropped or reordered page, a lost or moved annotation, a
 * broken content stream, a font that no longer resolves, a mangled xref (pdf.js
 * would fail to open the file at all), and any disturbance of a model the file
 * already held.
 *
 * ⚠⚠ **What would still pass, said out loud rather than implied:** anything
 * pdf.js does not model. It does not diff *vector ink* — two different drawings
 * with the same text would compare equal — it does not check OCG state, page
 * labels, outlines, named destinations, JavaScript or form field VALUES beyond
 * the annotation's rect and subtype, and it cannot see a semantic change inside
 * a `/3D` annotation it declines to interpret ("Unimplemented annotation type
 * 3D, falling back to base annotation"). ⚠ It also cannot see a change to
 * document METADATA. Those are real gaps in this control; the argument that they
 * are tolerable is that `embed.ts` only ever *registers new objects and pushes
 * one reference*, never edits an existing one — but that argument is the thing
 * being checked, so read the gap as a gap.
 */

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const bytesOf = (p: string) => new Uint8Array(readFileSync(p));
const ab = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

/** One annotation, as pdf.js sees it — identity enough to notice a loss. */
interface AnnotRow {
  page: number;
  subtype: string;
  rect: string;
}

interface Census {
  pages: number;
  text: string[];
  annots: AnnotRow[];
}

/**
 * Read a document with pdf.js and record everything this control compares.
 *
 * ⚠ `stopAtErrors: false` so a fixture with a soft problem still yields a
 * census — the question is whether the BEFORE and AFTER agree, and a reader that
 * refused one of them would report a difference that is not there.
 */
async function census(bytes: Uint8Array): Promise<Census> {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), stopAtErrors: false }).promise;
  const out: Census = { pages: doc.numPages, text: [], annots: [] };
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    out.text.push(
      (content.items as { str?: string }[])
        .map((it) => it.str ?? "")
        .join("")
        .trim(),
    );
    for (const a of (await page.getAnnotations({ intent: "display" })) as {
      subtype?: string;
      rect?: number[];
    }[]) {
      out.annots.push({
        page: i - 1,
        subtype: a.subtype ?? "?",
        // Rounded: pdf.js normalises a rect's corners, and a float printed two
        // different ways is not a difference anybody cares about here.
        rect: (a.rect ?? []).map((n) => Math.round(n * 100) / 100).join(","),
      });
    }
  }
  await doc.loadingTask.destroy();
  return out;
}

const key = (a: AnnotRow) => `${a.page}|${a.subtype}|${a.rect}`;

/** Every fixture this runs over, with what it is here to contribute. */
const CASES: { path: string; carries: string; page: number }[] = [
  { path: SAMPLE, carries: "plain text pages — the baseline", page: 0 },
  { path: MULTIPAGE, carries: "16 pages, so a page-tree disturbance has somewhere to show", page: 7 },
  { path: LINKS_PDF, carries: "/Link annotations — things in /Annots that are NOT ours", page: 0 },
  { path: FORM_FIELDS_PDF, carries: "an AcroForm — widgets, a /Fields array and a catalog entry", page: 0 },
  { path: MODEL3D_PDF, carries: "3D ALREADY IN THE FILE — a U3D stream and an embedded GLB", page: 0 },
];

for (const c of CASES) {
  test(`⚠⚠⚠ embedding into ${c.path} damages nothing — pdf.js, an independent reader, agrees (${c.carries})`, async () => {
    const before = bytesOf(c.path);
    const beforeCensus = await census(before);

    // ⚠ Anti-vacuity, first: a census with no pages and no annotations would
    // compare equal to anything. `CLAUDE.md` — assert the SIZE, then the content.
    assert.ok(beforeCensus.pages > 0, "no pages in the census — the comparison below would be vacuous");

    const r = await embed3DContent(
      ab(before),
      { fileName: "model-header.u3d", bytes: bytesOf(MODEL_U3D) },
      { page: c.page, x: 30, y: 30, width: 120, height: 90 },
    );
    const afterCensus = await census(r.bytes);

    assert.equal(afterCensus.pages, beforeCensus.pages, "the page count moved");
    assert.deepEqual(afterCensus.text, beforeCensus.text, "a page's text changed — a content stream was disturbed");

    // Every pre-existing annotation must still be there, as a MULTISET so a
    // duplicate cannot cancel a loss.
    const beforeKeys = beforeCensus.annots.map(key).sort();
    const afterKeys = afterCensus.annots.map(key).sort();
    assert.equal(
      afterKeys.length,
      beforeKeys.length + 1,
      `expected exactly one new annotation; before ${beforeKeys.length}, after ${afterKeys.length}`,
    );
    const remaining = [...afterKeys];
    for (const k of beforeKeys) {
      const at = remaining.indexOf(k);
      assert.ok(at >= 0, `a pre-existing annotation is GONE from the saved file: ${k}`);
      remaining.splice(at, 1);
    }
    assert.equal(remaining.length, 1);
    assert.match(remaining[0], /\|3D\|/, `the one new annotation is not the /3D one: ${remaining[0]}`);
    assert.ok(remaining[0].startsWith(`${c.page}|`), "the new annotation landed on the wrong page");
  });
}

test("⚠⚠ §H10.4's RETAIN PROOF over a file that already had 3D in it", async () => {
  /**
   * `model3d.pdf` carries a U3D stream and a GLB inside a `/RichMedia` asset
   * tree. Adding a SECOND model must not touch either — which is the same
   * promise `describe3DContent` makes to the user in the panel, now tested
   * across the one operation that writes into the same `/Annots` array.
   */
  const before = bytesOf(MODEL3D_PDF);
  const streamsBefore = await model3DStreams(ab(before));
  const glbBefore = await findEmbeddedModels(before);
  assert.ok(streamsBefore.size > 0, "no /3D stream in the fixture — this control would be vacuous");
  assert.ok(glbBefore.length > 0, "no embedded glTF in the fixture — half of this control would be vacuous");

  const r = await embed3DContent(
    ab(before),
    { fileName: "second.glb", bytes: bytesOf(MODEL_GLB) },
    { page: 0, x: 420, y: 40, width: 150, height: 150 },
  );

  assert.deepEqual(
    [...(await model3DStreams(ab(r.bytes))).values()].map(sha),
    [...streamsBefore.values()].map(sha),
    "the U3D stream that was already in the file was disturbed",
  );

  const glbAfter = await findEmbeddedModels(r.bytes);
  assert.equal(glbAfter.length, glbBefore.length + 1, "the new asset should be the only addition");
  for (const was of glbBefore) {
    assert.ok(
      glbAfter.some((m) => m.name === was.name && sha(m.bytes) === sha(was.bytes)),
      `an embedded model that was already in the file changed: ${was.name}`,
    );
  }
});

test("⚠⚠ ten embeds in a row: nothing accumulates, nothing is lost", async () => {
  /**
   * ⚠ A single call is the easy case. The failure this catches is a writer that
   * is only correct against a file it has not written before — a name-tree that
   * is replaced rather than appended to, an `/Annots` array rebuilt each time, a
   * poster font re-embedded per call.
   */
  let bytes = bytesOf(SAMPLE);
  const first = await census(bytes);
  const names: string[] = [];
  for (let i = 0; i < 10; i++) {
    const r = await embed3DContent(
      ab(bytes),
      { fileName: `m${i}.u3d`, bytes: bytesOf(MODEL_U3D) },
      { page: 0, x: 20 + i, y: 20, width: 60, height: 60 },
    );
    names.push(r.name);
    bytes = r.bytes;
  }
  assert.equal(new Set(names).size, 10, `a minted /NM repeated: ${names.join(", ")}`);

  const last = await census(bytes);
  assert.equal(last.pages, first.pages);
  assert.deepEqual(last.text, first.text, "ten round trips through pdf-lib changed the page text");
  assert.equal(last.annots.length, first.annots.length + 10);
  assert.equal(
    (await model3DStreams(ab(bytes))).size,
    10,
    "ten models in, ten /3D streams out — a merged or overwritten stream would show here",
  );
});

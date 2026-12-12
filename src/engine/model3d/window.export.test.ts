import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { exportAnnotatedPdf, readMarkupsPayload } from "../export/exportPdf.ts";
import { find3DAnnotations, model3DStreams } from "../documents/model3d.ts";
import { findEmbeddedModels } from "./embedded.ts";
import { find3DWindows, model3DWindowMarkups } from "./window.ts";
import { MODEL3D_PDF } from "../testing/fixtures.ts";
import type { Markup, Model3DMarkup } from "../scene/markup.ts";
import type { RectangleMarkup } from "../scene/markup.ts";

/**
 * **THE FILE-DESTROYING PATH, AND THE TWO LOCKS ON IT.**
 *
 * ⚠⚠⚠ A `model3d` markup's `id` **is** its source annotation's `/NM` (R4). R5
 * then says an existing annotation whose `/NM` a markup claims is DROPPED from
 * `/Annots`, because we represent it now. For every other markup that is right.
 * For a model window it deletes the window — asset name tree, `/3DD` reference
 * and all — while the writer, having no arm for `model3d`, writes nothing back.
 * An ordinary Ctrl+S, every gate green, and the model is gone.
 *
 * So there are two locks, and each was removed on its own. ⚠⚠ **The measured
 * results are NOT the symmetric pair they were predicted to be, and the
 * difference is worth having:**
 *
 * | removed (measured 2026-09-19) | this file |
 * |---|---|
 * | lock 1 — `exportAnnotatedPdf`'s filter | **5/6 pass.** Both windows SURVIVE — lock 2 holds the annotations. What fails is the PAYLOAD: the markup leaks into the `.amed` attachment. |
 * | lock 2 — `pdfAnnots.ts`'s `withoutModelWindows` | **6/6 pass.** Lock 1 alone is sufficient for everything this file measures. |
 * | **both** | ⚠⚠⚠ **1/6 pass — `0 !== 2`. BOTH model windows are GONE from the saved file**, and the retain proof fails with them. |
 *
 * ▶ Read the asymmetry rather than smoothing it over. **Lock 1 is the one doing
 * the work**: it alone keeps windows out of the payload, which lock 2 cannot see.
 * **Lock 2 is genuinely redundant today** and is kept anyway, because the thing
 * it guards is a destroyed model and it is the lock that sits at the point of
 * damage — a future caller reaching `addMarkupAnnotations` without going through
 * `exportAnnotatedPdf` would have no other protection.
 * ⚠ Do not delete lock 2 on the strength of its 6/6 row. That row says "nothing
 * currently bypasses lock 1", which is a fact about today's call graph, not a
 * property of the code.
 *
 * ▶ None of the above is reasoned about: it was run, restored, and the restore
 * verified by md5. A mutation nobody performed is a claim, not a control.
 */

const FIXTURE = () => readFileSync(MODEL3D_PDF);

/**
 * The bytes of `b` as an `ArrayBuffer` of EXACTLY its length.
 *
 * ⛔⛔ **`b.buffer.slice(0)` IS NOT THAT, AND THIS FILE USED IT SEVEN TIMES.** A small
 * `readFileSync` result is a VIEW into Node's shared allocation pool — measured
 * 2026-10-02 on Node 26.3.0: this 3,310-byte fixture sits at `byteOffset` 24 of a
 * **65,536-byte** `ArrayBuffer`. `.buffer.slice(0)` hands the parser the whole pool: 24
 * bytes of something, the PDF, then whatever else the process has read — which includes
 * the SOURCE TEXT of the modules the loader just read. pdf-lib parses to the end of the
 * buffer, so the day that leftover text contains the word `trailer` it throws
 * *"Failed to parse PDF document … Expected next byte to be 60"* at an offset past the
 * end of the real file.
 *
 * ⚠⚠ **It passed for thirteen days by luck and failed 4 of 6 on 2026-10-02**, in a full
 * suite run while another test run shared the machine: what is left in the pool depends
 * on the ORDER the loader's reads complete in, and load changes that order. Run alone it
 * passed three times in a row. Reproduced deterministically by building the pool by hand
 * — zero-filled: fine; filled with `trailer=x `: the same error, every time.
 * ▶ `sourceHygiene.test.ts` now refuses `.buffer.slice(0)` anywhere in the repo.
 */
const exact = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const sha = (b: Uint8Array | Buffer) => createHash("sha256").update(b).digest("hex");

/** The fixture's windows, as the scene would carry them. */
async function windows(): Promise<Model3DMarkup[]> {
  return model3DWindowMarkups(await find3DWindows(FIXTURE()));
}

/** An ordinary markup, so the export is never the trivial no-markup case. */
const RECT: RectangleMarkup = {
  id: "rect-1", type: "rectangle", page: 0, layerId: null,
  x: 20, y: 20, width: 40, height: 40,
  strokeColor: "#ff0000", strokeWidth: 2, strokeOpacity: 1,
  fillColor: null, fillOpacity: 0, lineStyle: "solid",
  author: "test", createdAt: 0, subject: "Rectangle",
};

test("⚠⚠⚠ saving with a model window in the scene KEEPS both 3D annotations", async () => {
  const before = FIXTURE();
  const out = await exportAnnotatedPdf(exact(before), [...(await windows()), RECT]);

  const after = await find3DWindows(out);
  assert.equal(after.length, 2, "both windows must survive the save — this is the whole point of the locks");
  assert.deepEqual(after.map((w) => w.name).sort(), ["richmedia-1", "u3d-1"]);

  // …and the /3D annotation is still a /3D annotation, not a /Square wearing its name.
  const annots = await find3DAnnotations(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
  assert.equal(annots.length, 1);
  assert.equal(annots[0].format, "U3D", "the model's format must still be readable from the file");
});

test("⚠⚠ §H10.4's RETAIN PROOF still holds after a window has been MOVED", async () => {
  /**
   * The promise `describe3DContent` makes to the user is *"kept intact when you
   * save"*. Moving the frame must not weaken it: `applyModel3DWindows` sets
   * `/Rect` and nothing else, so the model stream is byte-identical.
   *
   * ⚠ Hashing the stream rather than the file: the file legitimately changes.
   */
  const src = FIXTURE();
  const streamsBefore = await model3DStreams(exact(src));
  assert.ok(streamsBefore.size > 0, "no /3D stream in the fixture — this control would be vacuous");

  const moved = (await windows()).map((m) => ({ ...m, x: m.x + 40, y: m.y - 25, width: m.width - 60, height: m.height + 10 }));
  const out = await exportAnnotatedPdf(exact(src), [...moved, RECT]);
  const streamsAfter = await model3DStreams(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);

  assert.deepEqual(
    [...streamsAfter.values()].map(sha).sort(),
    [...streamsBefore.values()].map(sha).sort(),
    "a moved window must not disturb one byte of the model it frames",
  );

  // The glTF the /RichMedia window carries, by the same measure.
  const glbBefore = await findEmbeddedModels(src);
  const glbAfter = await findEmbeddedModels(out);
  assert.ok(glbBefore.length > 0, "no embedded glTF — this half would be vacuous");
  assert.deepEqual(glbAfter.map((m) => sha(m.bytes)), glbBefore.map((m) => sha(m.bytes)));
});

test("⚠⚠ the MOVE actually lands in the saved file — in canonical coordinates", async () => {
  const moved = (await windows()).map((m) => ({ ...m, x: 120, y: 300, width: 200, height: 150 }));
  const out = await exportAnnotatedPdf(exact(FIXTURE()), [...moved, RECT]);

  for (const w of await find3DWindows(out)) {
    assert.deepEqual(
      w.rect,
      { x: 120, y: 300, width: 200, height: 150 },
      `${w.name} did not move — the writeback did not reach the saved bytes`,
    );
  }
});

test("⚠⚠⚠ a model window is NOT written into the .amed payload — the /Rect is the only truth", async () => {
  /**
   * A window is DERIVED from the annotation and re-read on every open. A second
   * copy in the payload could only disagree with the `/Rect` after a
   * third-party edit, and nothing would be able to say which was right.
   */
  const out = await exportAnnotatedPdf(exact(FIXTURE()), [...(await windows()), RECT]);
  const payload = await readMarkupsPayload(out);
  assert.ok(payload, "the export must still carry a payload");
  const types = (payload!.markups as Markup[]).map((m) => m.type);
  assert.ok(types.includes("rectangle"), "ordinary markups must still round-trip — else this control is vacuous");
  assert.ok(!types.includes("model3d"), `the payload carries a model window: [${types.join(", ")}]`);
});

test("⚠ a window survives THREE save cycles without the file growing a duplicate", async () => {
  // `passthrough.test.ts` pins the same property for Stamps. The failure it
  // guards against is the one that put "A101 A101" in a title block.
  let bytes = exact(FIXTURE());
  for (let i = 0; i < 3; i++) {
    const found = model3DWindowMarkups(await find3DWindows(bytes));
    assert.equal(found.length, 2, `cycle ${i}: expected 2 windows, found ${found.length}`);
    const out = await exportAnnotatedPdf(bytes, [...found, RECT]);
    bytes = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
  }
  assert.equal((await find3DWindows(bytes)).length, 2, "a save cycle must neither drop nor duplicate a window");
});

test("⚠ FLATTEN keeps the windows too — they are not ink and cannot be baked", async () => {
  /**
   * `markupOutput: "content"` bakes markups into the page stream and routes
   * through `removeReplacedAnnotations`, which is the OTHER entry point into
   * `keptAfterReplacing` — and therefore the other place the `/NM` collision
   * would delete the annotation. A window has no ink to bake, so it must come
   * out the far side untouched.
   */
  const out = await exportAnnotatedPdf(
    exact(FIXTURE()),
    [...(await windows()), RECT],
    { markupOutput: "content" },
  );
  assert.equal((await find3DWindows(out)).length, 2, "a flatten must not consume a model window");
  const streams = await model3DStreams(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
  assert.equal(streams.size, 1, "and the model stream must still be there after a bake");
});

test("⛔⛔ a fixture read is a VIEW into a shared pool — only its own bytes are the file", async () => {
  /*
   * The 2026-10-02 failure, built by hand so it does not wait for the pool to be in the
   * wrong mood: the fixture copied into a 64 KB buffer whose other bytes spell `trailer`,
   * which is what the loader's reads of module source can leave there.
   */
  const file = FIXTURE();
  const pool = Buffer.alloc(65536, "trailer=x ");
  file.copy(pool, 24);
  const view = pool.subarray(24, 24 + file.length);
  assert.equal(view.byteOffset - pool.byteOffset, 24, "the control: this really is a view at an offset");

  const out = await exportAnnotatedPdf(exact(view), [...(await windows()), RECT]);
  assert.equal((await find3DWindows(out)).length, 2, "the view's own bytes are the fixture, whatever surrounds them");

  // …and the whole backing buffer is NOT the file. Spelled with both bounds so this line is
  // not itself the idiom `sourceHygiene.test.ts` refuses.
  const wholePool = pool.buffer.slice(pool.byteOffset, pool.byteOffset + pool.byteLength) as ArrayBuffer;
  await assert.rejects(
    () => exportAnnotatedPdf(wholePool, [RECT]),
    /Failed to parse PDF document/,
    "the pool parsed as a PDF — then the old idiom was harmless and this guard is guarding nothing",
  );
});

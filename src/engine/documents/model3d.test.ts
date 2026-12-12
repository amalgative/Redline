import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { MODEL_3D_PAYLOAD, pdfWith3DAnnotation } from "./model3dFixture.ts";
import { describe3DContent, find3DAnnotations, model3DStreams } from "./model3d.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";

/**
 * §H10 — 3D content, **honest-degrade**.
 *
 * ⚠⚠ **§H10.4's retain proof is the test that matters:** *"Open a PDF
 * containing a PRC 3D annotation → … a save round-trips the PRC stream
 * byte-identically (the retain proof — hash the stream before and after)."*
 * Everything else here is detection; this is the promise. §H10.1 calls
 * retain-and-re-emit *"the established pattern in this codebase"* — R5 for
 * annotations we cannot model — and a promise of losslessness with nothing
 * measuring it is the "looks finished, does nothing" ship the HANDOFF warns of.
 *
 * ⚠ There is no 3D PDF in `fixtures/`, so the fixture is built
 * (`model3dFixture.ts`), for the same reason `encryptedFixture.ts` exists. Its
 * payload is NOT real PRC — nothing parses it, and what is proved is that the
 * bytes survive untouched.
 *
 * ⚠⚠ **Refusing to render is the design, not a gap.** §H10.1: a viewport
 * showing a grey box where a Revit model should be *"would be the exact Flag
 * mistake — built from a roadmap line, marked done, half shipped — repeated at
 * ten times the cost."*
 */

const asBuffer = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("⚠ the fixture genuinely carries a 3D annotation — else every test below is vacuous", async () => {
  const raw = new TextDecoder("latin1").decode(pdfWith3DAnnotation());
  assert.match(raw, /\/Subtype\s*\/3D/, "no 3D annotation in the file");
  assert.match(raw, /\/Type\s*\/3D\s*\/Subtype\s*\/U3D/, "no model stream");
  assert.ok(raw.includes(MODEL_3D_PAYLOAD), "the payload is not in the bytes");
});

test("a 3D annotation is FOUND, with its format read verbatim", async () => {
  const [found, ...rest] = await find3DAnnotations(asBuffer(pdfWith3DAnnotation()));
  assert.equal(rest.length, 0);
  assert.equal(found.page, 0);
  assert.equal(found.name, "model-1");
  assert.equal(found.format, "U3D");
  assert.equal(found.hasPoster, true);
  // ⚠ A single /3DV dictionary is ONE view, not zero — counting only arrays
  // would report "no views" for the commonest shape in the wild.
  assert.equal(found.viewCount, 1);
});

test("⚠ a document with no 3D content reports none — the control", async () => {
  // Without this, "3D detected" could be true for everything and the detector
  // would be a constant.
  const { PDFDocument } = await import("pdf-lib");
  const d = await PDFDocument.create();
  d.addPage([200, 200]).drawRectangle({ x: 1, y: 1, width: 5, height: 5 });
  assert.deepEqual(await find3DAnnotations(asBuffer(await d.save())), []);
  assert.equal(describe3DContent([]), null, "and says nothing rather than 'no 3D content'");
});

test("⚠⚠ §H10.4 THE RETAIN PROOF — a save round-trips the model stream byte-identically", async () => {
  /**
   * The whole claim. If this fails, "retained losslessly" is false and the
   * honest thing would be to say the file is damaged by saving — which is
   * exactly the kind of statement this repo will not make without measuring.
   */
  const original = pdfWith3DAnnotation();
  const before = await model3DStreams(asBuffer(original));
  assert.equal(before.size, 1, "the fixture has exactly one model stream");
  const [key, bytes] = [...before.entries()][0];
  assert.equal(new TextDecoder().decode(bytes), MODEL_3D_PAYLOAD);

  // A real save, through the real exporter, with a markup added so this is not
  // a no-op copy.
  const saved = await exportAnnotatedPdf(asBuffer(original), [], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "annotations",
  });

  const after = await model3DStreams(asBuffer(saved));
  assert.equal(after.size, 1, "the model stream survived the save");
  const [, savedBytes] = [...after.entries()][0];
  assert.equal(sha(savedBytes), sha(bytes), `the ${key} stream changed across a save`);
  assert.equal(new TextDecoder().decode(savedBytes), MODEL_3D_PAYLOAD);
});

test("⚠⚠ …and the ANNOTATION survives too, not just the stream", async () => {
  // R5's keep half. A stream retained while its annotation was dropped is a
  // model nothing references — intact and unreachable, which is not "retained".
  const saved = await exportAnnotatedPdf(asBuffer(pdfWith3DAnnotation()), [], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "annotations",
  });
  const found = await find3DAnnotations(asBuffer(saved));
  assert.equal(found.length, 1, "the 3D annotation was dropped by the save");
  assert.equal(found[0].format, "U3D");
  assert.equal(found[0].name, "model-1");
});

test("⚠ a FLATTEN keeps it too — flatten prunes replaced annotations, not foreign ones", async () => {
  // `removeReplacedAnnotations` exists to stop a baked markup drawing twice.
  // Its docstring says the keep half of R5 is load-bearing; a 3D annotation is
  // exactly the third-party data that must survive.
  const saved = await exportAnnotatedPdf(asBuffer(pdfWith3DAnnotation()), [], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "content",
  });
  assert.equal((await find3DAnnotations(asBuffer(saved))).length, 1);
  const after = await model3DStreams(asBuffer(saved));
  assert.equal(new TextDecoder().decode([...after.values()][0]), MODEL_3D_PAYLOAD);
});

test("⚠⚠ the message says the model is KEPT, not merely unsupported", async () => {
  /**
   * "3D not supported" implies the content is at risk. §H10.1's actual promise
   * is that it survives a round trip untouched, and saying only half of that
   * makes people work around a problem they do not have.
   */
  const found = await find3DAnnotations(asBuffer(pdfWith3DAnnotation()));
  const msg = describe3DContent(found)!;
  assert.match(msg, /kept intact when you save/, "the retain promise is stated");
  assert.match(msg, /not rendered in this build/, "and the limitation is too");
  assert.match(msg, /U3D/, "the format is named");
  assert.match(msg, /poster image is shown/, "the poster is offered as what you DO get");
});

test("⚠ with no poster, the message does not promise one", async () => {
  const found = await find3DAnnotations(asBuffer(pdfWith3DAnnotation({ poster: false })));
  assert.equal(found[0].hasPoster, false);
  assert.doesNotMatch(describe3DContent(found)!, /poster/);
});

test("⚠⚠ the PAGE-REORDER path retains it too — a different exporter branch entirely", async () => {
  /**
   * `exportAnnotatedPdf` has two paths: an in-place one for a trivial page
   * model, and a `copyPages` REBUILD when pages are reordered, rotated or
   * combined. Every test above exercised the first. The rebuild is where a
   * retain claim is most likely to fail, because pdf-lib has to carry the
   * annotation's whole reference chain — annotation → /3DD → stream — into a
   * new document, and nothing in this codebase had ever asked it to.
   */
  const original = pdfWith3DAnnotation();
  const before = [...(await model3DStreams(asBuffer(original))).values()][0];

  const saved = await exportAnnotatedPdf(asBuffer(original), [], {
    flags: EMPTY_DOC_FLAGS,
    markupOutput: "annotations",
    // One page, rotated — enough to leave the trivial path.
    pageModel: [{ source: "self", sourceIndex: 0, rotate: 90, blank: false }] as never,
  });

  const found = await find3DAnnotations(asBuffer(saved));
  assert.equal(found.length, 1, "the 3D annotation did not survive a page-model rebuild");
  const after = [...(await model3DStreams(asBuffer(saved))).values()][0];
  assert.equal(sha(after), sha(before), "the model stream changed across a rebuild");
});

test("⚠⚠⚠ DEFECT, 2026-09-19 — a page with NO /Annots used to throw, and silently killed 3D", async () => {
  /**
   * ⚠⚠⚠ **`doc.context.lookup(undefined, PDFArray)` THROWS. It does not return
   * undefined.** Both this module and `model3d/window.ts` called it that way, so
   * **one annotation-free page anywhere in a document** made `find3DAnnotations`
   * and `find3DWindows` throw for the whole file — and every caller wraps them in
   * `.catch(() => [])`, so the result was *"this document has no 3D"* with no
   * error anywhere. The move/resize half of `Feature_list.md:354` was dead on any
   * real drawing set, which is every set: a sheet with a model on page 1 and a
   * plain page 2 is the normal shape.
   *
   * ▶ Found by `model3d/embed.ts` running `create3DPdf` over a freshly added
   * page, not by reading. Fixed by one shared `pageAnnotDicts`.
   *
   * ⚠ The FIRST assertion is the control: page 0 DOES have a `/3D` annotation, so
   * a reader that returned `[]` for everything would fail here rather than
   * sliding past on an empty-vs-empty comparison.
   */
  const { PDFDocument } = await import("pdf-lib");
  const { find3DWindows } = await import("../model3d/window.ts");

  const doc = await PDFDocument.load(asBuffer(pdfWith3DAnnotation()));
  // A second page, with no /Annots at all — the shape that threw.
  doc.addPage([400, 400]);
  const bytes = await doc.save();

  const annots = await find3DAnnotations(asBuffer(bytes));
  assert.equal(annots.length, 1, "the /3D annotation on page 0 must still be found past the blank page");
  assert.equal(annots[0].page, 0);

  const windows = await find3DWindows(bytes);
  assert.equal(windows.length, 1, "find3DWindows must see past an annotation-free page too");
  assert.equal(windows[0].name, "model-1");
});

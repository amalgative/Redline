import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  checkFixture,
  FRAME_INNER,
  FRAME_OUTER,
  GLB_BYTES,
  GLTF_DOC,
  MARKER_HALF,
  PDF_BYTES,
  U3D_BYTES,
} from "../../../tools/make-glb-fixture.mjs";
import { MODEL3D_PDF, MODEL_GLB } from "../testing/fixtures.ts";
import { describe3DContent, find3DAnnotations, model3DStreams } from "../documents/model3d.ts";
import { findEmbeddedModels } from "./embedded.ts";
import { readGltf } from "./gltf.ts";
import { boundingRadius, fitBox, type Box3 } from "./camera.ts";

/**
 * **The committed 3D fixtures, read back by the PRODUCT rather than by the tool
 * that wrote them.**
 *
 * ⚠⚠ **Two instruments, pointed at the same bytes from opposite ends.**
 * `tools/make-glb-fixture.mjs` asserts what it built, structurally, as it
 * builds it — chunk alignment, xref offsets, the hole in the frame. That is a
 * generator checking its own arithmetic and it cannot notice that the READER
 * disagrees. This file runs `readGltf`, `findEmbeddedModels` and
 * `find3DAnnotations` over the file on disk. `CLAUDE.md`: *"every defect in
 * this project was found by a DIFFERENT INSTRUMENT DISAGREEING."*
 *
 * ⚠ And a third instrument exists that neither of these is: three.js's own
 * `GLTFLoader`, which runs only in the browser — `probe-model3d.mjs`. The
 * division is deliberate. A container defect, a reader defect and a render
 * defect must not be able to masquerade as one another.
 */

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

test("⚠⚠ the generator still agrees with itself — every structural claim it makes", () => {
  // If this fails, nothing below is worth reading: the fixture is not the shape
  // the probe's oracle assumes.
  const problems = checkFixture();
  assert.deepEqual(problems, [], `the generator's own checks failed:\n  ${problems.join("\n  ")}`);
});

test("⚠ the generator's checks are not vacuous — it makes a substantial number of them", () => {
  // A `checkFixture` that had lost its body would return `[]` and the test above
  // would be green over nothing. Count the population being checked instead.
  const src = readFileSync(new URL("../../../tools/make-glb-fixture.mjs", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("export function checkFixture()"));
  const calls = body.match(/\bok\(/g)?.length ?? 0;
  assert.ok(calls >= 12, `checkFixture makes only ${calls} assertions — it has been hollowed out`);
});

test("the committed files are byte-identical to what the generator produces", () => {
  assert.equal(
    sha(readFileSync(MODEL_GLB)),
    sha(GLB_BYTES),
    "fixtures/model-frame.glb is stale — re-run `node tools/make-glb-fixture.mjs` and commit it",
  );
  assert.equal(
    sha(readFileSync(MODEL3D_PDF)),
    sha(PDF_BYTES),
    "fixtures/model3d.pdf is stale — re-run `node tools/make-glb-fixture.mjs` and commit it",
  );
});

/* ── the GLB, through OUR reader ──────────────────────────────────────────── */

test("§H10.1's glTF row — the committed GLB is read, and reports what it holds", () => {
  const r = readGltf(readFileSync(MODEL_GLB));
  assert.ok(r.ok, r.ok ? "" : r.reason);
  assert.equal(r.container, "glb");
  assert.equal(r.version, "2.0");
  assert.equal(r.meshCount, 2);
  assert.equal(r.primitiveCount, 2);
  assert.equal(r.nodeCount, 3);
  assert.equal(r.materialCount, 2);
  assert.ok(r.binaryByteLength > 0, "the BIN chunk is empty — there is no geometry to draw");
  assert.deepEqual(r.extensionsRequired, ["KHR_materials_unlit"]);
});

test("§H10.3 — the node tree carries the names and the property sets the panel lists", () => {
  const r = readGltf(readFileSync(MODEL_GLB));
  assert.ok(r.ok);
  assert.deepEqual(
    r.roots.map((n) => n.label),
    ["Assembly"],
  );
  const kids = r.roots[0].children;
  assert.deepEqual(
    kids.map((n) => n.label),
    ["Frame", "Marker"],
  );
  assert.equal(kids[0].properties.IfcType, "IfcWall");
  assert.equal(kids[0].properties.GlobalId, "FRAME-0001");
  assert.equal(kids[0].properties.LoadBearing, true);
  // ⚠ `Nested` is an object; §H10.3's tree shows values, not `[object Object]`.
  assert.equal(kids[0].extraKeysDropped, 1);
  assert.equal(kids[0].properties.Nested, undefined);
});

/* ── the PDF: both halves of §H10, doing DIFFERENT things ─────────────────── */

test("⚠⚠ the RichMedia glTF is found in the PDF, byte-identical to the standalone GLB", async () => {
  const found = await findEmbeddedModels(readFileSync(MODEL3D_PDF));
  assert.equal(found.length, 1, `expected one embedded model, got ${found.map((f) => f.name).join(", ")}`);
  const [m] = found;
  assert.equal(m.name, "frame.glb");
  assert.equal(m.source, "richmedia");
  assert.equal(m.page, 0);
  assert.equal(
    sha(m.bytes),
    sha(readFileSync(MODEL_GLB)),
    "the bytes coming out of the PDF are not the bytes that went in — the renderer would get rubbish",
  );
});

test("⚠⚠ §H10.2's page-space rect comes out in PDF POINTS, Y-UP, unflipped", () => {
  // `plan.md` §3.2: the flip belongs to the viewport transform and nowhere else.
  // The fixture's /Rect is [72 396 396 720] on a 612 × 792 page.
  return findEmbeddedModels(readFileSync(MODEL3D_PDF)).then(([m]) => {
    assert.deepEqual(m.rect, { x: 72, y: 396, width: 324, height: 324 });
  });
});

test("⚠⚠ the SAME document's U3D annotation is reported and NOT rendered — §H10.1's other row", async () => {
  const bytes = readFileSync(MODEL3D_PDF);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const found = await find3DAnnotations(ab);
  assert.equal(found.length, 1);
  assert.equal(found[0].format, "U3D");
  assert.equal(found[0].name, "u3d-1");
  const line = describe3DContent(found);
  assert.match(line ?? "", /kept intact when you save/);
  assert.match(line ?? "", /not rendered in this build/);
});

test("⚠ the U3D stream is retained verbatim — §H10.4's retain proof, on a real file", async () => {
  const bytes = readFileSync(MODEL3D_PDF);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const streams = await model3DStreams(ab);
  assert.equal(streams.size, 1);
  const [payload] = [...streams.values()];
  assert.equal(sha(payload), sha(U3D_BYTES));
});

test("⚠⚠ the CONTROL — the U3D payload is NOT glTF, and the reader says so", () => {
  // Without this, "we render the RichMedia asset and not the /3D one" could be
  // an accident of which came first rather than a decision about format.
  const r = readGltf(U3D_BYTES);
  assert.ok(!r.ok, "the U3D payload was read as glTF — the two rows are not separated at all");
  assert.match(r.reason, /not glTF/);
});

test("⚠ a document with no 3D content yields no models — the other control", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const d = await PDFDocument.create();
  d.addPage([200, 200]);
  assert.deepEqual(await findEmbeddedModels(await d.save()), []);
});

/* ── the geometry the probe's oracle rests on ─────────────────────────────── */

test("⚠⚠⚠ THE FIXTURE IS NOT A BOX — it has a hole, and that is what defeats a grey box", () => {
  assert.ok(FRAME_INNER < FRAME_OUTER, "the frame has no thickness");
  assert.ok(MARKER_HALF < FRAME_INNER, "the marker does not fit inside the hole");
  // The three bands a scan line must cross, as fractions of the fitted view.
  assert.ok(MARKER_HALF > 0, "the centre band has no extent");
  assert.ok(FRAME_INNER - MARKER_HALF > 0.1, "the background gap is too thin to sample reliably");
});

test("the model's declared bounds match the camera fit the probe predicts", () => {
  const box: Box3 = { min: [-FRAME_OUTER, -FRAME_OUTER, 0], max: [FRAME_OUTER, FRAME_OUTER, 0] };
  const accessor = GLTF_DOC.accessors as { min?: number[]; max?: number[] }[];
  assert.deepEqual(accessor[0].min, [-FRAME_OUTER, -FRAME_OUTER, 0]);
  assert.deepEqual(accessor[0].max, [FRAME_OUTER, FRAME_OUTER, 0]);
  const fit = fitBox(box, { fovDeg: 45, aspect: 1.5, margin: 1.25 });
  assert.ok(fit.distance > boundingRadius(box), "the camera is inside the model");
  assert.ok(fit.near > 0, "a flat model must not push the near plane to zero");
});

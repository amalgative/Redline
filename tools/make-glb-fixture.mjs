#!/usr/bin/env node
/**
 * **The 3D fixtures — generated, small, committed, and self-asserting.**
 *
 * ## ⚠⚠ Why this exists: the corpus has NO 3D content at all
 *
 * Measured across all 11 fixtures: **zero** `/3D` annotations, zero
 * `/RichMedia`, zero PRC or U3D streams (`docs/3D_SCOPE.md` §3). So
 * `model3d.ts`'s retention path was real but **unexercised by any real file**,
 * and a glTF renderer had nothing whatever to render. `tools/make-form-fixture.mjs`
 * and `tools/make-thumb-fixture.mjs` are the precedent and the discipline is
 * theirs: byte-deterministic, regenerate rather than hand-edit, and **the
 * generator asserts the thing it claims to have made.**
 *
 * ## ⚠⚠⚠ THE GEOMETRY IS CHOSEN TO DEFEAT A GREY BOX, AND THAT IS ITS WHOLE JOB
 *
 * `CLAUDE.md`: *"a guard that can only be satisfied by the thing existing is not
 * the same as one that proves it RENDERED"* — and `spec_hard.md` §H10.1 names
 * the exact failure it is guarding against: *"A viewport that shows a grey box
 * where a Revit model should be"*. A cube fixture cannot tell those apart: a
 * cube's silhouette IS a filled rectangle, so a renderer that drew nothing but
 * a box would pass every check a cube can support.
 *
 * ▶ So the model is **three concentric bands**: a blue square at the centre, a
 * gap of nothing around it, and a red square frame outside that. A scan line
 * down the middle of the viewport crosses **background → red → background →
 * blue → background → red → background**, at fractions the camera fit predicts.
 *
 *   - a grey box fails — one band, no hole, wrong colours
 *   - an empty canvas fails — no bands
 *   - a model at the wrong scale fails — bands in the wrong place
 *   - only one mesh loading fails — a band missing
 *
 * ⚠ The materials declare **`KHR_materials_unlit`**, and it is in
 * `extensionsRequired` deliberately: unlit means the pixel is the
 * `baseColorFactor` exactly, with no light rig to make the test depend on
 * shading. A loader that does not support it must REFUSE loudly rather than
 * quietly shade the model into colours the probe then fails to classify.
 *
 * ## What it writes
 *
 *   fixtures/model-frame.glb  — the model above, ~1.5 KB, glTF 2.0 binary
 *   fixtures/model3d.pdf      — a one-page PDF carrying BOTH halves of §H10:
 *                               a /RichMedia annotation whose /Assets name tree
 *                               holds that GLB, and a /3D annotation with a U3D
 *                               stream that must be retained and NOT rendered.
 *
 * ⚠⚠ **The PDF does not invent a construct.** ISO 32000-2 defines only PRC and
 * U3D for `/3D`, so a glTF rides as a `/RichMedia` asset — which is
 * `Feature_list.md:204`'s own construct and is format-agnostic in the standard.
 * A `/3D` annotation claiming `/Subtype /GLTF` would be a file only we could
 * have written, tested against ourselves, and called interop.
 *
 *     node tools/make-glb-fixture.mjs
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const GLB_OUT = join(ROOT, "fixtures/model-frame.glb");
const PDF_OUT = join(ROOT, "fixtures/model3d.pdf");

/* ── the shape, in model units ─────────────────────────────────────────────── */

/** Outer half-extent of the red frame. The model's bounding box is ±this. */
export const FRAME_OUTER = 1.0;
/** Inner half-extent of the red frame — the start of the hole. */
export const FRAME_INNER = 0.45;
/** Half-extent of the blue marker, which sits inside the hole. */
export const MARKER_HALF = 0.2;

const quad = (x0, y0, x1, y1) => [
  [x0, y0, 0],
  [x1, y0, 0],
  [x1, y1, 0],
  [x0, y1, 0],
];

/** The frame, as four bands — 16 vertices, 8 triangles. */
const framePositions = [
  ...quad(-FRAME_OUTER, -FRAME_OUTER, FRAME_OUTER, -FRAME_INNER), // bottom band
  ...quad(-FRAME_OUTER, FRAME_INNER, FRAME_OUTER, FRAME_OUTER), //  top band
  ...quad(-FRAME_OUTER, -FRAME_INNER, -FRAME_INNER, FRAME_INNER), // left band
  ...quad(FRAME_INNER, -FRAME_INNER, FRAME_OUTER, FRAME_INNER), //  right band
].flat();
/** Two triangles per quad, wound counter-clockwise seen from +Z. */
const frameIndices = [0, 1, 2, 3].flatMap((q) => {
  const b = q * 4;
  return [b, b + 1, b + 2, b, b + 2, b + 3];
});

const markerPositions = quad(-MARKER_HALF, -MARKER_HALF, MARKER_HALF, MARKER_HALF).flat();
const markerIndices = [0, 1, 2, 0, 2, 3];

/* ── the buffer ────────────────────────────────────────────────────────────── */

const f32 = (nums) => Buffer.from(new Float32Array(nums).buffer);
const u16 = (nums) => Buffer.from(new Uint16Array(nums).buffer);

const parts = [f32(framePositions), u16(frameIndices), f32(markerPositions), u16(markerIndices)];
/** Byte offset of each part inside the BIN chunk. ⚠ Named for the bufferViews
 *  it feeds, because `buildPdf` has an `offsets` of its own that means xref. */
const viewOffsets = [];
{
  let at = 0;
  for (const p of parts) {
    /* ⚠ glTF requires a bufferView's byteOffset to be a multiple of the
       accessor's component size. Every part here is 4-byte-sized or 2-byte-sized
       starting from a 4-aligned offset, so the invariant holds — asserted below
       rather than assumed, because a fifth part added later would break it
       silently and the file would load everywhere except in strict validators. */
    viewOffsets.push(at);
    at += p.length;
  }
}
const bin = Buffer.concat(parts);

const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const FLOAT = 5126;
const UNSIGNED_SHORT = 5123;

const gltf = {
  asset: { version: "2.0", generator: "make-glb-fixture.mjs" },
  extensionsUsed: ["KHR_materials_unlit"],
  extensionsRequired: ["KHR_materials_unlit"],
  scene: 0,
  scenes: [{ name: "Model", nodes: [0] }],
  nodes: [
    {
      name: "Assembly",
      children: [1, 2],
      /* ⚠ `extras` is where an IFC→glTF exporter puts property sets, and
         §H10.3 says the tree is *"driven by whatever we could actually parse —
         IFC property sets or glTF extras"*. `Nested` is an OBJECT on purpose:
         `gltf.ts` counts non-scalar keys as dropped instead of rendering
         `[object Object]`, and nothing else in the corpus exercises that. */
      extras: { Discipline: "Fixture", ElementCount: 2 },
    },
    {
      name: "Frame",
      mesh: 0,
      extras: {
        IfcType: "IfcWall",
        GlobalId: "FRAME-0001",
        Material: "Concrete",
        Area: 2.19,
        LoadBearing: true,
        Nested: { ignored: true },
      },
    },
    {
      name: "Marker",
      mesh: 1,
      extras: { IfcType: "IfcColumn", GlobalId: "MARKER-0001", Material: "Steel", Area: 0.16 },
    },
  ],
  meshes: [
    { name: "FrameMesh", primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] },
    { name: "MarkerMesh", primitives: [{ attributes: { POSITION: 2 }, indices: 3, material: 1 }] },
  ],
  materials: [
    {
      name: "FrameRed",
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 1], metallicFactor: 0, roughnessFactor: 1 },
      extensions: { KHR_materials_unlit: {} },
    },
    {
      name: "MarkerBlue",
      doubleSided: true,
      pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1], metallicFactor: 0, roughnessFactor: 1 },
      extensions: { KHR_materials_unlit: {} },
    },
  ],
  accessors: [
    { bufferView: 0, componentType: FLOAT, count: framePositions.length / 3, type: "VEC3",
      min: [-FRAME_OUTER, -FRAME_OUTER, 0], max: [FRAME_OUTER, FRAME_OUTER, 0] },
    { bufferView: 1, componentType: UNSIGNED_SHORT, count: frameIndices.length, type: "SCALAR" },
    { bufferView: 2, componentType: FLOAT, count: markerPositions.length / 3, type: "VEC3",
      min: [-MARKER_HALF, -MARKER_HALF, 0], max: [MARKER_HALF, MARKER_HALF, 0] },
    { bufferView: 3, componentType: UNSIGNED_SHORT, count: markerIndices.length, type: "SCALAR" },
  ],
  bufferViews: [
    { buffer: 0, byteOffset: viewOffsets[0], byteLength: parts[0].length, target: ARRAY_BUFFER },
    { buffer: 0, byteOffset: viewOffsets[1], byteLength: parts[1].length, target: ELEMENT_ARRAY_BUFFER },
    { buffer: 0, byteOffset: viewOffsets[2], byteLength: parts[2].length, target: ARRAY_BUFFER },
    { buffer: 0, byteOffset: viewOffsets[3], byteLength: parts[3].length, target: ELEMENT_ARRAY_BUFFER },
  ],
  buffers: [{ byteLength: bin.length }],
};

/* ── GLB framing ───────────────────────────────────────────────────────────── */

const pad4 = (n) => (4 - (n % 4)) % 4;

function buildGlb(doc, binary) {
  /* ⚠ JSON is padded with SPACES and BIN with ZEROES — both are required by the
     spec, and a zero inside the JSON chunk makes it unparseable in strict
     readers while working fine in ours. */
  const json = Buffer.from(JSON.stringify(doc), "utf8");
  const jsonPad = Buffer.alloc(pad4(json.length), 0x20);
  const binPad = Buffer.alloc(pad4(binary.length), 0);
  const jsonChunk = Buffer.concat([json, jsonPad]);
  const binChunk = Buffer.concat([binary, binPad]);

  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonChunk.length + 8 + binChunk.length, 8);

  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(jsonChunk.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4); // "JSON"
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(binChunk.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  return Buffer.concat([header, jsonHead, jsonChunk, binHead, binChunk]);
}

const glb = buildGlb(gltf, bin);

/* ── the PDF that carries it ───────────────────────────────────────────────── */

/** The U3D payload, verbatim — the honest-degrade half must retain these bytes. */
const U3D_PAYLOAD = Buffer.from("U3D-LIKE-PAYLOAD-do-not-parse-me-0123456789", "latin1");

function buildPdf(glbBytes) {
  const chunks = [];
  const offsets = [];
  let len = 0;
  const push = (b) => {
    chunks.push(b);
    len += b.length;
  };
  const text = (t) => push(Buffer.from(t, "latin1"));
  const mark = () => offsets.push(len);

  text("%PDF-1.7\n");
  mark(); text("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  mark(); text("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  mark();
  text(
    /* ⚠⚠ `/Resources` is REQUIRED on a page — ISO 32000-1 §7.7.3.3 — unless it is
       inheritable from an ancestor `/Pages` node, and object 2 carries none. It
       was absent until 2026-09-20 and an EMPTY dictionary is the whole fix: this
       page draws nothing, so there is no font, no XObject and no colour space to
       name. Written INLINE rather than as an `11 0 R`, so the object numbering
       and every xref offset stay exactly as they were. */
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> " +
      "/Contents 4 0 R /Annots [5 0 R 8 0 R] >>\nendobj\n",
  );
  mark(); text("4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n");

  /* The /RichMedia annotation (Feature_list.md:204's construct) and its asset
     name tree. ⚠ /Rect is written lower-left first; `embedded.ts` normalises
     either order because the spec permits both. */
  mark();
  text(
    "5 0 obj\n<< /Type /Annot /Subtype /RichMedia /Rect [72 396 396 720] /F 4 /NM (richmedia-1) " +
      "/RichMediaContent << /Type /RichMediaContent /Assets 6 0 R >> >>\nendobj\n",
  );
  mark();
  text("6 0 obj\n<< /Names [(frame.glb) 7 0 R] >>\nendobj\n");
  mark();
  text("7 0 obj\n<< /Type /Filespec /F (frame.glb) /UF (frame.glb) /EF << /F 10 0 R >> >>\nendobj\n");

  /* The /3D annotation — PRC/U3D, the half that is retained and NOT rendered. */
  mark();
  text(
    "8 0 obj\n<< /Type /Annot /Subtype /3D /Rect [72 72 396 360] /F 4 /NM (u3d-1) " +
      "/3DD 9 0 R /3DV << /Type /3DView /XN (Default) >> >>\nendobj\n",
  );
  mark();
  text(`9 0 obj\n<< /Type /3D /Subtype /U3D /Length ${U3D_PAYLOAD.length} >>\nstream\n`);
  push(U3D_PAYLOAD);
  text("\nendstream\nendobj\n");

  mark();
  text(
    `10 0 obj\n<< /Type /EmbeddedFile /Subtype /model#2Fgltf-binary /Length ${glbBytes.length} >>\nstream\n`,
  );
  push(glbBytes);
  text("\nendstream\nendobj\n");

  const xref = len;
  const count = offsets.length + 1;
  text(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (const off of offsets) text(`${String(off).padStart(10, "0")} 00000 n \n`);
  text(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return { bytes: Buffer.concat(chunks), offsets };
}

const pdf = buildPdf(glb);

/**
 * The GLB bytes, exactly as `fixtures/model-frame.glb` holds them.
 *
 * ⚠ Exported so `glbFixture.test.ts` can rebuild and compare — the same
 * contract `make-form-fixture.mjs` and `make-multipage-fixture.mjs` have. A
 * committed fixture whose generator has drifted away from it is a fixture
 * nobody can regenerate.
 */
export const GLB_BYTES = glb;
/** The PDF bytes, exactly as `fixtures/model3d.pdf` holds them. */
export const PDF_BYTES = pdf.bytes;
/** The glTF JSON document, for a test that wants the intent and not the bytes. */
export const GLTF_DOC = gltf;
/** The U3D payload the honest-degrade half must retain byte-identically. */
export const U3D_BYTES = U3D_PAYLOAD;

/**
 * ⚠⚠ ASSERT WHAT WE CLAIM TO HAVE MADE — returns the problems, never throws.
 *
 * The precedent tools check the property they exist for (`/Rotate 270` really is
 * in the page dictionary). These check the properties the PROBE'S ORACLE rests
 * on — because if the geometry is not the three bands, the probe fails for a
 * reason that has nothing to do with the renderer.
 *
 * ⚠ A LIST rather than a throw, so the tool can print every problem at once and
 * so `glbFixture.test.ts` can assert the list is empty and print it when it is
 * not. A generator that dies on its first complaint makes you run it N times.
 */
export function checkFixture() {
  const problems = [];
  const ok = (cond, what) => {
    if (!cond) problems.push(what);
  };

  /* GLB framing */
  ok(glb.readUInt32LE(0) === 0x46546c67, "GLB magic is not `glTF`");
  ok(glb.readUInt32LE(4) === 2, "GLB version is not 2");
  ok(glb.readUInt32LE(8) === glb.length, `GLB header length ${glb.readUInt32LE(8)} != file length ${glb.length}`);
  {
    let at = 12;
    const types = [];
    while (at + 8 <= glb.length) {
      const n = glb.readUInt32LE(at);
      types.push(glb.readUInt32LE(at + 4));
      ok(n % 4 === 0, `GLB chunk at ${at} has unaligned length ${n}`);
      at += 8 + n;
    }
    ok(at === glb.length, `GLB chunks do not sum to the file length (ended at ${at} of ${glb.length})`);
    ok(types.length === 2 && types[0] === 0x4e4f534a && types[1] === 0x004e4942, "GLB chunks are not JSON then BIN");
  }

  /* The BIN chunk really holds what the bufferViews describe. */
  ok(
    bin.length === gltf.bufferViews.reduce((n, v) => n + v.byteLength, 0),
    "the BIN chunk is not the sum of its bufferViews",
  );
  ok(gltf.buffers[0].byteLength === bin.length, "buffer.byteLength does not match the BIN chunk");
  for (const [i, v] of gltf.bufferViews.entries()) {
    const size = v.target === ELEMENT_ARRAY_BUFFER ? 2 : 4;
    ok(v.byteOffset % size === 0, `bufferView ${i} byteOffset ${v.byteOffset} is not a multiple of ${size}`);
  }

  /* The GEOMETRY the oracle depends on. ⚠ Read back out of the buffer, not off
     the arrays that built it — an assertion against its own input measures
     nothing. */
  {
    /* ⚠ float32, so NOTHING here compares exactly. 0.2 stored as a float is
       0.20000000298…, and the first version of this check asserted `=== 0.2` and
       refused to write a fixture that was perfectly correct. A tolerance is not
       sloppiness — an exact comparison against a float32 round-trip is a bug. */
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    /* ⚠ COPIED out of the concatenated buffer. A typed-array view needs its
       byteOffset to be a multiple of the element size, and `Buffer.concat` makes
       no such promise — a view that throws here would read as a broken fixture. */
    const readF32 = (off, n) => new Float32Array(Uint8Array.prototype.slice.call(bin, off, off + n * 4).buffer);
    const pos = readF32(viewOffsets[0], framePositions.length);
    const xs = [...pos].filter((_, i) => i % 3 === 0).map(Math.abs);
    const ys = [...pos].filter((_, i) => i % 3 === 1).map(Math.abs);
    ok(near(Math.max(...xs), FRAME_OUTER) && near(Math.max(...ys), FRAME_OUTER), "the frame's outer extent is wrong");
    /* ⚠⚠ THE HOLE IS THE POINT. No frame vertex may lie inside the inner square,
       or the "background band" the probe looks for does not exist and a filled
       box would pass. */
    const inside = [...Array(framePositions.length / 3).keys()].filter(
      (i) => Math.abs(pos[i * 3]) < FRAME_INNER - 1e-6 && Math.abs(pos[i * 3 + 1]) < FRAME_INNER - 1e-6,
    );
    ok(inside.length === 0, `the frame has ${inside.length} vertices inside its own hole — it is not a frame`);
    ok(FRAME_INNER > MARKER_HALF, "the marker is not smaller than the hole it sits in");

    const mpos = readF32(viewOffsets[2], markerPositions.length);
    ok(
      near(Math.max(...[...mpos].map(Math.abs).filter((_, i) => i % 3 !== 2)), MARKER_HALF),
      "the marker's extent is wrong",
    );
  }

  /* The two colours must be DISTINGUISHABLE and unlit, or the probe cannot classify. */
  {
    const [a, b] = gltf.materials.map((m) => m.pbrMetallicRoughness.baseColorFactor);
    ok(a.join() !== b.join(), "the two materials share a colour — the bands would be indistinguishable");
    ok(
      gltf.materials.every((m) => m.extensions?.KHR_materials_unlit),
      "a material is not unlit — its pixel colour would depend on a light rig",
    );
    ok(gltf.extensionsRequired.includes("KHR_materials_unlit"), "unlit is not REQUIRED, so a loader may silently shade");
  }

  /* The PDF really carries both halves. */
  {
    const raw = pdf.bytes.toString("latin1");
    /* ⚠⚠ THE PAGE MUST CARRY `/Resources`, AND NOTHING IN THE PRODUCT CAN TELL YOU
       IT DOES NOT. ISO 32000-1 §7.7.3.3 makes it required on a page unless an
       ancestor `/Pages` node supplies it, and object 2 supplies nothing. It was
       missing from 2026-09-19 until 2026-09-20, and `model3d.ts`, `window.ts`,
       `embedded.ts`, `embed.ts`, pdf.js and pdf-lib all read the file perfectly
       — six readers agreeing, none of them looking. `qpdf --check` exited **3**
       on it: *"kid 0 (from 0) Resources is missing or invalid; repairing"*, and
       every file written FROM this fixture inherited the warning. That is the
       INDEPENDENT structural instrument `embed.safety.test.ts` leans on, so a
       warning there is not cosmetic: it costs the next session the work of
       proving the warning was inherited rather than caused by their own change.
       ⚠ The population is asserted before the property — a `find` that missed
       would otherwise test `undefined` and pass by vacuity. */
    const pageObj = raw.split("endobj").find((o) => /\/Type\s*\/Page\b/.test(o));
    ok(pageObj !== undefined, "there is no /Type /Page object in the PDF at all");
    ok(
      /\/Resources\s*(<<|\d+\s+\d+\s+R)/.test(pageObj ?? ""),
      "the page dictionary has no /Resources — §7.7.3.3 requires one and `qpdf --check` exits 3 without it",
    );

    ok(/\/Subtype\s*\/RichMedia/.test(raw), "no /RichMedia annotation in the PDF");
    ok(/\/Subtype\s*\/3D\b/.test(raw), "no /3D annotation in the PDF");
    ok(/\/Type\s*\/3D\s*\/Subtype\s*\/U3D/.test(raw), "no U3D model stream in the PDF");
    ok(raw.includes(U3D_PAYLOAD.toString("latin1")), "the U3D payload is not in the PDF bytes");
    /* ⚠⚠ THE GLB MUST BE THERE BYTE-FOR-BYTE. A re-encoded or filtered copy would
       still parse as "a PDF with an attachment" while the renderer got rubbish. */
    ok(pdf.bytes.includes(glb), "the GLB is not embedded in the PDF verbatim");
    /* Every xref offset must land on its own `N 0 obj`. A wrong offset is the one
       defect a hand-written PDF has that nothing else notices until a reader that
       trusts the table meets it. */
    pdf.offsets.forEach((off, i) => {
      const at = raw.slice(off, off + 12);
      ok(at.startsWith(`${i + 1} 0 obj`), `xref entry ${i + 1} points at ${JSON.stringify(at)}`);
    });
  }

  return problems;
}

/* ── writing, only when this file is the command ──────────────────────────── */

const sha = (b) => createHash("sha256").update(b).digest("hex");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkFixture();
  if (problems.length) {
    console.error("make-glb-fixture: REFUSING to write — the fixture is not what this tool claims:");
    for (const p of problems) console.error("  \u2717 " + p);
    process.exit(1);
  }
  /* ⚠ Determinism: re-running must not produce a diff, or every regeneration is
     a commit. Reported against what is on DISK rather than asserted in prose. */
  for (const [path, bytes] of [
    [GLB_OUT, glb],
    [PDF_OUT, pdf.bytes],
  ]) {
    if (existsSync(path) && sha(readFileSync(path)) !== sha(bytes)) console.log(`  changed: ${path}`);
  }
  writeFileSync(GLB_OUT, glb);
  writeFileSync(PDF_OUT, pdf.bytes);
  console.log(`wrote ${GLB_OUT} (${glb.length} B, sha256 ${sha(glb).slice(0, 16)}\u2026)`);
  console.log(`wrote ${PDF_OUT} (${pdf.bytes.length} B, sha256 ${sha(pdf.bytes).slice(0, 16)}\u2026)`);
  console.log(
    `  frame \u00b1${FRAME_OUTER} with a \u00b1${FRAME_INNER} hole, marker \u00b1${MARKER_HALF} \u2014 ` +
      `${gltf.meshes.length} meshes, ${gltf.nodes.length} nodes, ${gltf.materials.length} materials`,
  );
}

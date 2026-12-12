import { test } from "node:test";
import assert from "node:assert/strict";
import { describeGltf, flattenNodes, readGltf, type GltfSummary } from "./gltf.ts";

/**
 * §H10.1's glTF row — **the container, read without a GPU.**
 *
 * ⚠⚠ **These tests exist because the refusals are the product.** Anyone can
 * check that a valid file parses; §H10.1's whole posture is that we say
 * honestly what we cannot do, so *"this is not glTF"*, *"this GLB is
 * truncated"* and *"only glTF 2.x is read"* are behaviours with users, not
 * error paths. Each is driven below, and each control asserts the OPPOSITE case
 * so no assertion can pass by vacuity.
 *
 * ⚠ Nothing here loads three.js. `readGltf` does not decode a buffer and this
 * file cannot tell you whether anything RENDERS — that is
 * `probe-model3d.mjs`'s job, and the separation is deliberate: a defect in the
 * container reader and a defect in the renderer must not be able to masquerade
 * as each other.
 */

const enc = (s: string) => new TextEncoder().encode(s);

/** A minimal but VALID glTF 2.0 JSON document. */
function doc(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    asset: { version: "2.0", generator: "test" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Root", children: [1] }, { name: "Leaf", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    materials: [{}],
    ...over,
  };
}

const json = (over: Record<string, unknown> = {}) => enc(JSON.stringify(doc(over)));

/** Frame a JSON document as a GLB, with an optional BIN chunk. */
function glb(body: Uint8Array, binLength = 0, opts: { version?: number; lieAboutLength?: number } = {}): Uint8Array {
  const pad = (n: number) => (4 - (n % 4)) % 4;
  const jsonChunk = new Uint8Array(body.length + pad(body.length)).fill(0x20);
  jsonChunk.set(body, 0);
  const binChunk = new Uint8Array(binLength + pad(binLength));
  const total = 12 + 8 + jsonChunk.length + (binLength ? 8 + binChunk.length : 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, opts.version ?? 2, true);
  dv.setUint32(8, opts.lieAboutLength ?? total, true);
  dv.setUint32(12, jsonChunk.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  if (binLength) {
    dv.setUint32(20 + jsonChunk.length, binChunk.length, true);
    dv.setUint32(24 + jsonChunk.length, 0x004e4942, true);
    out.set(binChunk, 28 + jsonChunk.length);
  }
  return out;
}

const okRead = (bytes: Uint8Array): GltfSummary => {
  const r = readGltf(bytes);
  assert.ok(r.ok, `expected a read, got a refusal: ${r.ok ? "" : r.reason}`);
  return r;
};

test("a .gltf JSON document is read, and its counts come from the file", () => {
  const g = okRead(json());
  assert.equal(g.container, "gltf");
  assert.equal(g.version, "2.0");
  assert.equal(g.generator, "test");
  assert.equal(g.nodeCount, 2);
  assert.equal(g.meshCount, 1);
  assert.equal(g.primitiveCount, 1);
  assert.equal(g.materialCount, 1);
  assert.equal(g.binaryByteLength, 0);
});

test("a GLB is read, and its BIN chunk length is reported", () => {
  const g = okRead(glb(json(), 64));
  assert.equal(g.container, "glb");
  assert.equal(g.binaryByteLength, 64);
});

test("⚠ the scene tree is a TREE — a child is not also a root", () => {
  const g = okRead(json());
  assert.equal(g.roots.length, 1);
  assert.equal(g.roots[0].label, "Root");
  assert.equal(g.roots[0].children.length, 1);
  assert.equal(g.roots[0].children[0].label, "Leaf");
  assert.equal(g.roots[0].children[0].mesh, 0);
  assert.deepEqual(
    flattenNodes(g.roots).map((n) => [n.node.label, n.depth]),
    [
      ["Root", 0],
      ["Leaf", 1],
    ],
  );
});

test("⚠ a file with NO scenes still yields a tree, from the unparented nodes", () => {
  // Otherwise a node library renders as an empty panel, which §H10.3 refuses:
  // "not a blank panel".
  const g = okRead(json({ scene: undefined, scenes: undefined }));
  assert.deepEqual(
    g.roots.map((n) => n.label),
    ["Root"],
    "Leaf is a child of Root, so it must not also be a root",
  );
});

test("⚠⚠ a node listing ITSELF as a child does not hang the reader", () => {
  // glTF forbids a cycle; a file is whatever somebody wrote. A viewer must not
  // be crashable by a malformed file it was only asked to describe.
  const g = okRead(json({ nodes: [{ name: "A", children: [0] }], scenes: [{ nodes: [0] }] }));
  assert.equal(g.roots.length, 1);
  assert.equal(g.roots[0].children.length, 0, "the self-reference was followed");
});

test("§H10.3 — `extras` become the node's properties, and non-scalars are COUNTED not rendered", () => {
  const g = okRead(
    json({
      nodes: [{ name: "Wall", extras: { IfcType: "IfcWall", Area: 12.5, Bearing: true, Pset: { deep: 1 }, Tags: [1] } }],
      scenes: [{ nodes: [0] }],
    }),
  );
  const n = g.roots[0];
  assert.deepEqual(n.properties, { IfcType: "IfcWall", Area: 12.5, Bearing: true });
  assert.equal(n.extraKeysDropped, 2, "`Pset` and `Tags` are not scalars — the panel must not print [object Object]");
});

test("⚠ an unnamed node still gets a label — a tree of blanks is unusable", () => {
  const g = okRead(json({ nodes: [{}], scenes: [{ nodes: [0] }] }));
  assert.equal(g.roots[0].label, "Node 0");
  assert.equal(g.roots[0].id, "node:0");
});

/* ── the refusals, which are the behaviour §H10.1 actually specifies ──────── */

const refusal = (bytes: Uint8Array): string => {
  const r = readGltf(bytes);
  assert.ok(!r.ok, "expected a refusal, the file was read");
  return r.reason;
};

test("⚠⚠ a PDF is NOT glTF, and the refusal says so rather than quoting a JSON parser", () => {
  assert.match(refusal(enc("%PDF-1.7\n1 0 obj\n")), /not glTF/);
});

test("⚠⚠ a TRUNCATED GLB is named as truncated — the commonest bad 3D file there is", () => {
  const good = glb(json(), 64);
  // The header still says the original length; the bytes are short.
  assert.match(refusal(good.subarray(0, good.length - 8)), /truncated/);
});

test("a GLB header that is short of even 12 bytes is refused, not indexed past", () => {
  assert.match(refusal(new Uint8Array([0x67, 0x6c, 0x54, 0x46, 2, 0])), /truncated/);
});

test("glTF 1.0 is refused BY VERSION — it is a different format, not a broken 2.0", () => {
  assert.match(refusal(enc(JSON.stringify({ asset: { version: "1.0" } }))), /only glTF 2\.x/);
  assert.match(refusal(glb(json(), 0, { version: 1 })), /only glTF 2\.0/);
});

test("⚠ JSON with no `asset.version` is refused — every glTF has one", () => {
  assert.match(refusal(enc(JSON.stringify({ nodes: [] }))), /asset\.version/);
});

test("⚠ a GLB with no JSON chunk is refused", () => {
  const head = new Uint8Array(12);
  const dv = new DataView(head.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, 12, true);
  assert.match(refusal(head), /no JSON chunk/);
});

test("⚠⚠ malformed JSON refuses rather than THROWING — every caller is a UI", () => {
  const r = readGltf(enc("{ this is not json"));
  assert.ok(!r.ok);
  assert.match(r.reason, /not readable as glTF/);
});

test("⚠ glTF 2.1 is accepted — the check is the MAJOR version", () => {
  // A minor bump is additive by the spec's own rules; refusing it would make
  // this reader go blind on files three.js reads fine.
  assert.equal(okRead(enc(JSON.stringify({ asset: { version: "2.1" } }))).version, "2.1");
});

test("`extensionsRequired` is surfaced, so the panel can say what a file demands", () => {
  const g = okRead(json({ extensionsRequired: ["KHR_materials_unlit"], extensionsUsed: ["KHR_materials_unlit"] }));
  assert.deepEqual(g.extensionsRequired, ["KHR_materials_unlit"]);
});

test("describeGltf names the container and the counts, and claims nothing about fidelity", () => {
  const line = describeGltf(okRead(glb(json(), 64)));
  assert.match(line, /^GLB · glTF 2\.0/);
  assert.match(line, /1 mesh · 1 primitive · 2 nodes/);
  assert.ok(!/loaded|rendered|success/i.test(line), "the sentence claims a render it cannot vouch for");
});

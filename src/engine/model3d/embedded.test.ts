import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { findEmbeddedModels } from "./embedded.ts";

/**
 * **glTF arriving inside a PDF** — the two STANDARD carriers, and nothing else.
 *
 * ⚠⚠ **The temptation this module was written to resist:** teaching the reader
 * to accept a `/3D` annotation whose `/3DD` stream claims `/Subtype /GLTF`.
 * ISO 32000-2 defines only PRC and U3D there, so such a file could only have
 * been written by us, and a test over it would prove our reader agrees with our
 * writer while calling itself interop — the limit `make-form-fixture.mjs`
 * already records about the form fixture. §H10.1 gives PRC/U3D a different
 * answer on purpose, and `glbFixture.test.ts` asserts the two rows stay apart.
 *
 * So a glTF rides the two ways a non-PDF asset ever does: a `/RichMedia`
 * annotation's `/Assets` name tree (`Feature_list.md:204`'s own construct) or a
 * document-level `/EmbeddedFiles` attachment.
 */

const enc = (s: string) => new TextEncoder().encode(s);
/** Bytes that are unmistakably not glTF — this module never parses them. */
const PAYLOAD = enc("GLB-PAYLOAD-STANDING-IN-FOR-A-MODEL");

/** A one-page PDF with `name` attached at document level. */
async function withAttachment(name: string, bytes = PAYLOAD): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  await doc.attach(bytes, name, { mimeType: "model/gltf-binary" });
  return doc.save();
}

test("an attached .glb is found, and its bytes come back verbatim", async () => {
  const [m, ...rest] = await findEmbeddedModels(await withAttachment("tower.glb"));
  assert.equal(rest.length, 0);
  assert.equal(m.name, "tower.glb");
  assert.equal(m.source, "attachment");
  assert.equal(m.page, null, "an attachment belongs to the document, not to a page");
  assert.equal(m.rect, null);
  assert.deepEqual([...m.bytes], [...PAYLOAD]);
});

test("a .gltf is found too — the format has two spellings", async () => {
  const [m] = await findEmbeddedModels(await withAttachment("tower.gltf"));
  assert.equal(m.name, "tower.gltf");
});

test("⚠ the extension match is CASE-INSENSITIVE — `.GLB` is the same format", async () => {
  const [m] = await findEmbeddedModels(await withAttachment("TOWER.GLB"));
  assert.equal(m?.name, "TOWER.GLB");
});

test("⚠⚠ THE CONTROL — an attachment that is not glTF is NOT offered as a model", async () => {
  // Without this, "we found a model" could be true of every attachment in every
  // document, and the panel would offer a spreadsheet to a 3D renderer.
  assert.deepEqual(await findEmbeddedModels(await withAttachment("schedule.xlsx")), []);
  assert.deepEqual(await findEmbeddedModels(await withAttachment("notes.txt")), []);
});

test("⚠ a name that merely CONTAINS `.glb` does not match — the extension is the end", async () => {
  assert.deepEqual(await findEmbeddedModels(await withAttachment("model.glb.zip")), []);
});

test("a document with no attachments at all yields nothing rather than throwing", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  assert.deepEqual(await findEmbeddedModels(await doc.save()), []);
});

test("⚠ bytes that are not a PDF yield nothing rather than throwing", async () => {
  // Every caller is a UI reacting to a file a user chose.
  assert.deepEqual(await findEmbeddedModels(enc("this is not a pdf")), []);
});

/* ── the /RichMedia half, built by hand ───────────────────────────────────── */

/**
 * A one-page PDF with a `/RichMedia` annotation carrying one asset.
 *
 * ⚠ Built with pdf-lib's object graph rather than by string surgery, so the
 * name tree really is a name tree and `nameTreePairs` has to walk it.
 */
async function withRichMedia(opts: {
  assetName: string;
  /** The filespec's `/F`, when it differs from the tree key. */
  fileName?: string;
  rect?: [number, number, number, number];
  /** Put the stream in `/UF` instead of `/F` — an alternate slot naming the same bytes. */
  altSlot?: boolean;
  hex?: boolean;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const streamRef = ctx.register(ctx.flateStream(PAYLOAD, { Type: "EmbeddedFile" }));
  const ef = opts.altSlot ? { UF: streamRef } : { F: streamRef };
  const spec = ctx.register(
    ctx.obj({ Type: "Filespec", F: PDFString.of(opts.fileName ?? opts.assetName), EF: ctx.obj(ef) }),
  );
  const key = opts.hex ? PDFHexString.fromText(opts.assetName) : PDFString.of(opts.assetName);
  const assets = ctx.register(ctx.obj({ Names: ctx.obj([key, spec]) }));
  const annot = ctx.register(
    ctx.obj({
      Type: "Annot",
      Subtype: "RichMedia",
      Rect: ctx.obj(opts.rect ?? [72, 396, 396, 720]),
      F: 4,
      RichMediaContent: ctx.obj({ Type: "RichMediaContent", Assets: assets }),
    }),
  );
  page.node.set(PDFName.of("Annots"), ctx.obj([annot]));
  return doc.save();
}

test("a /RichMedia asset is found, with its page and its rect", async () => {
  const [m, ...rest] = await findEmbeddedModels(await withRichMedia({ assetName: "frame.glb" }));
  assert.equal(rest.length, 0);
  assert.equal(m.name, "frame.glb");
  assert.equal(m.source, "richmedia");
  assert.equal(m.page, 0);
  assert.deepEqual(m.rect, { x: 72, y: 396, width: 324, height: 324 });
  assert.deepEqual([...m.bytes], [...PAYLOAD], "a flate-encoded stream must come back DECODED");
});

test("⚠⚠ a /Rect given CORNER-FIRST is normalised — the spec permits either order", async () => {
  // Taking [0],[1] as the origin puts the rect off the page with negative
  // extents, and §H10.2's whole contribution from the engine is that rect.
  const [m] = await findEmbeddedModels(await withRichMedia({ assetName: "a.glb", rect: [396, 720, 72, 396] }));
  assert.deepEqual(m.rect, { x: 72, y: 396, width: 324, height: 324 });
});

test("⚠ the filespec's own /F wins over the tree key — a viewer shows the file's name", async () => {
  const [m] = await findEmbeddedModels(await withRichMedia({ assetName: "asset-1", fileName: "tower.glb" }));
  assert.equal(m.name, "tower.glb");
});

test("⚠ a hex-encoded tree key is read — name-tree keys are strings, and may be hex", async () => {
  const [m] = await findEmbeddedModels(await withRichMedia({ assetName: "frame.glb", hex: true }));
  assert.equal(m?.name, "frame.glb");
});

test("⚠⚠ the stream in /UF is found — reading only /F reports a model as ABSENT", async () => {
  // `nameTree.ts` learned this the hard way; the slot list is copied from it.
  const [m] = await findEmbeddedModels(await withRichMedia({ assetName: "frame.glb", altSlot: true }));
  assert.equal(m?.name, "frame.glb");
  assert.deepEqual([...(m?.bytes ?? [])], [...PAYLOAD]);
});

test("⚠ a /RichMedia asset that is not glTF is ignored — the control for that half too", async () => {
  assert.deepEqual(await findEmbeddedModels(await withRichMedia({ assetName: "clip.mp4" })), []);
});

test("both carriers are found in ONE document, and are labelled apart", async () => {
  const base = await withRichMedia({ assetName: "frame.glb" });
  const doc = await PDFDocument.load(base);
  await doc.attach(PAYLOAD, "tower.glb", { mimeType: "model/gltf-binary" });
  const found = await findEmbeddedModels(await doc.save());
  assert.deepEqual(
    found.map((f) => [f.name, f.source]).sort(),
    [
      ["frame.glb", "richmedia"],
      ["tower.glb", "attachment"],
    ].sort(),
  );
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { checkFixture, U3D_HEADER_BYTES } from "../../../tools/make-u3d-fixture.mjs";
import { MODEL3D_PDF, MODEL_GLB, MODEL_IFC, MODEL_U3D, SAMPLE } from "../testing/fixtures.ts";
import { find3DAnnotations, model3DStreams } from "../documents/model3d.ts";
import { findEmbeddedModels } from "./embedded.ts";
import { readGltf } from "./gltf.ts";
import { find3DWindows, model3DWindowMarkups } from "./window.ts";
import { classifyModel, create3DPdf, embed3DContent, ENCRYPTED_NO_WRITE, IFC_NO_3D_PDF } from "./embed.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { encryptPdfBytes } from "../security/encryptPdf.ts";

/**
 * **`Feature_list.md:354`'s ADD half and `:420`'s tractable half.**
 *
 * ## ⚠⚠⚠ WHAT THIS FILE PROVES AND WHAT IT CANNOT
 *
 * It proves the **carriage**: that a model handed to `embed3DContent` reaches
 * the saved PDF unchanged, inside the dictionary ISO 32000-1 §13.6.2 specifies,
 * and that our own readers find it again. `embed.safety.test.ts` proves the
 * other half — that the document it went into is undamaged — and does so with a
 * parser that is not ours.
 *
 * ⚠⚠ It proves **nothing about rendering**. `fixtures/model-header.u3d` is a
 * U3D file header with no mesh in it, because writing a renderable U3D needs a
 * U3D ENCODER and §H10.1 rules that out. A green run here is not evidence that
 * Acrobat draws anything, and the day somebody quotes it as such is the day this
 * becomes the Flag failure all over again.
 *
 * ## ⚠⚠ THE SCOPE CLAIM, STATED WHERE IT IS TESTED
 *
 * `:420` — *"3D PDF files can be created from **U3D and IFC** files"* — is
 * **satisfied for U3D and NOT for IFC**. The IFC half is not deferred out of
 * laziness: ISO 32000 defines only PRC and U3D as 3D payloads, so it means
 * converting IFC geometry into U3D, which needs the CSG-boolean geometry reader
 * §H10.1a costs at multi-month AND a U3D encoder that does not exist here.
 * {@link IFC_NO_3D_PDF} is that refusal, and the test below is what stops it
 * quietly becoming a silent no-op.
 */

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const ab = (b: Uint8Array): ArrayBuffer =>
  b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const bytesOf = (p: string) => new Uint8Array(readFileSync(p));

/** A window placed somewhere unambiguous, so a wrong rect cannot look right. */
const PLACE = { page: 0, x: 90, y: 140, width: 260, height: 190 };

/* ── the fixture itself ────────────────────────────────────────────────────── */

test("⚠⚠ the U3D fixture is what its generator says it is, and is on disk unchanged", () => {
  const problems = checkFixture();
  assert.deepEqual(problems, [], `the generator's own checks failed:\n  ${problems.join("\n  ")}`);
  assert.equal(
    sha(bytesOf(MODEL_U3D)),
    sha(U3D_HEADER_BYTES),
    `${MODEL_U3D} has drifted from tools/make-u3d-fixture.mjs — regenerate it`,
  );
});

/* ── classification ────────────────────────────────────────────────────────── */

test("⚠ a model is classified by its MAGIC, not by the name someone typed", () => {
  const u3d = bytesOf(MODEL_U3D);
  const glb = bytesOf(MODEL_GLB);
  const ifc = bytesOf(MODEL_IFC);

  assert.equal(classifyModel("model-header.u3d", u3d).format, "u3d");
  assert.equal(classifyModel("model-frame.glb", glb).format, "glb");
  assert.equal(classifyModel("model-building.ifc", ifc).format, "ifc");

  // ⚠ THE CONTROL that makes the claim mean something: rename each one and the
  // answer must not move. A classifier reading the extension would follow.
  assert.equal(classifyModel("actually-a-u3d.glb", u3d).format, "u3d");
  assert.equal(classifyModel("actually-a-glb.u3d", glb).format, "glb");
  assert.equal(classifyModel("actually-an-ifc.u3d", ifc).format, "ifc");

  // …and the disagreement is REPORTED rather than swallowed.
  const lied = classifyModel("actually-a-u3d.glb", u3d);
  assert.equal(lied.warnings.length, 1, "a magic/extension mismatch must be said out loud");
  assert.match(lied.warnings[0], /U3D/);
});

test("⚠ the two carriers are chosen by format, and a glTF never gets a /3D annotation", () => {
  // ⚠⚠ `cf50f2ae`'s decision, pinned: ISO 32000-2 defines ONLY PRC and U3D for
  // `/3D`, so a `/3D` whose `/3DD` claimed `/Subtype /GLTF` would be a file only
  // we could have written and then called interop.
  assert.equal(classifyModel("a.u3d", bytesOf(MODEL_U3D)).carrier, "3D");
  assert.equal(classifyModel("a.glb", bytesOf(MODEL_GLB)).carrier, "RichMedia");
  assert.equal(classifyModel("a.gltf", new TextEncoder().encode('  {"asset":{}}')).carrier, "RichMedia");
  assert.equal(classifyModel("a.prc", new Uint8Array([0x50, 0x52, 0x43, 1, 2, 3])).carrier, "3D");
});

test("⚠⚠ an IFC is REFUSED with the reason, and the reason is the one the panel shows", () => {
  const k = classifyModel("model-building.ifc", bytesOf(MODEL_IFC));
  assert.equal(k.carrier, null, "an IFC must not be given a carrier — there is no IFC payload in ISO 32000");
  assert.equal(k.refusal, IFC_NO_3D_PDF, "the refusal must be the single shared sentence, not a private copy");
  // The two facts that make it a refusal rather than a shrug.
  assert.match(k.refusal!, /PRC and U3D/, "the reason must name what ISO 32000 actually defines");
  assert.match(k.refusal!, /U3D encoder/, "the reason must name the missing half: nothing here WRITES U3D");
});

test("⚠ nonsense, and an empty file, are refused by name rather than embedded", async () => {
  const junk = classifyModel("notes.txt", new TextEncoder().encode("hello"));
  assert.equal(junk.carrier, null);
  assert.match(junk.refusal!, /U3D, PRC, GLB and glTF/);
  assert.equal(classifyModel("empty.u3d", new Uint8Array(0)).carrier, null);

  await assert.rejects(
    () => embed3DContent(ab(bytesOf(SAMPLE)), { fileName: "notes.txt", bytes: new TextEncoder().encode("x") }, PLACE),
    /not a 3D model/,
  );
});

/* ── :354 — adding to an existing PDF ──────────────────────────────────────── */

test("⚠⚠ a U3D embeds as a /3D annotation and the bytes arrive VERBATIM", async () => {
  const u3d = bytesOf(MODEL_U3D);
  const r = await embed3DContent(ab(bytesOf(SAMPLE)), { fileName: "model-header.u3d", bytes: u3d }, PLACE);

  assert.equal(r.carrier, "3D");
  assert.equal(r.format, "u3d");

  // Our own reader: the annotation exists and names the format.
  const annots = await find3DAnnotations(ab(r.bytes));
  assert.equal(annots.length, 1, "exactly one /3D annotation should have been added");
  assert.equal(annots[0].format, "U3D", "the /3DD stream's /Subtype must say U3D");
  assert.equal(annots[0].name, r.name, "the minted /NM must be the one reported back");
  assert.ok(annots[0].hasPoster, "a window with no /AP is invisible in every viewer that cannot draw 3D");

  // ⚠⚠ THE VERBATIM CLAIM, AND IT IS NOT A DECODER TALKING TO AN ENCODER: the
  // input bytes must appear in the output as one contiguous run. A re-encoded,
  // recompressed or re-chunked stream fails this while round-tripping perfectly
  // through our own reader.
  assert.ok(indexOfBytes(r.bytes, u3d) >= 0, "the U3D payload is not in the saved file verbatim");

  // …and the stream reader agrees about the hash, which is the §H10.4 measure.
  const streams = await model3DStreams(ab(r.bytes));
  assert.deepEqual([...streams.values()].map(sha), [sha(u3d)]);
});

test("⚠⚠ a GLB embeds as /RichMedia, and `readGltf` reads it back out of the PDF", async () => {
  const glb = bytesOf(MODEL_GLB);
  const r = await embed3DContent(ab(bytesOf(SAMPLE)), { fileName: "model-frame.glb", bytes: glb }, PLACE);
  assert.equal(r.carrier, "RichMedia");

  // ⚠ Read back through the PRODUCT's path — `embedded.ts` is what the Model
  // panel calls — rather than by looking for the bytes we just wrote. A writer
  // agreeing with itself is the failure mode this repo keeps naming.
  const found = await findEmbeddedModels(r.bytes);
  assert.equal(found.length, 1, "the /RichMedia asset name tree must be readable by our own reader");
  assert.equal(found[0].name, "model-frame.glb");
  assert.equal(found[0].source, "richmedia");
  assert.equal(sha(found[0].bytes), sha(glb), "the glTF must come back byte-identical");

  // And it is still a glTF once it is out — the third instrument.
  const parsed = readGltf(found[0].bytes);
  assert.ok(parsed.ok, `the embedded GLB no longer parses: ${parsed.ok ? "" : parsed.reason}`);
  assert.ok(parsed.ok && parsed.roots.length, "the node tree is empty — the container survived but the JSON did not");

  assert.ok(indexOfBytes(r.bytes, glb) >= 0, "the GLB is not in the saved file verbatim");
});

test("⚠⚠ the new window is IMMEDIATELY movable — :354's two clauses meet here", async () => {
  /**
   * The clause is one sentence — *"Adds 3D content to an existing PDF **and**
   * enables resizing and moving existing 3D model windows"* — so an added window
   * that the move/resize half cannot see would satisfy neither half honestly.
   * That requires an `/NM`, which is the only identity `window.ts` writes back
   * to, and a rect that lands where it was asked for.
   */
  const r = await embed3DContent(
    ab(bytesOf(SAMPLE)),
    { fileName: "model-header.u3d", bytes: bytesOf(MODEL_U3D) },
    PLACE,
  );
  const windows = await find3DWindows(r.bytes);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].name, r.name, "no /NM means the window is reported but NOT movable");
  assert.deepEqual(
    windows[0].rect,
    { x: PLACE.x, y: PLACE.y, width: PLACE.width, height: PLACE.height },
    "the window did not land where it was placed — canonical→user went wrong",
  );

  const markups = model3DWindowMarkups(windows);
  assert.equal(markups.length, 1, "an addressable window must become a markup, or it cannot be dragged");

  // Now drag it and save through the ORDINARY export path, which is where the
  // two file-destroying locks live (`window.export.test.ts`).
  const moved = markups.map((m) => ({ ...m, x: 40, y: 40, width: 120, height: 100 }));
  const out = await exportAnnotatedPdf(ab(r.bytes), moved);
  const after = await find3DWindows(out);
  assert.equal(after.length, 1, "the window we added must survive an ordinary save");
  assert.deepEqual(after[0].rect, { x: 40, y: 40, width: 120, height: 100 });

  // …with the model still byte-identical. §H10.4's retain proof over a model we
  // wrote ourselves, which is the case it never had before.
  const streams = await model3DStreams(ab(out));
  assert.deepEqual([...streams.values()].map(sha), [sha(bytesOf(MODEL_U3D))]);
});

test("⚠⚠ two models of the SAME KIND on one page get two distinct /NM values", async () => {
  /**
   * ⚠⚠ **This test used to embed a U3D and then a GLB, and a mutation walked
   * straight through it.** Measured 2026-09-19: replacing `uniqueName`'s body
   * with `return `${base}-1`` left it GREEN, because the two carriers use
   * different name bases (`3dmodel-` and `richmedia-`) and so could not collide
   * however broken the minting was. **The test was asking a question whose
   * answer did not depend on the code it named.** Two U3Ds is the case that
   * actually exercises it.
   */
  let pdf = ab(bytesOf(SAMPLE));
  const a = await embed3DContent(pdf, { fileName: "a.u3d", bytes: bytesOf(MODEL_U3D) }, PLACE);
  pdf = ab(a.bytes);
  const b = await embed3DContent(pdf, { fileName: "b.u3d", bytes: bytesOf(MODEL_U3D) }, { ...PLACE, y: 400 });
  assert.notEqual(a.name, b.name, "a colliding /NM makes one window address the other's annotation");
  const windows = await find3DWindows(b.bytes);
  assert.equal(windows.length, 2);
  assert.equal(new Set(windows.map((w) => w.name)).size, 2, `both windows answer to ${a.name}`);

  // …and the mixed-carrier case still works, which is what the old version of
  // this test was actually measuring. Kept, and no longer mistaken for the above.
  const c = await embed3DContent(ab(b.bytes), { fileName: "c.glb", bytes: bytesOf(MODEL_GLB) }, { ...PLACE, y: 600, height: 100 });
  assert.equal(new Set((await find3DWindows(c.bytes)).map((w) => w.name)).size, 3);
});

test("⚠⚠ an /NM already in the document is never re-used — the fixture has two", async () => {
  // `model3d.pdf` carries `richmedia-1` and `u3d-1`. A minted name colliding
  // with one of those would make `applyModel3DWindows` move the WRONG window.
  const r = await embed3DContent(
    ab(bytesOf(MODEL3D_PDF)),
    { fileName: "new.u3d", bytes: bytesOf(MODEL_U3D) },
    { page: 0, x: 400, y: 60, width: 150, height: 150 },
  );
  const names = (await find3DWindows(r.bytes)).map((w) => w.name);
  assert.equal(names.length, 3, "the two existing windows plus the new one");
  assert.equal(new Set(names).size, 3, `a name collided: ${names.join(", ")}`);
  assert.ok(names.includes("richmedia-1") && names.includes("u3d-1"));

  // ⚠ And a SECOND add of the same kind, which is the case a constant minter
  // survives — see the test above for the mutation that found that gap.
  const r2 = await embed3DContent(
    ab(r.bytes),
    { fileName: "newer.u3d", bytes: bytesOf(MODEL_U3D) },
    { page: 0, x: 400, y: 240, width: 150, height: 150 },
  );
  const names2 = (await find3DWindows(r2.bytes)).map((w) => w.name);
  assert.equal(new Set(names2).size, 4, `a name collided on the second add: ${names2.join(", ")}`);
});

test("⚠ a page that does not exist, and a rectangle with no area, are refused", async () => {
  const model = { fileName: "m.u3d", bytes: bytesOf(MODEL_U3D) };
  await assert.rejects(() => embed3DContent(ab(bytesOf(SAMPLE)), model, { ...PLACE, page: 99 }), /No page 100/);
  await assert.rejects(() => embed3DContent(ab(bytesOf(SAMPLE)), model, { ...PLACE, width: 0 }), /area/);
  await assert.rejects(() => embed3DContent(ab(bytesOf(SAMPLE)), model, { ...PLACE, height: -5 }), /area/);
});

test("⚠⚠ an ENCRYPTED document is refused, not silently re-written as plaintext", async () => {
  /**
   * ⚠⚠⚠ This is the one refusal whose absence destroys a file rather than
   * annoying somebody. pdf-lib does not decrypt: loaded with `ignoreEncryption`
   * and saved, it writes fresh plaintext object headers over ciphertext bodies
   * and the result opens nowhere. The readers under `model3d/` all pass that
   * flag and then bail on `doc.isEncrypted`; the WRITER must not pass it at all.
   */
  const src = await PDFDocument.create();
  src.addPage([200, 200]);
  const plain = await src.save();
  const enc = await encryptPdfBytes(ab(plain), { ownerPassword: "o", userPassword: "u" });
  // ⚠ The control: the SAME document unencrypted goes through. Without it this
  // would pass on any rejection at all, including one from a broken fixture.
  await embed3DContent(ab(plain), { fileName: "m.u3d", bytes: bytesOf(MODEL_U3D) }, { ...PLACE, x: 10, y: 10, width: 80, height: 80 });
  // ⚠⚠ THE EXACT SENTENCE, not `/encrypted/i`. Measured 2026-09-19: with the
  // regex, setting `ignoreEncryption: true` in the writer left this test GREEN —
  // `assertNotSigned` threw pdf-lib's own message first, which also matches
  // /encrypted/i and which tells the user to pass the very flag that destroys
  // the file. A regex could not tell our guard from somebody else's accident.
  await assert.rejects(
    () => embed3DContent(ab(enc), { fileName: "m.u3d", bytes: bytesOf(MODEL_U3D) }, { ...PLACE, x: 10, y: 10, width: 80, height: 80 }),
    (e: Error) => {
      assert.equal(e.message, ENCRYPTED_NO_WRITE);
      return true;
    },
  );
});

/* ── :420 — creating a 3D PDF ──────────────────────────────────────────────── */

test("⚠⚠ :420 for U3D — a 3D PDF is CREATED from a U3D file", async () => {
  const u3d = bytesOf(MODEL_U3D);
  const r = await create3DPdf({ fileName: "model-header.u3d", bytes: u3d });
  assert.equal(r.carrier, "3D");

  const doc = await PDFDocument.load(ab(r.bytes));
  assert.equal(doc.getPageCount(), 1);
  const page = doc.getPage(0);
  assert.deepEqual([page.getWidth(), page.getHeight()], [612, 792], "the default page is US Letter");

  const annots = await find3DAnnotations(ab(r.bytes));
  assert.equal(annots.length, 1);
  assert.equal(annots[0].format, "U3D");
  assert.deepEqual([...(await model3DStreams(ab(r.bytes))).values()].map(sha), [sha(u3d)]);

  // ⚠ The window must be inset, or its grips are unreachable on the edges it
  // touches and `:354`'s move/resize half is dead on a file we just wrote.
  const w = (await find3DWindows(r.bytes))[0];
  assert.ok(w.rect && w.rect.x > 0 && w.rect.y > 0, "a full-bleed window cannot be grabbed by its grips");
  assert.ok(w.rect!.x + w.rect!.width < 612);
});

test("⚠⚠⚠ :420 for IFC — REFUSED, and this test is what stops it becoming a fake", async () => {
  /**
   * ⚠⚠ If someone later "finishes" `:420` by writing an IFC's bytes into a
   * `/3D` stream and calling its `/Subtype` `/U3D`, every other test in this
   * file still passes: the carriage works, the bytes round-trip, the annotation
   * is well formed. The file would simply be a lie. This is the assertion that
   * catches it, and it is the reason the refusal is a value and not a comment.
   */
  await assert.rejects(
    () => create3DPdf({ fileName: "model-building.ifc", bytes: bytesOf(MODEL_IFC) }),
    (e: Error) => {
      assert.equal(e.message, IFC_NO_3D_PDF);
      return true;
    },
  );
  await assert.rejects(
    () =>
      embed3DContent(ab(bytesOf(SAMPLE)), { fileName: "model-building.ifc", bytes: bytesOf(MODEL_IFC) }, PLACE),
    (e: Error) => {
      assert.equal(e.message, IFC_NO_3D_PDF);
      return true;
    },
  );

  // ⚠ And renaming it does not get it past — the magic is what decides.
  await assert.rejects(
    () => create3DPdf({ fileName: "model-building.u3d", bytes: bytesOf(MODEL_IFC) }),
    /ISO 32000/,
  );
});

test("⚠ :420's glTF path exists too, and it is EXTRA rather than parity", async () => {
  // Owner, 2026-09-19: Redline may go beyond the reference editor's features — exceeding the
  // list is free, substituting for it is not. So this does not discharge `:420`
  // and the test says so in its own name.
  const r = await create3DPdf({ fileName: "model-frame.glb", bytes: bytesOf(MODEL_GLB) });
  const found = await findEmbeddedModels(r.bytes);
  assert.equal(found.length, 1);
  assert.equal(sha(found[0].bytes), sha(bytesOf(MODEL_GLB)));
});

/* ── helpers ───────────────────────────────────────────────────────────────── */

/**
 * Where `needle` starts inside `hay`, or -1.
 *
 * ⚠ Written out rather than using `Buffer.includes`, because the point is a
 * CONTIGUOUS run: `indexOf` on a `Buffer` view of a `Uint8Array` would do the
 * same job, but spelling it here makes it obvious that nothing is being decoded.
 */
function indexOfBytes(hay: Uint8Array, needle: Uint8Array): number {
  if (!needle.length || needle.length > hay.length) return -1;
  outer: for (let i = 0; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

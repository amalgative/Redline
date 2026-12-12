import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import { applyModel3DWindows, find3DWindows, model3DWindowMarkups } from "./window.ts";
import { MODEL3D_PDF } from "../testing/fixtures.ts";
import { encryptedPdfForTest } from "../documents/encryptedFixture.ts";
import type { Model3DMarkup } from "../scene/markup.ts";

/**
 * **`Feature_list.md:354`, second clause** — *"enables resizing and moving
 * existing 3D model windows on the PDF"*. This file owns the engine half: where
 * a window is, in the space markups are authored in, and what happens when one
 * is written back.
 *
 * ⚠⚠ **The canonical↔user conversion is the part with a history.**
 * `pageTransform.ts`'s own header records that the two spaces coincide only on
 * an unrotated, origin-CropBox page — *"which is every sample in `fixtures/`,
 * which is exactly why this mismatch went unnoticed"*. The committed fixture is
 * one of those pages, so it can only ever prove the easy case. The synthesized
 * cropped and rotated pages below are here because the fixture structurally
 * cannot fail that way.
 */

const FIXTURE = () => readFileSync(MODEL3D_PDF);

/* ── The committed fixture ─────────────────────────────────────────────────── */

test("both of the fixture's 3D windows are found, with the rects the generator wrote", async () => {
  const found = await find3DWindows(FIXTURE());
  assert.equal(found.length, 2, "the fixture carries exactly one /RichMedia and one /3D window");

  const rich = found.find((w) => w.carrier === "RichMedia");
  const u3d = found.find((w) => w.carrier === "3D");
  assert.ok(rich && u3d, "both carriers must be recognised — a window is movable whether or not its model can be drawn");

  // `make-glb-fixture.mjs` writes /Rect [72 396 396 720] and [72 72 396 360].
  assert.deepEqual(rich.rect, { x: 72, y: 396, width: 324, height: 324 });
  assert.deepEqual(u3d.rect, { x: 72, y: 72, width: 324, height: 288 });
  assert.equal(rich.name, "richmedia-1");
  assert.equal(u3d.name, "u3d-1");
  assert.equal(rich.page, 0);
});

test("⚠ a /3D window is addressable too — the clause is about the WINDOW, not the mesh", async () => {
  const markups = model3DWindowMarkups(await find3DWindows(FIXTURE()));
  assert.deepEqual(markups.map((m) => m.id).sort(), ["richmedia-1", "u3d-1"]);
  // §H10.1 refuses to RENDER the U3D. That is a decision about pixels, and it
  // must not leak into whether the frame can be moved — a user who cannot draw
  // a model can still need it somewhere else on the sheet.
  const u3d = markups.find((m) => m.id === "u3d-1")!;
  assert.equal(u3d.carrier, "3D");
  assert.equal(u3d.type, "model3d");
  assert.equal(u3d.locked, false, "a locked window cannot be dragged, which is the whole clause");
});

test("the markup's id IS the annotation's /NM — the identity the writeback addresses", async () => {
  const [m] = model3DWindowMarkups(await find3DWindows(FIXTURE()));
  assert.ok(m.id.length > 0);
  // R4: not a minted id. A minted one would move a window nobody could find again.
  const raw = FIXTURE().toString("latin1");
  assert.ok(raw.includes(`/NM (${m.id})`), "the id must be spelled in the file as an /NM");
});

/* ── Honest degrade: a window with no identity ─────────────────────────────── */

/** A one-page PDF carrying one `/RichMedia` annotation, optionally named. */
async function onePage(opts: {
  name?: string;
  rect?: [number, number, number, number];
  cropBox?: [number, number, number, number];
  rotate?: number;
}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  if (opts.cropBox) page.setCropBox(opts.cropBox[0], opts.cropBox[1], opts.cropBox[2] - opts.cropBox[0], opts.cropBox[3] - opts.cropBox[1]);
  if (opts.rotate) page.setRotation({ type: "degrees", angle: opts.rotate } as never);
  const r = opts.rect ?? [100, 200, 300, 500];
  const entries: Record<string, unknown> = {
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("RichMedia"),
    Rect: doc.context.obj(r.map((n) => PDFNumber.of(n))),
  };
  if (opts.name) entries.NM = PDFString.of(opts.name);
  const ref = doc.context.register(doc.context.obj(entries as never));
  page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  return doc.save();
}

test("⚠⚠ a window with NO /NM is REPORTED but yields no markup — it cannot be written back", async () => {
  const found = await find3DWindows(await onePage({}));
  assert.equal(found.length, 1, "it is still found: the panel has to be able to say it is there");
  assert.equal(found[0].name, null);

  assert.deepEqual(
    model3DWindowMarkups(found),
    [],
    "…but it must not become a draggable markup: an edit that cannot be saved is worse than a frame that does not move",
  );
});

test("⚠ and a window with an /NM but no /Rect yields nothing either", async () => {
  const doc = await PDFDocument.load(await onePage({ name: "w1" }));
  const page = doc.getPages()[0];
  const arr = page.node.lookup(PDFName.of("Annots"), PDFArray);
  arr.lookup(0, PDFDict).delete(PDFName.of("Rect"));
  const found = await find3DWindows(await doc.save());
  assert.equal(found[0].rect, null);
  assert.deepEqual(model3DWindowMarkups(found), []);
});

/* ── ⚠⚠ The CropBox / rotation trap ────────────────────────────────────────── */

test("⚠⚠⚠ a NON-ORIGIN CROPBOX shifts the canonical rect — the trap the fixture cannot catch", async () => {
  // Same /Rect, two pages: one origin-CropBox, one offset by (50, 30).
  const plain = await find3DWindows(await onePage({ name: "w", rect: [100, 200, 300, 500] }));
  const cropped = await find3DWindows(
    await onePage({ name: "w", rect: [100, 200, 300, 500], cropBox: [50, 30, 562, 762] }),
  );
  assert.deepEqual(plain[0].rect, { x: 100, y: 200, width: 200, height: 300 });
  assert.deepEqual(
    cropped[0].rect,
    { x: 50, y: 170, width: 200, height: 300 },
    "canonical (0,0) is the CropBox corner — the same /Rect is a DIFFERENT canonical rect",
  );
  assert.notDeepEqual(plain[0].rect, cropped[0].rect, "if these agree the conversion is not happening at all");
});

test("⚠⚠ canonical → user → canonical is the identity, on cropped and rotated pages alike", async () => {
  for (const page of [
    { label: "plain", opts: {} },
    { label: "cropped", opts: { cropBox: [50, 30, 562, 762] as [number, number, number, number] } },
    { label: "rotated 90", opts: { rotate: 90 } },
    { label: "rotated 270 + cropped", opts: { rotate: 270, cropBox: [12, 20, 600, 780] as [number, number, number, number] } },
  ]) {
    const bytes = await onePage({ name: "w", rect: [100, 200, 300, 500], ...page.opts });
    const before = (await find3DWindows(bytes))[0].rect!;

    // Move it, write it back, read it again. A conversion that is wrong in one
    // direction only shows up here and nowhere else.
    const doc = await PDFDocument.load(bytes);
    const moved: Model3DMarkup = {
      ...model3DWindowMarkups(await find3DWindows(bytes))[0],
      x: before.x + 17,
      y: before.y + 23,
      width: before.width + 11,
      height: before.height - 9,
    };
    assert.equal(applyModel3DWindows(doc, [moved]), 1, `${page.label}: nothing was applied`);
    const after = (await find3DWindows(await doc.save()))[0].rect!;

    for (const k of ["x", "y", "width", "height"] as const) {
      assert.ok(
        Math.abs(after[k] - moved[k === "width" ? "width" : k === "height" ? "height" : k]) < 1e-6,
        `${page.label}: ${k} came back as ${after[k]}, expected ${moved[k]}`,
      );
    }
  }
});

test("a /Rect written corner-reversed still reads as a positive box", async () => {
  // ISO 32000-2 does not require lower-left first, and `annotRect` normalises.
  const found = await find3DWindows(await onePage({ name: "w", rect: [300, 500, 100, 200] }));
  assert.deepEqual(found[0].rect, { x: 100, y: 200, width: 200, height: 300 });
});

/* ── The writeback ─────────────────────────────────────────────────────────── */

test("⚠⚠⚠ a writeback sets /Rect and NOTHING ELSE — §H10.4's retain proof under a move", async () => {
  const doc = await PDFDocument.load(FIXTURE());
  const annot = () => {
    for (const page of doc.getPages()) {
      const arr = page.node.lookup(PDFName.of("Annots"), PDFArray);
      for (let i = 0; i < arr.size(); i++) {
        const d = arr.lookup(i, PDFDict);
        if (String(d.get(PDFName.of("NM"))) === "(u3d-1)") return d;
      }
    }
    throw new Error("u3d-1 not found");
  };

  const keysBefore = annot().keys().map(String).sort();
  const ddBefore = String(annot().get(PDFName.of("3DD")));
  const dvBefore = String(annot().get(PDFName.of("3DV")));

  const window = model3DWindowMarkups(await find3DWindows(FIXTURE())).find((m) => m.id === "u3d-1")!;
  assert.equal(applyModel3DWindows(doc, [{ ...window, x: 200, y: 150, width: 100, height: 80 }]), 1);

  assert.deepEqual(annot().keys().map(String).sort(), keysBefore, "the key SET must be unchanged — no key added, none removed");
  assert.equal(String(annot().get(PDFName.of("3DD"))), ddBefore, "the model stream reference must be untouched");
  assert.equal(String(annot().get(PDFName.of("3DV"))), dvBefore, "the default view must be untouched");

  const rect = annot().lookup(PDFName.of("Rect"), PDFArray);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => Number(String(rect.get(i)))),
    [200, 150, 300, 230],
    "and /Rect IS the thing that changed",
  );
});

test("⚠ a window whose annotation has gone is skipped, not re-created", async () => {
  const doc = await PDFDocument.load(FIXTURE());
  const ghost: Model3DMarkup = {
    ...model3DWindowMarkups(await find3DWindows(FIXTURE()))[0],
    id: "a-window-a-third-party-deleted",
  };
  assert.equal(applyModel3DWindows(doc, [ghost]), 0);
  // Re-creating it would resurrect a frame with no model behind it.
  assert.equal((await find3DWindows(await doc.save())).length, 2, "no window may be invented");
});

test("⚠ the writeback never matches a NON-window annotation that happens to share an /NM", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const square = doc.context.register(
    doc.context.obj({
      Type: PDFName.of("Annot"),
      Subtype: PDFName.of("Square"),
      NM: PDFString.of("shared"),
      Rect: doc.context.obj([10, 10, 20, 20].map((n) => PDFNumber.of(n))),
    } as never),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj([square]));

  const pretender = {
    id: "shared", type: "model3d", carrier: "RichMedia", page: 0,
    x: 100, y: 100, width: 50, height: 50, layerId: null,
    strokeColor: "#000", strokeWidth: 1, strokeOpacity: 1, fillColor: null,
    fillOpacity: 0, lineStyle: "solid", author: "t", createdAt: 0, subject: "3D Model",
  } as Model3DMarkup;

  assert.equal(applyModel3DWindows(doc, [pretender]), 0, "a /Square is not a model window and must not be moved");
  const rect = page.node.lookup(PDFName.of("Annots"), PDFArray).lookup(0, PDFDict).lookup(PDFName.of("Rect"), PDFArray);
  assert.equal(Number(String(rect.get(0))), 10, "the square's own rect must be untouched");
});

/* ── Never throws ──────────────────────────────────────────────────────────── */

test("a document that will not parse yields an empty list rather than an exception", async () => {
  assert.deepEqual(await find3DWindows(new TextEncoder().encode("not a pdf at all")), []);
});

test("⚠ an ENCRYPTED document yields an empty list — not a wrong one", async () => {
  // pdf-lib does not decrypt, so its annotation dictionaries cannot be trusted:
  // what it hands back would be ciphertext read as structure. `embedded.ts`
  // takes the same exit for the same reason.
  // ⚠ GENERATED rather than read from `fixtures/` — `fixtures.ts` carries no
  // constant for an encrypted file, and `fixtureHygiene`'s gate is right that a
  // hard-coded path is the wrong way to get one.
  assert.deepEqual(await find3DWindows(encryptedPdfForTest("open-me")), []);
});

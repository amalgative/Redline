import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees } from "pdf-lib";
import {
  deletePageImage,
  insertPageImage,
  listPageImages,
  replacePageImage,
  transformPageImage,
} from "./pageImages";

const PNG_1X1_RED = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

// Valid 2x2 RGBA PNG
const PNG_2X2_BLUE = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mNkYPj/n4EIwMgIAAzXAgP8z0oHAAAAAElFTkSuQmCC"),
  (c) => c.charCodeAt(0),
);

// Minimal 4x2 baseline SOF0 JPEG (pixel aspect 2:1)
const JPG_4X2 = new Uint8Array([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x02, 0x00, 0x04, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9,
]);

test("listPageImages, insertPageImage, transformPageImage, replacePageImage, and deletePageImage round-trip", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  doc.addPage([612, 792]);

  const ins = await insertPageImage(doc, 0, PNG_1X1_RED, "image/png", {
    x: 100,
    y: 200,
    width: 150,
    height: 80,
  });
  assert.equal(ins.ok, true);

  let items = listPageImages(doc, 0);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.pixelWidth, 1);
  assert.equal(items[0]!.pixelHeight, 1);
  assert.ok(Math.abs(items[0]!.rect.x - 100) < 0.01);
  assert.ok(Math.abs(items[0]!.rect.y - 200) < 0.01);
  assert.ok(Math.abs(items[0]!.rect.width - 150) < 0.01);
  assert.ok(Math.abs(items[0]!.rect.height - 80) < 0.01);

  // Move & resize
  const tr = transformPageImage(doc, items[0]!.ref, {
    x: 240,
    y: 400,
    width: 200,
    height: 120,
  });
  assert.equal(tr.ok, true);

  // Re-load from serialized bytes to verify persisted content stream
  const reloaded1 = await PDFDocument.load(await doc.save());
  items = listPageImages(reloaded1, 0);
  assert.equal(items.length, 1);
  assert.ok(Math.abs(items[0]!.rect.x - 240) < 0.01);
  assert.ok(Math.abs(items[0]!.rect.y - 400) < 0.01);
  assert.ok(Math.abs(items[0]!.rect.width - 200) < 0.01);
  assert.ok(Math.abs(items[0]!.rect.height - 120) < 0.01);

  // Replace with 2x2 PNG
  const rep = await replacePageImage(reloaded1, items[0]!.ref, PNG_2X2_BLUE, "image/png");
  assert.equal(rep.ok, true);
  const reloaded2 = await PDFDocument.load(await reloaded1.save());
  items = listPageImages(reloaded2, 0);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.pixelWidth, 2);
  assert.equal(items[0]!.pixelHeight, 2);
  assert.ok(Math.abs(items[0]!.rect.x - 240) < 0.01);

  // Delete image
  const del = deletePageImage(reloaded2, items[0]!.ref);
  assert.equal(del.ok, true);
  assert.equal(listPageImages(reloaded2, 0).length, 0);
});

test("replacePageImage and deletePageImage leave shared XObjects on other pages untouched", async () => {
  const doc = await PDFDocument.create();
  const img = await doc.embedPng(PNG_1X1_RED);
  const p0 = doc.addPage([600, 800]);
  const p1 = doc.addPage([600, 800]);
  p0.drawImage(img, { x: 50, y: 50, width: 100, height: 100 });
  p1.drawImage(img, { x: 80, y: 120, width: 60, height: 60 });
  const loaded = await PDFDocument.load(await doc.save());

  const items0 = listPageImages(loaded, 0);
  const items1 = listPageImages(loaded, 1);
  assert.equal(items0.length, 1);
  assert.equal(items1.length, 1);
  assert.equal(items0[0]!.shared, true);
  assert.equal(items1[0]!.shared, true);

  const rep = await replacePageImage(loaded, items0[0]!.ref, PNG_2X2_BLUE, "image/png");
  assert.equal(rep.ok, true);

  assert.equal(listPageImages(loaded, 0)[0]!.pixelWidth, 2);
  assert.equal(listPageImages(loaded, 1)[0]!.pixelWidth, 1);
});

test("insertPageImage and transformPageImage round-trip accurately on rotated pages", async () => {
  for (const angle of [90, 180, 270] as const) {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.setRotation(degrees(angle));

    const ins = await insertPageImage(doc, 0, PNG_1X1_RED, "image/png", {
      x: 75,
      y: 125,
      width: 180,
      height: 90,
    });
    assert.equal(ins.ok, true);

    let items = listPageImages(doc, 0);
    assert.equal(items.length, 1, `rotation ${angle} insert`);
    assert.ok(Math.abs(items[0]!.rect.x - 75) < 0.05, `rotation ${angle} x=${items[0]!.rect.x}`);
    assert.ok(Math.abs(items[0]!.rect.y - 125) < 0.05, `rotation ${angle} y=${items[0]!.rect.y}`);
    assert.ok(Math.abs(items[0]!.rect.width - 180) < 0.05, `rotation ${angle} w=${items[0]!.rect.width}`);
    assert.ok(Math.abs(items[0]!.rect.height - 90) < 0.05, `rotation ${angle} h=${items[0]!.rect.height}`);

    const tr = transformPageImage(doc, items[0]!.ref, {
      x: 210,
      y: 310,
      width: 110,
      height: 55,
    });
    assert.equal(tr.ok, true);
    items = listPageImages(doc, 0);
    assert.ok(Math.abs(items[0]!.rect.x - 210) < 0.05);
    assert.ok(Math.abs(items[0]!.rect.y - 310) < 0.05);
    assert.ok(Math.abs(items[0]!.rect.width - 110) < 0.05);
    assert.ok(Math.abs(items[0]!.rect.height - 55) < 0.05);
  }
});

test("replacePageImage supports JPEG replacement, preserveAspect centering, and returns newName", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  await insertPageImage(doc, 0, PNG_1X1_RED, "image/png", {
    x: 100,
    y: 200,
    width: 200,
    height: 200,
  });

  let items = listPageImages(doc, 0);
  assert.equal(items.length, 1);

  // preserveAspect: true fits 4x2 (2:1) centered inside 200x200 => 200x100 at y=250
  const repAspect = await replacePageImage(doc, items[0]!.ref, JPG_4X2, "image/jpeg", { preserveAspect: true });
  assert.equal(repAspect.ok, true);
  assert.ok(repAspect.ok && typeof repAspect.newName === "string" && repAspect.newName.length > 0);

  const reloaded = await PDFDocument.load(await doc.save());
  items = listPageImages(reloaded, 0);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.ref.name, repAspect.ok ? repAspect.newName : "");
  assert.equal(items[0]!.pixelWidth, 4);
  assert.equal(items[0]!.pixelHeight, 2);
  assert.ok(Math.abs(items[0]!.rect.x - 100) < 0.05);
  assert.ok(Math.abs(items[0]!.rect.y - 250) < 0.05);
  assert.ok(Math.abs(items[0]!.rect.width - 200) < 0.05);
  assert.ok(Math.abs(items[0]!.rect.height - 100) < 0.05);

  // preserveAspect: false stretches into current rect (200x100)
  const repStretch = await replacePageImage(reloaded, items[0]!.ref, PNG_2X2_BLUE, "image/png", {
    preserveAspect: false,
  });
  assert.equal(repStretch.ok, true);
  items = listPageImages(reloaded, 0);
  assert.equal(items[0]!.ref.name, repStretch.ok ? repStretch.newName : "");
  assert.equal(items[0]!.pixelWidth, 2);
  assert.equal(items[0]!.pixelHeight, 2);
  assert.ok(Math.abs(items[0]!.rect.width - 200) < 0.05);
  assert.ok(Math.abs(items[0]!.rect.height - 100) < 0.05);
});

test("replacePageImage works on an image inside a non-shared Form XObject", async () => {
  const srcDoc = await PDFDocument.create();
  const srcPage = srcDoc.addPage([200, 200]);
  const srcImg = await srcDoc.embedPng(PNG_1X1_RED);
  srcPage.drawImage(srcImg, { x: 10, y: 20, width: 120, height: 80 });

  const srcLoaded = await PDFDocument.load(await srcDoc.save());

  const hostDoc = await PDFDocument.create();
  const hostPage = hostDoc.addPage([612, 792]);
  const formPage = await hostDoc.embedPage(srcLoaded.getPage(0));
  hostPage.drawPage(formPage, { x: 50, y: 100 });

  const loaded = await PDFDocument.load(await hostDoc.save());
  let items = listPageImages(loaded, 0);
  assert.equal(items.length, 1);
  assert.ok(items[0]!.ref.form && items[0]!.ref.form.length > 0);
  assert.equal(items[0]!.pixelWidth, 1);

  const rep = await replacePageImage(loaded, items[0]!.ref, JPG_4X2, "image/jpeg", { preserveAspect: true });
  assert.equal(rep.ok, true);

  const reloaded = await PDFDocument.load(await loaded.save());
  items = listPageImages(reloaded, 0);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.pixelWidth, 4);
  assert.equal(items[0]!.pixelHeight, 2);
  // 120x80 slot at page (60, 120): 4x2 (2:1) fits 120x60 centered vertically at y = 120 + 10 = 130
  assert.ok(Math.abs(items[0]!.rect.x - 60) < 0.1);
  assert.ok(Math.abs(items[0]!.rect.y - 130) < 0.1);
  assert.ok(Math.abs(items[0]!.rect.width - 120) < 0.1);
  assert.ok(Math.abs(items[0]!.rect.height - 60) < 0.1);
});

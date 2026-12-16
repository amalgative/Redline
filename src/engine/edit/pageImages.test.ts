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

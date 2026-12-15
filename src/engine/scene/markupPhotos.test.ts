import { test } from "node:test";
import assert from "node:assert/strict";
import type { Markup, MarkupPhoto } from "./markup.ts";
import { addPhotoToMarkup, removePhotoFromMarkup, updatePhotoCaption } from "./markupPhotos.ts";

const sampleMarkup: Markup = {
  id: "m1",
  type: "rectangle",
  page: 0,
  layerId: "l1",
  author: "alice",
  createdAt: 1000,
  subject: "Door Framing",
  strokeColor: "#ef4a4a",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid",
  x: 10,
  y: 20,
  width: 50,
  height: 40,
};

const p1: MarkupPhoto = { id: "ph1", src: "data:image/jpeg;base64,AAA", takenAt: 10, width: 100, height: 80 };
const p2: MarkupPhoto = { id: "ph2", src: "data:image/jpeg;base64,BBB", takenAt: 20, width: 120, height: 90, caption: "Jamb" };

test("photo helpers attach, re-caption, and cleanly remove photos without leaving empty arrays", () => {
  const withOne = addPhotoToMarkup(sampleMarkup, p1);
  assert.equal(withOne.photos?.length, 1);

  const withTwo = addPhotoToMarkup(withOne, p2);
  assert.equal(withTwo.photos?.length, 2);

  const captioned = updatePhotoCaption(withTwo, "ph1", "  Header gap  ");
  assert.equal(captioned.photos?.[0]?.caption, "Header gap");

  const clearedCap = updatePhotoCaption(captioned, "ph1", "   ");
  assert.equal("caption" in clearedCap.photos![0]!, false);

  const afterDel1 = removePhotoFromMarkup(clearedCap, "ph1");
  assert.equal(afterDel1.photos?.length, 1);
  assert.equal(afterDel1.photos?.[0]?.id, "ph2");

  const afterDel2 = removePhotoFromMarkup(afterDel1, "ph2");
  assert.equal("photos" in afterDel2, false);
});

import test from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import {
  buildDraftHandoffUrls,
  buildDraftPickupPackage,
  carryOpenPickupsToRevision,
  isOpenPickupMarkup,
  PICKUP_STATUS_BACK_CHECKED,
  PICKUP_STATUS_FOR_PICKUP,
} from "./draftPickups.ts";

function sampleMarkups(): Markup[] {
  return [
    {
      id: "m1",
      type: "cloud",
      page: 0,
      layerId: "l0",
      points: [
        { x: 100, y: 100 },
        { x: 220, y: 100 },
        { x: 220, y: 180 },
      ],
      style: { strokeColor: "#e11d48", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 0.2, lineStyle: "solid" },
      author: "L. Rose",
      subject: "Shift Door 104",
      status: PICKUP_STATUS_FOR_PICKUP,
      createdAt: 1,
    } as unknown as Markup,
    {
      id: "m2",
      type: "line",
      page: 0,
      layerId: "l0",
      start: { x: 10, y: 20 },
      end: { x: 90, y: 20 },
      style: { strokeColor: "#10b981", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 0.2, lineStyle: "solid" },
      author: "L. Rose",
      subject: "Already Verified",
      status: PICKUP_STATUS_BACK_CHECKED,
      createdAt: 2,
    } as unknown as Markup,
  ];
}

test("buildDraftPickupPackage filters open pickups and emits Draft ImportedMarkupItem shapes", () => {
  const list = sampleMarkups();
  assert.equal(isOpenPickupMarkup(list[0]!), true);
  assert.equal(isOpenPickupMarkup(list[1]!), false);

  const openOnly = buildDraftPickupPackage(list, "A-101.pdf", { onlyOpen: true });
  assert.equal(openOnly.schema, "amalgative.redline.pickups.v1");
  assert.equal(openOnly.count, 1);
  assert.equal(openOnly.markups[0]?.subject, "Shift Door 104");
  assert.equal(openOnly.markups[0]?.status, PICKUP_STATUS_FOR_PICKUP);

  const all = buildDraftPickupPackage(list, "A-101.pdf", { onlyOpen: false });
  assert.equal(all.count, 2);
  assert.deepEqual(all.markups[1]?.start, { x: 10, y: 20 });
});

test("carryOpenPickupsToRevision clones open pickups with new IDs and back-check notes", () => {
  const list = sampleMarkups();
  const carried = carryOpenPickupsToRevision(list, "v1");
  assert.equal(carried.length, 1);
  assert.notEqual(carried[0]?.id, "m1");
  assert.equal(carried[0]?.status, PICKUP_STATUS_FOR_PICKUP);
  assert.ok(carried[0]?.comments?.includes("Back-Check from v1"));
});

test("buildDraftHandoffUrls generates amalgative-draft:// and web URLs with 1-based page", () => {
  const urls = buildDraftHandoffUrls({
    server: "https://collab.firm.example",
    code: "PR-204",
    fileId: "f9",
    docName: "A-101.pdf",
    page: 1,
    x: 120.256,
    y: 45.5,
    markupCount: 3,
  });
  assert.ok(urls.desktopUrl.startsWith("amalgative-draft://redline?"));
  assert.ok(urls.desktopUrl.includes("code=PR-204"));
  assert.ok(urls.desktopUrl.includes("page=2"));
  assert.ok(urls.desktopUrl.includes("x=120.26"));
  assert.ok(urls.desktopUrl.includes("pickups=3"));
  assert.ok(urls.webUrl.startsWith("https://draft.amalgative.com/?redline=1&"));
});

import test from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import {
  buildDraftHandoffUrls,
  buildDraftPickupPackage,
  carryOpenPickupsToRevision,
  dedupeCarriedPickups,
  formatDraftPickupsChatRecord,
  isOpenPickupMarkup,
  parseDraftPickupPackage,
  parseDraftPickupsFromChatMessages,
  PICKUP_STATUS_BACK_CHECKED,
  PICKUP_STATUS_FOR_PICKUP,
  PICKUP_STATUS_PICKED_UP,
  previewDraftPickupReconcile,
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

test("previewDraftPickupReconcile updates statuses by ID/centroid and dedupeCarriedPickups avoids duplicates", () => {
  const list = sampleMarkups();
  const pkg = buildDraftPickupPackage(list, "A-101.pdf", { onlyOpen: true });
  assert.equal(pkg.markups[0]?.id, "m1");
  const updatedJson = JSON.stringify({
    ...pkg,
    markups: [{ ...pkg.markups[0]!, status: PICKUP_STATUS_PICKED_UP }],
  });
  const parsed = parseDraftPickupPackage(updatedJson);
  const rec = previewDraftPickupReconcile(list, parsed);
  assert.equal(rec.matched, 1);
  assert.equal(rec.unmatchedCount, 0);
  assert.equal(rec.patches.length, 1);
  assert.equal(rec.patches[0]?.id, "m1");
  assert.equal(rec.patches[0]?.after.status, PICKUP_STATUS_PICKED_UP);

  const carried = carryOpenPickupsToRevision(list, "v1");
  const carryCheck = dedupeCarriedPickups(carried, []);
  assert.equal(carryCheck.length, 1);
  assert.equal(dedupeCarriedPickups(carried, list).length, 0);

  const bimUrls = buildDraftHandoffUrls({
    docName: "clinic.ambd",
    workspace: "bim",
    elementId: "wall-1",
    pinId: "pin-9",
  });
  assert.ok(bimUrls.desktopUrl.includes("workspace=bim"));
  assert.ok(bimUrls.desktopUrl.includes("elementId=wall-1"));
  assert.ok(bimUrls.webUrl.includes("pinId=pin-9"));
});

test("previewDraftPickupReconcile classifies ID, spatial, unchanged, and unmatched pickup rows", () => {
  const list = [
    ...sampleMarkups().slice(0, 1),
    {
      id: "m2",
      type: "line",
      page: 0,
      layerId: "l0",
      x1: 10,
      y1: 20,
      x2: 90,
      y2: 20,
      strokeColor: "#10b981",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 0.2,
      lineStyle: "solid",
      subject: "Already Verified",
      status: PICKUP_STATUS_BACK_CHECKED,
    } as unknown as Markup,
    {
      id: "m3",
      type: "rectangle",
      page: 0,
      layerId: "l0",
      x: 300,
      y: 300,
      width: 40,
      height: 20,
      strokeColor: "#2563eb",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 0.2,
      lineStyle: "solid",
      subject: "Unchanged Grid",
      status: PICKUP_STATUS_PICKED_UP,
    } as unknown as Markup,
  ];
  const parsed = parseDraftPickupPackage(
    JSON.stringify({
      schema: "amalgative.redline.pickups.v1",
      document: "A-101.pdf",
      exportedAt: "2026-12-18T00:00:00Z",
      count: 4,
      markups: [
        { id: "m1", page: 0, kind: "cloud", subject: "Shift Door 104", status: PICKUP_STATUS_PICKED_UP },
        { page: 0, kind: "line", subject: "Already Verified", rect: [12, 18, 88, 22], status: PICKUP_STATUS_FOR_PICKUP },
        { id: "m3", page: 0, kind: "rectangle", subject: "Unchanged Grid", status: PICKUP_STATUS_PICKED_UP },
        { id: "missing-99", page: 0, kind: "cloud", subject: "Orphan Item", status: PICKUP_STATUS_PICKED_UP },
      ],
    }),
  );
  const preview = previewDraftPickupReconcile(list, parsed);
  assert.equal(preview.matched, 3);
  assert.equal(preview.changedCount, 2);
  assert.equal(preview.unchangedCount, 1);
  assert.equal(preview.unmatchedCount, 1);
  assert.equal(preview.rows[0]?.matchBy, "id");
  assert.equal(preview.rows[0]?.changed, true);
  assert.equal(preview.rows[1]?.matchBy, "spatial");
  assert.equal(preview.rows[1]?.changed, true);
  assert.equal(preview.rows[2]?.matchBy, "id");
  assert.equal(preview.rows[2]?.changed, false);
  assert.equal(preview.rows[3]?.matchBy, "unmatched");
});

test("formatDraftPickupsChatRecord and parseDraftPickupsFromChatMessages round-trip cleanly", () => {
  const pkg = buildDraftPickupPackage(
    [
      {
        id: "m1",
        type: "cloud",
        page: 0,
        subject: "Relocate outlet",
        status: PICKUP_STATUS_FOR_PICKUP,
        x1: 10,
        y1: 20,
        x2: 40,
        y2: 50,
      } as unknown as Markup,
    ],
    "E-101.pdf",
    { onlyOpen: true },
  );
  const msg = formatDraftPickupsChatRecord(pkg);
  const parsed = parseDraftPickupsFromChatMessages([
    { body: "hello" },
    { body: msg },
  ]);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]!.document, "E-101.pdf");
  assert.equal(parsed[0]!.count, 1);
});

test("parseDraftPickupPackage and previewDraftPickupReconcile ingest Draft Wave 7 amalgative-redline-status v1", () => {
  const rawReport = JSON.stringify({
    format: "amalgative-redline-status",
    version: 1,
    sheetNumber: "A-201",
    items: [
      { entityId: "rm-101", type: "cloud", label: "Shift Door 204", resolved: true, center: { x: 100, y: 50 } },
      { entityId: "rm-102", type: "note", label: "Verify Flashing", resolved: false, center: { x: 25.4, y: 25.4 } },
    ],
  });
  const pkg = parseDraftPickupPackage(rawReport, {
    pageLabels: ["A-101 Floor Plan", "A-201 Elevations"],
  });
  assert.equal(pkg.schema, "amalgative.redline.pickups.v1");
  assert.equal(pkg.document, "A-201");
  assert.equal(pkg.count, 2);
  assert.equal(pkg.markups[0]?.page, 1);
  assert.equal(pkg.markups[0]?.status, PICKUP_STATUS_BACK_CHECKED);
  assert.equal(pkg.markups[1]?.status, PICKUP_STATUS_FOR_PICKUP);
  // 25.4 mm == 1 inch == 72 pt
  assert.ok(Math.abs((pkg.markups[1]?.rect?.[0] ?? 0) - 72) < 0.01);

  const existing: Markup[] = [
    {
      id: "m-a201-door",
      type: "rectangle",
      page: 1,
      layerId: null,
      x: 500,
      y: 400,
      width: 60,
      height: 40,
      strokeColor: "#e11d48",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 1,
      lineStyle: "solid",
      subject: "Shift Door 204",
      status: PICKUP_STATUS_FOR_PICKUP,
      comments: "",
    } as unknown as Markup,
  ];
  const rec = previewDraftPickupReconcile(existing, pkg);
  assert.equal(rec.matched, 1);
  assert.equal(rec.changedCount, 1);
  assert.equal(rec.unmatchedCount, 1);
  assert.equal(rec.patches[0]?.id, "m-a201-door");
  assert.equal(rec.patches[0]?.after.status, PICKUP_STATUS_BACK_CHECKED);
});

test("Record exportAnchorsToPickups round-trips cleanly preserving rec-anchor-* IDs without duplicating", () => {
  const fromRecordRaw = JSON.stringify({
    schema: "amalgative.redline.pickups.v1",
    document: "Civic-Center.pdf",
    exportedAt: "2026-12-26T00:00:00Z",
    count: 1,
    markups: [
      {
        id: "rec-anchor-a1",
        kind: "callout",
        author: "Amalgative Record",
        subject: "A-201 · punch",
        status: "For Pickup",
        text: "Missing firestop at Grid C",
        color: "#e11d48",
        page: 2,
        rect: [288, 388, 24, 24],
      },
    ],
  });

  const pkg = parseDraftPickupPackage(fromRecordRaw);
  const first = previewDraftPickupReconcile([], pkg, { maxPage: 4 });
  assert.equal(first.matched, 0);
  assert.equal(first.createCount, 1);
  const created = first.rows[0]?.createMarkup;
  assert.ok(created);
  assert.equal(created.id, "rec-anchor-a1");
  assert.equal(created.page, 1); // 1-based page 2 -> 0-based page 1
  assert.equal(created.type, "callout");
  assert.equal(created.status, PICKUP_STATUS_FOR_PICKUP);
  if (created.type === "callout") {
    // [288, 388, 24, 24] normalized as [x, y, w, h] -> center (300, 400)
    const tip = created.leaders[0]?.[1];
    assert.deepEqual(tip, { x: 300, y: 400 });
    assert.equal(created.content, "Missing firestop at Grid C");
  }

  // Re-importing updated anchor reconciles in place with zero duplicates.
  const updatedRaw = JSON.stringify({
    schema: "amalgative.redline.pickups.v1",
    document: "Civic-Center.pdf",
    exportedAt: "2026-12-26T01:00:00Z",
    count: 1,
    markups: [
      {
        id: "rec-anchor-a1",
        kind: "callout",
        author: "Amalgative Record",
        subject: "A-201 · punch",
        status: PICKUP_STATUS_BACK_CHECKED,
        text: "Firestop installed and inspected",
        color: "#e11d48",
        page: 2,
        rect: [288, 388, 24, 24],
      },
    ],
  });
  const second = previewDraftPickupReconcile([created], parseDraftPickupPackage(updatedRaw), { maxPage: 4 });
  assert.equal(second.matched, 1);
  assert.equal(second.createCount, 0);
  assert.equal(second.changedCount, 1);
  assert.equal(second.rows[0]?.matchBy, "id");
  assert.equal(second.patches[0]?.id, "rec-anchor-a1");
  assert.equal(second.patches[0]?.after.status, PICKUP_STATUS_BACK_CHECKED);
  assert.equal((second.patches[0]?.after as { content?: string }).content, "Firestop installed and inspected");
});

test("previewDraftPickupReconcile scales cleanly on 5,000 markups across 50 sheets (O(N) spatial index)", () => {
  const existing: Markup[] = [];
  for (let i = 0; i < 5000; i++) {
    const page = i % 50;
    const slot = Math.floor(i / 50);
    existing.push({
      id: `m-${i}`,
      type: "rectangle",
      page,
      layerId: null,
      x: (slot % 10) * 60,
      y: Math.floor(slot / 10) * 60,
      width: 24,
      height: 24,
      strokeColor: "#e11d48",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: null,
      fillOpacity: 0.2,
      lineStyle: "solid",
      subject: `Item ${i}`,
      status: PICKUP_STATUS_FOR_PICKUP,
    } as unknown as Markup);
  }
  const incoming = [];
  // 250 exact ID matches + 250 spatial matches (no id) across all 50 sheets
  for (let k = 0; k < 250; k++) {
    const idx = k * 10;
    incoming.push({
      id: `m-${idx}`,
      page: idx % 50,
      kind: "rectangle",
      subject: `Item ${idx}`,
      status: PICKUP_STATUS_PICKED_UP,
    });
  }
  for (let k = 0; k < 250; k++) {
    const idx = k * 10 + 1;
    const slot = Math.floor(idx / 50);
    const x = (slot % 10) * 60;
    const y = Math.floor(slot / 10) * 60;
    incoming.push({
      page: idx % 50,
      kind: "rectangle",
      subject: `Item ${idx}`,
      rect: [x, y, x + 24, y + 24] as const,
      status: PICKUP_STATUS_BACK_CHECKED,
    });
  }
  const pkg = parseDraftPickupPackage(
    JSON.stringify({
      schema: "amalgative.redline.pickups.v1",
      document: "LargeSet.pdf",
      exportedAt: "2026-12-29T00:00:00Z",
      count: incoming.length,
      markups: incoming,
    }),
  );
  const t0 = performance.now();
  const preview = previewDraftPickupReconcile(existing, pkg);
  const elapsedMs = performance.now() - t0;
  assert.equal(preview.matched, 500);
  assert.equal(preview.changedCount, 500);
  assert.equal(preview.createCount, 0);
  assert.ok(elapsedMs < 1000, `5k-markup reconcile took ${elapsedMs.toFixed(1)}ms (expected < 1000ms)`);
});

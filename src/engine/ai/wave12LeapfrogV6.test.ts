import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pushSetBidSummaryToSequence } from "../sets/setSequencePush.ts";
import {
  buildDraftDatalinkSequenceUpsertPayload,
  reanchorDraftQuantityLinksToMarkups,
  reconcileDraftQuantityLinksWithMarkups,
  type DraftQuantityLinkDocument,
} from "../interop/draftBimInterop.ts";
import {
  analyzeBidDayDivisionBoard,
  parseBidDayClaimsFromChat,
  serializeBidDayClaimChatTag,
} from "../measure/bidDayBoard.ts";
import { BUILTIN_TAKEOFF_ASSEMBLIES } from "../measure/assemblies.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { AreaMarkup, Markup } from "../scene/markup.ts";
import type { SetBidSummary } from "../sets/setBidSummary.ts";

const CAL_1FT: DocCalibration = {
  default: { scaleX: 1, scaleY: 1, unit: "foot", name: "1pt = 1ft", isAnisotropic: false },
  pages: {},
  regions: [],
};

function makeArea(id: string, pts: { x: number; y: number }[], extra?: Partial<AreaMarkup>): AreaMarkup {
  return {
    id,
    type: "area",
    page: 0,
    layerId: null,
    author: "Alice",
    createdAt: 1,
    strokeColor: "#2563eb",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#2563eb",
    fillOpacity: 0.14,
    lineStyle: "solid",
    points: pts,
    subject: "Concrete Slab",
    ...extra,
  };
}

describe("Wave 12 — Competitive Leapfrog v6 (Stage Filter, Sets 5D/6D, Inspector, Draft Drift, Bid-Day Board)", () => {
  it("Track 2: pushSetBidSummaryToSequence supports atomic sheet.upsertGrid with provenance links", async () => {
    const summary: SetBidSummary = {
      setName: "Permit Bid Set",
      generatedAt: "2026-12-30",
      sheetCount: 2,
      supersededSkipped: 0,
      markupCount: 2,
      totalLength: 0,
      totalArea: 400,
      totalVolume: 0,
      totalCount: 0,
      totalEstimatedCost: 4200,
      sheets: [{ sheetLabel: "S1.01", fileName: "Struct.pdf", pageNumber: 1, markupCount: 2, totalLength: 0, totalArea: 400, totalVolume: 0, totalCount: 0, estimatedCost: 4200 }],
      subjects: [],
      assemblyBom: [
        {
          assemblyId: "concrete-slab",
          assemblyName: "Concrete Slab",
          componentId: "concrete-cy",
          componentName: "Ready-Mix Concrete",
          unit: "CY",
          quantity: 14,
          totalCost: 4200,
          markupIds: ["mk-s1"],
        },
      ],
    };

    const calledTools: string[] = [];
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string } };
      calledTools.push(body.params?.name ?? "");
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: "1", result: { structuredContent: { upserted: 2, created: 2, updated: 0 } } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const res = await pushSetBidSummaryToSequence({
      serverUrl: "https://sequence.local",
      token: "tok",
      roomId: "room-1",
      sheetId: "set-sov",
      summary,
      atomicUpsert: true,
      fetchImpl: fakeFetch,
    });
    assert.equal(res.pushed, 2);
    assert.equal(res.mode, "upsertGrid");
    assert.deepEqual(calledTools, ["sheet.upsertGrid"]);
  });

  it("Track 4: Draft .amqty drift detector flags synced/drifted/unlinked/orphaned, re-anchors, and builds DATALINK payload", () => {
    const draftDoc: DraftQuantityLinkDocument = {
      schemaVersion: 1,
      project: { name: "Clinic Wing", number: "2026-04" },
      links: [
        { id: "el-slab-1", name: "Concrete Slab", measure: "area", value: 1000, unit: "SF", basisText: "", elementCount: 1, phase: null },
        { id: "el-act-2", name: "ACT Ceiling", measure: "area", value: 500, unit: "SF", basisText: "", elementCount: 1, phase: null },
        { id: "el-orphan-3", name: "Exterior Curtain Wall", measure: "length", value: 120, unit: "LF", basisText: "", elementCount: 1, phase: null },
      ],
    };

    const markups: Markup[] = [
      // Explicitly anchored, 1000 SF vs 1000 SF => synced
      makeArea("m1", [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 20 }, { x: 0, y: 20 }], {
        subject: "Concrete Slab",
        custom: { draftLinkId: "el-slab-1", bimQuantity: "1000" },
      }),
      // Fuzzy-matched by subject, 400 SF vs 500 SF (20% drift), missing draftLinkId => unlinked
      makeArea("m2", [{ x: 60, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 20 }, { x: 60, y: 20 }], {
        subject: "ACT Ceiling",
      }),
    ];

    const report1 = reconcileDraftQuantityLinksWithMarkups(draftDoc, markups, CAL_1FT, 10);
    assert.equal(report1.syncedCount, 1);
    assert.equal(report1.unlinkedCount, 1);
    assert.equal(report1.orphanedCount, 1);

    const reanchored = reanchorDraftQuantityLinksToMarkups(draftDoc, markups, CAL_1FT);
    assert.equal(reanchored.linkedCount, 1);
    assert.equal(reanchored.after[0]!.custom?.draftLinkId, "el-act-2");

    // After re-anchoring m2, it should now be classified as "drifted" (20% > 10%)
    const afterMarkups = [markups[0]!, reanchored.after[0]!];
    const report2 = reconcileDraftQuantityLinksWithMarkups(draftDoc, afterMarkups, CAL_1FT, 10);
    assert.equal(report2.driftedCount, 1);

    const seqPayload = buildDraftDatalinkSequenceUpsertPayload(report2, "A101.pdf");
    assert.equal(seqPayload.keyColumn, "elementId");
    assert.equal(seqPayload.rows.length, 3);
    assert.ok(String(seqPayload.rows[0]!.redlineUrl).includes("amalgative-redline://punch?markupId=m1&page=1"));
  });

  it("Track 5: Multi-Estimator Bid-Day Division Board tracks CSI claims, subtotals, chat tags, and double-count collisions", () => {
    const tag = serializeBidDayClaimChatTag({
      csiDivision: "03",
      csiLabel: "03 — Concrete",
      ownerName: "Alice",
      status: "in-progress",
      updatedAt: 1000,
    });
    const parsed = parseBidDayClaimsFromChat([{ author: "Alice", text: tag, ts: 2000 }]);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0]!.csiDivision, "03");
    assert.equal(parsed[0]!.ownerName, "Alice");

    const mAlice = makeArea("ma", [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }], {
      author: "Alice",
      assemblyId: "concrete-slab",
      custom: { csiDivision: "03" },
    });
    const mBob = makeArea("mb", [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 50 }, { x: 10, y: 50 }], {
      author: "Bob",
      assemblyId: "concrete-slab",
      custom: { csiDivision: "03" },
    });

    const board = analyzeBidDayDivisionBoard({
      markups: [mAlice, mBob],
      assemblies: BUILTIN_TAKEOFF_ASSEMBLIES,
      calibration: CAL_1FT,
      claims: parsed,
    });

    assert.equal(board.divisions.length, 1);
    assert.equal(board.divisions[0]!.ownerName, "Alice");
    assert.equal(board.divisions[0]!.markupCount, 2);
    assert.ok(board.totalDirectCost > 0);
    assert.ok(board.collisions.length >= 1);
  });
});

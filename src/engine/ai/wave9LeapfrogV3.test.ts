import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFString } from "pdf-lib";
import {
  normalizeSequenceSnapshot,
  upsertSequenceGrid,
} from "../../ipc/sequenceClient.ts";
import {
  buildRedlineMarkupJumpUrl,
  buildSequenceBidLevelingUpsertPayload,
  buildSequenceSovUpsertPayload,
  extractUnitRatePackFromSequenceSnapshot,
} from "../measure/sequence5dSync.ts";
import { BUILTIN_TAKEOFF_ASSEMBLIES } from "../measure/assemblies.ts";
import { applyUnitRatesToAssemblies } from "../measure/unitRates.ts";
import { buildAiaG703Schedule } from "../measure/bidWorkbook5d.ts";
import { buildBidLevelingMatrix, parseSubcontractorQuoteCsv } from "../measure/bidLeveling.ts";
import { appendBranchToPolylength, traceVectorFromPoint } from "../measure/vectorAutoTrace.ts";
import { analyzeMepLinearNetwork, formatMepNetworkMarkdown } from "../measure/mepNetworkTakeoff.ts";
import { buildTradeBidInviteZip } from "../measure/bidInvitePackage.ts";
import {
  buildRevisionChangeOrderXlsx,
  buildRevisionVisualBinderPdf,
} from "./revisionVisualBinder.ts";
import type { Markup, PolylengthMarkup } from "../scene/markup.ts";
import type { RevisionImpactReport } from "./revisionTakeoffImpact.ts";
import type { SubpathBounds } from "../geometry/contentPoints.ts";

function makePoly(id: string, points: { x: number; y: number }[], extra?: Partial<PolylengthMarkup>): PolylengthMarkup {
  return {
    id,
    type: "polylength",
    page: 0,
    layerId: null,
    author: "Estimator",
    createdAt: 1,
    strokeColor: "#2563eb",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 0,
    lineStyle: "solid",
    closed: false,
    points,
    subject: "HVAC Supply Duct",
    ...extra,
  };
}

describe("Wave 9 — Competitive Leapfrog v3 + Suite 5D Integration", () => {
  it("Track 1: upsertSequenceGrid uses sheet.upsertGrid and falls back on -32601", async () => {
    const calls: string[] = [];
    const okFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string } };
      calls.push(body.params?.name ?? "");
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "1",
          result: { structuredContent: { upserted: 2, created: 1, updated: 1 } },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const direct = await upsertSequenceGrid(
      "http://localhost:8080",
      "tok",
      "room-1",
      {
        sheetId: "sov-5d",
        keyColumn: "itemKey",
        columns: [{ id: "itemKey", name: "Item Key" }, { id: "scheduledValue", name: "Scheduled Value" }],
        rows: [
          { itemKey: "090000:001", scheduledValue: 12000 },
          { itemKey: "230000:002", scheduledValue: 8500 },
        ],
      },
      okFetch,
    );
    assert.equal(direct.mode, "upsertGrid");
    assert.equal(direct.upserted, 2);
    assert.deepEqual(calls, ["sheet.upsertGrid"]);

    const fbCalls: string[] = [];
    const fallbackFetch = (async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { params?: { name?: string } };
      const name = body.params?.name ?? "";
      fbCalls.push(name);
      if (name === "sheet.upsertGrid") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: "1", error: { code: -32601, message: "Unknown tool" } }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (name === "sheet.readSnapshot") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "2",
            result: {
              structuredContent: {
                columns: [{ id: "c1", name: "itemKey" }, { id: "c2", name: "scheduledValue" }],
                rows: [{ id: "r1", cells: { c1: "090000:001", c2: 10000 } }],
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: "3", result: { structuredContent: { ok: true, rowId: "r2" } } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const fb = await upsertSequenceGrid(
      "http://localhost:8080",
      "tok",
      "room-1",
      {
        sheetId: "sov-5d",
        keyColumn: "itemKey",
        columns: [{ id: "itemKey", name: "Item Key" }, { id: "scheduledValue", name: "Scheduled Value" }],
        rows: [
          { itemKey: "090000:001", scheduledValue: 12000 },
          { itemKey: "230000:002", scheduledValue: 8500 },
        ],
      },
      fallbackFetch,
    );
    assert.equal(fb.mode, "fallback");
    assert.equal(fb.updated, 1);
    assert.equal(fb.created, 1);
    assert.ok(fbCalls.includes("sheet.readSnapshot"));
    assert.ok(fbCalls.includes("sheet.addRow"));
    assert.ok(fbCalls.includes("sheet.writeCell"));
  });

  it("Track 1: builds SOV & Bid Leveling upsert payloads with 1-based jump URLs and pulls Rate Book", () => {
    const url = buildRedlineMarkupJumpUrl({ markupId: "m-42", page: 2, docName: "A101.pdf" });
    assert.equal(url, "amalgative-redline://punch?markupId=m-42&page=3&doc=A101.pdf");

    const schedule = buildAiaG703Schedule(
      {
        groupBy: "csi",
        lines: [
          { key: "csi:09", label: "09 — Finishes", quantity: 100, unit: "LF", directCost: 10000, markupIds: ["m-09"] },
          { key: "csi:23", label: "23 — HVAC", quantity: 50, unit: "LF", directCost: 5000, markupIds: ["m-23"] },
        ],
        directSubtotal: 15000,
        overheadPct: 10,
        overheadAmount: 1500,
        profitPct: 5,
        profitAmount: 825,
        taxPct: 0,
        taxAmount: 0,
        grandTotal: 17325,
      },
      { projectTitle: "Tower A" },
    );

    const mk = makePoly("m-09", [{ x: 0, y: 0 }, { x: 100, y: 0 }], { custom: { csiDivision: "09" } });
    const sovPayload = buildSequenceSovUpsertPayload(schedule, [mk], { docName: "A101.pdf" });
    assert.equal(sovPayload.rows.length, 2);
    assert.equal(sovPayload.rows[0]!.markupId, "m-09");
    assert.ok(String(sovPayload.rows[0]!.redlineUrl).includes("page=1"));
    assert.equal(sovPayload.summary?.retainagePct, 10);

    const quoteA = parseSubcontractorQuoteCsv("Alpha", "CSI Code,Description,Amount\n09 00 00,Finishes,11000\n");
    const matrix = buildBidLevelingMatrix(schedule, [quoteA]);
    const lvlPayload = buildSequenceBidLevelingUpsertPayload(matrix, { docName: "A101.pdf" });
    assert.equal(lvlPayload.rows.length, 2);
    assert.equal(lvlPayload.summary?.apparentLowBidder, "Alpha");

    // Rate Book pull with typed rawValue
    const snap = normalizeSequenceSnapshot(
      {
        title: "Company Rate Book",
        columns: [
          { id: "c1", name: "Assembly ID" },
          { id: "c2", name: "Component ID" },
          { id: "c3", name: "Unit Price" },
        ],
        rows: [{ id: "r1" }],
        cells: [
          { rowId: "r1", columnId: "c1", value: "wall-interior-metal" },
          { rowId: "r1", columnId: "c2", value: "studs" },
          { rowId: "r1", columnId: "c3", display: "$12.75", rawValue: 12.75 },
        ],
      },
      "room-1",
      "rate-book",
    );
    const pack = extractUnitRatePackFromSequenceSnapshot(snap);
    assert.equal(pack.rates.length, 1);
    assert.equal(pack.rates[0]!.unitCost, 12.75);
    const applied = applyUnitRatesToAssemblies(BUILTIN_TAKEOFF_ASSEMBLIES, pack);
    assert.equal(applied.matchedCount, 1);
    const wall = applied.assemblies.find((a) => a.id === "wall-interior-metal")!;
    assert.equal(wall.components.find((c) => c.id === "studs")!.unitCost, 12.75);
  });

  it("Track 2: appendBranchToPolylength merges connected CAD branch cleanly without duplicate join vertex", () => {
    const subpaths: SubpathBounds[] = [
      {
        minX: 100,
        minY: 0,
        maxX: 100,
        maxY: 80,
        points: [{ x: 100, y: 0 }, { x: 100, y: 80 }],
      },
    ];
    const branch = traceVectorFromPoint(subpaths, { x: 100, y: 40 }, { mode: "polylength" });
    assert.ok(branch);
    const base = makePoly("p1", [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
    const merged = appendBranchToPolylength(base, branch);
    assert.equal(merged.points.length, 3);
    assert.deepEqual(merged.points[2], { x: 100, y: 80 });
  });

  it("Track 3: analyzeMepLinearNetwork detects 90° elbow, 45° bend, tee, cross, and riser with setRiseDrop", () => {
    const mainDuct = makePoly(
      "duct-1",
      [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 }, // 90 deg elbow at (100,0)
        { x: 170, y: 170 }, // 45 deg bend at (100,100)
      ],
      { depth: 4 }, // verify setRiseDrop clears depth!
    );
    const teeBranch = makePoly("duct-2", [
      { x: 50, y: 0 }, // lands on mainDuct interior -> Tee
      { x: 50, y: 60 },
    ]);
    const crossing = makePoly("duct-3", [
      { x: 20, y: 30 },
      { x: 80, y: 30 }, // crosses teeBranch at (50, 30) -> Cross
    ]);
    const res = analyzeMepLinearNetwork({
      markups: [mainDuct, teeBranch, crossing],
      page: 0,
      textRuns: [{ str: "UP 12'", x: 168, y: 172, width: 20, height: 10 }],
      calibration: null,
      author: "MEP",
      layerId: null,
    });
    assert.equal(res.countsByKind["elbow-90"], 1);
    assert.equal(res.countsByKind["elbow-45"], 1);
    assert.equal(res.countsByKind.tee, 1);
    assert.equal(res.countsByKind.cross, 1);
    assert.equal(res.countsByKind.riser, 1);
    assert.equal(res.totalVerticalRise, 12);
    assert.equal(res.runUpdates.length, 1);
    assert.equal(res.runUpdates[0]!.after.riseDrop, 12);
    assert.equal(res.runUpdates[0]!.after.depth, undefined);
    assert.ok(formatMepNetworkMarkdown(res).includes("90° Elbows"));
  });

  it("Track 4: buildTradeBidInviteZip packages CSI subset PDF + scope-summary + pre-keyed quote CSV", async () => {
    const src = await PDFDocument.create();
    src.addPage([612, 792]);
    src.addPage([612, 792]);
    const pdfBytes = await src.save();

    const schedule = buildAiaG703Schedule(
      {
        groupBy: "csi",
        lines: [
          { key: "csi:09", label: "09 — Finishes", quantity: 100, unit: "LF", directCost: 10000, markupIds: ["m-p1"] },
          { key: "csi:23", label: "23 — HVAC", quantity: 50, unit: "LF", directCost: 5000, markupIds: ["m-p2"] },
        ],
        directSubtotal: 15000,
        overheadPct: 10,
        overheadAmount: 1500,
        profitPct: 5,
        profitAmount: 825,
        taxPct: 0,
        taxAmount: 0,
        grandTotal: 17325,
      },
      { projectTitle: "Clinic Expansion" },
    );

    const markups: Markup[] = [
      makePoly("m-p2", [{ x: 10, y: 10 }, { x: 80, y: 10 }], { page: 1, custom: { csiDivision: "23" } }),
    ];

    const out = await buildTradeBidInviteZip({
      pdfBytes,
      projectTitle: "Clinic Expansion",
      csiFilter: "23",
      schedule,
      markups,
      assemblies: BUILTIN_TAKEOFF_ASSEMBLIES,
      calibration: null,
      specExcerpt: "Section 23 31 00 — HVAC Ducts and Casings",
      planRoomInviteUrl: "https://server.local/planroom/join/abc",
    });

    assert.equal(out.sheetCount, 1);
    assert.deepEqual(out.pagesIncluded, [1]);
    assert.equal(out.lineCount, 1);
    assert.equal(out.zipBytes[0], 0x50); // 'P'
    assert.equal(out.zipBytes[1], 0x4b); // 'K'

    const text = new TextDecoder().decode(out.zipBytes);
    assert.ok(text.includes("drawings-subset.pdf"));
    assert.ok(text.includes("scope-summary.md"));
    assert.ok(text.includes("subcontractor-quote-template.csv"));
    // Verify template CSV round-trips into parseSubcontractorQuoteCsv when bidder fills an amount
    const filled = "CSI Code,Scope Description,Quantity,Unit,Unit Price,Amount\n23 00 00,23 — HVAC,1,LS,5200,5200\n";
    const parsed = parseSubcontractorQuoteCsv("HVAC Bidder", filled);
    assert.equal(parsed.lines.length, 1);
    assert.equal(parsed.rawTotal, 5200);
  });

  it("Track 5: buildRevisionVisualBinderPdf & buildRevisionChangeOrderXlsx emit valid PDF with /URI and formula .xlsx", async () => {
    const report: RevisionImpactReport = {
      diffCloudCount: 2,
      impactedMarkups: [
        {
          markupId: "m-101",
          label: "Corridor Partition — Rev 2",
          type: "polylength",
          page: 1,
          sheetLabel: "A1.02",
          diffKinds: ["changed"],
          cloudIds: ["c-1"],
        },
      ],
      untouchedCount: 4,
      quantityDeltas: [
        {
          key: "wall",
          subject: "Interior Partition",
          metric: "length",
          unit: "LF",
          beforeQty: 120,
          afterQty: 145,
          delta: 25,
          pctDelta: 20.8,
          status: "increased",
          markupIds: ["m-101"],
        },
      ],
      baselineLabel: "Bid Set",
      costBefore: 12000,
      costAfter: 14500,
      costDelta: 2500,
    };

    const pdf = await buildRevisionVisualBinderPdf({
      projectTitle: "Tower A — Addendum 2",
      docName: "A1.02-Rev2.pdf",
      report,
    });
    const pdfStr = new TextDecoder("latin1").decode(pdf);
    assert.ok(pdfStr.startsWith("%PDF-1."));
    const parsedPdf = await PDFDocument.load(pdf);
    const annots = parsedPdf.getPage(0).node.lookup(PDFName.of("Annots"), PDFArray);
    assert.ok(annots && annots.size() >= 1);
    const firstAnnot = parsedPdf.context.lookup(annots.get(0), PDFDict);
    const action = firstAnnot.lookup(PDFName.of("A"), PDFDict);
    const uriVal = action.lookup(PDFName.of("URI"), PDFString);
    assert.ok(uriVal.decodeText().includes("amalgative-redline://punch?markupId=m-101&page=2"));

    const xlsx = buildRevisionChangeOrderXlsx({ projectTitle: "Tower A", report });
    assert.equal(xlsx[0], 0x50);
    assert.equal(xlsx[1], 0x4b);
    const xlsxStr = new TextDecoder().decode(xlsx);
    assert.ok(xlsxStr.includes("<f>SUM(E3:E3)</f>"));
    assert.ok(!xlsxStr.includes("Excel"));
  });
});

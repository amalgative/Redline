import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mergeAutoRoomProposals, type AutoRoomProposal } from "../measure/autoRoomRun";
import {
  exportUnitRatesCsv,
  parseUnitRatesCsv,
  type UnitRatePack,
} from "../measure/unitRates";
import {
  buildAiaG702G703Xlsx,
  buildAiaG703Schedule,
  computeAlternateBidBreakouts,
} from "../measure/bidWorkbook5d";
import {
  broadcastAddendumToRecord,
  broadcastAddendumToSequence,
  publishAddendumToPlanroom,
} from "./addendumSuiteBroadcast";
import { readZip } from "../export/zipArchive";
import { resolveAssemblies } from "../measure/assemblies";
import type { Markup } from "../scene/markup";

describe("Tracks 1–4 Polish & Suite Wave", () => {
  it("Track 2: mergeAutoRoomProposals combines checked rooms into one polygon & summed area", () => {
    const rooms: AutoRoomProposal[] = [
      {
        id: "r1",
        name: "101 OFFICE",
        page: 0,
        polygon: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
        areaValue: 100,
        areaLabel: "100.0 sq ft",
        perimeterValue: 40,
        perimeterLabel: "40.0 ft",
        openingGaps: 1,
        deductionRatio: 0.08,
        selected: true,
      },
      {
        id: "r2",
        name: "102 ALCOVE",
        page: 0,
        polygon: [
          { x: 100, y: 0 },
          { x: 150, y: 0 },
          { x: 150, y: 60 },
          { x: 100, y: 60 },
        ],
        areaValue: 45,
        areaLabel: "45.0 sq ft",
        perimeterValue: 24,
        perimeterLabel: "24.0 ft",
        openingGaps: 0,
        deductionRatio: 0,
        selected: true,
      },
      {
        id: "r3",
        name: "103 UNCHECKED",
        page: 0,
        polygon: [
          { x: 200, y: 0 },
          { x: 260, y: 0 },
          { x: 260, y: 60 },
          { x: 200, y: 60 },
        ],
        areaValue: 50,
        areaLabel: "50.0 sq ft",
        perimeterValue: 30,
        perimeterLabel: "30.0 ft",
        openingGaps: 0,
        deductionRatio: 0,
        selected: false,
      },
    ];

    const merged = mergeAutoRoomProposals(rooms);
    assert.equal(merged.length, 2);
    assert.equal(merged[0]!.name, "101 OFFICE + 102 ALCOVE");
    assert.equal(merged[0]!.areaValue, 145);
    assert.ok(merged[0]!.polygon.length >= 4);
    assert.equal(merged[1]!.id, "r3");
  });

  it("Track 3: CSV unit-rate books round-trip Labor/Material/Equipment/Sub breakdown", () => {
    const pack: UnitRatePack = {
      format: "amalgative-unit-rates",
      version: 1,
      name: "RSMeans 2026 Commercial",
      currency: "USD",
      updatedAt: 1,
      rates: [
        {
          assemblyId: "wall-interior-metal",
          componentId: "studs",
          label: "Metal Studs",
          laborCost: 4.5,
          materialCost: 5.0,
          equipmentCost: 0.25,
          subCost: 0.75,
          unitCost: 10.5,
        },
      ],
    };
    const csv = exportUnitRatesCsv(pack);
    assert.match(csv, /laborCost,materialCost,equipmentCost,subCost,unitCost/);
    const parsed = parseUnitRatesCsv(csv, "Imported");
    assert.ok(parsed);
    assert.equal(parsed.rates.length, 1);
    assert.equal(parsed.rates[0]!.laborCost, 4.5);
    assert.equal(parsed.rates[0]!.unitCost, 10.5);

    // Auto-sum when unitCost column is empty
    const autoSum = parseUnitRatesCsv(
      "assemblyId,componentId,label,laborCost,materialCost,equipmentCost,subCost,unitCost\nwall-1,gwb,GWB,6,8,1,0,\n",
    );
    assert.equal(autoSum?.rates[0]?.unitCost, 15);
  });

  it("Track 3: computeAlternateBidBreakouts & buildAiaG702G703Xlsx emit 3-tab formula OOXML workbook", async () => {
    const assemblies = resolveAssemblies([]);
    const markups: Markup[] = [
      {
        id: "m-base",
        type: "length",
        page: 0,
        layerId: "lay-base",
        author: "Est",
        createdAt: 1,
        subject: "Interior Wall",
        assemblyId: "wall-interior-metal",
        strokeColor: "#2563eb",
        fillColor: "transparent",
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillOpacity: 0,
        lineStyle: "solid",
        x1: 0,
        y1: 0,
        x2: 144,
        y2: 0,
      },
      {
        id: "m-alt",
        type: "length",
        page: 0,
        layerId: "lay-alt1",
        author: "Est",
        createdAt: 1,
        subject: "Alternate Wall",
        assemblyId: "wall-interior-metal",
        strokeColor: "#f59e0b",
        fillColor: "transparent",
        strokeWidth: 1.5,
        strokeOpacity: 1,
        fillOpacity: 0,
        lineStyle: "solid",
        x1: 0,
        y1: 50,
        x2: 72,
        y2: 50,
      },
    ];
    const breakout = computeAlternateBidBreakouts({
      markups,
      assemblies,
      calibration: {
        default: { scaleX: 1 / 12, scaleY: 1 / 12, isAnisotropic: false, unit: "foot", name: "1\" = 1'-0\"" },
        pages: {},
        regions: [],
      },
      layers: [
        { id: "lay-base", name: "Base Bid" },
        { id: "lay-alt1", name: "Alternate 1 — Lobby Partition" },
      ],
    });
    assert.equal(breakout.alternates.length, 1);
    assert.equal(breakout.alternates[0]!.kind, "add");
    assert.ok(breakout.baseRollup.grandTotal > 0);

    const sov = buildAiaG703Schedule(breakout.baseRollup, { projectTitle: "Tower A" });
    const xlsx = buildAiaG702G703Xlsx(sov, {
      alternates: breakout.alternates.map((a) => ({
        name: a.name,
        kind: a.kind,
        total: a.rollup.grandTotal,
      })),
    });
    const entries = await readZip(xlsx);
    assert.ok(entries.has("xl/workbook.xml"));
    assert.ok(entries.has("xl/worksheets/sheet1.xml"));
    assert.ok(entries.has("xl/worksheets/sheet2.xml"));
    assert.ok(entries.has("xl/worksheets/sheet3.xml"));

    const dec = new TextDecoder();
    const wbXml = dec.decode(entries.get("xl/workbook.xml")!);
    assert.match(wbXml, /G702 Summary/);
    assert.match(wbXml, /G703 Continuation/);
    assert.match(wbXml, /5D Cost Split/);

    const sheet1 = dec.decode(entries.get("xl/worksheets/sheet1.xml")!);
    assert.match(sheet1, /'G703 Continuation'!D/);
    assert.match(sheet1, /Alternate 1/);

    const sheet2 = dec.decode(entries.get("xl/worksheets/sheet2.xml")!);
    assert.match(sheet2, /<f>SUM\(D2:D/);
    assert.match(sheet2, /<f>ROUND\((?:IF\(\(I2\+J2\)&gt;0,\(I2\+J2\),D2\)|D2)\*/);
  });

  it("Track 4: Suite Broadcast guards offline Plan Room and pushes Sequence/Record deltas via fetchImpl", async () => {
    const pr = await publishAddendumToPlanroom({
      localDocId: "doc-1",
      fileName: "A-101.pdf",
      pdfBytes: new Uint8Array([1, 2, 3]),
      addendumName: "Addendum 1",
      impactedCount: 2,
      costDelta: 1200,
    });
    assert.equal(pr.ok, false);
    assert.match(pr.message, /Plan Room/i);

    const rec = await broadcastAddendumToRecord({
      serverUrl: "",
      workspace: "default",
      recordPackage: null,
    });
    assert.equal(rec.ok, false);

    const calls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response(JSON.stringify({ ok: true, id: "row-1" }), { status: 200 });
    };
    const seq = await broadcastAddendumToSequence({
      serverUrl: "https://server.example",
      token: "tok",
      roomId: "room-1",
      sheetId: "sheet-1",
      addendumName: "Addendum 1",
      impact: {
        diffCloudCount: 1,
        impactedMarkups: [],
        untouchedCount: 0,
        quantityDeltas: [
          {
            key: "doors",
            subject: "Doors",
            metric: "count",
            unit: "ea",
            beforeQty: 10,
            afterQty: 12,
            delta: 2,
            pctDelta: 20,
            status: "increased",
            markupIds: [],
          },
        ],
        baselineLabel: "Rev 1",
        costBefore: 1000,
        costAfter: 1500,
        costDelta: 500,
      },
      fetchImpl: mockFetch,
    });
    assert.equal(seq.ok, true);
    assert.equal(seq.count, 2);
    assert.equal(calls.length, 2);
  });

  it("Track 4 UI: bulkTagMarkups stamps custom.bidAlternate undoably and feeds computeAlternateBidBreakouts", async () => {
    const { useDocumentsStore } = await import("../../state/documentsStore");
    const { useSceneStore } = await import("../../state/sceneStore");
    const { useAiPanelStore } = await import("../../state/aiPanelStore");
    const docId = "doc-alt-tag-test";
    useDocumentsStore.setState((s) => ({
      ...s,
      activeDocId: docId,
      documents: [
        ...s.documents.filter((d) => d.id !== docId),
        { id: docId, name: "test.pdf", pageCount: 1, currentPage: 0, path: null, amedPath: null, schemaVersion: 1 },
      ],
    }));
    const mk: Markup = {
      id: "mk-alt-test-1",
      type: "length",
      page: 0,
      layerId: null,
      author: "Est",
      createdAt: 1,
      subject: "Lobby Partition",
      assemblyId: "wall-interior-metal",
      strokeColor: "#1d4ed8",
      fillColor: "transparent",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 0,
      lineStyle: "solid",
      x1: 0,
      y1: 0,
      x2: 144,
      y2: 0,
    };
    useSceneStore.getState().addMarkup(docId, mk);
    useSceneStore.getState().setSelection(docId, [mk.id]);
    const res = await useAiPanelStore.getState().bulkTagMarkups({ ids: [mk.id], bidAlternate: "Alt 1" });
    assert.equal(res.updated, 1);
    const updated = useSceneStore.getState().scenes[docId]?.markups.find((m) => m.id === mk.id);
    assert.equal(updated?.custom?.bidAlternate, "Alt 1");

    const breakout = computeAlternateBidBreakouts({
      markups: updated ? [updated] : [],
      assemblies: resolveAssemblies([]),
      calibration: {
        default: { scaleX: 1 / 12, scaleY: 1 / 12, isAnisotropic: false, unit: "foot", name: "1\" = 1'-0\"" },
        pages: {},
        regions: [],
      },
      layers: [],
    });
    assert.equal(breakout.alternates.length, 1);
    assert.equal(breakout.alternates[0]!.name, "Alt 1");
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { FHES, fixtureAbsent } from "../testing/fixtures.ts";
import {
  autoCountScheduledTagsOnPlan,
  parseEquipmentAndFixtureSchedules,
} from "../measure/scheduleEquipmentAutoCount.ts";
import { computeBidAlternatesAndRoomPivot } from "../measure/bidAlternatesAndRoomPivot.ts";
import { buildAiaG702G703Xlsx, buildAiaG703Schedule } from "../measure/bidWorkbook5d.ts";
import { buildSequenceSovUpsertPayload } from "../measure/sequence5dSync.ts";
import { autoTraceMarkupsFromCallouts } from "../measure/calloutVectorAutoTakeoff.ts";
import {
  buildSubmittalRegisterSequencePayload,
  extractCsiSubmittalRegister,
} from "./submittalRegisterExtractor.ts";
import { resolveAssemblies, rollupAssemblies } from "../measure/assemblies.ts";
import { computeBidRollup } from "../measure/bidRollup.ts";
import type { AreaMarkup } from "../scene/markup.ts";
import type { Space } from "../spaces/spaces.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { SubpathBounds } from "../geometry/contentPoints.ts";

const NO_FHES = fixtureAbsent(FHES);

function makeCal(scaleXFtPerPt: number): DocCalibration {
  return {
    default: { unit: "foot", scaleX: scaleXFtPerPt, scaleY: scaleXFtPerPt, isAnisotropic: false },
    pages: {},
    regions: [],
  };
}

describe("Wave 14 — Schedule Equipment Auto-Count, Base/Alternates + Room Pivot, Callout Filter & CSI Submittal Register", () => {
  it("FHES p.60 Plumbing Schedule -> p.62 Plumbing Plan & p.63 Mechanical Schedule: parses and auto-counts real tags", { skip: NO_FHES }, async () => {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;
    try {
      const loadRuns = async (p1: number) => {
        const pg = await doc.getPage(p1);
        const tc = await pg.getTextContent();
        return (tc.items as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>)
          .filter((it) => typeof it.str === "string" && it.str.trim() && Array.isArray(it.transform))
          .map((it) => ({
            str: it.str!,
            x: it.transform![4]!,
            y: it.transform![5]!,
            width: it.width ?? 0,
            height: it.height ?? 10,
          }));
      };

      const p60 = await loadRuns(60); // PLUMBING FIXTURE SCHEDULE
      const p62 = await loadRuns(62); // P-121 Plumbing Plan
      const p63 = await loadRuns(63); // FAN SCHEDULE / Diffusers

      const items = parseEquipmentAndFixtureSchedules([
        { page: 59, textRuns: p60 },
        { page: 62, textRuns: p63 },
      ]);
      assert.ok(items.some((i) => i.tag === "WC-1" && i.csiDivision === "22"), "expected WC-1 from FHES p.60");
      assert.ok(items.some((i) => i.tag === "L-1" && i.csiDivision === "22"), "expected L-1 from FHES p.60");
      assert.ok(items.some((i) => i.tag === "EF-12" && i.csiDivision === "23"), "expected EF-12 from FHES p.63");

      const counted = autoCountScheduledTagsOnPlan({
        scheduleItems: items,
        planTextRuns: p62,
        page: 61,
        author: "Plumbing Estimator",
      });
      assert.ok(counted.totalPlaced >= 3, `expected >=3 placed fixture counts on FHES p.62, got ${counted.totalPlaced}`);
      assert.ok(counted.rows.some((r) => r.tag === "WC-1"));
      assert.ok(counted.rows.some((r) => r.tag === "L-1"));
    } finally {
      await doc.cleanup();
    }
  });

  it("computes Base Bid + Add/Deduct Alternates, Room Cost Pivot, 4-tab .xlsx, and Sequence summary alternates", () => {
    const cal = makeCal(1 / 12);
    const assemblies = resolveAssemblies([]);
    const spaces: Space[] = [
      {
        id: "sp-101",
        name: "101 CLASSROOM",
        page: 0,
        color: "#0d9488",
        points: [{ x: 0, y: 0 }, { x: 240, y: 0 }, { x: 240, y: 240 }, { x: 0, y: 240 }], // 20x20 = 400 SF
      },
      {
        id: "sp-102",
        name: "102 HALLWAY",
        page: 0,
        color: "#2563eb",
        points: [{ x: 240, y: 0 }, { x: 360, y: 0 }, { x: 360, y: 240 }, { x: 240, y: 240 }], // 10x20 = 200 SF
      },
    ];
    const mkBase: AreaMarkup = {
      id: "mk-base",
      type: "area",
      page: 0,
      layerId: null,
      author: "E",
      createdAt: 0,
      strokeColor: "#0d9488",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillColor: "#0d9488",
      fillOpacity: 0.14,
      lineStyle: "solid",
      subject: "Classroom ACT Ceiling",
      assemblyId: "act-ceiling",
      points: [{ x: 10, y: 10 }, { x: 230, y: 10 }, { x: 230, y: 230 }, { x: 10, y: 230 }],
      custom: { csiDivision: "09" },
    };
    const mkAltAdd: AreaMarkup = {
      ...mkBase,
      id: "mk-alt-add",
      subject: "Hallway Premium Slab",
      assemblyId: "concrete-slab",
      depth: 0.5,
      points: [{ x: 250, y: 10 }, { x: 350, y: 10 }, { x: 350, y: 230 }, { x: 250, y: 230 }],
      custom: { csiDivision: "03", bidAlternate: "Alt 1: Upgraded Slab" },
    };
    const mkAltDeduct: AreaMarkup = {
      ...mkBase,
      id: "mk-alt-deduct",
      subject: "Omit Corridor Ceiling",
      points: [{ x: 250, y: 10 }, { x: 350, y: 10 }, { x: 350, y: 230 }, { x: 250, y: 230 }],
      custom: { csiDivision: "09", bidAlternate: "Alt 2 Deduct: Exposed Deck" },
    };

    const pivot = computeBidAlternatesAndRoomPivot({
      markups: [mkBase, mkAltAdd, mkAltDeduct],
      spaces,
      assemblies,
      calibration: cal,
    });
    assert.ok(pivot.baseBidGrandTotal > 0);
    assert.equal(pivot.alternates.length, 2);
    assert.equal(pivot.alternates.find((a) => a.name.includes("Alt 1"))?.kind, "add");
    assert.equal(pivot.alternates.find((a) => a.name.includes("Alt 2"))?.kind, "deduct");
    assert.equal(pivot.rooms.length, 2);
    assert.ok(pivot.rooms.every((r) => r.costPerSqFt > 0));

    const bom = rollupAssemblies([mkBase], assemblies, cal);
    const bid = computeBidRollup(bom, [mkBase], { groupBy: "csi", overheadPct: 10, profitPct: 5, taxPct: 0, spaces });
    const sov = buildAiaG703Schedule(bid, { projectTitle: "FHES Addition" });
    const xlsx = buildAiaG702G703Xlsx(sov, {
      alternates: pivot.alternates.map((a) => ({ name: a.name, kind: a.kind, total: a.grandTotal })),
      rooms: pivot.rooms,
    });
    // Valid OOXML ZIP header ("PK") and contains 4th tab "Room &amp; Level Pivot"
    assert.equal(xlsx[0], 0x50);
    assert.equal(xlsx[1], 0x4b);
    const text = new TextDecoder().decode(xlsx);
    assert.ok(text.includes("Room &amp; Level Pivot"), "expected 4th Room & Level Pivot worksheet in .xlsx");

    const seqPayload = buildSequenceSovUpsertPayload(sov, [mkBase], {
      docName: "FHES.pdf",
      alternates: pivot.alternates,
    });
    assert.equal(seqPayload.summary?.alt_1_name, "Alt 1: Upgraded Slab");
    assert.equal(typeof seqPayload.summary?.netAdjustedBidTotal, "number");
  });

  it("filters Callout-to-Vector Auto-Takeoff by trade category", () => {
    const subpaths: SubpathBounds[] = [
      { minX: 100, minY: 200, maxX: 300, maxY: 200, points: [{ x: 100, y: 200 }, { x: 300, y: 200 }] },
      { minX: 100, minY: 360, maxX: 300, maxY: 360, points: [{ x: 100, y: 360 }, { x: 300, y: 360 }] },
    ];
    const runs = [
      { str: "W18x35", x: 180, y: 206, width: 32, height: 10 },
      { str: '24"x14"', x: 180, y: 366, width: 34, height: 10 },
    ];
    const onlySteel = autoTraceMarkupsFromCallouts({
      textRuns: runs,
      subpaths,
      page: 0,
      calibration: makeCal(1 / 12),
      author: "E",
      categoryFilter: "structural-steel",
    });
    assert.equal(onlySteel.markups.length, 1);
    assert.equal(onlySteel.markups[0]!.custom?.csiDivision, "05");

    const onlyDuct = autoTraceMarkupsFromCallouts({
      textRuns: runs,
      subpaths,
      page: 0,
      calibration: makeCal(1 / 12),
      author: "E",
      categoryFilter: "mep-duct",
    });
    assert.equal(onlyDuct.markups.length, 1);
    assert.equal(onlyDuct.markups[0]!.custom?.csiDivision, "23");
  });

  it("extracts CSI MasterFormat Submittal Register from FHES Finish & Door schedules and builds Sequence payload", { skip: NO_FHES }, async () => {
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(fs.readFileSync(FHES)),
      disableFontFace: true,
    }).promise;
    try {
      const readTxt = async (p1: number) => {
        const pg = await doc.getPage(p1);
        const tc = await pg.getTextContent();
        return (tc.items as Array<{ str?: string }>).map((i) => i.str || "").join(" ");
      };
      const reg = extractCsiSubmittalRegister({
        sources: [
          { label: "A-171", text: await readTxt(43) },
          { label: "A-601", text: await readTxt(59) },
        ],
      });
      assert.ok(reg.items.length >= 10, `expected >=10 CSI sections on FHES A-171/A-601, got ${reg.items.length}`);
      assert.ok(reg.items.some((i) => i.csiSection === "08 71 00"));
      assert.ok(reg.items.some((i) => i.csiSection === "09 65 00"));
      const seq = buildSubmittalRegisterSequencePayload(reg, { projectTitle: "FHES Addition" });
      assert.equal(seq.sheetId, "submittal-register");
      assert.equal(seq.rows.length, reg.items.length);
    } finally {
      await doc.cleanup();
    }
  });
});

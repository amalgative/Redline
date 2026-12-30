import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { conductor } from "../conductor/conductor.ts";
import { registerConductorActions } from "../conductor/actions.ts";
import { takeoffAssistant } from "./profiles.ts";
import { BUILTIN_TAKEOFF_ASSEMBLIES, rollupAssemblies } from "../measure/assemblies.ts";
import {
  buildEmbodiedCarbon6dXlsx,
  buildSequenceEnergyAuditUpsertPayload,
  computeEmbodiedCarbon6dReport,
  formatEmbodiedCarbon6dMarkdown,
} from "../measure/embodiedCarbon6d.ts";
import {
  analyzeStructuralConcreteAndSteel,
  formatStructuralTakeoffMarkdown,
} from "../measure/structuralConcreteTakeoff.ts";
import { buildSetMaster5dRollup, buildSetMaster5dXlsx } from "../sets/setMaster5dWorkbook.ts";
import { buildPreconTurnoverZip } from "../measure/preconTurnoverPackage.ts";
import { parseSubcontractorQuoteCsv } from "../measure/bidLeveling.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { AreaMarkup, LengthMarkup, Markup } from "../scene/markup.ts";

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
    author: "Estimator",
    createdAt: 1,
    strokeColor: "#2563eb",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#2563eb",
    fillOpacity: 0.14,
    lineStyle: "solid",
    points: pts,
    subject: "Structural Slab",
    ...extra,
  };
}

function makeLen(id: string, x1: number, y1: number, x2: number, y2: number, extra?: Partial<LengthMarkup>): LengthMarkup {
  return {
    id,
    type: "length",
    page: 0,
    layerId: null,
    author: "Estimator",
    createdAt: 1,
    strokeColor: "#dc2626",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 0,
    lineStyle: "solid",
    x1,
    y1,
    x2,
    y2,
    subject: "W18x35 Girder",
    ...extra,
  };
}

describe("Wave 11 — Competitive Leapfrog v5 (6D Carbon, Structural, Set Master, Turnover, MCP)", () => {
  it("Track 1: registers 5D/6D takeoff Conductor actions and wires them into Takeoff Assistant safely", () => {
    registerConductorActions();
    const names = new Set(conductor.list().map((a) => a.name));
    for (const expected of [
      "takeoff.autoTrace",
      "takeoff.detectMepFittings",
      "takeoff.analyzeEarthworkSlope",
      "takeoff.analyzeStructural",
      "takeoff.embodiedCarbon",
      "takeoff.syncSequenceBid",
    ]) {
      assert.ok(names.has(expected), `Missing Conductor action ${expected}`);
    }
    const ta = takeoffAssistant();
    assert.ok(ta.allowed.has("takeoff.autoTrace"));
    assert.ok(ta.allowed.has("takeoff.analyzeStructural"));
    assert.ok(ta.allowed.has("takeoff.embodiedCarbon"));
    assert.ok(!ta.preApproved.has("takeoff.autoTrace"));
    assert.ok(!ta.preApproved.has("takeoff.analyzeStructural"));
  });

  it("Track 2: computes 6D Embodied Carbon & UNIFORMAT II rollup, formula .xlsx, and Sequence ENERGYAUDIT payload", () => {
    const slab = makeArea(
      "s1",
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }],
      { assemblyId: "concrete-slab" },
    );
    const bom = rollupAssemblies([slab], BUILTIN_TAKEOFF_ASSEMBLIES, CAL_1FT);
    const baseReport = computeEmbodiedCarbon6dReport({
      projectTitle: "Civic Center",
      bom,
      markups: [slab],
      lowCarbonAlternate: false,
    });
    assert.ok(baseReport.elements.some((e) => e.uniformatCode === "A10"));
    assert.ok(baseReport.totalTCo2e > 0);
    assert.ok(baseReport.lowCarbonTotalTCo2e < baseReport.totalTCo2e);
    assert.ok(baseReport.savedPct > 10);
    assert.ok(formatEmbodiedCarbon6dMarkdown(baseReport).includes("A10"));

    const xlsx = buildEmbodiedCarbon6dXlsx(baseReport);
    assert.equal(xlsx[0], 0x50);
    assert.equal(xlsx[1], 0x4b);
    const xlsxStr = new TextDecoder().decode(xlsx);
    assert.ok(xlsxStr.includes("UNIFORMAT II 6D Summary"));
    assert.ok(xlsxStr.includes("<f>SUM(E3:"));
    assert.ok(!xlsxStr.includes("Excel"));

    const seqPayload = buildSequenceEnergyAuditUpsertPayload(baseReport);
    assert.equal(seqPayload.keyColumn, "uniformatCode");
    assert.ok(seqPayload.rows.length >= 1);
  });

  it("Track 3: parses structural slab thickness, formwork SFCA, ASTM rebar tons, and W18x35 steel tons", () => {
    const slab = makeArea("sl-1", [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 40 },
      { x: 0, y: 40 },
    ]);
    const girder = makeLen("st-1", 100, 0, 140, 0); // 40 ft of W18x35 => 1,400 lbs => 0.700 tons

    const res = analyzeStructuralConcreteAndSteel({
      markups: [slab, girder],
      page: 0,
      calibration: CAL_1FT,
      textRuns: [
        { str: '8" CONC SLAB #5 @ 12" EW', x: 20, y: 20, width: 60, height: 10 },
        { str: "W18x35", x: 115, y: 5, width: 30, height: 10 },
      ],
    });

    assert.equal(res.rows.length, 2);
    const slabRow = res.rows.find((r) => r.kind === "concrete-slab")!;
    const steelRow = res.rows.find((r) => r.kind === "structural-steel")!;
    // 2400 SF * (8/12 ft) * 1.05 / 27 = 62.22 CY
    assert.ok(Math.abs(slabRow.concreteCy - 62.22) < 0.1);
    // Edge formwork = 200 ft * 0.6667 ft = 133.33 SFCA
    assert.ok(Math.abs(slabRow.formworkSfca - 133.33) < 0.5);
    assert.ok(slabRow.rebarTons > 2.5);
    assert.equal(steelRow.steelLbs, 1400);
    assert.equal(steelRow.steelTons, 0.7);
    assert.ok(formatStructuralTakeoffMarkdown(res).includes("W18X35"));
  });

  it("Track 4: rolls up Set-Wide Multi-PDF Master 5D/6D workbook skipping superseded sheets", () => {
    const archMk = makeArea(
      "a-1",
      [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }],
      { page: 0, assemblyId: "act-ceiling", custom: { csiDivision: "09" } },
    );
    const supersededMk = makeArea(
      "a-old",
      [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 40 }, { x: 0, y: 40 }],
      { page: 1, assemblyId: "act-ceiling", custom: { csiDivision: "09" } },
    );
    const structMk = makeArea(
      "s-1",
      [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }],
      { page: 0, assemblyId: "concrete-slab", custom: { csiDivision: "03" } },
    );

    const master = buildSetMaster5dRollup({
      setName: "Hospital Wing Bid Set",
      docs: [
        {
          docId: "d1",
          docName: "Architectural.pdf",
          markups: [archMk, supersededMk],
          calibration: CAL_1FT,
          spaces: [],
          supersededPages: new Set([1]),
        },
        {
          docId: "d2",
          docName: "Structural.pdf",
          markups: [structMk],
          calibration: CAL_1FT,
          spaces: [],
        },
      ],
      assemblies: BUILTIN_TAKEOFF_ASSEMBLIES,
    });

    assert.equal(master.docCount, 2);
    assert.equal(master.markupCount, 2);
    assert.equal(master.supersededSkipped, 1);
    assert.ok(master.schedule.totalScheduledValue > 0);
    assert.ok(master.carbon.totalTCo2e > 0);

    const xlsx = buildSetMaster5dXlsx(master);
    assert.equal(xlsx[0], 0x50);
    assert.equal(xlsx[1], 0x4b);
    const txt = new TextDecoder().decode(xlsx);
    assert.ok(txt.includes("Discipline PDF Breakdown"));
    assert.ok(txt.includes("Architectural.pdf"));
    assert.ok(txt.includes("Structural.pdf"));
  });

  it("Track 5: buildPreconTurnoverZip packages plans, 5D/6D workbooks, leveling, brief, and rate provenance", async () => {
    const src = await PDFDocument.create();
    src.addPage([612, 792]);
    const pdfBytes = await src.save();

    const markups: Markup[] = [
      makeArea(
        "m-1",
        [{ x: 40, y: 40 }, { x: 120, y: 40 }, { x: 120, y: 120 }, { x: 40, y: 120 }],
        { assemblyId: "concrete-slab", custom: { csiDivision: "03" } },
      ),
    ];
    const q1 = parseSubcontractorQuoteCsv("Apex Concrete", "CSI Code,Description,Amount\n03 00 00,Concrete,9500\n");

    const out = await buildPreconTurnoverZip({
      pdfBytes,
      projectTitle: "Hospital Wing",
      docName: "S101.pdf",
      markups,
      spaces: [],
      assemblies: BUILTIN_TAKEOFF_ASSEMBLIES,
      calibration: CAL_1FT,
      subQuotes: [q1],
      qaMarkdown: "All pre-bid checks passed.",
    });

    assert.equal(out.fileCount, 7);
    assert.equal(out.zipBytes[0], 0x50);
    assert.equal(out.zipBytes[1], 0x4b);
    const zipStr = new TextDecoder().decode(out.zipBytes);
    assert.ok(zipStr.includes("01-annotated-takeoff-plans.pdf"));
    assert.ok(zipStr.includes("02-aia-g702-g703-5d-sov.xlsx"));
    assert.ok(zipStr.includes("03-uniformat-6d-carbon.xlsx"));
    assert.ok(zipStr.includes("04-subcontractor-bid-leveling.xlsx"));
    assert.ok(zipStr.includes("05-precon-turnover-brief.md"));
    assert.ok(zipStr.includes("06-project-assemblies-and-rates.json"));
  });
});

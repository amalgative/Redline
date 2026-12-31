import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { useNotificationsStore } from "../../state/notificationsStore.ts";
import { BUILTIN_TAKEOFF_ASSEMBLIES, rollupAssemblies } from "../measure/assemblies.ts";
import { bindBuiltinAssemblies, inferBuiltinAssemblyId } from "../measure/autoAssemblyBinder.ts";
import {
  analyzeElectricalAndFireAlarmTakeoff,
  analyzeExteriorElevationTakeoff,
  analyzePlumbingSlopeAndFixtureTakeoff,
} from "../measure/multiTradeAutoTakeoff.ts";
import { detectSheetDiscipline } from "../measure/guidedSheetTakeoff.ts";
import { isTakeoffEligibleSheet } from "../measure/batchSheetTakeoff.ts";
import { solveGoalSeekBidMargin } from "../measure/goalSeekBidSolver.ts";
import type { AreaMarkup, PolylengthMarkup } from "../scene/markup.ts";
import type { DocCalibration } from "../measure/calibration.ts";
import type { SubpathBounds } from "../geometry/contentPoints.ts";

const CAL_12: DocCalibration = {
  default: { unit: "foot", scaleX: 1 / 12, scaleY: 1 / 12, isAnisotropic: false },
  pages: {},
  regions: [],
};

function rectSubpath(x: number, y: number, w: number, h: number): SubpathBounds {
  return {
    minX: x,
    minY: y,
    maxX: x + w,
    maxY: y + h,
    points: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
      { x, y },
    ],
  };
}

describe("Wave 17 — Notification Quick-Reply, Auto-Pricing, Multi-Trade Elevation/Elec/Plumb & Goal-Seek", () => {
  it("Track 1a: stores chat & AI replyChannel on notifications and records inline quick-reply", () => {
    useNotificationsStore.getState().clearAll();
    const id = useNotificationsStore.getState().pushNotification({
      severity: "info",
      source: "chat",
      message: "Alice: Did you catch the addenda on A-121?",
      replyChannel: {
        kind: "planroom",
        replyToId: "msg-42",
        senderName: "Alice",
        placeholder: "Quick reply to Plan Room…",
      },
    });
    const item = useNotificationsStore.getState().items.find((x) => x.id === id);
    assert.ok(item?.replyChannel?.kind === "planroom");
    assert.equal(item?.read, false);

    useNotificationsStore.getState().recordNotificationReply(id, "Yes, re-snapped already!");
    const after = useNotificationsStore.getState().items.find((x) => x.id === id);
    assert.equal(after?.repliedText, "Yes, re-snapped already!");
    assert.equal(after?.read, true);
  });

  it("Track 1b: auto-binds built-in 5D assemblies to generated finish & partition markups for non-zero direct cost", () => {
    const floor: AreaMarkup = {
      id: "mk-rf1",
      type: "area",
      page: 0,
      layerId: null,
      author: "user",
      createdAt: 0,
      subject: "Floor Finish — RF-1",
      strokeColor: "#059669",
      fillColor: "#059669",
      strokeWidth: 1.5,
      strokeOpacity: 1,
      fillOpacity: 0.14,
      lineStyle: "solid",
      points: [
        { x: 0, y: 0 },
        { x: 240, y: 0 },
        { x: 240, y: 240 },
        { x: 0, y: 240 },
      ],
    };
    const base: PolylengthMarkup = {
      id: "mk-rb1",
      type: "polylength",
      page: 0,
      layerId: null,
      author: "user",
      createdAt: 0,
      subject: "Wall Base — RB-1",
      strokeColor: "#d97706",
      fillColor: "transparent",
      strokeWidth: 2,
      strokeOpacity: 1,
      fillOpacity: 0,
      lineStyle: "solid",
      closed: true,
      points: [
        { x: 0, y: 0 },
        { x: 240, y: 0 },
        { x: 240, y: 240 },
        { x: 0, y: 240 },
        { x: 0, y: 0 },
      ],
    };
    assert.equal(inferBuiltinAssemblyId(floor), "finish-floor-resilient");
    assert.equal(inferBuiltinAssemblyId(base), "finish-wall-base");

    const bound = bindBuiltinAssemblies([floor, base]);
    const bom = rollupAssemblies(bound, BUILTIN_TAKEOFF_ASSEMBLIES, CAL_12);
    const totalCost = bom.reduce((s, r) => s + r.totalCost, 0);
    assert.ok(totalCost > 2500, `expected >$2500 auto-priced finish cost, got $${totalCost}`);
  });

  it("Track 2: unlocks Exterior Elevations (Siding w/ window cutouts), Electrical wire multipliers & Plumbing DWV slope", () => {
    assert.equal(detectSheetDiscipline("A-201 EXTERIOR ELEVATIONS", "FIBER CEMENT SIDING").discipline, "elevation");
    assert.equal(isTakeoffEligibleSheet("A-201 EXTERIOR ELEVATIONS", "FIBER CEMENT SIDING").eligible, true);
    assert.equal(detectSheetDiscipline("E-101 LIGHTING PLAN", "LP-1 3#12").discipline, "electrical");

    // Exterior elevation: 400x200 facade with 60x60 window cutout
    const facade = rectSubpath(100, 100, 400, 200);
    const win = rectSubpath(180, 150, 60, 60);
    const elev = analyzeExteriorElevationTakeoff(
      [facade, win],
      [{ str: "FIBER CEMENT SIDING", x: 150, y: 120, width: 100, height: 10 }],
      CAL_12,
      0,
      { pageSize: { width: 1200, height: 800 } },
    );
    assert.equal(elev.facadeCount, 1);
    assert.equal(elev.openingCutoutCount, 1);
    assert.ok(elev.netCladdingSqFt > 500 && elev.netCladdingSqFt < 560, `expected net ~530 SF, got ${elev.netCladdingSqFt}`);
    assert.ok(elev.trimFlashingLf >= 19.5, `expected ~20 LF window flashing, got ${elev.trimFlashingLf}`);

    // Electrical: luminaire + panel + 3#12 conduit run (120pt = 10 LF conduit -> 40 LF wire incl. GND)
    const conduitSub: SubpathBounds = {
      minX: 100,
      minY: 100,
      maxX: 220,
      maxY: 100,
      points: [{ x: 100, y: 100 }, { x: 220, y: 100 }],
    };
    const elec = analyzeElectricalAndFireAlarmTakeoff(
      [conduitSub],
      [
        { str: "EXIT", x: 50, y: 50, width: 20, height: 10 },
        { str: "LP-1", x: 300, y: 50, width: 24, height: 10 },
        { str: "3#12", x: 150, y: 95, width: 20, height: 10 },
      ],
      CAL_12,
      0,
    );
    assert.equal(elec.deviceCount, 2);
    assert.equal(elec.conduitRuns, 1);
    assert.equal(elec.totalConduitLf, 10);
    assert.equal(elec.totalWireLf, 40);

    // Plumbing: 4" SAN sloped DWV run adjacent to WC-1 fixture (+3.5 ft riser stub)
    const pipeSub: SubpathBounds = {
      minX: 100,
      minY: 200,
      maxX: 220,
      maxY: 200,
      points: [{ x: 100, y: 200 }, { x: 220, y: 200 }],
    };
    const plumb = analyzePlumbingSlopeAndFixtureTakeoff(
      [pipeSub],
      [
        { str: '4" SAN', x: 140, y: 195, width: 30, height: 10 },
        { str: "WC-1", x: 105, y: 210, width: 22, height: 10 },
      ],
      CAL_12,
      0,
    );
    assert.equal(plumb.dwvRuns, 1);
    assert.equal(plumb.fixtureStubRisers, 1);
    assert.ok(plumb.totalPipeLf > 13.5, `expected ~13.7 LF (10*1.02 + 3.5), got ${plumb.totalPipeLf}`);
  });

  it("Track 4: Goal-Seek Bid Solver solves exact OH% or reports direct VE savings gap", () => {
    const ok = solveGoalSeekBidMargin({
      baseDirectCost: 100000,
      targetGrandTotal: 115500,
      currentProfitPct: 5,
    });
    assert.equal(ok.feasible, true);
    assert.equal(ok.solvedOverheadPct, 10);
    assert.equal(ok.solvedGrandTotal, 115500);

    const short = solveGoalSeekBidMargin({
      baseDirectCost: 100000,
      targetGrandTotal: 94500,
      currentProfitPct: 5,
    });
    assert.equal(short.feasible, false);
    assert.equal(short.solvedOverheadPct, 0);
    assert.equal(short.requiredVeSavings, 10000);
  });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { applyFormat, pickFormat } from "./format.ts";
import type { Markup } from "./markup.ts";
import type { CustomHatchPattern } from "../palettes/hatchSets.ts";
import type { CustomLineStyle } from "../palettes/lineStyleSets.ts";

const CUSTOM_LINE: CustomLineStyle = {
  id: "cl-1",
  name: "Gas",
  elements: [
    { kind: "line", id: "e-1", dash: [10, 4], width: 1, offset: 0 },
  ],
};

const CUSTOM_HATCH: CustomHatchPattern = {
  id: "ch-1",
  name: "Brick",
  families: [{ angle: 0, origin: [0, 0], delta: [0, 12], dash: [] }],
};

const baseRect = (extra: Record<string, unknown> = {}): Markup =>
  ({
    id: "r1",
    type: "rectangle",
    page: 0,
    layerId: null,
    x: 10,
    y: 20,
    width: 100,
    height: 60,
    strokeColor: "#ff3b30",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#cccccc",
    fillOpacity: 0.4,
    lineStyle: "solid",
    author: "t",
    createdAt: 0,
    subject: "s",
    ...extra,
  }) as unknown as Markup;

test("Format Painter copies customLine and dashArray while clearing conflicting line fields", () => {
  const srcCustom = baseRect({ lineStyle: "dashed", customLine: CUSTOM_LINE });
  const targetDash = baseRect({ id: "t1", lineStyle: "dashed", dashArray: [6, 3] });
  const paintedCustom = applyFormat(targetDash, pickFormat(srcCustom)) as unknown as Record<string, unknown>;
  assert.deepEqual(paintedCustom.customLine, CUSTOM_LINE);
  assert.equal("dashArray" in paintedCustom, false);

  const srcPlain = baseRect({ lineStyle: "solid" });
  const repaintedPlain = applyFormat(paintedCustom as unknown as Markup, pickFormat(srcPlain)) as unknown as Record<string, unknown>;
  assert.equal(repaintedPlain.lineStyle, "solid");
  assert.equal("customLine" in repaintedPlain, false);
  assert.equal("dashArray" in repaintedPlain, false);
});

test("Format Painter copies hatch, hatchScale, and customHatch mutually exclusively", () => {
  const srcCustom = baseRect({ hatchScale: 1.5, customHatch: CUSTOM_HATCH });
  const targetBuiltin = baseRect({ id: "t2", hatch: "diagonal", hatchScale: 1 });
  const paintedCustom = applyFormat(targetBuiltin, pickFormat(srcCustom)) as unknown as Record<string, unknown>;
  assert.deepEqual(paintedCustom.customHatch, CUSTOM_HATCH);
  assert.equal(paintedCustom.hatchScale, 1.5);
  assert.equal("hatch" in paintedCustom, false);

  const srcBuiltin = baseRect({ hatch: "cross", hatchScale: 2 });
  const paintedBuiltin = applyFormat(paintedCustom as unknown as Markup, pickFormat(srcBuiltin)) as unknown as Record<string, unknown>;
  assert.equal(paintedBuiltin.hatch, "cross");
  assert.equal(paintedBuiltin.hatchScale, 2);
  assert.equal("customHatch" in paintedBuiltin, false);

  const srcSolid = baseRect({ fillColor: "#eeeeee" });
  const paintedSolid = applyFormat(paintedBuiltin as unknown as Markup, pickFormat(srcSolid)) as unknown as Record<string, unknown>;
  assert.equal(paintedSolid.fillColor, "#eeeeee");
  assert.equal("hatch" in paintedSolid, false);
  assert.equal("customHatch" in paintedSolid, false);
  assert.equal("hatchScale" in paintedSolid, false);
});

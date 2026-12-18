import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUILTIN_TAKEOFF_ASSEMBLIES,
  CSI_MASTERFORMAT_PACKS,
  evaluateAssemblyForMarkup,
  exportCostCatalogCsv,
  importCostCatalogCsv,
  mergeCsiPackAssemblies,
  parseAssembliesJson,
  resolveAssemblies,
  rollupAssemblies,
  serializeAssembliesJson,
  validateAssemblyFormula,
  type TakeoffAssembly,
} from "./assemblies.ts";
import type { PolylengthMarkup, AreaMarkup } from "../scene/markup.ts";
import type { DocCalibration } from "./calibration.ts";

// 72 PDF pt = 1 foot (1:12 scale on 72 dpi point model -> scaleX = 1/72 ft/pt)
const FT_CAL: DocCalibration = {
  regions: [],
  default: { unit: "foot", scaleX: 1 / 72, scaleY: 1 / 72, isAnisotropic: false, name: "1\" = 12'" },
  pages: {},
};

test("evaluateAssemblyForMarkup computes multi-output wall framing & GWB quantities cleanly", () => {
  const wall: PolylengthMarkup = {
    id: "w1",
    type: "polylength",
    page: 0,
    layerId: null,
    author: "Est",
    createdAt: 1,
    subject: "Interior Wall",
    strokeColor: "#00a2ff",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "none",
    fillOpacity: 0,
    lineStyle: "solid",
    closed: false,
    points: [
      { x: 0, y: 0 },
      { x: 720, y: 0 }, // 10 ft
    ],
    depth: 10, // 10 ft tall -> WallArea = 100 SF
    assemblyId: "wall-interior-metal",
  };

  const asm = BUILTIN_TAKEOFF_ASSEMBLIES.find((a) => a.id === "wall-interior-metal")!;
  const lines = evaluateAssemblyForMarkup(asm, wall, FT_CAL);
  const byComp = new Map(lines.map((l) => [l.componentId, l]));
  assert.equal(byComp.get("studs")!.quantity, Math.ceil(10 / 1.3333) + 1);
  assert.equal(byComp.get("track")!.quantity, 20);
  assert.equal(byComp.get("gwb")!.quantity, Math.ceil((100 * 2) / 32 * 1.1));
  assert.equal(byComp.get("insul")!.quantity, 100);
});

test("rollupAssemblies aggregates multiple markups assigned to assemblies", () => {
  const slab: AreaMarkup = {
    id: "s1",
    type: "area",
    page: 0,
    layerId: null,
    author: "Est",
    createdAt: 1,
    subject: "SOG",
    strokeColor: "#22c55e",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: "#22c55e",
    fillOpacity: 0.2,
    lineStyle: "solid",
    points: [
      { x: 0, y: 0 },
      { x: 720, y: 0 },
      { x: 720, y: 720 },
      { x: 0, y: 720 }, // 10x10 ft = 100 SF
    ],
    depth: 0.5, // 6 in -> 50 CF
    assemblyId: "concrete-slab",
  };

  const rollup = rollupAssemblies([slab, { ...slab, id: "s2" }], resolveAssemblies(), FT_CAL);
  const cy = rollup.find((r) => r.componentId === "concrete-cy")!;
  assert.ok(cy.quantity > 3.8 && cy.quantity < 4.0, `expected ~3.89 CY, got ${cy.quantity}`);
  assert.deepEqual(cy.markupIds, ["s1", "s2"]);
});

test("JSON/CSV cost library round-trip updates unit costs, adds custom assemblies, and rejects bad formulas", () => {
  const custom: TakeoffAssembly = {
    id: "cmu-wall",
    name: "8\" CMU Partition",
    components: [
      { id: "block", name: "8\" CMU Block", unit: "ea", formula: "CEIL(Length * 10 * 1.125)", unitCost: 3.4 },
      { id: "grout", name: "Core Fill Grout", unit: "CY", formula: "ROUND(Area * 0.015, 2)", unitCost: 175 },
    ],
  };
  const resolved = resolveAssemblies([custom]);
  assert.equal(resolved.length, BUILTIN_TAKEOFF_ASSEMBLIES.length + 1);

  const json = serializeAssembliesJson([custom]);
  const parsed = parseAssembliesJson(json);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.assemblies.length, 1);
  assert.equal(parsed.assemblies[0]!.components[0]!.unitCost, 3.4);

  const badCheck = validateAssemblyFormula("Area / (1 -");
  assert.equal(badCheck.ok, false);

  const csv = exportCostCatalogCsv(resolved);
  const patchedCsv = csv +
    'cmu-wall,"8"" CMU Partition",block,"8"" CMU Block",ea,CEIL(Length * 10 * 1.125),$4.25\n' +
    'custom-roof,TPO Roofing,membrane,60-mil TPO Membrane,SF,"ROUND(Area * 1.08, 1)",5.50\n';
  const imported = importCostCatalogCsv(patchedCsv, resolved);
  assert.deepEqual(imported.errors, []);
  assert.equal(imported.createdCount, 1);
  const updatedCmu = imported.assemblies.find((a) => a.id === "cmu-wall")!;
  assert.equal(updatedCmu.components.find((c) => c.id === "block")!.unitCost, 4.25);
  assert.equal(imported.assemblies.find((a) => a.id === "custom-roof")!.components[0]!.unitCost, 5.5);
});

test("CSI_MASTERFORMAT_PACKS formulas are valid and mergeCsiPackAssemblies merges cleanly without duplication", () => {
  assert.equal(CSI_MASTERFORMAT_PACKS.length, 4);
  for (const pack of CSI_MASTERFORMAT_PACKS) {
    assert.ok(pack.assemblies.length >= 2, pack.id);
    for (const asm of pack.assemblies) {
      for (const comp of asm.components) {
        const chk = validateAssemblyFormula(comp.formula);
        assert.equal(chk.ok, true, `${pack.id}/${asm.id}/${comp.id}: ${chk.error}`);
      }
    }
  }

  const first = mergeCsiPackAssemblies([], "div-03-concrete");
  assert.equal(first.addedCount, 2);
  assert.equal(first.updatedCount, 0);
  assert.equal(first.assemblies.length, 2);

  const second = mergeCsiPackAssemblies(first.assemblies, "div-03-concrete");
  assert.equal(second.addedCount, 0);
  assert.equal(second.updatedCount, 2);
  assert.equal(second.assemblies.length, 2);

  const combined = mergeCsiPackAssemblies(second.assemblies, "div-23-hvac");
  assert.equal(combined.addedCount, 2);
  assert.equal(combined.assemblies.length, 4);
});

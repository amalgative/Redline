import assert from "node:assert/strict";
import { test } from "node:test";
import { computeBidRollup } from "../measure/bidRollup";
import { evaluateFormulaExpression, translateFormulaToXlsx } from "./customColumns";

test("Bid Formula Engine v2 supports ROUNDUP, ROUNDDOWN, CLAMP, MOD, logic, IFERROR, RATE, and string equality", () => {
  assert.equal(evaluateFormulaExpression("ROUNDUP(2.14, 1)", {}).num, 2.2);
  assert.equal(evaluateFormulaExpression("ROUNDDOWN(2.99, 1)", {}).num, 2.9);
  assert.equal(evaluateFormulaExpression("CLAMP(150, 10, 100)", {}).num, 100);
  assert.equal(evaluateFormulaExpression("MOD(10, 3)", {}).num, 1);
  assert.equal(evaluateFormulaExpression("AND(1, 2)", {}).num, 1);
  assert.equal(evaluateFormulaExpression("AND(1, 0)", {}).num, 0);
  assert.equal(evaluateFormulaExpression("OR(0, 5)", {}).num, 1);
  assert.equal(evaluateFormulaExpression("NOT(0)", {}).num, 1);
  assert.equal(evaluateFormulaExpression("IFERROR(10 / 0, 42)", {}).num, 42);
  assert.equal(
    evaluateFormulaExpression('IF(Subject == "Wall", Area * RATE("drywall"), 0)', { area: 100 }, {
      strings: { subject: "Wall" },
      rates: { drywall: 3.5 },
    }).num,
    350,
  );

  assert.equal(
    translateFormulaToXlsx("ROUNDUP(Area)", 5, { area: "C" }),
    "ROUNDUP(N(C5),0)",
  );
  assert.equal(
    translateFormulaToXlsx("CLAMP(Area, 10, 100)", 5, { area: "C" }),
    "MAX(10,MIN(100,N(C5)))",
  );
  assert.equal(
    translateFormulaToXlsx("IFERROR(Area / Count, 0)", 5, { area: "C", count: "D" }),
    "IFERROR((N(C5)/N(D5)),0)",
  );
});

test("computeBidRollup groups rows by CSI Division", () => {
  const summary = computeBidRollup(
    [
      { assemblyId: "a1", assemblyName: "Slab", componentId: "c1", componentName: "Concrete 4in", quantity: 10, unit: "CY", totalCost: 1500, markupIds: [] },
      { assemblyId: "a2", assemblyName: "Outlets", componentId: "c2", componentName: "26 05 00 Receptacle", quantity: 5, unit: "EA", totalCost: 400, markupIds: [] },
    ],
    [],
    { groupBy: "csi", overheadPct: 10, profitPct: 0, taxPct: 0 },
  );
  assert.equal(summary.lines.length, 2);
  assert.ok(summary.lines.some((l) => l.label.startsWith("03 — Concrete")));
  assert.ok(summary.lines.some((l) => l.label.startsWith("26 — Electrical")));
  assert.equal(summary.directSubtotal, 1900);
});

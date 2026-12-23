import test from "node:test";
import assert from "node:assert/strict";
import {
  detectCalcOrderCycles,
  evaluateCalculations,
  formatFieldValue,
  orderCalculatedFields,
  parseCalcAction,
  parseFormatAction,
  parseNumericValue,
  serializeCalcAction,
  serializeFormatAction,
  type FieldActionSpec,
  type FormFieldCalc,
  type FormFieldFormat,
} from "./formCalc";

test("format serialize/parse round-trips number, currency, percent, date, and none", () => {
  const cases: FormFieldFormat[] = [
    { kind: "number", decimals: 2, thousands: true },
    { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" },
    { kind: "number", decimals: 0, thousands: false, currencySymbol: "€" },
    { kind: "percent", decimals: 1 },
    { kind: "date", pattern: "yyyy-mm-dd" },
    { kind: "date", pattern: "mm/dd/yyyy" },
    { kind: "date", pattern: "dd/mm/yyyy" },
  ];
  for (const c of cases) {
    const js = serializeFormatAction(c);
    assert.ok(js, `expected JS for ${JSON.stringify(c)}`);
    assert.deepEqual(parseFormatAction(js!), c);
  }
  assert.equal(serializeFormatAction({ kind: "none" }), null);
  assert.equal(parseFormatAction("app.alert('custom');"), null);
});

test("calc serialize/parse round-trips all five ops and brackets", () => {
  for (const op of ["SUM", "AVG", "PRD", "MIN", "MAX"] as const) {
    const calc: FormFieldCalc = { op, sources: ["Item.1", "Subtotal"] };
    const js = serializeCalcAction(calc);
    assert.ok(js);
    assert.deepEqual(parseCalcAction(js!), calc);
  }
  assert.deepEqual(parseCalcAction(`AFSimple_Calculate('MIN', ['A', 'B']);`), {
    op: "MIN",
    sources: ["A", "B"],
  });
  assert.equal(serializeCalcAction({ op: "SUM", sources: [] }), null);
  assert.equal(parseCalcAction("event.value = 42;"), null);
});

test("parseNumericValue and formatFieldValue handle currency, commas, negatives, percent, and dates", () => {
  assert.equal(parseNumericValue(" $1,234.50 "), 1234.5);
  assert.equal(parseNumericValue("($90.25)"), -90.25);
  assert.equal(parseNumericValue("15%"), 0.15);
  assert.equal(parseNumericValue("abc"), null);

  assert.equal(
    formatFieldValue("1234.5", { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" }),
    "$1,234.50",
  );
  assert.equal(
    formatFieldValue("-42", { kind: "number", decimals: 2, thousands: false, currencySymbol: "$" }),
    "-$42.00",
  );
  assert.equal(formatFieldValue("0.125", { kind: "percent", decimals: 1 }), "12.5%");
  assert.equal(formatFieldValue("12.5%", { kind: "percent", decimals: 1 }), "12.5%");
  assert.equal(formatFieldValue("2026-12-14", { kind: "date", pattern: "mm/dd/yyyy" }), "12/14/2026");
  assert.equal(formatFieldValue("12/14/2026", { kind: "date", pattern: "dd/mm/yyyy" }), "14/12/2026");
  assert.equal(formatFieldValue("14/12/2026", { kind: "date", pattern: "yyyy-mm-dd" }), "2026-12-14");
  assert.equal(formatFieldValue("not a number", { kind: "number", decimals: 2, thousands: true }), "not a number");
  assert.equal(formatFieldValue("  ", { kind: "number", decimals: 2, thousands: true }), "");
});

test("evaluateCalculations computes SUM, AVG, PRD, MIN, MAX, chained totals, and skips empty fields", () => {
  const specs = new Map<string, FieldActionSpec>([
    ["Subtotal", { calc: { op: "SUM", sources: ["LineA", "LineB", "LineC"] }, format: { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" } }],
    ["AvgCost", { calc: { op: "AVG", sources: ["LineA", "LineB", "LineC"] } }],
    ["Area", { calc: { op: "PRD", sources: ["Width", "Height"] } }],
    ["Low", { calc: { op: "MIN", sources: ["LineA", "LineB", "LineC"] } }],
    ["Grand", { calc: { op: "SUM", sources: ["Subtotal", "Tax"] }, format: { kind: "number", decimals: 2, thousands: true, currencySymbol: "$" } }],
    ["AllEmpty", { calc: { op: "MAX", sources: ["Missing1", "Missing2"] } }],
  ]);

  const out = evaluateCalculations(
    { LineA: "$100.00", LineB: "50", LineC: "", Width: "12.5", Height: "4", Tax: "15" },
    specs,
  );
  assert.equal(out.Subtotal, "$150.00");
  assert.equal(out.AvgCost, "75");
  assert.equal(out.Area, "50");
  assert.equal(out.Low, "50");
  assert.equal(out.Grand, "$165.00");
  assert.equal(out.AllEmpty, "");
});

test("evaluateCalculations terminates safely on cyclic dependencies", () => {
  const specs = new Map<string, FieldActionSpec>([
    ["A", { calc: { op: "SUM", sources: ["B", "C"] } }],
    ["B", { calc: { op: "SUM", sources: ["A", "C"] } }],
  ]);
  const out = evaluateCalculations({ A: "1", B: "1", C: "1" }, specs);
  assert.ok(typeof out.A === "string" && out.A.length > 0);
});

test("orderCalculatedFields topologically sorts declarative + custom script dependencies and handles cycles", () => {
  const specs = new Map<string, FieldActionSpec>([
    ["Grand", { calculateJs: 'event.value = this.getField("SubTotal").value * 1.1;' }],
    ["SubTotal", { calc: { op: "SUM", sources: ["LineA", "LineB"] } }],
  ]);
  assert.deepEqual(orderCalculatedFields(specs), ["SubTotal", "Grand"]);

  const cyc = new Map<string, FieldActionSpec>([
    ["X", { calculateJs: 'event.value = this.getField("Y").value;' }],
    ["Y", { calculateJs: 'event.value = this.getField("X").value;' }],
  ]);
  assert.equal(orderCalculatedFields(cyc).length, 2);

  const afDep = new Map<string, FieldActionSpec>([
    ["Total", { calculateJs: 'if (true) { AFSimple_Calculate("SUM", ["Sub", "Tax"]); }' }],
    ["Sub", { calc: { op: "SUM", sources: ["A", "B"] } }],
  ]);
  assert.deepEqual(orderCalculatedFields(afDep), ["Sub", "Total"]);
});

test("detectCalcOrderCycles identifies self-references and mutual cycles only", () => {
  const acyclic = new Map<string, FieldActionSpec>([
    ["Sub", { calc: { op: "SUM", sources: ["A", "B"] } }],
    ["Total", { calc: { op: "SUM", sources: ["Sub", "Tax"] } }],
  ]);
  assert.deepEqual(detectCalcOrderCycles(acyclic), []);

  const cyclic = new Map<string, FieldActionSpec>([
    ["Self", { calc: { op: "SUM", sources: ["Self", "A"] } }],
    ["X", { calculateJs: 'event.value = this.getField("Y").value;' }],
    ["Y", { calculateJs: 'event.value = this.getField("X").value;' }],
    ["Downstream", { calculateJs: 'event.value = this.getField("X").value + 1;' }],
  ]);
  const found = new Set(detectCalcOrderCycles(cyclic));
  assert.equal(found.has("Self"), true);
  assert.equal(found.has("X"), true);
  assert.equal(found.has("Y"), true);
  assert.equal(found.has("Downstream"), false);
});

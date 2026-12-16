import test from "node:test";
import assert from "node:assert/strict";
import {
  runAcroCalculate,
  runAcroFormat,
  runAcroKeystroke,
  runAcroValidate,
} from "./acroJs.ts";

test("runAcroCalculate evaluates custom arithmetic with this.getField and Math", () => {
  const fields = { Qty: "4", UnitPrice: "$12.50" };
  const r = runAcroCalculate(
    "var q = this.getField('Qty').value; var u = this.getField('UnitPrice').value; event.value = Math.round(q * u * 100) / 100;",
    { value: "", targetName: "Extended" },
    fields,
  );
  assert.equal(r.ok, true);
  assert.equal(r.event.value, 50);
});

test("runAcroCalculate and runAcroFormat run AFSimple_Calculate & AFNumber_Format helpers", () => {
  const fields = { A: "10", B: "20", C: "30" };
  const calc = runAcroCalculate('AFSimple_Calculate("AVG", ["A", "B", "C"]);', { value: "", targetName: "Avg" }, fields);
  assert.equal(calc.ok, true);
  assert.equal(calc.event.value, 20);

  const fmt = runAcroFormat('AFNumber_Format(2, 0, 0, 0, "$", true);', { value: "1234.5", targetName: "Total" }, {});
  assert.equal(fmt.ok, true);
  assert.equal(fmt.event.value, "$1,234.50");
});

test("runAcroValidate runs AFRange_Validate & custom checks with app.alert captured as warning", () => {
  const bad = runAcroValidate("AFRange_Validate(true, 1, true, 10);", { value: "15", targetName: "Count" }, {});
  assert.equal(bad.ok, true);
  assert.equal(bad.event.rc, false);
  assert.match(bad.warnings[0] ?? "", /<= 10/);

  const customBad = runAcroValidate(
    'if (event.value.trim().length < 3) { event.rc = false; app.alert("Too short"); }',
    { value: "ab", targetName: "Code" },
    {},
  );
  assert.equal(customBad.ok, true);
  assert.equal(customBad.event.rc, false);
  assert.deepEqual(customBad.warnings, ["Too short"]);
});

test("runAcroKeystroke enforces AFNumber_Keystroke cleanly", () => {
  const bad = runAcroKeystroke("AFNumber_Keystroke(2, 0, 0, 0, '', true);", {
    value: "12",
    change: "abc",
    willCommit: false,
    targetName: "Price",
  }, {});
  assert.equal(bad.ok, true);
  assert.equal(bad.event.rc, false);
});

test("sandbox blocks unsafe APIs and bounds infinite loops", () => {
  for (const script of [
    "this.submitForm('https://evil.example');",
    "app.launchURL('https://evil.example');",
    "eval('1+1');",
    "fetch('https://evil.example');",
    "event.__proto__.x = 1;",
  ]) {
    const r = runAcroCalculate(script, { value: "", targetName: "X" }, {});
    assert.equal(r.ok, false);
    assert.equal(r.blocked, true);
  }

  const loop = runAcroCalculate("var i = 0; while (true) { i++; }", { value: "", targetName: "X" }, {});
  assert.equal(loop.ok, false);
  assert.match(loop.error ?? "", /step limit/i);
});

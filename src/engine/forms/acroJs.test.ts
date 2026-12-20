import test from "node:test";
import assert from "node:assert/strict";
import {
  executeAcroScript,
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

  const tryCatchBlocked = runAcroCalculate("try { eval('1'); } catch (e) { event.value = 'bypassed'; }", { value: "", targetName: "X" }, {});
  assert.equal(tryCatchBlocked.ok, false);
  assert.equal(tryCatchBlocked.blocked, true);
});

test("extended AcroJS supports new Array, docScripts functions, util.printf/printd, AFSpecial_KeystrokeEx, switch, and this.resetForm", () => {
  const fields: Record<string, string> = { A: "10", B: "20", Note: "hi" };
  const calc = runAcroCalculate('AFSimple_Calculate("SUM", new Array("A", "B"));', { value: "", targetName: "Total" }, fields);
  assert.equal(calc.ok, true);
  assert.equal(calc.event.value, 30);

  const fnRes = executeAcroScript(
    'event.value = util.printf("Total: %,.2f", scaleTax(this.getField("A").value));',
    { targetName: "Total", value: "" },
    fields,
    { docScripts: ["function scaleTax(n) { return n * 1.1; }"] },
  );
  assert.equal(fnRes.ok, true);
  assert.equal(fnRes.event.value, "Total: 11.00");

  const maskBad = runAcroKeystroke('AFSpecial_KeystrokeEx("999-AA");', {
    value: "123-",
    change: "9",
    willCommit: false,
    targetName: "Code",
  }, {});
  assert.equal(maskBad.event.rc, false);

  const sw = executeAcroScript(
    'var x = 2; switch (x) { case 1: event.value = "one"; break; case 2: event.value = "two"; break; default: event.value = "other"; }',
    { targetName: "S" },
    fields,
  );
  assert.equal(sw.event.value, "two");

  executeAcroScript('this.resetForm(["Note"]);', { targetName: "Btn" }, fields);
  assert.equal(fields.Note, "");
  assert.equal(fields.A, "10");
});

test("AcroJS Round 2 supports color/display globals, util.scand, FieldUiPatch without value corruption, and app.alert objects", () => {
  const fields: Record<string, string> = { Status: "Warning", Cost: "-1234.5" };
  const res = executeAcroScript(
    'var f = this.getField("Status"); f.fillColor = color.yellow; f.textColor = color.red; f.display = display.hidden; f.readonly = true; app.alert({ cTitle: "Check", cMsg: "Review status" }); var dt = util.scand("mm/dd/yyyy", "12/17/2026"); event.value = util.printd("yyyy-mm-dd", dt);',
    { targetName: "DateBox", value: "" },
    fields,
  );
  assert.equal(res.ok, true);
  assert.equal(fields.Status, "Warning");
  assert.equal(res.uiPatches?.Status?.fillColor, "#ffff00");
  assert.equal(res.uiPatches?.Status?.textColor, "#ff0000");
  assert.equal(res.uiPatches?.Status?.hidden, true);
  assert.equal(res.uiPatches?.Status?.readonly, true);
  assert.deepEqual(res.alerts, ["Check: Review status"]);
  assert.equal(res.event.value, "2026-12-17");

  const neg = executeAcroScript(
    'AFNumber_Format(2, 0, 3, 0, "$", true);',
    { targetName: "Cost", value: "-42.5" },
    fields,
  );
  assert.equal(neg.ok, true);
  assert.equal(neg.event.value, "($42.50)");
  assert.equal(neg.uiPatches?.Cost?.textColor, "#cc0000");
});

test("AcroJS Round 3 supports util.printx, RegExp, calculateNow, and checkThisBox/isBoxChecked/setItems", () => {
  const fields: Record<string, string> = { Ack: "Off", Trade: "Arch", Code: "abc1234" };
  const res = executeAcroScript(
    'var f = this.getField("Ack"); f.checkThisBox(0, true); var checked = f.isBoxChecked(0); var rx = new RegExp("^[a-z]{3}[0-9]{4}$"); var rxOk = rx.test(this.getField("Code").valueAsString); this.calculateNow(); this.getField("Trade").setItems(["MEP", "Struct"]); event.value = util.printx(">(999) 999-9999", "5035550199") + "|" + checked + "|" + rxOk;',
    { targetName: "Out", value: "" },
    fields,
  );
  assert.equal(res.ok, true);
  assert.equal(res.recalculateRequested, true);
  assert.equal(fields.Ack, "Yes");
  assert.equal(fields.Trade, "MEP");
  assert.equal(res.event.value, "(503) 555-0199|true|true");
});

test("AcroJS extended AF* helpers, token date formatting, mid-string AFMergeChange, and integer keystroke validation", () => {
  const fields: Record<string, string> = {};
  const dtRes = executeAcroScript(
    'AFDate_Format(10);',
    { targetName: "Issued", value: "2026-12-17" },
    fields,
  );
  assert.equal(dtRes.ok, true);
  assert.equal(dtRes.event.value, "Dec 17, 2026");

  const utilRes = executeAcroScript(
    'var m = AFMergeChange(event); var nums = AFExtractNums("RFI-12 cost $45.5"); var arr = AFMakeArrayFromList("A, B, C"); var ex = AFExactMatch("^[A-Z]+$", "MEP"); var calc = AFSimple("PRD", 4, 2.5); event.value = m + "|" + nums[0] + "|" + nums[1] + "|" + arr.length + "|" + ex + "|" + calc;',
    { targetName: "Out", value: "124", change: "3", selStart: 2, selEnd: 2, willCommit: false },
    fields,
  );
  assert.equal(utilRes.ok, true);
  assert.equal(utilRes.event.value, "1234|12|45.5|3|true|10");

  const intKey = runAcroKeystroke(
    "AFNumber_Keystroke(0, 0);",
    { value: "42", change: ".", willCommit: false, targetName: "Qty" },
    fields,
  );
  assert.equal(intKey.event.rc, false);
});

test("AcroJS supports Field list methods, AFSpecial_Format validation, do..while, for..in/of, and array/math helpers", () => {
  const fields: Record<string, string> = { Status: "", Phone: "" };
  const listRes = executeAcroScript(
    'var f = this.getField("Status"); f.setItems([["Open","O"],["Closed","C"]]); f.insertItemAt("Hold","H",1); var n = f.numItems; var lbl = f.getItemAt(1, false); var exp = f.getItemAt(1, true); var cur = f.currentValueIndices; f.deleteItemAt(2); f.setFocus(); event.value = n + "|" + lbl + "|" + exp + "|" + cur + "|" + f.numItems;',
    { targetName: "Out", value: "" },
    fields,
  );
  assert.equal(listRes.ok, true);
  assert.equal(listRes.event.value, "3|Hold|H|0|2");
  assert.equal(listRes.uiPatches?.Status?.focus, true);
  assert.deepEqual(listRes.uiPatches?.Status?.items, ["Open", "Hold"]);

  const badPhone = executeAcroScript("AFSpecial_Format(2);", { value: "12345" }, fields);
  assert.equal(badPhone.event.rc, false);
  const okPhone = executeAcroScript("AFSpecial_Format(2);", { value: "5035551234" }, fields);
  assert.equal(okPhone.event.rc, true);
  assert.equal(okPhone.event.value, "(503) 555-1234");

  const loopRes = executeAcroScript(
    'var i = 0; do { i++; } while (i < 3); var sum = 0; for (var x of [1, 2, 3, 4]) { sum += x; } var obj = { a: 1, b: 2 }; var keys = Object.keys(obj); var kCount = 0; for (var k in obj) { kCount++; } var doubled = [1, 2, 3].map(function(v){ return v * 2; }).reduce(function(a, b){ return a + b; }, 0); event.value = i + "|" + sum + "|" + keys.length + "|" + kCount + "|" + doubled + "|" + Math.sign(-9) + "|" + isFinite(42);',
    { value: "" },
    fields,
  );
  assert.equal(loopRes.ok, true);
  assert.equal(loopRes.event.value, "3|10|2|2|12|-1|true");
});

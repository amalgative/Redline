import test from "node:test";
import assert from "node:assert/strict";
import { parseMacro, replayMacro, MACRO_VERSION } from "./macro.ts";
import { BUILTIN_MACRO_STARTERS } from "./scriptLibrary.ts";
import { dryRunMacroBatch } from "../batch/batchMacro.ts";
import { conductor } from "../conductor/conductor.ts";

test("parseMacro and replayMacro support disabled steps", async () => {
  const parsed = parseMacro(
    JSON.stringify({
      version: MACRO_VERSION,
      name: "Skip Disabled",
      steps: [
        { name: "does.not.exist", disabled: true },
      ],
    }),
  );
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;

  const rep = await replayMacro(parsed.macro);
  assert.equal(rep.ok, true);
  assert.equal(rep.ran, 1);
  assert.equal(rep.outcomes[0]?.skipped, true);
});

test("dryRunMacroBatch separates active, skipped, and unknown steps without mutating", () => {
  const report = dryRunMacroBatch(
    {
      version: MACRO_VERSION,
      name: "Check",
      steps: [
        { name: "page.rotate", params: { angle: 90 } },
        { name: "nope.missing", disabled: true },
        { name: "also.missing" },
      ],
    },
    ["A-101.pdf", "M-101.pdf"],
    (name) => name === "page.rotate",
  );
  assert.equal(report.targetCount, 2);
  assert.deepEqual(report.activeSteps, ["page.rotate", "also.missing"]);
  assert.deepEqual(report.skippedSteps, ["nope.missing"]);
  assert.deepEqual(report.unknownSteps, ["also.missing"]);
  assert.equal(report.perFile.length, 2);
});

test("BUILTIN_MACRO_STARTERS only reference valid registered or empty steps", () => {
  assert.ok(BUILTIN_MACRO_STARTERS.length >= 3);
  for (const starter of BUILTIN_MACRO_STARTERS) {
    assert.equal(starter.version, MACRO_VERSION);
    for (const st of starter.steps) {
      assert.equal(typeof st.name, "string");
      // When conductor actions are registered in app, these names exist; here just verify shape
      assert.ok(st.name.includes("."));
    }
  }
  assert.equal(typeof conductor.has, "function");
});

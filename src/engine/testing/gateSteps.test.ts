import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GATE_STEPS } from "../../../tools/gate.mjs";

/**
 * **The local gate runs what the workflow runs.**
 *
 * `npm run gate` (`tools/gate.mjs`) exists because `gate.yml` no longer runs on a push
 * (owner, 2026-10-06). Two lists of the same steps is how one gets a step added alone — this
 * is the "make one read the other" of CLAUDE.md's copies rule: the workflow's `run:` lines,
 * read from the file, must be exactly the steps the local gate declares, in order.
 *
 * ⚠ Set-up lines are not gate steps and are named here, so a NEW `run:` line cannot hide
 * among them: it is either a known set-up line or it must be in `GATE_STEPS`.
 */
const SETUP = new Set([
  "npm ci",
  "sudo apt-get update && sudo apt-get install -y --no-install-recommends libwebkit2gtk-4.1-dev libjavascriptcoregtk-4.1-dev libsoup-3.0-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev",
]);

const yml = readFileSync(fileURLToPath(new URL("../../../.github/workflows/gate.yml", import.meta.url)), "utf8");
const runLines = [...yml.matchAll(/^\s*(?:-\s+)?run:\s*(.+)$/gm)].map((m) => m[1].trim());

test("the workflow's steps are readable — a scan that finds nothing would make this file vacuous", () => {
  assert.ok(runLines.length >= 7, `only ${runLines.length} run: lines found in gate.yml`);
  assert.ok(runLines.includes("npm test"), "gate.yml has no `npm test` — this is not the file it was");
});

test("⛔ every step gate.yml runs is a step the local gate runs — same steps, same order", () => {
  const inWorkflow = runLines.filter((l) => !SETUP.has(l));
  assert.deepEqual(GATE_STEPS.map((s) => s.yaml), inWorkflow, "gate.yml and tools/gate.mjs disagree about what the gate IS");
});

test("⚠ the step that needs Tauri's generated ACL carries the same variable in both", () => {
  assert.match(yml, /AMED_REQUIRE_TAURI_GEN:\s*"1"/, "gate.yml no longer requires the generated ACL");
  const local = GATE_STEPS.find((s) => s.id === "window permissions");
  assert.equal(local?.env?.AMED_REQUIRE_TAURI_GEN, "1", "the local gate would let that test SKIP where the workflow makes it fail");
});

test("each job is whole: the TypeScript half and the Rust half both have steps, and every step names a job", () => {
  assert.ok(GATE_STEPS.filter((s) => s.job === "ts").length >= 3);
  assert.ok(GATE_STEPS.filter((s) => s.job === "rust").length >= 4);
  assert.equal(new Set(GATE_STEPS.map((s) => s.id)).size, GATE_STEPS.length, "two steps share an id — the receipt could not tell them apart");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The batch dialog's before/after preview — the two things about it that no
 * runtime test in this repo can reach.
 *
 * ⚠⚠ **Source-text assertions, deliberately.** There is no DOM in this suite, so
 * `BatchDialog` is never rendered and its effects never run; both invariants
 * below were nevertheless broken while the preview was being written, and both
 * were found by driving the built app. This is the same idiom `aiPanelStore`'s
 * and `secretsStore`'s tests use for component facts they cannot execute — it
 * pins the SHAPE of the code, which is weaker than pinning behaviour and is
 * said out loud here rather than implied.
 */

const src = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");

test("⚠⚠ the raster effect does not depend on `op`, which is rebuilt every render", () => {
  /**
   * `op` is a fresh object on every render, so listing it made the effect
   * re-run after its own `setDrawing` — a loop that re-rendered both canvases
   * forever and left the caption stuck on "Working…". On the 57 MB fixture each
   * turn of the loop was a full document reload as well.
   *
   * An infinite render loop has no failing assertion and no error in the
   * console; it is visible only as heat and as a preview that never settles.
   * Nothing else here would say a word about it coming back.
   */
  const code = src("./BatchDialog.tsx");
  const deps = [...code.matchAll(/\}, \[([^\]]*)\]\);/g)].map((m) => m[1]);
  assert.ok(deps.length > 0, "no dependency arrays found — has the file moved?");
  for (const list of deps) {
    const names = list.split(",").map((s) => s.trim());
    if (!names.includes("shot")) continue;
    assert.ok(
      !names.includes("op"),
      `the preview's effect lists \`op\` (${list}) — it is a new object each render, so this is a loop`,
    );
  }
});

test("⚠⚠ the preview runs the REAL batch runner rather than drawing the settings", () => {
  /**
   * The whole claim the panel makes. A preview that drew a rotation itself
   * would be a second implementation of the operation, free to disagree with
   * the one that writes the files — and it would be wrong in exactly the case
   * the feature exists for, because Rotate ADDS to each page's existing
   * `/Rotate` and a mixed set therefore lands at different absolute angles.
   * `PrintDialog` states the same rule for its own preview.
   */
  const app = src("./App.tsx");
  const at = app.indexOf("const previewBatchOp");
  assert.ok(at > 0, "previewBatchOp has gone — the dialog's preview has no host");
  const body = app.slice(at, at + 1200);
  assert.match(body, /runBatch\(/, "the preview must go through runBatch, not through a drawing of its own");
  assert.match(body, /readPdfBytes\(/, "…on the file's real bytes");
});

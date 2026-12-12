import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describeOp, RUN_SUMMARY } from "../engine/batch/batch.ts";

/**
 * **The sentence a person reads before pressing Run must describe what Run
 * does.**
 *
 * ⚠⚠ Link, Compare, Overlay and Slip Sheet do not go through `runBatch`, so
 * `BatchDialog` builds a PLACEHOLDER `{kind: "rotate", by: 90}` for them —
 * commented "unused" — and handed it to `describeOp` for the confirmation line.
 * All four dialogs read **"Rotate every page 90°."** directly above their Run
 * button. Photographed in all four; no test could see it, because the string
 * was assembled in a component this suite never renders.
 *
 * ⚠ The sweep below is what makes that not happen again: it reads the dialog's
 * own placeholders rather than a list kept here, so a FIFTH callback-driven
 * batch cannot be added without a sentence of its own.
 */

const dialog = readFileSync(fileURLToPath(new URL("./BatchDialog.tsx", import.meta.url)), "utf8");

test("⚠⚠ SWEEP: every kind with a placeholder op has a run summary of its own", () => {
  /**
   * The placeholders look like:
   *   : kind === "link"
   *     ? { kind: "rotate", by: 90 } // unused: link runs through onRunLink
   */
  const placeholders = [...dialog.matchAll(/kind === "(\w+)"\s*\n?\s*\?\s*\{ kind: "rotate", by: 90 \}\s*\/\/ unused/g)]
    .map((m) => m[1]);
  assert.ok(
    placeholders.length >= 4,
    `expected the four callback-driven kinds, found ${JSON.stringify(placeholders)} — has the dialog changed shape?`,
  );
  for (const kind of placeholders) {
    assert.ok(
      kind in RUN_SUMMARY,
      `"${kind}" builds a placeholder rotate op and has no RUN_SUMMARY — its dialog will say "Rotate every page 90°"`,
    );
  }
});

test("⚠ no run summary describes a rotation, which is the bug this replaces", () => {
  for (const [kind, text] of Object.entries(RUN_SUMMARY)) {
    assert.doesNotMatch(text, /rotate|90°/i, `${kind}'s summary still describes a rotation`);
    assert.ok(text.length > 20, `${kind}'s summary says too little to be worth reading`);
  }
});

test("⚠ the dialog prefers the run summary and keeps describeOp as the fallback", () => {
  // ⚠ Source text: this suite has no DOM, so which string the component chose
  // cannot be observed by rendering it. Weaker than a behavioural assertion,
  // and said out loud rather than implied.
  assert.match(
    dialog,
    /RUN_SUMMARY[^\n]*\[kind\][^\n]*\?\?[^\n]*describeOp\(op\)/,
    "the confirmation line must read RUN_SUMMARY first and fall back to describeOp",
  );
});

test("⚠ the ops that DO go through runBatch still describe themselves", () => {
  // The fallback has to keep working: these four are the reason it exists.
  assert.match(describeOp({ kind: "rotate", by: 90 }), /Rotate every page 90/);
  assert.match(describeOp({ kind: "split", mode: "count", pagesPerFile: 2 }), /Split into files of 2/);
  assert.match(describeOp({ kind: "crop", inset: { left: 1, bottom: 2, right: 3, top: 4 } }), /Trim/);
  assert.match(describeOp({ kind: "headers", config: { header: { left: "", center: "", right: "" }, footer: { left: "", center: "", right: "" } } as never }), /header and footer/);
});

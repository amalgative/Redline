import { test } from "node:test";
import assert from "node:assert/strict";
import { describeExcluded, printableMarkups } from "./printRun.ts";
import { defaultPrintJob } from "./job.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * Which markups reach the paper.
 *
 * ⚠⚠ **TWO PROMISES THAT WERE WRITTEN DOWN AND NEVER KEPT, both waiting on this
 * subsystem by name:**
 *
 *  - `exportPdf.ts` (its `NOTE:` above the markup bake) — *"`hidden` (markup or layer) is a live canvas view
 *    toggle only — a saved/exported PDF includes ALL markups (hidden ones drawn
 *    too). Honoring hidden/printable is a print-time concern for the future
 *    print subsystem."* Saving is right to include them; the markup stays live
 *    in the embedded payload and can be switched back on. **Paper cannot.**
 *  - `Layer.printable` — commented *"Phase 5 print subsystem honors this"*. The
 *    Layers panel has shipped a **"Do not print" toggle with an icon, a tooltip
 *    and aria labels**, and until now it changed nothing whatsoever about what
 *    came out of a printer. A control that does nothing is worse than no
 *    control: the user believes the layer is excluded.
 */

const base = {
  page: 0, strokeColor: "#000", strokeWidth: 1, strokeOpacity: 1,
  fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "t", createdAt: 0,
  type: "rectangle", x: 0, y: 0, width: 10, height: 10, subject: "R",
};

const mk = (id: string, layerId: string | null, extra: Record<string, unknown> = {}): Markup =>
  ({ ...base, id, layerId, ...extra } as unknown as Markup);

const layer = (id: string, visible: boolean, printable: boolean) => ({ id, visible, printable });

const CONTENT = defaultPrintJob("d").content;

test("⚠⚠ a markup on a NO-PRINT layer is left off the paper", () => {
  // The Layers panel's "Do not print" toggle, finally connected to something.
  const r = printableMarkups(
    [mk("a", "L1"), mk("b", "L2")],
    [layer("L1", true, true), layer("L2", true, false)],
    CONTENT,
  );
  assert.deepEqual(r.kept.map((m) => m.id), ["a"]);
  assert.deepEqual(r.excluded, { hidden: 0, noPrint: 1 });
});

test("⚠⚠ a HIDDEN markup, and one on a hidden layer, are left off too", () => {
  const r = printableMarkups(
    [mk("own", "L1", { hidden: true }), mk("viaLayer", "L2"), mk("ok", "L1")],
    [layer("L1", true, true), layer("L2", false, true)],
    CONTENT,
  );
  assert.deepEqual(r.kept.map((m) => m.id), ["ok"]);
  assert.deepEqual(r.excluded, { hidden: 2, noPrint: 0 });
});

test("⚠ an unlayered markup prints — the base document layer is always visible", () => {
  // The fall-through `effectiveHidden` already documents. Getting it wrong the
  // other way would silently drop every markup drawn before layers existed.
  const r = printableMarkups([mk("free", null)], [layer("L1", false, false)], CONTENT);
  assert.deepEqual(r.kept.map((m) => m.id), ["free"]);
});

test("⚠ hidden AND no-print is counted ONCE, as hidden", () => {
  // Double-counting would report "2 markups not printed" for one markup, and
  // hidden is the reason the user is likelier to have forgotten.
  const r = printableMarkups([mk("a", "L1")], [layer("L1", false, false)], CONTENT);
  assert.deepEqual(r.excluded, { hidden: 1, noPrint: 0 });
  assert.equal(r.kept.length, 0);
});

test("⚠ `content.markups: false` drops them all, and reports none excluded", () => {
  // Asking for a clean drawing is not the same as losing markups to a toggle:
  // it is what was requested, so it must not raise the "not printed" note.
  const r = printableMarkups(
    [mk("a", "L1"), mk("b", "L2", { hidden: true })],
    [layer("L1", true, true), layer("L2", true, true)],
    { ...CONTENT, markups: false },
  );
  assert.deepEqual(r.kept, []);
  assert.deepEqual(r.excluded, { hidden: 0, noPrint: 0 });
});

test("⚠ the ordinary case keeps everything — the control", () => {
  // Without this, "hidden markups are excluded" could pass on a filter that
  // excluded everything.
  const r = printableMarkups(
    [mk("a", "L1"), mk("b", "L1"), mk("c", null)],
    [layer("L1", true, true)],
    CONTENT,
  );
  assert.equal(r.kept.length, 3);
  assert.deepEqual(r.excluded, { hidden: 0, noPrint: 0 });
});

test("⚠⚠ what was left off is SAID, in words — a missing markup is invisible", () => {
  /**
   * You cannot tell a drawing that omitted something from one that never had
   * it. The two reasons are different mistakes and are named separately: hidden
   * is a view toggle the user may have forgotten, no-print is a layer they
   * deliberately marked.
   */
  assert.equal(describeExcluded({ hidden: 0, noPrint: 0 }), undefined, "silent when nothing was dropped");
  assert.match(describeExcluded({ hidden: 1, noPrint: 0 })!, /^1 markup not printed \(1 hidden\)\.$/);
  assert.match(describeExcluded({ hidden: 2, noPrint: 3 })!, /5 markups not printed \(2 hidden, 3 on no-print layers\)/);
});

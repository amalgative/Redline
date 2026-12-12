import { test } from "node:test";
import assert from "node:assert/strict";
import { LETTER, defaultPrintJob, type PrintJob } from "./job.ts";
import {
  defaultInputSlot, listInputSlots, spoolOptionsFor, spoolScalingFor, unsupportedSpoolOptions,
} from "./spool.ts";

/**
 * The spooler's TypeScript side.
 *
 * ⚠⚠ **`spoolScalingFor` is the line that keeps a scaled drawing to scale, and
 * it is the easiest thing in §H3 to get backwards.** CUPS scales a job to the
 * destination media BY DEFAULT. At `mode: "actual"` the composed sheet is
 * already the drawing's own size and must reach the paper untouched — so the
 * driver has to be told `none`. Send `fit` (or send nothing) and §H3.3's ruler
 * gate fails with every byte in the composed file correct, which is the worst
 * shape of bug this feature can have: invisible in the preview, invisible in
 * the file, wrong only on paper.
 */

const job = (over: Partial<PrintJob> = {}): PrintJob => ({ ...defaultPrintJob("d"), ...over });

test("⚠⚠ `actual` tells the driver NOT to scale", () => {
  assert.equal(spoolScalingFor(job()), "none");
  assert.equal(spoolScalingFor(job({ scaling: { mode: "actual" } })), "none");
});

test("⚠⚠ `tile` also refuses driver scaling — fitting each tile would undo the tiling", () => {
  const tiled = job({ scaling: { mode: "tile", media: LETTER, overlapPt: 18, marks: true } });
  assert.equal(spoolScalingFor(tiled), "none");
});

test("⚠ `fit` allows it — the composer already put the drawing on the media", () => {
  assert.equal(spoolScalingFor(job({ scaling: { mode: "fit", media: LETTER } })), "fit");
});

test("⚠ `custom` refuses too — the user named the percentage, not the driver", () => {
  // A driver that then fits to the sheet overrides the number the user typed.
  assert.equal(spoolScalingFor(job({ scaling: { mode: "custom", percent: 50 } })), "none");
});

test("driver options carry across, with a sane copy count", () => {
  const o = spoolOptionsFor(job({ copies: 3, collate: false, duplex: "long", grayscale: true }), "A-101");
  assert.deepEqual(o, {
    copies: 3, collate: false, duplex: "long", grayscale: true, scaling: "none", jobName: "A-101",
    // ⚠ Present and `undefined`, not absent. `defaultPrintJob` targets `savePdf`,
    // which has no tray — and a key that vanishes when the value is empty is a
    // key `spool()` can quietly stop forwarding.
    inputSlot: undefined,
  });
  // A fractional or zero copy count would reach `lp -n 0`, which prints nothing
  // and reports success.
  assert.equal(spoolOptionsFor(job({ copies: 0 })).copies, 1);
  assert.equal(spoolOptionsFor(job({ copies: 2.7 })).copies, 2);
});

test("⚠⚠ Windows' `print` verb takes NO options, and the dialog is told which", () => {
  /**
   * Copies, duplex and colour are the driver's defaults on Windows. Saying so
   * BEFORE the job is sent is the difference between a known limitation and a
   * user who believes they printed three collated double-sided copies and did
   * not. `mode: "actual"` is listed too — it is the one that costs a wrong
   * dimension rather than a wrong sheet count.
   */
  const j = job({ copies: 3, duplex: "long", grayscale: true });
  const missing = unsupportedSpoolOptions(j, "Win32");
  assert.ok(missing.some((m) => /copies/.test(m)), missing.join(", "));
  assert.ok(missing.some((m) => /double-sided/.test(m)));
  assert.ok(missing.some((m) => /greyscale/.test(m)));
  assert.ok(missing.some((m) => /1:1/.test(m)));
});

test("⚠ …and CUPS platforms report nothing missing, because `lp` honours all of it", () => {
  // The control. Without it the warning could fire everywhere and read as a
  // permanent scare on the platform that actually supports the options.
  const j = job({ copies: 3, duplex: "long", grayscale: true });
  assert.deepEqual(unsupportedSpoolOptions(j, "MacIntel"), []);
  assert.deepEqual(unsupportedSpoolOptions(j, "Linux x86_64"), []);
});

/* ── the tray ─────────────────────────────────────────────────────────────── */

test("⚠⚠ a chosen tray reaches SpoolOptions — the whole point of the field", () => {
  const o = spoolOptionsFor(job({ target: { printer: "HP-DesignJet", inputSlot: "Tray2" } }));
  assert.equal(o.inputSlot, "Tray2");
});

test("a printer target with NO tray means the queue's default, not an empty name", () => {
  const o = spoolOptionsFor(job({ target: { printer: "HP-DesignJet" } }));
  assert.equal(o.inputSlot, undefined);
  // ⚠ Not `""`. Rust's `input_slot` is an Option and `lp_args` only passes
  // `-o InputSlot=` when it is Some — an empty string would reach the queue as
  // an option name it does not recognise, which CUPS IGNORES SILENTLY. The job
  // then prints from the default tray and nothing anywhere reports a problem.
  assert.notEqual(o.inputSlot, "");
});

test("a savePdf target has no tray to carry", () => {
  const o = spoolOptionsFor(job({ target: { savePdf: "/tmp/x.pdf" } }));
  assert.equal(o.inputSlot, undefined);
});

/**
 * ⚠⚠ **The degrade is the behaviour under test, not an edge case.** These run
 * with no `window` at all, which is the same answer `hasTauri()` gives under
 * the probe harness's dev server — so this is the state the tray picker is in
 * every time anything but the desktop build opens the Print dialog.
 *
 * ⚠ An EMPTY list must not be an error. `print/mod.rs`: a queue whose options
 * cannot be read still prints, from its default tray, so the dialog offers
 * nothing to choose rather than refusing to print.
 */
test("⚠⚠ listInputSlots degrades to an empty list rather than throwing", async () => {
  assert.deepEqual(await listInputSlots("HP-DesignJet"), []);
  assert.deepEqual(await listInputSlots(""), []);
});

test("⚠ defaultInputSlot degrades to undefined — a picker that cannot name the default must still print", async () => {
  assert.equal(await defaultInputSlot("HP-DesignJet"), undefined);
  assert.equal(await defaultInputSlot(""), undefined);
});

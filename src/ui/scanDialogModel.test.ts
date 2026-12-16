import { test } from "node:test";
import assert from "node:assert/strict";
import { orderCorners, solveHomography } from "../engine/scan/perspective.ts";
import {
  DEFAULT_SHEET,
  MIN_CORNER_DEG,
  SHEET_CHOICES,
  clampJpegQuality,
  describeCompression,
  deskewCaveat,
  initialScanState,
  insertAction,
  moveCorner,
  normaliseQuad,
  quadIsMoved,
  quadProblem,
  resolutionFor,
  scannerStatus,
  seedQuad,
  sheetInches,
  traySummary,
  type ScanDialogState,
  type Shot,
} from "./scanDialogModel.ts";
import { OCR_FLOOR_DPI, IDEAL_CAPTURE } from "../engine/scan/camera.ts";
import type { Quad } from "../engine/scan/perspective.ts";

/**
 * §H5 Phase 1 — the scan dialog's arithmetic and its sentences.
 *
 * ⚠⚠ **Everything here is a claim a person is about to act on**, which is why it
 * lives outside the component: `tsc` cannot check a sentence, the unit suite does
 * not render, and a probe reads what is on screen rather than whether it is
 * right. `ocrDialogModel.test.ts` makes the same argument.
 */

const FRAME = { width: 3840, height: 2160 };

const shots = (n: number): Shot[] =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i}`, width: 100, height: 80, thumb: "" }));

const state = (over: Partial<ScanDialogState> = {}): ScanDialogState => ({ ...initialScanState(), ...over });

/* ── defaults ─────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **The two steps that can DAMAGE a capture are opt-in; the one that IS the
 * feature is not.** Despeckle erases small dark components — on a photographed
 * drawing those are dimension ticks and decimal points — and deskew silently
 * fails past ~18°. Perspective correction is the whole point of §H5 Phase 1.
 */
test("⚠⚠ perspective is ON by default; deskew and despeckle are OFF", () => {
  const s = initialScanState();
  assert.equal(s.post.perspective, true);
  assert.equal(s.post.deskew, false, "deskew can silently fail — it must be chosen");
  assert.equal(s.post.despeckle, false, "despeckle erases decimal points — it must be chosen");
  assert.equal(s.target.kind, "new-document");
  assert.deepEqual(s.shots, []);
});

test("⚠ every sheet choice is a real one and the default names one of them", () => {
  assert.ok(SHEET_CHOICES.some((c) => c.id === DEFAULT_SHEET), "the default must exist in the list");
  for (const c of SHEET_CHOICES) {
    assert.ok(c.inches > 0, `${c.id} has no size`);
    assert.match(c.label, /\d/, `${c.id}'s label does not tell the user the size`);
  }
  /* ⚠ An unknown id must not crash the arithmetic — a stale saved setting is a
     real input. */
  assert.equal(sheetInches("no-such-sheet"), sheetInches("a4"), "an unknown sheet falls back, it does not throw");
});

/* ── the handles ──────────────────────────────────────────────────────────── */

test("⚠ the handles start on the frame's own corners — a no-op until moved", () => {
  const q = seedQuad(FRAME.width, FRAME.height);
  assert.equal(quadIsMoved(q, FRAME), false);
  assert.equal(quadProblem(q), null, "…and the starting state is never an error");
});

/**
 * ⚠⚠ **CLAMPED, and that is not fussiness.** A handle dragged outside the frame
 * samples pixels the camera never captured — `warpQuad` fills them opaque white —
 * so the user would be shown a corner of blank paper and told it was their sheet.
 */
test("⚠⚠ a handle dragged outside the frame is clamped to it", () => {
  const q = seedQuad(100, 80);
  const out = moveCorner(q, 0, { x: -500, y: -500 }, { width: 100, height: 80 });
  assert.deepEqual(out[0], { x: 0, y: 0 });
  const far = moveCorner(q, 2, { x: 9999, y: 9999 }, { width: 100, height: 80 });
  assert.deepEqual(far[2], { x: 99, y: 79 }, "the last PIXEL, not the width");
});

/**
 * ⚠⚠ **The corner INDEX survives the drag.** Re-ordering on every move would
 * renumber the handles mid-gesture when one is dragged past another, and the
 * handle would jump out from under the pointer. Ordering happens once, at
 * capture.
 */
test("⚠⚠ dragging one handle past another does NOT renumber them", () => {
  const q = seedQuad(100, 80);
  /* Drag the top-LEFT handle to the right of the top-right one. */
  const moved = moveCorner(q, 0, { x: 95, y: 5 }, { width: 100, height: 80 });
  assert.deepEqual(moved[0], { x: 95, y: 5 }, "index 0 is still the handle we moved");
  assert.deepEqual(moved[1], q[1], "…and the others did not shuffle");
  assert.deepEqual(moved[2], q[2]);
  assert.deepEqual(moved[3], q[3]);
});

test("⚠ an out-of-range handle index is ignored rather than corrupting the quad", () => {
  const q = seedQuad(100, 80);
  assert.deepEqual(moveCorner(q, 4, { x: 1, y: 1 }, { width: 100, height: 80 }), q);
  assert.deepEqual(moveCorner(q, -1, { x: 1, y: 1 }, { width: 100, height: 80 }), q);
});

/**
 * ⚠⚠⚠ **THE PROBLEM IS REPORTED BEFORE THE SHUTTER, NOT AFTER.** `pipeline.ts`
 * degrades gracefully — a degenerate quad passes the photograph through
 * uncorrected — but a user who took the shot and then read *"not rectified"* has
 * to work out which of four handles to move. Saying it while the handles are
 * still on screen is the difference between a hint and a post-mortem.
 */
test("⚠⚠⚠ three handles in a line is named while they can still be seen", () => {
  const collinear: Quad = [
    { x: 0, y: 0 },
    { x: 20, y: 20 },
    { x: 40, y: 40 },
    { x: 5, y: 60 },
  ];
  const problem = quadProblem(collinear);
  assert.ok(problem, "a degenerate quad must be reported");
  assert.match(problem!, /in a line|do not make a shape/);
  assert.match(problem!, /Move them/, "…and it must say what to do");

  /**
   * ⚠⚠⚠ **THE CASE A UNIT TEST COULD NOT HAVE FOUND, AND THE PROBE DID.**
   * `probe-scandialog.mjs` drags one handle onto the line between two others —
   * three handles in a visible straight line — and the sharpest corner comes out
   * at **0.06°**. The SOLVER's threshold is |sin θ| < 1e-6, about 0.00006°, so
   * it solved happily, produced a wildly stretched smear, and this dialog said
   * NOTHING.
   *
   * ▶ Every test above used corners that were EXACTLY collinear, which is the
   * one input that cannot expose the gap. Two thresholds now: the solver keeps
   * its mathematical one, the dialog warns at {@link MIN_CORNER_DEG}.
   */
  const nearly: Quad = [
    { x: 664.6, y: 443.1 },
    { x: 3839, y: 2159 },
    { x: 0, y: 2159 },
    { x: 332.3, y: 1299.7 },
  ];
  const nearProblem = quadProblem(nearly);
  assert.ok(nearProblem, "a 0.06° corner is three handles in a line to anybody looking at it");
  assert.match(nearProblem!, /nearly in a line/);
  /* ⚠ The control that this is the SOLVER-PASSING case — otherwise it would be
     the exactly-collinear test again under another name. */
  assert.ok(
    solveHomography(orderCorners([...nearly])!, seedQuad(100, 100)),
    "…and the solver itself accepts it, which is exactly why a second threshold is needed",
  );

  /* ⚠ The control: a real quad reports nothing, so the check is about the shape
     and not about everything. */
  assert.equal(
    quadProblem([
      { x: 5, y: 5 },
      { x: 90, y: 9 },
      { x: 85, y: 70 },
      { x: 9, y: 66 },
    ]),
    null,
  );
  /* ⚠ And no frame yet is not a problem — it is "nothing to say". */
  assert.equal(quadProblem(null), null);
});

test("⚠ a scrambled quad is put in order once, at capture", () => {
  const scrambled: Quad = [
    { x: 85, y: 70 },
    { x: 5, y: 5 },
    { x: 9, y: 66 },
    { x: 90, y: 9 },
  ];
  const ordered = normaliseQuad(scrambled);
  assert.ok(ordered);
  assert.deepEqual(ordered![0], { x: 5, y: 5 }, "top-left first");
  assert.deepEqual(ordered![2], { x: 85, y: 70 }, "bottom-right opposite it");
});

/* ── ⚠⚠⚠ the resolution sentence ──────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE FINDING, IN THE DIALOG.** A 4K capture across an ARCH-D sheet is 107
 * DPI against §H5.3's 300 floor, so offering text recognition on a full-sheet
 * photograph is a promise nothing can keep. The dialog says the real figure
 * before the shutter.
 *
 * ⚠ `CLAUDE.md`: NAME THE OBJECT BESIDE THE NUMBER — the sheets are in the
 * table, not in a sentence.
 */
test("⚠⚠⚠ the dialog states the REAL resolution, sheet by sheet", () => {
  const cases: [string, number][] = [
    ["detail", 480],
    ["a4", 328],
    ["archb", 226],
    ["archc", 160],
    ["archd", 107],
    ["arche", 80],
  ];
  for (const [sheetId, expected] of cases) {
    const r = resolutionFor(IDEAL_CAPTURE.width, sheetId);
    assert.equal(Math.round(r.dpi!), expected, `${sheetId}`);
    assert.match(r.sentence, new RegExp(`\\b${expected}\\b`), `${sheetId}: "${r.sentence}"`);
  }

  /* ▶ The consequence, asserted rather than described. */
  assert.equal(resolutionFor(IDEAL_CAPTURE.width, "archd").verdict, "legible");
  assert.equal(resolutionFor(IDEAL_CAPTURE.width, "a4").verdict, "ocr");
  assert.ok(resolutionFor(IDEAL_CAPTURE.width, "archd").dpi! < OCR_FLOOR_DPI);
});

/**
 * ⚠⚠ **THE CONTROL §H4d's PROBE GOT WRONG.** A bare `/\b107\b/` can be matching
 * a number in an explanation rather than the measurement. Two different sheets
 * must produce two different figures, and neither sentence may carry the other's.
 */
test("⚠⚠ the sentence MOVES with the sheet — it is not a fixed string", () => {
  const d = resolutionFor(IDEAL_CAPTURE.width, "archd").sentence;
  const a4 = resolutionFor(IDEAL_CAPTURE.width, "a4").sentence;
  assert.notEqual(d, a4);
  assert.match(d, /\b107\b/);
  assert.doesNotMatch(d, /\b328\b/, "the ARCH-D sentence carries no A4 figure");
  assert.match(a4, /\b328\b/);
  assert.doesNotMatch(a4, /\b107\b/, "…and vice versa");

  /* ⚠ And it moves with the CAPTURE too, not only the sheet. */
  assert.notEqual(resolutionFor(1920, "a4").sentence, a4);
});

/* ── ⚠⚠⚠ the deskew caveat, which is the second finding ───────────────────── */

/**
 * ⚠⚠⚠ **THIS IS THE MEASUREMENT MADE VISIBLE.** Past about 18°,
 * `calculateSkewAngle` returns a small, confident, WRONG number — a page tilted
 * 25° measures −0.2° and is reported as *"already straight"*. A hand-held shot
 * reaches 25° easily.
 *
 * ▶ So "straighten, without moving the corners" is the one combination that can
 * silently do nothing on exactly the photographs this feature exists for, and it
 * is the only combination that gets a warning.
 */
test("⚠⚠⚠ ticking 'straighten' without moving the corners is WARNED about", () => {
  const untouched = state({ post: { perspective: true, deskew: true }, quad: seedQuad(FRAME.width, FRAME.height) });
  const warn = deskewCaveat(untouched, FRAME);
  assert.ok(warn, "the one dangerous combination must be named");
  assert.match(warn!, /15°/, "…with the range it can actually see");
  assert.match(warn!, /Drag the four corners/, "…and what to do instead");
});

test("⚠⚠ the caveat DISAPPEARS once the corners have been moved — it is not decoration", () => {
  const moved = state({
    post: { perspective: true, deskew: true },
    quad: moveCorner(seedQuad(FRAME.width, FRAME.height), 0, { x: 400, y: 300 }, FRAME),
  });
  assert.equal(deskewCaveat(moved, FRAME), null, "rectifying is what fixes the angle");

  /* ⚠ And it is absent when deskew is off, and before any frame exists. */
  assert.equal(deskewCaveat(state({ quad: seedQuad(FRAME.width, FRAME.height) }), FRAME), null);
  assert.equal(deskewCaveat(state({ post: { deskew: true } }), null), null);
});

/* ── the button ───────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **THE COUNT IS IN THE LABEL.** A button reading "Insert" beside a tray of
 * three does not say what it is about to do, and this dialog's whole subject is
 * pages being added to somebody's document.
 */
test("⚠⚠ the button says how many pages and where they are going", () => {
  const one = insertAction(state({ shots: shots(1) }));
  assert.equal(one.enabled, true);
  assert.match(one.label, /1 page\b/);
  assert.doesNotMatch(one.label, /1 pages/, "singular, not a number pasted into a plural");

  const three = insertAction(state({ shots: shots(3), target: { kind: "insert-pages", after: 2 } }));
  assert.match(three.label, /3 pages/);
  assert.match(three.label, /into this document/);
  assert.match(insertAction(state({ shots: shots(3) })).label, /as a new document/);
});

test("⚠ an empty tray disables the button AND says why", () => {
  const none = insertAction(state());
  assert.equal(none.enabled, false);
  assert.ok(none.reason, "a disabled control with no reason is a dead end");
  assert.match(none.reason!, /photograph/i);
});

/**
 * ⚠ A tray of six thumbnails too coarse to read looks exactly like a tray of six
 * good ones at that size, so the summary carries the VERDICT and not only the
 * count.
 */
test("⚠ the tray summary carries the resolution verdict, not just the count", () => {
  const s = state({ shots: shots(2) });
  assert.match(traySummary(s, resolutionFor(IDEAL_CAPTURE.width, "a4")), /2 photographs/);
  assert.match(traySummary(s, resolutionFor(IDEAL_CAPTURE.width, "a4")), /recognition will work/);
  assert.match(traySummary(s, resolutionFor(IDEAL_CAPTURE.width, "archd")), /below the 300/);
  assert.match(traySummary(s, resolutionFor(IDEAL_CAPTURE.width, "arche")), /Too coarse|smaller area/);
  assert.match(traySummary(state(), resolutionFor(IDEAL_CAPTURE.width, "a4")), /No photographs/);

  /* ⚠ The control: the three verdicts really do say different things. */
  const a = traySummary(s, resolutionFor(IDEAL_CAPTURE.width, "a4"));
  const b = traySummary(s, resolutionFor(IDEAL_CAPTURE.width, "archd"));
  const c = traySummary(s, resolutionFor(IDEAL_CAPTURE.width, "arche"));
  assert.equal(new Set([a, b, c]).size, 3, "two verdicts describe identically");
});


/* ── ⛔ §H5 Phase 3: the scanner this build does not have ──────────────────── */

/**
 * ⚠⚠⚠ §H5.2: *"A dialog that says 'Scanner not supported on this platform' with
 * no next step is a bug report generator. Every branch here ends somewhere
 * useful."* The row is called **From Scanner/Camera** and delivers a camera, so
 * somebody who came for a scanner must be told — and told what to do instead.
 */
test("⚠⚠⚠ every platform is told there is no scanner, and given a path that WORKS", () => {
  const seen = new Set<string>();
  for (const [platform, app] of [
    ["MacIntel", "Image Capture"],
    ["Win32", "Windows Fax and Scan"],
    ["Linux x86_64", "your scanning application"],
    ["", "your scanning application"],
  ]) {
    const said = scannerStatus(platform!);
    assert.ok(said.includes(app!), `${platform}: expected "${app}" — got "${said}"`);
    /* ⚠⚠ THE ASSERTION THAT MATTERS: a next step, not just a refusal. And it
       names a path that ALREADY SHIPS, unlike a launcher button nobody has run. */
    assert.match(said, /Insert ▸ Pages from PDF/, `${platform} was told nothing to do`);
    assert.match(said, /cannot drive a scanner/, `${platform} was not told plainly`);
    seen.add(said);
  }

  /* ⚠ The control: the sentence MOVES with the platform. Without this a
     hardcoded string would satisfy every assertion above. */
  assert.equal(seen.size, 3, "macOS, Windows and the fallback must not read identically");
});

test("compression defaults to lossless png and describeCompression reflects quality", () => {
  assert.equal(initialScanState().compression, "png");
  assert.equal(initialScanState().jpegQuality, 0.85);
  assert.equal(clampJpegQuality(0.1), 0.5);
  assert.equal(clampJpegQuality(1.5), 0.95);
  assert.match(describeCompression("png", 0.85), /Lossless PNG/i);
  assert.match(describeCompression("jpeg", 0.8), /80%/);
  assert.match(scannerStatus("Linux x86_64", true), /SANE/i);
  assert.match(scannerStatus("Win32", true), /WIA/i);
  assert.match(scannerStatus("MacIntel", true), /Image Capture/i);
});

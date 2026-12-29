/**
 * PROBE — §H5 Phase 1's **ScanDialog**, driven with a fake camera.
 *
 * ## ⚠⚠ RULE 81: `scanDialogModel.test.ts` PROVES THE ARITHMETIC, NOT THE SCREEN
 *
 * Fifteen unit tests say what the resolution sentence and the deskew caveat
 * should be. **None of them renders anything**, so all fifteen pass unchanged
 * over a dialog that computes the right answer and never shows it — or one whose
 * class names resolve to nothing and lays out as unstyled inline text. Two
 * instruments, two questions: this one asks whether a person sees it.
 *
 * ## ⚠⚠⚠ IT NEEDS A CAMERA, AND CHROMIUM CAN FAKE ONE
 *
 * `open({ fakeCamera: true })` adds `--use-fake-ui-for-media-stream` (auto-grant,
 * without which `getUserMedia` hangs in headless and this reads as a broken
 * dialog) and `--use-fake-device-for-media-stream` (a synthetic rolling pattern).
 * ⚠ **Opt-in, deliberately** — 74 other probes must not inherit a changed
 * browser configuration to serve one.
 *
 * ⚠⚠ **THE FAKE DEVICE HONOURS THE CONSTRAINT — MEASURED 3840×2160**, and this
 * paragraph said 640×480 until the first green run printed the real figure. It
 * matters because it is `camera.ts`'s own 4K table, so the DPI assertions below
 * land on 328 / 107 / 80 — the numbers that table predicts.
 *
 * ▶ **The expectations are still COMPUTED from `frame.w`, not copied from the
 * table**, and that is what saved this file: the prose was wrong and the
 * assertions were right, because they divide the width the browser actually
 * reported. A probe that had pasted the table's numbers would have passed for
 * the wrong reason and failed the day the fake device changed.
 *
 * ## ⚠⚠ WHAT THIS CANNOT SEE, SAID PLAINLY
 *
 * - **Nothing here photographs paper.** The frame is a synthetic pattern, so a
 *   rectified capture cannot be judged for whether it looks right. §H5.4's gate
 *   — photograph a printed drawing at an angle, get a border square within 0.5°
 *   and OCR its sheet number — needs a real camera and is named as owed.
 * - **The insert path is not exercised.** Pressing the button dispatches
 *   `page.insertExternal` through the conductor, and this probe stops at the
 *   button's LABEL and enablement. A capture really landing in a document is the
 *   owner-run gate above.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-scandialog.mjs
 */
import { open } from "./drive.mjs";

const d = await open({ fakeCamera: true });
const page = d.page;

const tid = (name) => page.locator(`[data-testid="${name}"]`).first();
const textOf = async (name) => ((await tid(name).count()) ? ((await tid(name).textContent())?.trim() ?? "") : "");

/* ── the door ─────────────────────────────────────────────────────────────── */

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);
/*
 * ⚠⚠ A REAL HOVER on the submenu parent, not a synthetic `mouseover` inside
 * `evaluate` — `probe-multiview.mjs` records why: a dispatched event fires on
 * ANY element, hidden or detached, so it proves only that a node with that
 * label exists. `hover()` moves the mouse and requires actionability.
 * ⚠ The parent is `.menu-parent` and the children render into `.menu-submenu`;
 * a `.menu-dropdown` selector matches the top level only and times out here.
 */
/* ⚠ Filtered on the LABEL SPAN, not the row. A submenu row's `textContent` is
   `"Insert▸"` — the arrow glyph is inside the button — so an anchored
   `/^Insert$/` on the row matches nothing and times out looking exactly like a
   missing menu item. Measured, after it did. */
await page
  .locator(".menu-parent")
  .filter({ has: page.locator(".menu-label", { hasText: /^Insert$/ }) })
  .first()
  .hover();
await page.waitForTimeout(350);
await page
  .locator(".menu-submenu .menu-item")
  .filter({ has: page.locator(".menu-label", { hasText: /^From Scanner\/Camera…$/ }) })
  .first()
  .click();

const modal = page.locator(".modal", { hasText: "From Scanner or Camera" }).first();
await modal.waitFor({ state: "visible", timeout: 20_000 });
d.check(await modal.isVisible(), "Document ▸ Insert ▸ From Scanner/Camera… opens a dialog");

/*
 * ⚠⚠ A real modal, not inline content. `SpellCheckDialog` once shipped with
 * eight invented class names that typechecked and unit-tested green; a backdrop
 * that does not exist is what that looks like from here.
 */
d.check((await page.locator(".modal-backdrop").count()) > 0, "it renders on a backdrop");
const box = await modal.evaluate((el) => {
  const r = el.getBoundingClientRect();
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 24);
  return { w: r.width, h: r.height, own: el.contains(hit) };
});
d.check(box.w > 240 && box.h > 160, `it has real size (${Math.round(box.w)}×${Math.round(box.h)})`);
d.check(box.own, "and it is on top — a point inside it lands on the dialog");

/* ── the camera actually opened ───────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE FIRST THING THAT COULD BE FAKE.** Everything below reads sentences;
 * if no stream opened they would still render, from a null frame, and this probe
 * would pass over a dialog showing a black rectangle. So the VIDEO is measured:
 * a real `videoWidth` only exists once frames are arriving.
 */
await page.waitForFunction(
  () => {
    const v = document.querySelector('[data-testid="scan-video"]');
    return v instanceof HTMLVideoElement && v.videoWidth > 0;
  },
  { timeout: 20_000 },
);
const frame = await tid("scan-video").evaluate((v) => ({ w: v.videoWidth, h: v.videoHeight }));
d.check(frame.w > 0 && frame.h > 0, `the camera is live — ${frame.w}×${frame.h}`);
d.check((await textOf("scan-error")) === "", "…and no camera error is shown");

/* ── ⛔ §H5 Phase 3: the scanner this build does not have ──────────────────── */

/**
 * ⚠⚠⚠ §H5.2: *"A dialog that says 'not supported on this platform' with no next
 * step is a bug report generator. Every branch here ends somewhere useful."* The
 * menu row is called **From Scanner/Camera** and this build delivers a camera —
 * so the person who came for a scanner has to be told on screen, not in a
 * comment.
 */
const scannerNote = await textOf("scan-scanner-status");
d.check(scannerNote.length > 0, `the scanner situation is stated on screen — "${scannerNote.slice(0, 46)}…"`);
d.check(/cannot drive a scanner/.test(scannerNote), "…plainly");
d.check(
  /Insert ▸ Pages from PDF/.test(scannerNote),
  "⚠⚠⚠ …and it names a next step that ALREADY SHIPS, not a button nobody has run",
);

/* ── the four handles ─────────────────────────────────────────────────────── */

const handles = await page.locator('[data-testid^="scan-handle-"]').count();
d.check(handles === 4, `four corner handles are on the preview (${handles})`);

const cornerAt = (i) => tid(`scan-handle-${i}`).evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
const before = await cornerAt(0);
const previewBox = await tid("scan-preview").boundingBox();
d.check(
  Math.abs(before.x - previewBox.x) < 12 && Math.abs(before.y - previewBox.y) < 12,
  "they start on the frame's own corners — an honest no-op default",
);

/* ── ⚠⚠⚠ the deskew caveat, which is a MEASUREMENT made visible ───────────── */

/**
 * ⚠⚠⚠ **THE ASSERTION THIS PROBE EXISTS FOR.** Measured in `pipeline.ts`: past
 * about 18° `calculateSkewAngle` returns a small confident WRONG number — a page
 * tilted 25° reads −0.2° and is reported as "already straight". A hand-held shot
 * reaches 25° easily. So "straighten, corners untouched" is the one combination
 * that silently does nothing on exactly the photographs this feature is for.
 */
d.check((await textOf("scan-deskew-caveat")) === "", "no caveat before 'straighten' is ticked");
await tid("scan-deskew").check();
await page.waitForTimeout(150);
const caveat = await textOf("scan-deskew-caveat");
d.check(caveat.length > 0, `⚠⚠⚠ ticking 'straighten' with the corners untouched WARNS — "${caveat.slice(0, 44)}…"`);
d.check(/15°/.test(caveat), "…naming the range it can actually see");
d.check(/Drag the four corners/.test(caveat), "…and what to do instead");

/**
 * ⚠⚠ **AND IT DISAPPEARS WHEN A CORNER MOVES**, because rectifying is what
 * actually fixes the angle. A warning that never goes away is decoration, and a
 * probe that only checked it APPEARS could not tell the two apart.
 */
await page.mouse.move(before.x, before.y);
await page.mouse.down();
await page.mouse.move(before.x + 90, before.y + 60, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(200);
const moved = await cornerAt(0);
d.check(Math.abs(moved.x - before.x) > 40, `the handle really moved (${Math.round(moved.x - before.x)}px)`);
d.check((await textOf("scan-deskew-caveat")) === "", "⚠⚠ …and the caveat is gone once a corner is dragged");

/* ── ⚠⚠⚠ the resolution sentence ──────────────────────────────────────────── */

/**
 * ⚠⚠ **THE FIGURES BELOW ARE COMPUTED FROM THE FAKE CAMERA'S OWN WIDTH**, not
 * copied from `camera.ts`'s 4K table — a probe asserting the table's numbers
 * would be asserting a constant nobody rendered. `camera.ts`'s arithmetic is
 * unit-tested; what is checked here is that the SENTENCE MOVES.
 */
const said = {};
for (const [id, label, inches] of [
  ["a4", /A4 \/ Letter/, 11.7],
  ["archd", /ARCH-D/, 36],
  ["arche", /ARCH-E/, 48],
]) {
  await d.pickSelect(tid("scan-sheet"), label);
  await page.waitForTimeout(150);
  said[id] = await textOf("scan-resolution");
  const expected = Math.round(frame.w / inches);
  d.check(
    new RegExp(`\\b${expected}\\b`).test(said[id]),
    `${id}: the sentence carries ${expected} DPI — "${said[id].slice(0, 52)}…"`,
  );
}

/**
 * ⚠⚠⚠ **THE CONTROL §H4d's PROBE GOT WRONG, AND IT COST A GREEN RUN OVER A
 * FIGURE THAT HAD NOT MOVED.** A bare `\b107\b` can match a number in the
 * sentence's EXPLANATION. Three different sheets must produce three different
 * sentences, and none may carry another's figure.
 */
d.check(
  new Set([said.a4, said.archd, said.arche]).size === 3,
  "⚠⚠⚠ three sheet sizes give three DIFFERENT sentences — not one constant",
);
d.check(
  !new RegExp(`\\b${Math.round(frame.w / 11.7)}\\b`).test(said.arche),
  "…and the largest sheet's sentence carries no trace of A4's figure",
);

/* ── the tray and the button ──────────────────────────────────────────────── */

/**
 * ⚠⚠ **A DISABLED CONTROL WITH NO REASON IS A DEAD END.** The button carries the
 * COUNT and the destination, because "Insert" beside a tray of three does not
 * say what it is about to do.
 */
const insert = tid("scan-insert");
d.check(await insert.isDisabled(), "Insert is disabled with an empty tray");
d.check(((await insert.getAttribute("title")) ?? "").length > 0, "…and says why, in a title");
d.check(/No photographs yet/.test(await textOf("scan-tray-summary")), "the tray says it is empty");

await tid("scan-capture").click();
await page.waitForTimeout(700);
const shots = await page.locator('[data-testid="scan-shot"]').count();
d.check(shots === 1, `taking a photograph puts one in the tray (${shots})`);

const label = (await insert.textContent())?.trim() ?? "";
d.check(!(await insert.isDisabled()), "Insert is now enabled");
d.check(/1 page\b/.test(label) && !/1 pages/.test(label), `⚠⚠ it names the count, in the singular — "${label}"`);

await tid("scan-capture").click();
await page.waitForTimeout(700);
const two = (await insert.textContent())?.trim() ?? "";
d.check(/2 pages/.test(two), `⚠⚠ …and the count MOVES with the tray — "${two}"`);
d.check(two !== label, "the label is derived, not a fixed string");

const summary = await textOf("scan-tray-summary");
d.check(/2 photographs/.test(summary), `the tray summary counts them — "${summary.slice(0, 40)}…"`);

/**
 * ⚠ Removing a shot puts the button back. A tray that only grows would leave a
 * user who mis-framed a shot with no way out but Cancel.
 */
await page.locator('[data-testid="scan-shot"]').first().click();
await page.waitForTimeout(200);
d.check((await page.locator('[data-testid="scan-shot"]').count()) === 1, "a shot can be removed from the tray");

/* ── ⚠ the degenerate quad, named while the handles are still visible ─────── */

/**
 * ⚠⚠ `pipeline.ts` degrades gracefully — a degenerate quad passes the
 * photograph through uncorrected — but a user who reads *"not rectified"*
 * afterwards has to work out which of four handles to move. Saying it while they
 * can still see them is the difference between a hint and a post-mortem.
 */
d.check((await textOf("scan-quad-problem")) === "", "no complaint about a sane quad");
await tid("scan-preview").scrollIntoViewIfNeeded();
await page.waitForTimeout(150);
const c0 = await cornerAt(0);
const c1 = await cornerAt(1);
const c3 = await cornerAt(3);
/* Drag handle 1 onto the line through 0 and 3 — three corners collinear. */
await page.mouse.move(c1.x, c1.y);
await page.mouse.down();
await page.mouse.move(c0.x + (c3.x - c0.x) / 2, c0.y + (c3.y - c0.y) / 2, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(200);
const problem = await textOf("scan-quad-problem");
/**
 * ⚠⚠⚠ **THIS PAIR FAILED ON THE FIRST RUN AND THE PRODUCT WAS WRONG, NOT THE
 * PROBE.** The drag makes a corner of **0.06°** — three handles in a line to
 * anybody looking at the screen — and `perspective.ts`'s solver refuses only
 * below |sin θ| < 1e-6, about 0.00006°. So the solve succeeded, the warp was a
 * stretched smear, and the dialog said nothing.
 *
 * ▶ `scanDialogModel.ts` now warns at a HUMAN threshold (`MIN_CORNER_DEG`, 5°)
 * while the solver keeps its mathematical one. ⚠ No unit test could have found
 * it: every one of them used corners that were EXACTLY collinear, which is the
 * one input that cannot expose the gap. **This is what a probe is for.**
 */
d.check(problem.length > 0, `⚠⚠⚠ a 0.06° corner is named on screen — "${problem.slice(0, 46)}…"`);
d.check(/Move them/.test(problem), "…and it says what to do about it");

/* ── the camera is released ───────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **A STREAM LEFT RUNNING KEEPS THE INDICATOR LIGHT ON**, which users
 * correctly read as a program spying on them. The cleanup is an effect, not the
 * Cancel handler — Escape, the backdrop and an unmount are the other three
 * paths — and this closes by the BACKDROP for exactly that reason.
 */
await page.locator(".modal-backdrop").first().click({ position: { x: 5, y: 5 } });
await page.waitForTimeout(400);
d.check((await page.locator(".modal", { hasText: "From Scanner or Camera" }).count()) === 0, "the dialog closes");
const live = await page.evaluate(() => {
  const v = document.querySelector('[data-testid="scan-video"]');
  if (!(v instanceof HTMLVideoElement)) return 0;
  const s = v.srcObject;
  return s && "getTracks" in s ? s.getTracks().filter((t) => t.readyState === "live").length : 0;
});
d.check(live === 0, `⚠⚠⚠ every camera track is stopped on close (${live} still live)`);

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H5 Phase 1 — the scan dialog: a live camera, a true resolution, and a caveat that goes away"));

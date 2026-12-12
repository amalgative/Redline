/**
 * PROBE — Cut / Copy / Paste Pages and Copy Page to Snapshot (§1875-1881).
 *
 * ⚠⚠ **Why this exists rather than trusting the unit tests.** The commands are
 * covered at the model level (`pageClipboard.test.ts`, `pastePages.test.ts`),
 * and every one of those tests would still pass if the MENU ITEMS dispatched
 * nothing — which is rule 22 exactly: a feature covered end to end along a path
 * that is not the way a person uses it. Every check here goes through the
 * pointer, on the menus a user actually opens.
 *
 * ⚠ Driven on `multipage.pdf` (16 sheets), not `sample.pdf`. A two-page fixture
 * cannot tell "pasted at the right index" from "appended", and rule 30 is the
 * account of what a fixture that cannot reach the state costs.
 *
 * ⚠ `ContextMenu` binds `onPointerDown` and no `onClick`, so a scripted
 * `.click()` on an item returns happily and does nothing — `choose()` below uses
 * a real mouse press for that reason, as `probe-pagesmenu.mjs` does.
 *
 *   node tools/canvas-drive/probe-pageclipboard.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage.pdf" });

const items = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) => ({
      label: el.innerText.trim(),
      off: el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

async function choose(label) {
  const at = await d.page.evaluate((want) => {
    const el = [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].find(
      (b) => b.innerText.trim() === want,
    );
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!at) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(1200);
  return true;
}

const openPagesMenu = async () => {
  await d.page.locator('[aria-label="Pages menu"]').first().click();
  await d.page.waitForTimeout(600);
};

/** The page indicator's total ("Page 3 / 16" → 16) — a second, independent read. */
const reportedTotal = async () => {
  const t = await d.text();
  const m = t.match(/Page\s+\d+\s*\/\s*(\d+)/i);
  return m ? Number(m[1]) : null;
};

d.check(await d.openPanel("Pages"), "the Pages panel opened");

const start = await reportedTotal();
d.check(start === 16, `the 16-sheet fixture opened (reported ${start})`);

/* ── the clipboard starts empty, and says so ─────────────────────────────── */

await openPagesMenu();
let menu = await items();
const pasteRow = menu.find((m) => /^Paste/.test(m.label));
d.check(!!pasteRow, `the menu offers a Paste row (${pasteRow?.label})`);
/**
 * ⚠⚠ **The control that makes every other check here mean something.** Without
 * it, a menu whose items were ALL enabled — including a Paste that pastes
 * nothing — passes the rest of this probe identically.
 */
d.check(pasteRow?.off === true, "Paste is DISABLED while the page clipboard is empty");
d.check(
  menu.some((m) => m.label === "Copy Pages" && !m.off),
  "Copy Pages is enabled",
);
d.check(
  menu.some((m) => m.label === "Copy Page to Snapshot" && !m.off),
  "Copy Page to Snapshot is enabled",
);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── copy, then paste ────────────────────────────────────────────────────── */

await openPagesMenu();
d.check(await choose("Copy Pages"), "Copy Pages was chosen");

await openPagesMenu();
menu = await items();
const armed = menu.find((m) => /^Paste/.test(m.label));
d.check(armed && !armed.off, `Paste un-greyed once something was copied (${armed?.label})`);
// ⚠ The label counts what is on the clipboard, so it is evidence the CLIP
// arrived rather than that a boolean flipped.
d.check(armed?.label === "Paste Page", `and it names one page (${armed?.label})`);
d.check(await choose(armed.label), "Paste was chosen");

const afterPaste = await reportedTotal();
d.check(afterPaste === 17, `the document grew by exactly one sheet (${start} → ${afterPaste})`);

/* ── undo puts it back ───────────────────────────────────────────────────── */

await d.page.keyboard.press("Control+z");
await d.page.waitForTimeout(1200);
const afterUndo = await reportedTotal();
d.check(afterUndo === 16, `undo removed the pasted sheet (${afterPaste} → ${afterUndo})`);

/**
 * ⚠ Undo must NOT empty the clipboard. A cut aimed at the wrong sheets is
 * undone and re-pasted, and a paste that consumed the clip would strand them.
 */
await openPagesMenu();
menu = await items();
d.check(
  menu.find((m) => /^Paste/.test(m.label))?.off === false,
  "the clipboard survived the undo",
);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── cut removes the sheet and loads the clipboard ───────────────────────── */

await openPagesMenu();
d.check(await choose("Cut Pages"), "Cut Pages was chosen");
const afterCut = await reportedTotal();
d.check(afterCut === 15, `the cut sheet left the document (16 → ${afterCut})`);

await openPagesMenu();
menu = await items();
d.check(
  menu.find((m) => /^Paste/.test(m.label))?.off === false,
  "and the cut sheet is on the clipboard",
);
d.check(await choose("Paste Page"), "the cut sheet was pasted back");
const afterRepaste = await reportedTotal();
d.check(afterRepaste === 16, `which restored the count (${afterCut} → ${afterRepaste})`);

/* ── Copy Page to Snapshot produces an IMAGE, not merely no error ─────────── */

/**
 * ⚠⚠ **The clipboard itself is not the oracle.** `navigator.clipboard.write`
 * needs a permission this context may not have, and a probe that only asserted
 * "no error dialog" would pass just as well against a command that rendered
 * nothing. So the write is stubbed and the PNG it was handed is measured.
 *
 * ⚠⚠ **AND THE FIRST VERSION OF THAT MEASUREMENT WAS VACUOUS.** It asserted the
 * PNG was larger than 20 KB. Mutation-proved: with the page content dropped
 * entirely — `drawImage` removed, so the snapshot is white paper and nothing
 * else — the file was still **44,030 bytes** and the check passed. A PNG's size
 * is dominated by its DIMENSIONS, so "big enough" measures the sheet's size and
 * never its ink. Rule 4, and rule 20's shape: a check that cannot fail for the
 * right reason is not a check.
 *
 * What replaced it counts PIXELS THAT ARE NOT PAPER. A blank sheet scores 0 no
 * matter how many megapixels it has.
 */
await d.page.evaluate(() => {
  window.__snapshotPng = null;
  navigator.clipboard.write = async (items) => {
    const blob = await items[0].getType("image/png");
    const buf = new Uint8Array(await blob.arrayBuffer());
    const png = buf[0] === 0x89 && buf[1] === 0x50;
    // Downscale to keep getImageData cheap; the fixture gives every sheet a
    // saturated hue and 4,000 hatch segments, so real content survives it.
    const bmp = await createImageBitmap(blob);
    const W = 400;
    const H = Math.max(1, Math.round((bmp.height / bmp.width) * W));
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const cx = c.getContext("2d");
    // ⚠ White first: the source is opaque, but a transparent PNG sampled over a
    // transparent canvas would read as "not paper" for every pixel and turn the
    // blank case into a pass.
    cx.fillStyle = "#fff";
    cx.fillRect(0, 0, W, H);
    cx.drawImage(bmp, 0, 0, W, H);
    const px = cx.getImageData(0, 0, W, H).data;
    let inked = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] < 243 || px[i + 1] < 243 || px[i + 2] < 243) inked++;
    }
    window.__snapshotPng = {
      bytes: buf.length,
      png,
      inkedPct: Math.round((inked / (W * H)) * 1000) / 10,
    };
  };
});
// ⚠ Asserted, not assumed — rule 4's "a SKIP reported as a green tick against a
// `window` hook that never existed". If the stub is not in place the next check
// is meaningless, so prove it landed first.
d.check(
  await d.page.evaluate(() => "__snapshotPng" in window),
  "the clipboard stub is installed",
);

await openPagesMenu();
d.check(await choose("Copy Page to Snapshot"), "Copy Page to Snapshot was chosen");
await d.page.waitForTimeout(2500);

const shot = await d.page.evaluate(() => window.__snapshotPng);
d.check(!!shot, "an image reached the clipboard");
d.check(shot?.png === true, "and it is a PNG (magic bytes)");
/**
 * ⚠ The content measure, not the size one — see the stub above for what the
 * size one let through. The fixture paints each sheet a saturated hue behind a
 * dense hatch, so a correctly rendered page is overwhelmingly not-paper; a
 * snapshot that dropped the page scores 0.0%.
 */
d.check(shot?.inkedPct > 20, `and it holds the SHEET, not blank paper (${shot?.inkedPct}% inked)`);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("page clipboard — cut / copy / paste / snapshot"));

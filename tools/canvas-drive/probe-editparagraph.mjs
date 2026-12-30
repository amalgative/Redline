/**
 * PROBE — Edit ▸ PDF Content ▸ Edit Paragraph (`spec.md` §45.2): the click that proposes a
 * paragraph, the Shift-click that changes it, the dialog, the re-wrap read back from the
 * SAVED file, the overflow refusal in words, and undo.
 *
 * The subject is `fixtures/note-paragraph.pdf` (`tools/make-paragraph-fixture.mjs`): ONE page
 * holding a three-line note in the shape measured on a real drawing set — a per-glyph `TJ`
 * per line, every line ending in a space, a hanging first line, uneven leading, a 2× CTM —
 * with a heading 60 pt below it. Three extra lines fit in empty paper; a fourth lands on
 * that heading.
 *
 * ⚠ ONE page on purpose. The first version drove page 10 of `sample.pdf` and found the
 * viewport painting page 1's image there (single-page view, in this harness, on `main` and
 * on the 0.7.4 tag alike) — a finding of its own, reported separately; this probe must not
 * depend on it either way.
 * ⚠⚠ The oracle is the saved bytes read in NODE by pdf.js, not the screen.
 *
 *   node tools/canvas-drive/probe-editparagraph.mjs      (see README.md for setup)
 */
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { open, PAGE } from "./drive.mjs";

const d = await open({ sample: "note-paragraph.pdf" });
const { page } = d;
const waitFrames = (n = 2) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const step = () => {
          if (--left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    n,
  );
await page.locator("canvas").first().waitFor({ state: "visible", timeout: 5000 });
await waitFrames(3);

/* ── capture what Save As writes ──────────────────────────────────────────── */
await page.evaluate(() => {
  window.__saved = [];
  window.__blobs = new Map();
  const create = URL.createObjectURL;
  URL.createObjectURL = function (b) {
    const u = create.call(URL, b);
    window.__blobs.set(u, b);
    return u;
  };
  const real = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download) {
      window.__saved.push(this.href);
      return;
    }
    return real.apply(this, arguments);
  };
});
/**
 * The text LINES of the file Save As writes: [{ str, x, y }], top to bottom. pdf.js may split
 * a per-glyph `TJ` into several items, so items on one baseline are joined left to right.
 */
async function savedLines() {
  const n = await page.evaluate(() => window.__saved.length);
  await page.getByRole("button", { name: "File", exact: true }).click();
  const saveAsItem = page.getByRole("menuitem", { name: /^Save As/ }).first();
  await saveAsItem.waitFor({ state: "visible", timeout: 5000 });
  await saveAsItem.click();
  await page.waitForFunction((prev) => window.__saved.length > prev, n, { timeout: 15000 });
  const bytes = await page.evaluate(async (i) => {
    const blob = window.__blobs.get(window.__saved[i]);
    return blob ? Array.from(new Uint8Array(await blob.arrayBuffer())) : null;
  }, n);
  if (!bytes) return null;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const items = (await (await doc.getPage(1)).getTextContent()).items.filter((i) => i.str.trim());
  await doc.loadingTask.destroy();
  const rows = new Map();
  for (const i of items) {
    const y = Math.round(i.transform[5] * 10) / 10;
    (rows.get(y) ?? rows.set(y, []).get(y)).push({ str: i.str, x: i.transform[4] });
  }
  return [...rows.entries()]
    .map(([y, parts]) => {
      parts.sort((a, b) => a.x - b.x);
      return { y, x: Math.round(parts[0].x * 10) / 10, str: parts.map((p) => p.str).join("").replace(/\s+/g, " ").trim() };
    })
    .sort((a, b) => b.y - a.y);
}
/** The note's lines: Helvetica body text between the two headings. */
const para = (rows) => (rows ?? []).filter((r) => r.y < 610 && r.y > 526);
const NOTE = ["1. PROVIDE FIRE RESISTANT CLOSURE AT ALL GAPS", "AROUND PENETRATING DUCTS AND PIPES AT ALL FIRE", "RATED WALLS."];

const selection = () =>
  page.evaluate(async () => {
    const { useEditParagraphStore } = await import("/src/state/editParagraphStore.ts");
    const s = useEditParagraphStore.getState().selection;
    return s ? s.lines.map((l) => l.text) : null;
  });
/** Blue wash pixels on the viewport's MARKUP layer — the highlight is drawn there. */
const wash = () =>
  d.onLayers(({ w, h, markup }) => {
    let n = 0;
    for (let i = 0; i < w * h * 4; i += 4) if (markup[i + 3] > 20 && markup[i + 2] > 180 && markup[i] < 90) n++;
    return n;
  });

const original = await savedLines();
const L = para(original).map((i) => i.str);
d.check(JSON.stringify(L) === JSON.stringify(NOTE), `the control: the file holds the three-line note (${JSON.stringify(L)})`);
// The engine keeps each line's trailing space; the dialog and this probe compare trimmed text.
const trimmed = (lines) => (lines ?? []).map((t) => (t ?? "").trim());

const waitSelectionCount = (want) =>
  page
    .waitForFunction(
      async (n) => {
        const { useEditParagraphStore } = await import("/src/state/editParagraphStore.ts");
        const s = useEditParagraphStore.getState().selection;
        return (s ? s.lines.length : 0) === n;
      },
      want,
      { timeout: 8000 },
    )
    .catch(() => {});

/* ── the menu item arms the tool ──────────────────────────────────────────── */
await page.getByRole("button", { name: "Edit", exact: true }).click();
const pdfContentMenu = page.getByRole("menuitem", { name: "PDF Content" }).first();
await pdfContentMenu.waitFor({ state: "visible", timeout: 5000 });
await pdfContentMenu.hover();
const item = page.getByRole("menuitem", { name: "Edit Paragraph", exact: true });
await item.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await item.count()) === 1 && (await item.isVisible()), "Edit ▸ PDF Content has Edit Paragraph");
await item.click();
await page.locator(".tool-hint").waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const hint = await page.locator(".tool-hint").innerText().catch(() => "");
d.check(/Shift-click adds or removes a line/.test(hint), `the armed tool says how it works (${JSON.stringify(hint.slice(0, 80))})`);
await page.evaluate(() => {
  window.__amed?.settings?.getState()?.update((s) => ({ ...s, layout: { ...s.layout, quickSettingsAlways: true } }));
});
await page.locator(".props-bar").first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const barLabel = await page.locator(".props-bar").first().innerText().catch(() => "");
d.check(/Edit Paragraph tool/.test(barLabel), `the properties bar names it in words, not "Editparagraph tool" (${JSON.stringify(barLabel.slice(0, 40))})`);
await page.evaluate(() => {
  window.__amed?.settings?.getState()?.update((s) => ({ ...s, layout: { ...s.layout, quickSettingsAlways: false } }));
});
d.check((await wash()) === 0, "the control: nothing is highlighted before a click");

/* ── a click PROPOSES the paragraph ───────────────────────────────────────── */
await d.clickCanonical(200, 588, { size: PAGE }); // on line 2
await waitSelectionCount(3);
await waitFrames(3);
const picked = trimmed(await selection());
d.check(JSON.stringify(picked) === JSON.stringify(L), `⚠⚠ one click on line 2 highlights the whole note — its HANGING first line too, and neither heading (${JSON.stringify(picked)})`);
const washed = await wash();
d.check(washed > 2000, `…and it is DRAWN on the sheet (${washed} px of wash)`);

/* ── Shift-click removes a line, and adds it back ─────────────────────────── */
await page.keyboard.down("Shift");
await d.clickCanonical(130, 574, { size: PAGE }); // line 3
await page.keyboard.up("Shift");
await waitSelectionCount(2);
await waitFrames(3);
const two = trimmed(await selection());
d.check(JSON.stringify(two) === JSON.stringify(L.slice(0, 2)), `Shift-click on a highlighted line takes it OUT (${two.length} lines)`);
const washed2 = await wash();
d.check(washed2 < washed * 0.95 && washed2 > washed * 0.5, `…and the sheet shows two (${washed} → ${washed2} px)`);
await page.keyboard.down("Shift");
await d.clickCanonical(130, 574, { size: PAGE });
await page.keyboard.up("Shift");
await waitSelectionCount(3);
await waitFrames(2);
d.check(JSON.stringify(trimmed(await selection())) === JSON.stringify(L), "Shift-click again puts it back");

/* ── clicking the highlighted paragraph opens the dialog ──────────────────── */
await d.clickCanonical(200, 588, { size: PAGE });
const dlg = page.locator("[data-edit-paragraph-dialog]");
await dlg.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await dlg.count()) === 1 && (await dlg.isVisible()), "a click on the highlighted paragraph opens Edit Paragraph");
const area = dlg.locator("textarea");
const shown = await area.inputValue();
d.check(shown === L.join(" "), `it holds the paragraph as ONE flowing text (${JSON.stringify(shown.slice(0, 60))}…)`);
await page
  .waitForFunction(() => /^3 lines, as now\.$/.test(document.querySelector("[data-edit-paragraph-count]")?.textContent ?? ""), null, { timeout: 5000 })
  .catch(() => {});
const count0 = await dlg.locator("[data-edit-paragraph-count]").innerText();
d.check(/^3 lines, as now\.$/.test(count0), `…and says it is three lines (${JSON.stringify(count0)})`);
// ⚠ How it LOOKS, measured: the first build borrowed a panel's textarea class, which resolved
// (so `classNames.test.ts` was happy) and rendered a narrow white box over the hint above it.
const look = await dlg.evaluate((el) => {
  const ta = el.querySelector("textarea");
  const body = el.querySelector(".modal-body");
  const hint = el.querySelector(".modal-body .hint");
  const [t, b, h] = [ta.getBoundingClientRect(), body.getBoundingClientRect(), hint.getBoundingClientRect()];
  const cs = getComputedStyle(ta);
  return { widthShare: t.width / b.width, bg: cs.backgroundColor, color: cs.color, belowHint: t.top >= h.bottom - 0.5 };
});
d.check(look.widthShare > 0.85, `the text box spans the dialog (${Math.round(look.widthShare * 100)}% of its body)`);
d.check(look.bg !== "rgb(255, 255, 255)" && look.bg !== look.color, `…in the theme's colours, not a white field (${look.bg} on ${look.color})`);
d.check(look.belowHint, "…and sits BELOW the hint, not over it");
const replace = dlg.locator("[data-edit-paragraph-replace]");
const onTop = await replace.evaluate((el) => {
  const b = el.getBoundingClientRect();
  const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return t === el || el.contains(t);
});
d.check(onTop, "Replace is on top, so a click reaches it");

/* ── ⛔ an edit that needs more room than is EMPTY is refused, in words ─────── */
const SENTENCE = " COORDINATE WITH THE MECHANICAL AND PLUMBING DRAWINGS BEFORE CLOSING ANY WALL.";
const LONG = shown + SENTENCE.repeat(2);
await area.fill(LONG);
await page
  .waitForFunction(() => /this needs 7\./.test(document.querySelector("[data-edit-paragraph-count]")?.textContent ?? ""), null, { timeout: 5000 })
  .catch(() => {});
const countLong = await dlg.locator("[data-edit-paragraph-count]").innerText();
d.check(/^3 lines now; this needs 7\. The extra is written only if the space below is empty\.$/.test(countLong), `the dialog says how many lines it needs BEFORE Replace (${JSON.stringify(countLong)})`);
await replace.click();
await dlg.locator("[data-edit-paragraph-error]").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
const refused = await dlg.locator("[data-edit-paragraph-error]").innerText().catch(() => "");
d.check(/it needs 4 more lines than it has, and the space it would run into is not empty/.test(refused), `⛔ refused over the heading below, saying why (${JSON.stringify(refused)})`);
d.check((await dlg.count()) === 1 && (await area.isEnabled()), "…and the field stays open to shorten the text");

/* ── a re-wrap that fits is written, and read back from the SAVED file ─────── */
// Mixed case too: this font is a whole Helvetica, not an upper-case subset.
const NEW = shown.replace("PROVIDE FIRE", "PROVIDE AND INSTALL FIRE") + " See sheet A-601 for the rated assemblies.";
await area.fill(NEW);
await page
  .waitForFunction(() => /^3 lines now; this needs (4|5)\./.test(document.querySelector("[data-edit-paragraph-count]")?.textContent ?? ""), null, { timeout: 5000 })
  .catch(() => {});
const countNew = await dlg.locator("[data-edit-paragraph-count]").innerText();
d.check(/^3 lines now; this needs (4|5)\./.test(countNew), `this one needs a line or two more (${JSON.stringify(countNew)})`);
await replace.click();
await dlg.waitFor({ state: "hidden", timeout: 10000 }).catch(() => {});
await waitFrames(3);
d.check((await dlg.count()) === 0, "Replace closes the dialog");
d.check((await selection()) === null, "…and drops the highlight — the lines it named are gone");
const after = await savedLines();
const A = para(after);
d.check(A.map((i) => i.str).join(" ") === NEW, `⚠⚠ the SAVED file holds the new paragraph, re-wrapped (${A.length} lines: ${JSON.stringify(A.map((i) => i.str.slice(0, 24)))})`);
d.check(A.length >= 4, `…in ${A.length} lines where there were 3`);
const P0 = para(original);
d.check(A.slice(0, 3).every((i, k) => Math.abs(i.x - P0[k].x) <= 0.1 && Math.abs(i.y - P0[k].y) <= 0.1), `…its first three lines exactly where the original three were (${JSON.stringify(A.slice(0, 3).map((i) => [i.x, i.y]))} vs ${JSON.stringify(P0.map((i) => [i.x, i.y]))})`);
d.check(Math.abs(A[2].y - A[3].y - 14.04) < 0.15 && Math.abs(A[3].x - A[2].x) <= 0.1, `…and the extra line one step (14.04 pt) below, at the body's edge (${(A[2].y - A[3].y).toFixed(2)})`);
// Everything else on the page — the two headings — where it was.
const rest = (rows) => rows.filter((r) => !(r.y < 610 && r.y > 526)).map((r) => `${r.str}@${r.x},${r.y}`);
d.check(rest(original).length === 2 && JSON.stringify(rest(after)) === JSON.stringify(rest(original)), `⚠ both headings are where they were (${JSON.stringify(rest(after))})`);

/* ── undo ─────────────────────────────────────────────────────────────────── */
await page.getByRole("button", { name: "Edit", exact: true }).click();
const pdfContentMenu2 = page.getByRole("menuitem", { name: "PDF Content" }).first();
await pdfContentMenu2.waitFor({ state: "visible", timeout: 5000 });
await pdfContentMenu2.hover();
const undo = page.getByRole("menuitem", { name: /^Undo Edit Text: paragraph “1\. PROVIDE FIRE RESISTANT/ });
await undo.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await undo.count()) === 1, "Edit ▸ PDF Content ▸ Undo Edit Text names the PARAGRAPH it will put back");
await undo.click();
await undo.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
await page.waitForTimeout(800);
let undone = para(await savedLines()).map((i) => i.str);
if (JSON.stringify(undone) !== JSON.stringify(L)) {
  await waitFrames(4);
  await page.waitForTimeout(1200);
  undone = para(await savedLines()).map((i) => i.str);
}
d.check(JSON.stringify(undone) === JSON.stringify(L), `⚠⚠ after Undo the saved file has the original three lines again (${undone.length})`);

process.exit(await d.report("Edit Paragraph — propose, adjust, re-wrap into the saved file, refuse overflow, undo"));

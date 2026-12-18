/**
 * PROBE — Markups List ▸ Go to markup, for a markup on ANOTHER page.
 *
 * The owner's report (2026-10-03): Go to markup did nothing when the markup was on another page. It sent the viewport a reveal
 * request without switching the page; the viewport queues a reveal for a page that is not on
 * screen, so the request waited for a page nobody was going to. Fixed in one place
 * (`engine/viewport/revealOnPage.ts`), which three other senders with the same omission —
 * the Forms panel, Search & Redact and File Attachments — now share.
 *
 * ⚠ The oracle is the document's PAGE — the status bar and the store — not the sheet's
 * pixels: what was broken is that the page did not change at all.
 *
 *   node tools/canvas-drive/probe-gotomarkup.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

const where = () =>
  page.evaluate(() => {
    const a = window.__amed;
    const id = a.documents.getState().activeDocId;
    return {
      page: a.documents.getState().documents.find((x) => x.id === id)?.currentPage,
      label: document.querySelector('[aria-label="Page number (click to edit)"]')?.textContent?.trim() ?? null,
      selection: a.scene.getState().scenes?.[id]?.selection ?? [],
    };
  });

// Two markups: one on page 4, one on page 7 — neither on the page being shown.
await page.evaluate(() => {
  const a = window.__amed;
  const id = a.documents.getState().activeDocId;
  const base = { layerId: null, author: "probe", createdAt: 0, type: "rectangle", x: 200, y: 300, width: 120, height: 80, strokeColor: "#00c000", fillColor: "#00c000", strokeWidth: 2, strokeOpacity: 1, fillOpacity: 1, lineStyle: "solid" };
  a.scene.getState().addMarkup(id, { ...base, id: "probe-p4", page: 3, subject: "ProbeFour" });
  a.scene.getState().addMarkup(id, { ...base, id: "probe-p7", page: 6, subject: "ProbeSeven" });
});
await page.waitForTimeout(800);

const hasPageLabel = (lbl, n, total) => typeof lbl === "string" && new RegExp(`(?:^Page\\s+|\\()${n}/${total}(?:\\)|$)`).test(lbl);
const start = await where();
d.check(start.page === 0 && hasPageLabel(start.label, 1, 10), `the control: the document is on page 1 (${start.label})`);

async function goTo(subject) {
  const row = page.locator("tr.mk-row").filter({ hasText: subject }).first();
  if (!(await row.count())) return false;
  await row.click({ button: "right" });
  await page.waitForTimeout(400);
  const item = page.getByRole("menuitem", { name: "Go to markup", exact: true });
  if (!(await item.count())) return false;
  await item.click();
  await page.waitForTimeout(2500);
  return true;
}

/** The markup's own green on the sheet's markup layer — is it THERE to be seen? */
const greenOnSheet = () =>
  d.onLayers(({ w, h, markup }) => {
    let n = 0;
    for (let i = 0; i < w * h * 4; i += 4) if (markup[i + 3] > 60 && markup[i + 1] > 150 && markup[i] < 80 && markup[i + 2] < 80) n++;
    return n;
  });

d.check(await goTo("ProbeFour"), "the row for the page-4 markup has Go to markup on its menu");
const four = await where();
d.check(four.page === 3 && hasPageLabel(four.label, 4, 10), `⛔ Go to markup WENT to the markup's page — it used to do nothing (${four.label})`);
d.check(JSON.stringify(four.selection) === JSON.stringify(["probe-p4"]), `…with that markup selected (${JSON.stringify(four.selection)})`);
/*
 * ⛔⛔ …and IN VIEW. Page 4 of the sample is a much larger sheet than page 1, and that is the
 * case that was broken a third way: the viewport applied the jump against the PREVIOUS page's
 * raster (the page number had changed, the picture had not), so the view was centred for the
 * old sheet and landed on page 4's top-left corner with the markup off-screen. Between pages
 * of the same size nothing showed — which is why page 1 → 7 looked fine and this did not.
 */
const onFour = await greenOnSheet();
d.check(onFour > 2000, `⛔⛔ …and the markup is IN VIEW on that page — a larger sheet than the one it left (${onFour} px of its green)`);

// From there to another page again — not only "away from page 1".
d.check(await goTo("ProbeSeven"), "and from page 4, the page-7 markup");
const seven = await where();
d.check(seven.page === 6 && hasPageLabel(seven.label, 7, 10), `…goes to page 7 (${seven.label})`);
d.check(JSON.stringify(seven.selection) === JSON.stringify(["probe-p7"]), `…selecting it (${JSON.stringify(seven.selection)})`);
// ⚠⚠ The markups are FILLED so their green cannot hide under the selection outline. An
// earlier version of this check read 0 px on both hosts and was explained — by two sessions,
// from a screenshot taken LATER — as "the outline covers the stroke". It was not: the markup
// really was off-screen at the moment of the read (the defect above), and was in view by the
// time of the screenshot only because the probe's next step re-centred it. That version had
// also been committed as "11/11" having been run only against the OLD behaviour.
const seen = await greenOnSheet();
d.check(seen > 2000, `…and from page 4 to page 7 the markup is in view again (${seen} px of its green)`);

// And a markup on the page already showing leaves the page alone.
d.check(await goTo("ProbeSeven"), "Go to markup again, already on its page");
const still = await where();
d.check(still.page === 6 && hasPageLabel(still.label, 7, 10), `…stays on page 7 (${still.label})`);

process.exit(await d.report("Go to markup — a markup on another page"));

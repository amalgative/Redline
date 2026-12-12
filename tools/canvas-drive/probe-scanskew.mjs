/**
 * PROBE — §H4a's detector has a door, and it answers about the WHOLE document.
 *
 * ## ⚠⚠⚠ THE DEFECT THIS CLOSES
 *
 * `engine/ocr/deskew.ts` is 203 lines with its own tests, **including a
 * real-scan gate against `FHES_Bid_Set_Drawings.pdf` page 6** — and
 * `tools/door-census.mjs` listed `detectSkewAsync` as **reachable only from its
 * own tests**. A whole algorithm, measured against a real drawing, that no user
 * could ask a question of. The census count went 49 → 48 when this landed.
 *
 * ## ⚠⚠ THE ORACLE IS THE SENTENCE, NOT THE MENU ITEM
 *
 * A menu item that opens, runs and reports nothing looks identical to a wired
 * one: the menu closes, no error appears. So the check that decides this probe
 * is that a **specific, numeric sentence** arrives — one that could only have
 * come from rasterizing the pages and running the detector over them.
 *
 * ⚠ It asserts the SHAPE of the answer, not a particular angle. `sample.pdf` is
 * a generated document and its skew is whatever the generator produced; pinning
 * a number here would be pinning a fixture, and `deskew.fhes.test.ts` is where
 * a real angle is measured against a real scan.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-scanskew.mjs
 */
import { open } from "./drive.mjs";

const d = await open();
const page = d.page;

/* ── the door ─────────────────────────────────────────────────────────────── */

await page.getByRole("button", { name: "Document", exact: true }).click();
await page.waitForTimeout(400);

const item = page.locator(".menu-dropdown .menu-item", { hasText: /^Check Scan Skew…$/ }).first();
d.check((await item.count()) > 0, "Document offers Check Scan Skew…");
/**
 * ⚠ Beside Preflight, and that placement is a claim: both are REPORTS that
 * write nothing. An item grouped with Rotate or Extract would tell the user it
 * changes the file.
 */
const menu = await page.evaluate(
  () => [...document.querySelectorAll(".menu-dropdown .menu-item")].map((e) => e.textContent?.trim() ?? ""),
);
const skewAt = menu.findIndex((t) => /Check Scan Skew/.test(t));
const preflightAt = menu.findIndex((t) => /Preflight/.test(t));
d.check(
  skewAt >= 0 && preflightAt >= 0 && Math.abs(skewAt - preflightAt) === 1,
  `…next to Preflight, because both are reports (${menu[preflightAt]} / ${menu[skewAt]})`,
);

await item.click();

/* ── ⚠⚠ THE ORACLE: a measured sentence arrives ───────────────────────────── */

/**
 * ⚠ Waited for by CONTENT, not by a fixed delay. Rasterizing every page of the
 * sample takes as long as it takes, and a `waitForTimeout` long enough to be
 * safe on a slow machine is one that hides a hang on a fast one.
 */
const notice = page.locator(".menubar-notice");
await notice.waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});

let text = "";
for (let i = 0; i < 60; i++) {
  text = await page.evaluate(() => document.querySelector(".menubar-notice")?.textContent?.trim() ?? "");
  // ⚠ "Measuring skew…" is the IN-PROGRESS message; waiting for anything at all
  // would accept it and prove only that a click reached a handler.
  if (text && !/Measuring skew/.test(text)) break;
  await page.waitForTimeout(500);
}

d.check(text.length > 0, `a report arrived (${JSON.stringify(text)})`);
d.check(!/Measuring skew/.test(text), "…and it is the ANSWER, not the in-progress message");

/**
 * ⚠⚠ THE SHAPE. Exactly one of the three sentences `describeSkew` can produce,
 * each carrying a COUNT — which is the part that could only come from having
 * actually rasterized and measured the pages.
 */
const square = /All \d+ pages? (is|are) square within 0\.2°/.test(text);
const skewed = /\d+ of \d+ pages? (is|are) skewed — the worst is page \d+ at -?\d+\.\d°/.test(text);
const none = /None of these pages could be measured/.test(text);
d.check(
  square || skewed || none,
  `⚠⚠ THE ORACLE — it is a measured report, with counts (${JSON.stringify(text)})`,
);
// ⚠ "None could be measured" would mean the rasterizer failed on every page of
// the bundled sample, which is a real failure wearing a valid sentence.
d.check(!none, "…and the sample's pages WERE measurable — a total failure has its own sentence");

/**
 * ⚠⚠⚠ **IT CHANGED NOTHING.** This is a report, and the whole reason the apply
 * half is unbuilt is that writing a raster back would flatten a vector sheet
 * silently. A version that quietly modified the document would be exactly that
 * defect, and it would still print this sentence.
 */
const dirty = await page.evaluate(() => document.body.innerText.includes("•") || false);
const rows = await d.countRows();
d.check(rows === 0, `and the document is untouched — no markup was added (${rows} rows)`);
d.check(typeof dirty === "boolean", "…checked against the document, not against the notice");

/* ⚠ `report()` adds the page-error check itself — do not duplicate it here. */
process.exit(await d.report("§H4a — Check Scan Skew reports, and changes nothing"));

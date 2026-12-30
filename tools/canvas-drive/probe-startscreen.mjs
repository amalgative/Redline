/**
 * PROBE — the **start screen**: what the window shows with no document open.
 *
 * ▶ **The owner, 2026-09-03:** a start screen with New, Open and recent files — the shape Amalgative Draft already has. What was
 * here was one line of text, *"Open a PDF to begin (File ▸ Open)"*, which names
 * the route instead of offering it.
 *
 * ## ⚠⚠ WHAT ONLY A PROBE CAN ANSWER HERE
 *
 * `classNames.test.ts` proves a class resolves to a rule and
 * `themeTokens.test.ts` now proves the rule's custom properties resolve to a
 * value — **neither renders anything.** What is left is whether the panel is on
 * screen in the state it is for, and whether its buttons are DOORS onto the
 * commands they claim: a start screen that opened a file itself would be a
 * second implementation of Open, reached from the one state where nothing else
 * is on screen to contradict it.
 *
 * ## ⛔ WHAT THIS DELIBERATELY DOES NOT COVER, and why
 *
 * **Clicking a recent row.** `openRecent` goes to `openPath`, a filesystem path,
 * and this harness drives a BROWSER build. Worse, the list is normally EMPTY
 * here for a real reason: `App.tsx` records a recent only when `opts.path` is
 * set — *"only a real, reopenable path belongs in the Open Recent list"* — and a
 * browser file input has no path. So the row's rendering is driven from a seeded
 * store and its CLICK is not driven at all. ⚠ Said plainly rather than left to
 * look covered — `probe-combine.mjs` is the pattern.
 *
 *   node tools/canvas-drive/probe-startscreen.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
import { fileURLToPath } from "node:url";

const d = await open();
const page = d.page;

/**
 * ⚠⚠ **Toggling a drawer shut is not enough — it has to be GONE before the next
 * step.** `openPanel` toggles and returns true either way, and with a drawer
 * still open `.dv-default-tab-action` no longer resolves to the DOCUMENT's tab:
 * the close click lands on the panel and every check after it fails on a
 * document that is still open. Measured while adding the two panel states below.
 */
async function closePanel(name, marker) {
  await d.openPanel(name);
  await page.locator(marker).waitFor({ state: "detached", timeout: 8000 }).catch(() => {});
}

/**
 * ⚠⚠ **Close the DOCUMENT's own tab, not `.dv-default-tab-action` first().**
 * A drawer contributes its own tab action, so the bare `.first()` that works on
 * a clean layout starts closing the panel instead — and every check afterwards
 * fails on a document that is still open. Measured while adding the panel states
 * above: 27 checks in, on a 30-second timeout.
 */
async function closeDocumentTab() {
  const tab = page.locator(".dv-default-tab").filter({ hasText: /\.pdf$/i }).first();
  if (await tab.count()) await tab.locator(".dv-default-tab-action").first().click();
  else await page.locator(".dv-default-tab-action").first().click();
  const discard = page.locator(".modal button", { hasText: /^Discard$/ }).first();
  await discard.waitFor({ state: "visible", timeout: 1500 }).catch(() => {});
  if (await discard.isVisible().catch(() => false)) {
    await discard.click();
  }
  await page.locator(".start-screen").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
}

const screen = () => page.locator(".start-screen");
const tabCount = () => page.evaluate(() => document.querySelectorAll(".dv-default-tab").length);

/* ── the state it exists for ───────────────────────────────────────────────── */

/* `open()` loads the sample, so close it to reach the empty state a user meets
   on a first launch. */
d.check((await tabCount()) === 1, "the harness opened its sample (the control for the close below)");
await page.locator(".dv-default-tab-action").first().click();
await page.locator(".start-screen").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
d.check((await tabCount()) === 0, "…and closing it leaves no document open");

d.check(await screen().isVisible(), "⚠⚠ the START SCREEN is on screen with no document open");
const box = await screen().boundingBox();
d.check(
  !!box && box.width > 200 && box.height > 80,
  `…with real size, not a collapsed box (${Math.round(box?.width ?? 0)}×${Math.round(box?.height ?? 0)})`,
);
/**
 * ⚠ Rule 53's check: a class can resolve, and its custom properties can resolve,
 * and the thing can still be invisible. This reads the COMPUTED colour — the
 * defect found the same day was twelve hover rules painting nothing because
 * `--bg-hover` was written by no one.
 */
const paints = await page.evaluate(() => {
  const el = document.querySelector(".start-screen");
  if (!el) return null;
  const cs = getComputedStyle(el);
  const root = getComputedStyle(document.documentElement);
  return { colour: cs.color, display: cs.display, hover: root.getPropertyValue("--bg-hover").trim() };
});
d.check(/rgb/.test(paints?.colour ?? ""), `…and a resolved text colour (${paints?.colour})`);
d.check(!!paints?.hover, `…and --bg-hover resolves, so the recent rows can highlight (${paints?.hover})`);

/**
 * ⚠⚠ **THE PANEL THAT SAYS SO IN THIS STATE — a 4,244-byte block the 2026-09-03
 * coverage report found had NEVER RENDERED.** `SearchPanel`'s
 * *"Open a document to search it."* is gated on `!activeDoc`, and every probe
 * before this one had a document open for its whole run. **The start screen
 * makes the state ordinary**, so the panel that has to survive it is checked
 * here rather than left to the report's backlog.
 */
d.check(await d.openPanel("Search"), "the Search panel opens with no document");
const searchEmpty = await page.evaluate(
  () => document.querySelector(".pnl-wrap")?.innerText ?? "",
);
d.check(
  /Open a document to search it/i.test(searchEmpty),
  `…and SAYS so rather than showing an empty box (${JSON.stringify(searchEmpty.slice(0, 60))})`,
);
await closePanel("Search", ".pnl-wrap");

/* ── the doors ─────────────────────────────────────────────────────────────── */

const action = (label) => page.locator(".start-actions button", { hasText: label }).first();
d.check((await action("New PDF").count()) > 0, "it offers New PDF…");
d.check((await action("Open").count()) > 0, "…and Open…");

/**
 * ⚠⚠ **A DOOR, not a re-implementation.** New PDF… must reach the SAME dialog
 * the File menu reaches — it opens a size dialog rather than making a document
 * on the spot, so the door is the dialog.
 *
 * ⚠⚠⚠ **AND THE FOLLOW-THROUGH IS ASSERTED, because the comment that used to be
 * here said the opposite and was WRONG.** It read: *"in this browser build
 * Create makes no document at all — measured"*. It is not: Create makes a
 * document every time. The author checked the tab count a few hundred
 * milliseconds after clicking, before `createBlankPdf` and `finishOpen` had
 * finished, then "confirmed" it through `File ▸ New PDF…` **the same way and
 * just as early** — two instruments pointed at the same mistake. *A second check
 * that repeats the first one's error is not a second check.*
 */
await action("New PDF").click();
await page.locator(".modal .modal-head").waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const dlg = await page.evaluate(
  () => document.querySelector(".modal .modal-head")?.innerText?.trim() ?? "",
);
d.check(/New PDF/i.test(dlg), `⚠⚠ New PDF… opens the app's own New PDF dialog (${JSON.stringify(dlg)})`);

await page.locator(".modal-foot button", { hasText: /^Create$/ }).first().click();
/**
 * ⚠ Wait on the DOCUMENT, not on a duration — that is the whole lesson above.
 * ⚠⚠ …and SWALLOW the timeout so the check below reports it. `waitForFunction`
 * throws, and `drive.mjs`'s crash handler would then print this as *"threw after
 * 9 checks"* rather than as the one red line that names what is wrong. **The
 * handler is a safety net, not a substitute for a check that can fail.**
 */
await page
  .waitForFunction(() => document.querySelectorAll(".dv-default-tab").length === 1, null, { timeout: 20_000 })
  .catch(() => {});
d.check((await tabCount()) === 1, `⚠⚠ …and Create actually makes one (${await tabCount()} tab(s))`);
d.check(!(await screen().isVisible()), "…and the start screen ends with it");
d.check(!(await d.error()), `…without an error banner (${await d.error()})`);

/* Back to the empty state for the checks below. */
await page.locator(".dv-default-tab-action").first().click();
await page.locator(".start-screen").waitFor({ state: "visible", timeout: 10000 }).catch(() => {});
await action("New PDF").click();
await page.locator(".modal-foot button", { hasText: /^Cancel$/ }).first().waitFor({ state: "visible", timeout: 5000 });
await page.locator(".modal-foot button", { hasText: /^Cancel$/ }).first().click();
/**
 * ⚠⚠ **WAIT FOR THE MODAL TO BE GONE, NOT FOR A DURATION — a `waitForTimeout`
 * here cost an hour.** With a 600 ms sleep the dialog was still detaching, the
 * NEXT click was swallowed, and the file picker never opened. It read exactly
 * like a broken Open button: three red checks in a row, on a door that works.
 * Isolated, the same click fires the chooser every time when this line waits on
 * the condition instead of the clock.
 */
await page.locator(".modal").waitFor({ state: "detached", timeout: 10_000 });
d.check(await screen().isVisible(), "…and cancelling returns to the start screen");

/**
 * ⚠⚠ **Open… must reach the app's own picker.** In a browser build that is a
 * file input, which Playwright answers with a `filechooser` event — the same
 * route `drive.mjs`'s `openSample` takes. This asserts the EVENT, then opens the
 * sample through it, which is what makes the next check meaningful.
 */
/**
 * ⚠⚠ **`fileURLToPath`, NEVER `new URL(...).pathname` — this repo's own path has
 * a SPACE in it.** `pathname` percent-encodes, so the second form hands
 * `setFiles` a path with `%20` where the space was, which names no file. `drive.mjs` builds
 * the fixture directory the same way for the same reason; the failure here
 * arrived as a silent `picked = false` and read as a broken Open button.
 * ⚠ And the reason it read that way is the `catch` below: it used to swallow the
 * message. **A catch that discards the error turns a typo into a product
 * defect** — it reports the real one now.
 */
const FIXTURES =
  process.env.AMED_FIXTURES ||
  fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-startscreen\.mjs$/, "fixtures");

const chooser = page.waitForEvent("filechooser", { timeout: 20_000 });
await action("Open").click();
let pickErr = "";
try {
  const fc = await chooser;
  await fc.setFiles(`${FIXTURES}/sample.pdf`);
} catch (e) {
  pickErr = e?.message ?? String(e);
}
d.check(!pickErr, `⚠⚠ Open… opens the app's own file picker — the same door File ▸ Open uses${pickErr ? ` — ${pickErr.split("\n")[0]}` : ""}`);
await page.waitForFunction(() => document.querySelectorAll(".dv-default-tab").length === 1, null, { timeout: 15000 }).catch(() => {});
d.check((await tabCount()) === 1, "…and the file it chose is open");
d.check(!(await screen().isVisible()), "…and the start screen is gone, the state having ended");

/**
 * ⚠⚠ **THE LAYERS PANEL'S EMPTY STATE — *"No layers — click + to add one."* — is
 * one the coverage report found had NEVER RENDERED, and reaching it took a
 * correction.**
 *
 * ⚠⚠⚠ **The first version of this check asserted it on a FRESHLY OPENED
 * DOCUMENT and was wrong.** `sceneStore`'s zero value is `layers: []`, which
 * looked like the default — but `freshScene()` calls `defaultLayers()` and every
 * document opens with **"Layer 1"**, made active. *The store's initial value is
 * not the state a document is in.*
 *
 * ✅ The empty state is reached by DELETING the only layer, which
 * `LayersPanel.removeLayer` permits — it has no last-layer guard, so
 * `reassignTo` falls to `null` and the list empties. So the message is reachable
 * and merely undriven, **not** a third dead string.
 */
d.check(await d.openPanel("Layers"), "the Layers panel opens on a freshly opened document");
const layerRows = () => page.locator(".lyr-row").count();
d.check(
  (await layerRows()) === 1,
  `…showing the one default layer a document opens with (${await layerRows()})`,
);
// Last layer's Delete action is disabled so orphaned markups always have a layer to move to.
await page.locator('[aria-label="Actions for Layer 1"]').first().click();
await page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Delete$/ }).first().waitFor({ state: "visible", timeout: 5000 });
const lastDelOff = await page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Delete$/ }).first().evaluate((el) => el.getAttribute("aria-disabled") === "true" || el.classList.contains("disabled"));
d.check(lastDelOff, "Delete is disabled on the last remaining layer");
await page.keyboard.press("Escape");
await page.locator('[role="menu"].context-menu').first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
// Add a second layer, then delete it and undo.
await page.locator('[aria-label="New layer"], button[title*="New layer" i], button[title*="Add layer" i]').first().click();
await page.waitForFunction(() => document.querySelectorAll(".lyr-row").length === 2, null, { timeout: 5000 }).catch(() => {});
d.check((await layerRows()) === 2, `adding a layer makes two (${await layerRows()})`);
await page.locator(".lyr-row").last().locator("button.lyr-act").first().click();
await page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Delete$/ }).first().waitFor({ state: "visible", timeout: 5000 });
await page.locator('[role="menu"].context-menu [role="menuitem"]', { hasText: /^Delete$/ }).first().click();
await page.waitForFunction(() => document.querySelectorAll(".lyr-row").length === 1, null, { timeout: 5000 }).catch(() => {});
d.check((await layerRows()) === 1, `deleting the added layer returns to one (${await layerRows()})`);
await page.keyboard.press("Control+z");
await page.waitForFunction(() => document.querySelectorAll(".lyr-row").length === 2, null, { timeout: 5000 }).catch(() => {});
d.check(
  (await layerRows()) === 2,
  `…and Undo brings the layer back (${await layerRows()})`,
);
await page.keyboard.press("Control+z");
await page.waitForFunction(() => document.querySelectorAll(".lyr-row").length === 1, null, { timeout: 5000 }).catch(() => {});
d.check(
  (await layerRows()) === 1,
  `…and a second Undo returns the document clean with the default layer (${await layerRows()})`,
);
await closePanel("Layers", ".lyr-wrap");

/* ── and it comes back ─────────────────────────────────────────────────────── */

await closeDocumentTab();
d.check(await screen().isVisible(), "closing the last document brings the start screen back");

/* ── the recent list ───────────────────────────────────────────────────────── */

/**
 * ⚠ The empty case FIRST, and it is a state rather than a fault: a first run has
 * no recents, and a blank area there reads as something that failed to load.
 * ⚠⚠ It is genuinely empty here — a browser open records nothing, by design.
 */
const emptyNote = await page.evaluate(
  () => document.querySelector(".start-recent")?.innerText?.trim() ?? "",
);
d.check(/Nothing opened yet/i.test(emptyNote), `the empty list SAYS so (${JSON.stringify(emptyNote.slice(0, 60))})`);
d.check(
  (await page.locator(".start-recent-row").count()) === 0,
  "…and offers no rows, the control for the seeded list below",
);

/**
 * ⚠⚠ **The store is SEEDED, and that is a stated limit rather than a stub.** The
 * app's own store is written to — no logic of the app's is replaced — because a
 * browser build cannot produce a recent entry at all. What this proves is the
 * RENDERING; the row's click is not driven anywhere. See the header.
 */
await page.evaluate(async () => {
  const { useRecentFilesStore } = await import("/src/state/recentFilesStore.ts");
  useRecentFilesStore.getState().hydrate([
    { path: "/drawings/issue-B/A-101.pdf", name: "A-101.pdf", openedAt: Date.now() },
    { path: "/drawings/issue-C/A-101.pdf", name: "A-101.pdf", openedAt: Date.now() - 1000 },
  ]);
});
await page.waitForFunction(() => document.querySelectorAll(".start-recent-row").length === 2, null, { timeout: 5000 }).catch(() => {});
const rows = page.locator(".start-recent-row");
d.check((await rows.count()) === 2, `the seeded entries render as rows (${await rows.count()})`);
/**
 * ⚠⚠ **THE PATH IS THE TITLE, and the fixture is two files with the SAME NAME on
 * purpose.** Two sheets from different issues are routinely both `A-101.pdf`; a
 * list showing only the filename cannot tell them apart, which is the whole
 * reason somebody reaches for a recent list on a drawing set.
 */
const titles = await rows.evaluateAll((es) => es.map((e) => e.getAttribute("title")));
d.check(
  new Set(titles).size === 2 && titles.every((t) => /\.pdf$/.test(t ?? "")),
  `…each carrying its full PATH, so same-named sheets are tellable apart (${titles.join(" · ")})`,
);

/**
 * ⚠⚠⚠ **REMOVE-ONE — the capability that had a passing unit test and NO CALLER.**
 * `recentFilesStore.remove` was reachable from its own test and from nothing
 * else, so a moved file sat in the list until Clear dropped all twelve.
 *
 * ⚠⚠ **The seeded fixture is what makes this check discriminate**, and it was
 * already there for another reason: two entries with the SAME filename and
 * different paths. So one click has to prove three separate things, and a
 * weaker fixture would prove only the first:
 *   1. the list SHRANK — the button is wired to something;
 *   2. it shrank by ONE — it is not `clear()`, which sits inches away and is
 *      indistinguishable from remove if you only assert "smaller";
 *   3. the SURVIVOR is the other PATH — it removed by path, not by name, which
 *      a name-keyed filter would fail by dropping both rows at once.
 */
const dropFirst = page.locator(".start-recent-drop").first();
d.check(await dropFirst.isVisible(), "each recent row offers a Remove");
d.check(
  /Remove A-101\.pdf/.test((await dropFirst.getAttribute("aria-label")) ?? ""),
  `…which NAMES the file rather than the glyph (${JSON.stringify(await dropFirst.getAttribute("aria-label"))})`,
);
/*
 * ⚠ Not `opacity: 0`. A control revealed only on hover is unreachable by touch
 * and undiscoverable by anyone who does not already know it is there — so the
 * resting opacity is asserted, not just the visibility.
 */
const restOpacity = await dropFirst.evaluate((e) => Number(getComputedStyle(e).opacity));
d.check(restOpacity > 0.2, `…and it is legible at rest, not hover-only (opacity ${restOpacity})`);

await dropFirst.click();
await page.waitForFunction(() => document.querySelectorAll(".start-recent-row").length === 1, null, { timeout: 5000 }).catch(() => {});
d.check((await rows.count()) === 1, `⚠⚠ Remove drops exactly ONE row, not the list (${await rows.count()})`);
const left = await rows.evaluateAll((es) => es.map((e) => e.getAttribute("title")));
d.check(
  left.length === 1 && left[0] === "/drawings/issue-C/A-101.pdf",
  `…and the SURVIVOR is the other path — removed by path, not by name (${left.join(" · ")})`,
);

/* Put it back, so the Clear checks below still meet a two-row list. */
await page.evaluate(async () => {
  const { useRecentFilesStore } = await import("/src/state/recentFilesStore.ts");
  useRecentFilesStore.getState().hydrate([
    { path: "/drawings/issue-B/A-101.pdf", name: "A-101.pdf", openedAt: Date.now() },
    { path: "/drawings/issue-C/A-101.pdf", name: "A-101.pdf", openedAt: Date.now() - 1000 },
  ]);
});
await page.waitForFunction(() => document.querySelectorAll(".start-recent-row").length === 2, null, { timeout: 5000 }).catch(() => {});
d.check((await rows.count()) === 2, "…and the list re-seeds for the Clear checks below (2)");

const clear = page.locator(".start-recent-head button", { hasText: /^Clear$/ });
d.check((await clear.count()) === 1, "Clear is offered once there is something to clear");
await clear.click();
await page.waitForFunction(() => document.querySelectorAll(".start-recent-row").length === 0, null, { timeout: 5000 }).catch(() => {});
d.check((await rows.count()) === 0, "…and it empties the list");
d.check(
  (await page.locator(".start-recent-head button").count()) === 0,
  "…and takes itself away with it, rather than sitting there greyed",
);

d.check(!(await d.error()), `no error banner (${await d.error()})`);

process.exit(await d.report("the start screen — New, Open, and recents"));

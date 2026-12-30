/**
 * PROBE — **the surfaces the Command Register's one-hit rows rest on.**
 *
 * ## ⚠⚠⚠ WHY THIS EXISTS: A HAND-CHECK THAT ASKED TWO QUESTIONS AND NEEDED THREE
 *
 * `register-gaps.mjs` prints its own warning — *"N PRESENT row(s) rest on ONE hit
 * — check each by hand"* — and that pass was done on 2026-09-01 and recorded
 * **ALL CLEAN**. It was right by its own question: *is there a capability behind
 * this name.* On 2026-09-02 §H9.3 Preflight turned out to be a `present` row
 * whose only evidence was `preflight.check`, **a conductor action reachable only
 * through the AI assistant** — and the browser build has no AI transport, so a
 * user without an API key could not run it at all.
 *
 * ▶▶ **The third question is: CAN A USER REACH IT.** An action-only row is
 * evidence of a CAPABILITY, not of a SURFACE. ⚠⚠ **And a false SHIPS is worse
 * than a false ABSENT, because nobody re-checks a green row** — §138 was found
 * because somebody looked at a red one and disagreed.
 *
 * ## What this is, and what it deliberately is not
 *
 * ✅ **A mechanism instead of a warning.** *"Re-do this pass whenever the one-hit
 * list changes"* is an instruction, and this repo has learned twice that an
 * instruction is not a mechanism. Each check below drives one surface a one-hit
 * row cites and asserts it is on screen and usable.
 *
 * ⛔ **It does NOT check the whole register**, and must not be read as doing so.
 * Rows resting on a MENU item or on an action already driven elsewhere are
 * covered by their own probes — Reduce File Size and Repair PDF by
 * `probe-optimize`, Preflight by `probe-preflight`, Rise/Drop and Depth by
 * `probe-risedrop`, Sketch to Scale by `probe-precision`, Spell check by
 * `probe-spellcheck`. What is here is the remainder: the rows whose only
 * evidence is a settings group, a line style or a component, which nothing else
 * drives.
 *
 * ⚠⚠⚠ **THAT TAXONOMY HAD A HOLE IN IT, FOUND 2026-09-10 BY AUDITING ALL 13
 * ONE-HIT ROWS AGAINST WHO ACTUALLY DRIVES THEM.** The sentence above says a
 * MENU row is covered by its own probe. **`View ▸ Rulers` is a menu row and no
 * probe in this directory mentioned rulers at all** — a case-insensitive sweep
 * of `tools/canvas-drive/` returned nothing. Twelve of thirteen were genuinely
 * covered; the taxonomy asserted the thirteenth was, and nothing checked the
 * assertion. ▶ **A coverage map is a claim like any other**, and this one had
 * never been re-derived since it was written.
 *
 * ⚠ Why it was the one to slip: rulers paint on a CANVAS, not into the DOM, so
 * no amount of reading the page finds them — see the pixel check at the foot.
 *
 * ✅ **Nothing here is settled by SOURCE any more.** Three rows were, as of
 * 2026-09-02, and the header said so rather than implying otherwise:
 * `export.summaryReport`, `security.get` and `set.package` were each read in
 * `App.tsx` / `FileProperties.tsx` / `SetsPanel.tsx` and believed. All three are
 * driven below. ⚠⚠ **The last of them is the argument for having bothered** —
 * reading `SetsPanel.tsx` said the flow ran; driving it said it did not; and
 * the truth was a third thing, a defect in the driving. **Two of the three
 * readings were right and one instrument was wrong, which is exactly the
 * distribution you cannot detect by reading harder.**
 *
 *   node tools/canvas-drive/probe-registersurfaces.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";
const d = await open();
const page = d.page;
const waitFrames = (n = 2) =>
  page.evaluate(
    (count) =>
      new Promise((resolve) => {
        let left = count;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );

/**
 * ⚠⚠ **EVERY LOOKUP IS SCOPED TO THE SETTINGS MODAL, AND THAT IS NOT TIDINESS.**
 * The settings GROUP button is called "Tools" and so is the MENU BAR's Tools
 * menu. An unscoped `find(b => b.innerText === "Tools")` clicks the menu, returns
 * "visible: true", and every sub-tab check below then fails on a group that was
 * never opened — which is how the first version of this probe read: one green
 * line and six red ones, none of them about the product.
 */
const inModal = (fn, arg) => page.evaluate(fn, arg);

/** A button inside the settings modal whose trimmed text is exactly `label`. */
async function clickInModal(label) {
  return inModal((want) => {
    const m = document.querySelector(".modal");
    if (!m) return null;
    const b = [...m.querySelectorAll("button")].find((x) => x.innerText.trim() === want);
    if (!b) return null;
    const r = b.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return { visible: false };
    b.click();
    return { visible: true };
  }, label);
}

const modalBody = () =>
  inModal(() => document.querySelector(".modal-body")?.innerText ?? "");

async function openSettings() {
  await page.getByRole("button", { name: "File", exact: true }).click();
  const __btn = page.locator("button", {
    hasText: new RegExp("^" + "Settings".replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  }).first();
  await __btn.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  const ok = await __btn.isVisible().catch(() => false);
  if (ok) {
    await __btn.click();
    await page.locator(".modal").first().waitFor({ state: "visible", timeout: 5000 });
  }
  return ok;
}

/* ── row: Profiles (saved UI layouts) → ui/ProfileSelect.tsx ──────────────── */

/**
 * ⚠ The ONLY one-hit row whose evidence is a SOURCE PATH rather than a menu, an
 * action or a setting — so it is the one where *is the file there* is furthest
 * from *can a user reach it*. It renders in the menu bar chrome, and it is
 * asserted by its own accessible name rather than by a class that could be
 * anything.
 */
d.check(
  (await page.locator('[aria-label="Workspace profiles"]').count()) > 0,
  "Profiles: the workspace-profile control is in the chrome, not only in a module",
);

/* ── rows settled by SOURCE until now: security.get and export.summaryReport ── */

/**
 * ⚠⚠⚠ **THESE TWO ROWS WERE "PRESENT" ON EVIDENCE NOBODY HAD DRIVEN.** The
 * register credits *Security / permissions — READ* to `security.get` and
 * *Summary report* to `export.summaryReport`, and the 2026-09-02 pass settled
 * both by READING the source — the last two entries on that list to be settled
 * that way. **An action-only row is evidence of a capability, not of a
 * surface**, which is the rule §H9.3's Preflight taught this register the hard
 * way; these are the same shape one step short of it.
 */

/* security.get — the Properties panel renders what the permission read returned. */
d.check(await d.openPanel("Properties"), "the Properties panel opened");
await page.waitForFunction(
  () => (document.querySelector(".pnl-wrap")?.innerText ?? "").length > 40 && /placed no restrictions|author restricted this document/i.test(document.querySelector(".pnl-wrap")?.innerText ?? ""),
  null,
  { timeout: 8000 },
).catch(() => {});
const propsText = await page.evaluate(
  () => document.querySelector(".pnl-wrap")?.innerText ?? "",
);
d.check(propsText.length > 40, `…with real content, not an empty read (${propsText.length} chars)`);
/**
 * ⚠ EITHER sentence proves the read reached the panel — this fixture is
 * unrestricted, so it is the second one. **Asserting only "no restrictions"
 * would pass on a panel that had never loaded permissions at all**, which is
 * exactly what `probe-permsfail` exists to catch on the other path; the pair of
 * wordings is what makes this a check on `security.get` rather than on a string.
 */
d.check(
  /placed no restrictions|author restricted this document/i.test(propsText),
  "⚠⚠ security.get REACHED THE SCREEN — the panel states the document's permissions",
);
await d.openPanel("Properties");
await waitFrames(2);

/**
 * export.summaryReport — driven to the FILE, not to the dialog.
 * ⚠ `Generate` is disabled with nothing marked, so a markup is drawn first; that
 * disabled state is itself the control that the button is not inert.
 */
await page.evaluate(() => {
  window.__files = [];
  const realCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    window.__pending = blob;
    return realCreate(blob);
  };
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && window.__pending) {
      const blob = window.__pending;
      window.__pending = null;
      const rec = { name: this.download, type: blob.type, size: blob.size, head: null };
      window.__files.push(rec);
      blob.slice(0, 5).arrayBuffer().then((b) => {
        rec.head = new TextDecoder().decode(new Uint8Array(b));
      });
      return;
    }
    return realClick.apply(this, arguments);
  };
});

d.check(await d.arm("Rectangle"), "a tool armed, so the sheet can carry a markup");
await d.dragCanonical(140, 300, 320, 400);
await page.waitForFunction(() => document.querySelectorAll("tbody tr").length >= 1, null, { timeout: 5000 });
d.check((await d.countRows()) >= 1, "…and one markup is on the sheet for the report to describe");

/**
 * ⚠ **It lives in File ▸ MARKUP LIST ▸ …, not at the top level** — the submenu
 * has to be opened first, and a flat search of every button finds nothing while
 * it is closed. `MenuBar.tsx` keeps it there deliberately: *"kept in this
 * submenu because that is where a user looks for it"*.
 */
await page.getByRole("button", { name: "File", exact: true }).click();
const mlParent = page
  .locator(".menu-dropdown .menu-parent", { has: page.getByText("Markup List", { exact: true }) })
  .first();
await mlParent.waitFor({ state: "visible", timeout: 5000 });
d.check(await mlParent.isVisible(), "File ▸ Markup List is on the File menu");
const mlChild = page
  .locator(".menu-dropdown .menu-item", {
    has: page.getByText("Markups Summary (PDF)…", { exact: true }),
  })
  .first();
/* ⚠ The control for the check below — it must be HIDDEN before the hover, or
   "visible after" proves nothing about the submenu opening. */
d.check(
  !(await mlChild.isVisible().catch(() => false)),
  "…and its contents are HIDDEN while it is closed — the control for the hover",
);
await mlParent.hover();
await mlChild.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
const openedSummary = await mlChild.isVisible().catch(() => false);
d.check(openedSummary, "…and hovering it REVEALS Markups Summary (PDF)…");
if (openedSummary) await mlChild.click();
const gen = page.locator(".modal-foot button", { hasText: /^Generate$/ }).first();
await gen.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check((await gen.count()) > 0, "…and the dialog offers Generate");
d.check(!(await gen.isDisabled()), "…enabled, because the sheet carries a markup");
await gen.click();
await page.waitForFunction(() => (window.__files?.length ?? 0) >= 1 && !!window.__files[0]?.head, null, { timeout: 15000 });

const reportFiles = await page.evaluate(() => window.__files.map((f) => ({ ...f })));
d.check(
  reportFiles.length === 1,
  `⚠⚠ export.summaryReport PRODUCED A FILE — the row's evidence is driven now (${reportFiles.length})`,
);
d.check(
  reportFiles[0]?.head === "%PDF-",
  `…and it is a real PDF by its signature (${JSON.stringify(reportFiles[0]?.head ?? "")})`,
);
d.check(
  (reportFiles[0]?.size ?? 0) > 1000,
  `…of a plausible size (${reportFiles[0]?.size ?? 0} bytes)`,
);

/**
 * set.package — the third row settled by source, and it IS drivable here.
 *
 * ⚠⚠ **The obvious reading says it is not**, and that reading is wrong.
 * `packageToPortfolio` calls `readSetEntrySource`, which looks like a filesystem
 * read — and file PICKING is genuinely a desktop path this harness cannot take,
 * which is why `probe-combine` declares its own boundary. But that function
 * prefers `docRegistry.get(e.docId)` and only falls back to a path, so **a Set
 * made from the OPEN document reads from memory** and the whole flow runs.
 * *"It touches the filesystem" is not the same as "it needs the filesystem".*
 */
d.check(await d.openPanel("Sets"), "the Sets panel opened");
const addSetBtn = page.locator("button", { hasText: /^Add$/ }).first();
await addSetBtn.waitFor({ state: "visible", timeout: 5000 });
await addSetBtn.click();
const disc = page.locator("button.pnl-disclosure").first();
await disc.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
await disc.click().catch(() => {});
await page.locator('[aria-label="Sort By"]').first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
d.check(
  (await page.locator('[aria-label="Sort By"]').count()) > 0,
  "…and a Set now exists, made from the open document",
);

await page.evaluate(() => { window.__files = []; });
const setsMenu = page.locator('[aria-label="Sets menu"], button', { hasText: /^Sets ▾$/ }).first();
await setsMenu.click();
await page.getByRole("menuitem", { name: /Package as Portfolio/ }).first().waitFor({ state: "visible", timeout: 5000 });

/*
 * ⚠⚠ **A ROLE LOCATOR, NOT A `.click()` INSIDE `page.evaluate`** — and this one
 * cost a false defect report. The first version of this block did
 * `querySelectorAll('[role="menuitem"], button')`, took the first match and
 * called `.click()` on it. It reported *"was chosen"* and then no file, which
 * reads exactly like a broken Package command; driven by
 * `getByRole("menuitem", …)` instead, the very same build packages on the first
 * poll. **The product was never broken. The instrument was.**
 *
 * ▶ The transferable half: a raw `.click()` in `evaluate` fires on whatever
 * matched FIRST in document order, visible or not, and reports success from the
 * fact that it found *an* element. A role locator resolves to what a user could
 * actually click and fails loudly when that is not there — so a failure means
 * the surface, not the selector. **When the question is "can a user reach it",
 * only the second instrument is answering it.**
 */
const packageItem = page.getByRole("menuitem", { name: /Package as Portfolio/ }).first();
d.check(await packageItem.isVisible(), "Publish ▸ Package as Portfolio… is on the menu");
await packageItem.click();

/*
 * ⚠ Wait on the panel SETTLING, not on a timeout. Both outcomes are announced —
 * a notice on success, *"None of this Set's source files could be read."* on
 * failure — so a fixed sleep is the one way to turn "slow" into "broken".
 */
const settled = await page
  .locator(".pnl-note", { hasText: /Packaged|could be read/ })
  .first()
  .textContent({ timeout: 20000 })
  .catch(() => null);

const portfolio = await page.evaluate(() => window.__files.map((f) => ({ ...f })));
d.check(
  portfolio.length === 1,
  `⚠⚠ set.package PRODUCED A FILE — the last row settled by reading is driven now (${portfolio.length})`,
);
d.check(
  portfolio[0]?.head === "%PDF-",
  `…and it is a real PDF by its signature (${JSON.stringify(portfolio[0]?.head ?? "")})`,
);
/*
 * ⚠ The panel's own sentence, checked separately from the bytes. The download
 * proves something was written; only the notice proves the panel believes it
 * packaged the SOURCES rather than silently skipping them.
 */
d.check(
  /^Packaged 1 document to .+\.$/.test((settled ?? "").trim()),
  `…and the panel reports it packaged the Set's one source (${JSON.stringify(settled)})`,
);
await d.openPanel("Sets");
await waitFrames(2);

/* ── row: Cloud / revision cloud → line style: Revision cloud ─────────────── */

const settingsOpen = await openSettings();
d.check(settingsOpen, "File ▸ Settings… opened");
/**
 * ⚠⚠ **REPORT AND STOP rather than time out 30 s later in the wrong place.**
 * Three probe failures this session first surfaced as `TimeoutError` instead of
 * as a finding, and *a guard whose failure mode is a timeout cannot be told from
 * a crash.* If the modal is not there, everything below is meaningless.
 */
if (!(await page.evaluate(() => !!document.querySelector(".modal")))) {
  d.check(false, "the settings modal is on screen — nothing below can be checked without it");
  process.exit(await d.report("the surfaces the register's one-hit rows rest on"));
}
/* ⚠ Groups render first; a sub-tab does not exist in the DOM until its group is
   opened. `probe-precision` paid for that finding — reused, not rediscovered. */
const defaults = await clickInModal("Defaults");
d.check(!!defaults && defaults.visible, "the Defaults group opened");
await page.locator(".modal button", { hasText: /^Drawing$/ }).first().waitFor({ state: "visible", timeout: 5000 });
const drawing = await clickInModal("Drawing");
d.check(!!drawing && drawing.visible, "…and its Drawing sub-tab is on screen");
await page.locator('.modal [aria-label="Line style"]').first().waitFor({ state: "visible", timeout: 5000 });

/**
 * ⚠⚠ **IT IS A CUSTOM SELECT, NOT A `<select>`** — a `BUTTON` that renders its
 * choices as `role="option"` only once opened, so reading `option` elements off
 * the closed control finds **nothing** and would report the row absent. The
 * register credits this row to `line style: Revision cloud`; what a USER has is
 * this list, and it has to be opened to exist.
 */
d.check(
  (await page.locator('.modal [aria-label="Line style"]').count()) > 0,
  "the Line style control exists where the register says it does",
);
await page.evaluate(() => document.querySelector('.modal [aria-label="Line style"]')?.click());
await page.locator('[role="option"]').first().waitFor({ state: "visible", timeout: 5000 });
const styleOptions = await page.evaluate(() =>
  [...document.querySelectorAll('[role="option"]')].map((e) => e.innerText.trim()),
);
d.check(
  styleOptions.some((o) => /revision cloud/i.test(o)),
  `⚠⚠ a user can CHOOSE the revision cloud — it is a line STYLE, not a tool (${styleOptions.length} options)`,
);
/**
 * ⚠⚠⚠ **AND THE WHOLE LIST IS COMPARED, BECAUSE THIS EXACT DEFECT HAS HAPPENED
 * HERE ALREADY.** `lineStyles.ts` records it: *"`SettingsPanel.tsx`'s copy of the
 * list ran to seven entries where the other two ran to eight, so a style the
 * schema accepts could not be chosen as a default. Three UI copies is exactly how
 * that survives: the difference was the length of an array nobody was
 * comparing."* Asserting only that `cloud` is present would let the next
 * divergence through in some other entry — so the canonical list is imported and
 * the UI must offer every one of it.
 */
/**
 * ⚠⚠ **READ FROM THE MODULE THE BROWSER IS RUNNING, not scraped and not imported
 * into node.** A regex over the source got a count wrong in the flattering
 * direction once (`probe-occlusion` records it), and a plain node import fails —
 * `lineStyles.ts` imports `../engine/scene/markup` with no extension, which Vite
 * resolves and node ESM does not. Importing it *through the dev server* gets the
 * transpiled module the app itself uses, which is also the stronger question.
 */
const canonical = await page.evaluate(async () => {
  const m = await import("/src/ui/lineStyles.ts");
  return m.TOOL_DEFAULT_LINE_STYLE_OPTS.map((o) => o.label);
});
const missing = canonical.filter((l) => !styleOptions.includes(l));
d.check(canonical.length >= 3, `the canonical list is real (${canonical.length}) — the check is not vacuous`);
d.check(
  missing.length === 0,
  `⚠⚠ the UI offers EVERY style the module defines — the 7-vs-8 defect's guard (missing: ${missing.join(", ") || "none"})`,
);
await page.keyboard.press("Escape");
await page.locator('[role="option"]').first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

/* ── rows: Bates → setting: bates · Custom columns → setting: markupCustomColumns ── */

const tools = await clickInModal("Tools");
d.check(!!tools && tools.visible, "the Tools group opened — the settings one, not the menu");
await page.locator(".modal button", { hasText: /^Stamps$/ }).first().waitFor({ state: "visible", timeout: 5000 });

for (const [tab, heading, row] of [
  ["Stamps", /Bates numbering/i, "Bates numbering"],
  ["Columns", /Custom columns/i, "Custom columns in the markups list"],
]) {
  const hit = await clickInModal(tab);
  d.check(!!hit && hit.visible, `Settings ▸ Tools ▸ ${tab} is on screen`);
  await page.waitForFunction(
    (pat) => new RegExp(pat, "i").test(document.querySelector(".modal-body")?.innerText ?? ""),
    heading.source,
    { timeout: 5000 },
  ).catch(() => {});
  const body = await modalBody();
  d.check(body.length > 40, `…and its body is real text, not an empty read (${body.length} chars)`);
  d.check(heading.test(body), `⚠ …and it NAMES the feature the register credits it with — ${row}`);
}

/**
 * ⚠⚠ **THE MUST-MISS CONTROL, and it is what makes the rest mean anything.**
 * Every check above asks whether a string is on screen after a click, and a page
 * containing all of them would pass the lot. This asserts that a plausible
 * feature the product does NOT have — an **Absent** row on the same register —
 * is missing from the same text, read at the same moment.
 *
 * ⚠⚠⚠ **THE SUBJECT MOVED ON 2026-09-04, BECAUSE THE OLD ONE SHIPPED.** This was
 * `/hatch/i` — *"'Hatch / fill patterns' is an ABSENT row"* — and Hatch now
 * **Ships**. The check would have gone on PASSING, because the hatch control
 * lives in the properties bar and never enters this modal; only its stated
 * REASON would have been false. *A must-miss whose subject has shipped is a
 * control that no longer controls anything, and it stays green while it rots.*
 * ▶ Re-aimed at **Loupe / magnifier**, which the same register still calls
 * Absent. ⚠ Whoever ships the loupe must move this again.
 */
const finalBody = await modalBody();
d.check(
  !!finalBody && !/loupe/i.test(finalBody),
  `THE MUST-MISS — 'Loupe / magnifier' is an ABSENT row and must not appear here (${finalBody.length} chars read)`,
);

/* ── row: Rulers → View ▸ Rulers ──────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE THIRTEENTH ROW, AND IT NEEDS PIXELS.** `View ▸ Rulers` toggles
 * `settings.behavior.showRulers`, and `Viewport.tsx` paints the rulers onto the
 * AID CANVAS — not into the DOM. So every instrument this repo reaches for first
 * is blind to it: no element to query, no class to resolve, no text to read. A
 * menu item that flipped a setting nothing painted would look identical from
 * every one of them, which is the `Image (PNG / JPEG / TIFF)` shape again.
 *
 * ▶ It samples three BANDS of every large canvas — the top edge, the left edge
 * and a square in the MIDDLE — and asserts the toggle changes the two edges and
 * leaves the middle alone. ⚠⚠ **The middle is the control, and it is the whole
 * reason this is a measurement rather than "something repainted":** a viewport
 * that redrew everything on any menu click would change all three.
 */
const rulerBands = () =>
  page.evaluate(() => {
    const out = [];
    for (const [i, c] of [...document.querySelectorAll("canvas")].entries()) {
      const r = c.getBoundingClientRect();
      if (r.width < 200 || r.height < 200) continue;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) continue;
      /* ⚠ A SUM plus a non-transparent COUNT, not a whole-buffer compare: it is
         stable, cheap, and still moves when a few hundred ruler pixels land. */
      const band = (x, y, w, h) => {
        const px = ctx.getImageData(x, y, w, h).data;
        let sum = 0;
        let opaque = 0;
        for (let k = 0; k < px.length; k += 4) {
          sum += px[k] + px[k + 1] + px[k + 2];
          if (px[k + 3]) opaque++;
        }
        return `${sum}/${opaque}`;
      };
      out.push({
        i,
        top: band(0, 0, Math.min(c.width, 600), 28),
        left: band(0, 0, 28, Math.min(c.height, 600)),
        middle: band(Math.round(c.width / 2) - 100, Math.round(c.height / 2) - 100, 200, 200),
      });
    }
    return out;
  });

/** Click one item on the View menu. */
async function viewMenu(label) {
  await page.getByRole("button", { name: "View", exact: true }).click();
  const item = page.locator(".menu-dropdown .menu-item", {
    has: page.locator(".menu-label", { hasText: new RegExp(`^${label}$`) }),
  }).first();
  await item.waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
  if ((await item.count()) === 0) return false;
  await item.click();
  await page.locator(".menu-dropdown").first().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  await waitFrames(4);
  return true;
}

/**
 * ⚠⚠ **CLOSE THE SETTINGS MODAL FIRST, and the first run of this section did
 * not.** The Tools-group checks above leave it open, and `.modal-backdrop`
 * intercepts pointer events — so the View menu click retried for thirty seconds
 * and the probe died with an uncaught exception rather than a failed check.
 * ▶ A probe that ends in a timeout tells you nothing about the product; it tells
 * you the previous section did not clean up.
 *
 * ⚠⚠⚠ **AND THIS SECTION MUST COME LAST, WHICH IT DID NOT AT FIRST.** Closing
 * the modal before the must-miss control above left `modalBody()` reading ZERO
 * characters — so the control passed for the wrong reason (nothing contains
 * "loupe" if nothing was read) and reported itself as `0 chars read`. ▶ A
 * must-miss over an empty subject is the vacuous-guard shape this whole file
 * exists to avoid, and I introduced it by tidying up in the wrong place.
 *
 * ⚠⚠ **AND `Escape` DOES NOT CLOSE IT — "Done" is the panel's own control.**
 * The second attempt pressed Escape and the backdrop was still up. That fact was
 * ALREADY WRITTEN DOWN, in `probe-replyindicator.mjs`: *"⚠ 'Done' — the panel's
 * own control. Escape leaves the backdrop up."* ▶ Rediscovered by paying for it
 * a second time, in a directory where a sibling file had recorded it. **A note in
 * one probe is not a mechanism for the next one.**
 */
await page.getByRole("button", { name: "Done", exact: true }).click();
await page.locator(".modal-backdrop").first().waitFor({ state: "detached", timeout: 5000 });
d.check(
  (await page.locator(".modal-backdrop").count()) === 0,
  "the settings modal is closed, so the menu below is reachable",
);

const rulersOff = await rulerBands();
d.check(rulersOff.length >= 2, `the viewport has canvases to sample (${rulersOff.length})`);
d.check(await viewMenu("Rulers"), "View ▸ Rulers is on the menu and was clicked");

const rulersOn = await rulerBands();
const changed = (a, b, key) => a.filter((x, n) => b[n] && x[key] !== b[n][key]).length;
const edgesMoved = changed(rulersOff, rulersOn, "top") > 0 && changed(rulersOff, rulersOn, "left") > 0;
const middleMoved = changed(rulersOff, rulersOn, "middle");

d.check(edgesMoved, "⚠⚠⚠ turning Rulers ON repaints the TOP and LEFT edges — the rulers are actually drawn");
d.check(
  middleMoved === 0,
  `…and the middle of the sheet is untouched (${middleMoved} canvas middles changed) — the control that ` +
    "separates 'rulers were painted' from 'the viewport repainted'",
);

/**
 * ⚠ And it goes back. A one-way check passes over a toggle that turns on and
 * cannot turn off, which is a real state — the menu's tick would then disagree
 * with the sheet.
 */
d.check(await viewMenu("Rulers"), "View ▸ Rulers was clicked again");
const rulersOffAgain = await rulerBands();
d.check(
  changed(rulersOff, rulersOffAgain, "top") === 0 && changed(rulersOff, rulersOffAgain, "left") === 0,
  "…and turning them OFF restores the edges exactly — the toggle is a toggle",
);

d.check(!(await d.error()), `no error banner (${await d.error()})`);

process.exit(await d.report("the surfaces the register's one-hit rows rest on"));

/**
 * PROBE — spec §23 role workspaces: the five presets, the `.amedprofile`
 * registry, and the drag-and-drop Profile Creator (`Feature_list.md:17-19`).
 *
 * ## ⚠⚠⚠ THE ORACLE IS WHAT IS ON SCREEN, NOT WHAT THE STORE HOLDS
 *
 * A role view's entire job is to change which panels a user can see. A unit test
 * can assert `settings.layout.activityPanels.redaction === true` all day and
 * prove nothing about the rail — `engine/settings/rolePresets.test.ts` already
 * does exactly that, and the whole `orderActivityPanels` → `ActivityBar` path
 * sits between it and a user. So the assertions that matter here are:
 *
 *   1. picking a role **removes an icon from the rail and adds another**, and
 *   2. the icon it adds is **hit-testable** — on top, and clickable.
 *
 * ## ⚠⚠ AND THE CONTROL THAT STOPS "IT WORKED" MEANING "EVERYTHING VANISHED"
 *
 * A defect that hid every panel would pass check 1 on its own. So the rail is
 * counted before and after, and the count must stay plausible — a role SHOWS
 * things as well as hiding them.
 *
 * ## ⚠ Rule 81's other half: the Creator is a UI, so it is driven
 *
 * A dialog shipped here once with eight invented class names, typechecked and
 * unit-tested green, and would have rendered unstyled. `ui/classNames.test.ts`
 * proves a class RESOLVES; only this can prove the Creator's two lists have a
 * box around them and that its rows move.
 *
 * ⚠⚠ **THE DRAG ITSELF IS ASSERTED STRUCTURALLY, NOT PERFORMED.** Chromium's
 * HTML5 drag-and-drop cannot be synthesised from Playwright's mouse events —
 * `dragstart`/`drop` are the browser's own. Every row therefore carries a button
 * doing the same transition (see `ProfileCreator.tsx`'s header on why that is a
 * design decision and not a workaround); the buttons are DRIVEN, and the drag is
 * checked as far as it can be: the rows are `draggable` and the lists accept a
 * drop. ▶ A row that stopped being draggable is caught; a browser that stopped
 * honouring `draggable` is not, and that is stated rather than implied.
 *
 *   node tools/canvas-drive/probe-profiles.mjs   (see README.md for setup)
 */
/* ⚠⚠ `combobox`, NOT `button`. `ProfileSelect` renders `common/Select`, which sets an
   EXPLICIT `role="combobox"` — and an explicit role REPLACES the implicit `button` one, so
   `getByRole("button")` can never match it and the probe times out 30s on an element that
   is plainly in the DOM. Measured 2026-09-19: the picker was present with the right
   aria-label the whole time. `probe-theme.mjs` had it right for the same component.
   ⚠ This is why a probe written and not RUN is not a probe. */
import { open } from "./drive.mjs";

const KEY = "amalgative-profile-registry";

/** A valid user file — the thing the registry exists to find. */
const GOOD = JSON.stringify({
  schema: "amalgative.workspace-profile",
  version: 1,
  id: "site-walk",
  name: "Site Walk",
  description: "Photos and flags only.",
  layout: {
    activityPanels: { files: true, flags: true, pages: true, redaction: false, measurements: false },
    activityPanelOrder: ["files", "pages", "flags"],
    startupPanel: "pages",
  },
});

/**
 * Three files that must each be refused, each for a DIFFERENT reason — and the
 * point of seeding all four together is that `GOOD` must survive them.
 * `schema.ts`'s `spellUserWords` lesson says a collection's bad element takes
 * the collection; this asserts a directory does not work that way.
 */
const BROKEN_JSON = "{ this is not json";
const BAD_ID = JSON.stringify({
  schema: "amalgative.workspace-profile",
  version: 1,
  id: "typo-view",
  name: "Typo View",
  layout: { activityPanels: { pagez: true } },
});
const SHADOW = JSON.stringify({
  schema: "amalgative.workspace-profile",
  version: 1,
  id: "role-legal-compliance",
  name: "HIJACKED",
  layout: { activityPanels: { files: true } },
});

const d = await open({ sample: "sample.pdf" });
const page = d.page;

await page.evaluate(
  ([key, files]) => localStorage.setItem(key, JSON.stringify(files)),
  [
    KEY,
    {
      "site-walk.amedprofile": GOOD,
      "broken.amedprofile": BROKEN_JSON,
      "typo-view.amedprofile": BAD_ID,
      "role-legal-compliance.amedprofile": SHADOW,
      "notes.txt": "not a profile at all",
    },
  ],
);
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(3000);

/* ── 1 · the five roles reach the picker, and so does the discovered one ──── */

/* ⚠⚠⚠ **THE RAIL SELECTOR WAS WRONG TWICE, AND THE SECOND TIME IT STILL PASSED.**
   • First it was `.activitybar` / `[aria-label="Activity Bar"]` — invented; neither exists
     anywhere in this app and both returned 0 SILENTLY.
   • Then `.tools-panel--vertical`, which is right about the class and wrong about the
     ELEMENT: measured 2026-09-19 there are TWO of them, and the selector matched both —
     the panel rail (23 buttons: Folder, Pages, …, Measurements, Redaction) and the TOOL
     CHEST (39: Select, Lasso, Pan, …, Rectangle Redact). 23 + 39 = the 62 the control
     printed while claiming to describe a rail.
   ▶ They are told apart by their toolbar label, which is what this now uses:
     `[role="toolbar"][aria-label="Panels"]` vs `…[aria-label="Tools"]`.
   ⚠⚠ The CONTROL is what caught both. With the invented selector the rail assertions
   compared an empty list to an empty list; with the second they compared 62 to 62. Neither
   is distinguishable from a real pass without a number somebody has to look at — which is
   why the control now asserts a RANGE, not merely "non-empty". */
const PANEL_RAIL = '[role="toolbar"][aria-label="Panels"]';

const picker = page.getByRole("combobox", { name: "Workspace profiles" }).first();
d.check(await picker.isVisible().catch(() => false), "the workspace-profile picker is on the menu bar");
await picker.click();
await page.waitForTimeout(400);

const optionText = async () =>
  await page.locator(".uisel-popup button, .uisel-popup [role=option]").allInnerTexts();
const options = await optionText();

for (const role of [
  "AEC Coordination",
  "Design & Creative",
  "Legal & Compliance",
  "Finance & Accounting",
  "General Review",
]) {
  d.check(
    options.some((o) => o.includes(role)),
    `⚠⚠ Feature_list.md:17 — "${role}" is offered in the picker`,
  );
}
d.check(
  options.some((o) => o.includes("Site Walk")),
  "⚠⚠ Feature_list.md:18 — the `.amedprofile` the registry found is offered too",
);
d.check(
  !options.some((o) => o.includes("HIJACKED")),
  "⚠⚠ …and a file claiming a BUILT-IN role's id did NOT replace it",
);
d.check(
  !options.some((o) => o.includes("Typo View")),
  "⚠ …and the file naming an unknown panel id was refused rather than half-applied",
);

/* ── 2 · picking a role changes THE RAIL — the oracle ─────────────────────── */

/** Rail icons, by their accessible names. ⚠ The rail is the thing a user sees. */
const railNames = async () =>
  await page.locator(`${PANEL_RAIL} button`).evaluateAll((els) =>
    els.map((e) => (e.getAttribute("aria-label") || e.getAttribute("title") || e.textContent || "").trim()),
  );

const before = await railNames();
/**
 * ⚠⚠ **A RANGE, not `> 6`.** The old floor passed on the tool chest's 39 buttons and on
 * the two rails' combined 62 — a control that cannot tell the rail from the toolbox is not
 * controlling for anything. The panel rail is 23 buttons today (every panel shows by
 * default); the window is wide enough to survive a panel being added and narrow enough to
 * exclude both wrong answers this probe has already given.
 */
d.check(
  before.length >= 12 && before.length <= 30,
  `CONTROL: the PANEL rail is populated and is the rail, not the tool chest (${before.length} icons)`,
);

const has = (list, name) => list.some((n) => new RegExp(`^${name}$`, "i").test(n.trim()));

/**
 * ⚠⚠⚠ **THE CONTROL THAT STOPS THE ORACLE PASSING BY DEFAULT.** Every panel is visible
 * in a fresh profile, so *"Legal & Compliance puts Redaction on the rail"* is true before
 * the role is applied and would pass against a picker that did nothing at all. That is
 * exactly how it passed on the first run, while the pick below was silently failing.
 * ▶ So the evidence a role works is what it HIDES, asserted in both directions: Legal
 * hides Measurements and keeps Redaction, AEC hides Redaction and restores Measurements.
 * Each role must hide something the other shows, or neither assertion means anything.
 */
d.check(
  has(before, "Measurements") && has(before, "Redaction"),
  "⚠⚠⚠ CONTROL: both Measurements AND Redaction are on the rail BEFORE any role is picked — " +
    "so 'the role showed Redaction' is not evidence, and only what it HIDES can be",
);

/**
 * Pick a role from the menu-bar picker.
 *
 * ⚠⚠⚠ **CLOSE THE POPUP FIRST, AND THE BUG THIS EXISTS FOR IS WORTH KEEPING.** The
 * picker's trigger TOGGLES. Section 1 above opens the popup to read the options and never
 * closes it, so the first `pick()` clicked the trigger, SHUT the popup, and then found no
 * visible option — reporting *"Legal & Compliance is pickable"* as false for an option that
 * was present, correctly named and visible seconds earlier. The second call then worked,
 * because the failed first one had left it closed. **A helper whose behaviour depends on
 * what the previous caller left open is not an instrument.**
 *
 * ⚠ `[role="option"]`, not `button`: `common/Select` renders each option as a DIV with an
 * explicit role, and `isVisible()` on an empty locator returns FALSE rather than throwing —
 * so a wrong selector reads as a product defect. Third selector of that shape in this file.
 */
const pick = async (label) => {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  const p = page.getByRole("combobox", { name: "Workspace profiles" }).first();
  await p.click();
  await page.waitForTimeout(400);
  /* ⚠⚠ Asserted, not assumed. If the popup is not open the failure below would be
     "the option is not there", which is a sentence about the product for a fault in the
     harness — the confusion that cost this probe its first run. */
  const popup = page.locator(".uisel-popup");
  if (!(await popup.isVisible().catch(() => false))) return "the picker did not open";
  const row = popup.locator('[role="option"]').filter({ hasText: new RegExp(`^\\s*${label}\\s*$`) }).first();
  if (!(await row.isVisible().catch(() => false))) return `no visible option named ${JSON.stringify(label)}`;
  await row.click();
  await page.waitForTimeout(900);
  return "ok";
};

const legalPick = await pick("Legal & Compliance");
d.check(legalPick === "ok", `Legal & Compliance is pickable (${legalPick})`);
const legal = await railNames();

d.check(has(legal, "Redaction"), "⚠⚠⚠ THE ORACLE: Legal & Compliance KEEPS Redaction on the rail");
d.check(
  !has(legal, "Measurements"),
  "⚠⚠⚠ …and TAKES Measurements off it — a role hides as well as shows",
);
d.check(
  legal.length >= 4,
  `⚠⚠ THE CONTROL: the rail did not simply empty (${legal.length} icons left) — "everything vanished" passes the two checks above`,
);

/**
 * ⚠⚠ **HIT-TESTED, not merely present.** `classNames.test.ts` proves a class
 * resolves and a locator proves an element exists; neither can tell you the icon
 * is on top of the stack rather than under a rail that failed to re-layout.
 */
const onTop = await page.evaluate(() => {
  const btns = [...document.querySelectorAll('[role="toolbar"][aria-label="Panels"] button')];
  const el = btns.find((b) => /redaction/i.test(b.getAttribute("aria-label") || b.getAttribute("title") || ""));
  if (!el) return "no redaction icon";
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return `degenerate box ${r.width}×${r.height}`;
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return el.contains(hit) || hit?.contains(el) ? "ok" : `covered by ${hit?.className || hit?.tagName}`;
});
d.check(onTop === "ok", `⚠⚠ the Redaction icon is hit-testable at its own centre (${onTop})`);

/* ── 3 · a role is an OVERLAY — authored content survives it ──────────────── */

/**
 * ⚠⚠⚠ **THE PROPERTY THE WHOLE DESIGN TURNS ON.** A saved profile replaces the
 * settings template; a role view must not. If this check ever fails, picking a
 * role has destroyed something nothing in the app can reconstruct.
 */
const signatureBefore = "A. Lockwood (probe)";
await page.evaluate(async (name) => {
  const m = await import("/src/state/settingsStore.ts");
  m.useSettingsStore.getState().update((s) => ({ ...s, signature: { ...s.signature, name } }));
}, signatureBefore);
await page.waitForTimeout(300);
const aecPick = await pick("AEC Coordination");
d.check(aecPick === "ok", `AEC Coordination is pickable (${aecPick})`);
const sigAfter = await page.evaluate(async () => {
  const m = await import("/src/state/settingsStore.ts");
  return m.useSettingsStore.getState().settings.signature.name;
});
d.check(
  sigAfter === signatureBefore,
  `⚠⚠⚠ applying a role left the user's SIGNATURE alone (${JSON.stringify(sigAfter)})`,
);
const aec = await railNames();
d.check(has(aec, "Measurements"), "⚠ …and the second role's own decisions landed (Measurements is back)");
d.check(!has(aec, "Redaction"), "⚠⚠ …REPLACING the first role's panel map rather than accumulating it");

/* ── 4 · the Profile Creator (Feature_list.md:19) ─────────────────────────── */

async function openSettingsProfiles() {
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.waitForTimeout(400);
  const btn = page.locator("button", { hasText: /^Settings/ }).first();
  if (!(await btn.isVisible().catch(() => false))) return false;
  await btn.click();
  await page.waitForTimeout(900);
  const general = page.getByRole("button", { name: "General", exact: true }).first();
  if (await general.isVisible().catch(() => false)) await general.click();
  await page.waitForTimeout(400);
  const tab = page.getByRole("tab", { name: "Profiles" }).first();
  if (!(await tab.isVisible().catch(() => false))) return false;
  await tab.click();
  await page.waitForTimeout(600);
  return true;
}

d.check(await openSettingsProfiles(), "Settings ▸ General ▸ Profiles opened");

const panelsIn = page.locator("[aria-label='Panels in this view']");
const panelsOut = page.locator("[aria-label='Panels hidden']");
d.check(await panelsIn.isVisible().catch(() => false), "⚠ the Creator's 'in this view' list is on screen");
d.check(await panelsOut.isVisible().catch(() => false), "⚠ …and its 'hidden' list beside it");
d.check(
  await page.locator("[aria-label='Tool groups in this view']").isVisible().catch(() => false),
  "⚠ …and the tool-group axis as well",
);

/**
 * ⚠⚠ **THE UNSTYLED-DIALOG CHECK.** Eight invented class names once shipped here
 * and rendered as unstyled inline content. A computed border of `none` on a list
 * that `tokens.css` gives `1px solid var(--border)` means the rule did not
 * apply — which is exactly what that defect looked like.
 */
const boxed = await panelsIn.evaluate((el) => {
  const cs = getComputedStyle(el);
  return { style: cs.borderTopStyle, width: cs.borderTopWidth, list: cs.listStyleType };
});
d.check(
  boxed.style !== "none" && parseFloat(boxed.width) > 0,
  `⚠⚠ the Creator's lists are STYLED, not unstyled markup (border ${boxed.width} ${boxed.style})`,
);
d.check(boxed.list === "none", `⚠ …and the rows are not browser bullets (list-style ${boxed.list})`);

/** ⚠ The drag half, asserted as far as a probe can see it. */
const draggables = await panelsIn.locator("li.pv-item").evaluateAll((els) =>
  els.map((e) => e.getAttribute("draggable")),
);
d.check(
  draggables.length > 0 && draggables.every((v) => v === "true"),
  `⚠⚠ Feature_list.md:19 — every row in the Creator is DRAGGABLE (${draggables.length} rows, ${JSON.stringify([...new Set(draggables)])})`,
);
d.check(
  (await panelsIn.locator("li .pv-grip").count()) === draggables.length,
  "⚠ …and each carries a visible grip, so the affordance is on screen and not just in the DOM",
);

/* the button that does what the drag does — driven, because it can be */

const inCountBefore = await panelsIn.locator("li.pv-item").count();
const outCountBefore = await panelsOut.locator("li.pv-item").count();
d.check(inCountBefore > 0 && outCountBefore > 0, "CONTROL: both columns start with rows in them");

await panelsIn.locator("li.pv-item .pv-move").first().click();
await page.waitForTimeout(400);
const inCountAfter = await panelsIn.locator("li.pv-item").count();
const outCountAfter = await panelsOut.locator("li.pv-item").count();
d.check(
  inCountAfter === inCountBefore - 1 && outCountAfter === outCountBefore + 1,
  `⚠⚠ a row MOVES between the two lists (${inCountBefore}→${inCountAfter} in, ${outCountBefore}→${outCountAfter} hidden)`,
);

await panelsOut.locator("li.pv-item .pv-move").first().click();
await page.waitForTimeout(400);
d.check(
  (await panelsIn.locator("li.pv-item").count()) === inCountBefore,
  "⚠ …and back again — the move is reversible, so the row was moved and not destroyed",
);

/* ── 5 · the refused files are REPORTED, not swallowed ────────────────────── */

const warnings = await page.locator("[aria-label='Workspace view warnings'] li").allInnerTexts();
d.check(warnings.length >= 3, `⚠⚠ every refused file is reported on screen (${warnings.length} warnings)`);
d.check(
  warnings.some((w) => /broken\.amedprofile/.test(w)),
  "⚠ …the unparseable one is named",
);
d.check(
  warnings.some((w) => /pagez/.test(w)),
  "⚠ …the unknown panel id is named, so the author can fix the typo",
);
d.check(
  warnings.some((w) => /built-in role/i.test(w) && /rename/i.test(w)),
  "⚠⚠ …and the shadowing file is told to rename itself rather than silently ignored",
);
d.check(
  !warnings.some((w) => /notes\.txt/.test(w)),
  "⚠ CONTROL: a file that is not a `.amedprofile` is not scanned, so it raises nothing",
);

/* ── 6 · the Creator names where views come from ──────────────────────────── */

const where = await page.locator(".pv-creator .hint").allInnerTexts();
/**
 * ⚠⚠ **THIS ASSERTION DID NOT MATCH ITS OWN LABEL, WHICH IS ITS OWN KIND OF DEFECT.**
 * It said *"… (or that it needs the desktop app)"* and tested only `/\.amedprofile/`. In a
 * browser build `profileRegistryDir()` is null by design — there is no config dir — so the
 * desktop sentence is the ONLY one a probe can ever see, and the check could not pass.
 * ▶ Rather than weaken it, the browser sentence now names the extension too (a user is
 * better served knowing what a view file IS than only what they cannot do here), so one
 * assertion covers both branches and neither is untestable.
 */
d.check(
  where.some((t) => /\.amedprofile/.test(t)),
  `⚠ the Creator names what a view file is and where it lives (${JSON.stringify(where.find((t) => /amedprofile|desktop app/i.test(t))?.slice(0, 90) ?? "—")})`,
);

d.check(d.pageErrors.length === 0, `no page errors (${d.pageErrors.join(" | ") || "none"})`);

process.exit(await d.report("§23 role workspaces — presets, registry and the Profile Creator"));

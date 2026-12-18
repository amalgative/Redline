/**
 * PROBE — §1794 the Tool Chest menu and §1816 Hide a tool set.
 *
 * ⚠⚠ **The ROUND TRIP is the feature, not the hide.** Hiding a tool set is
 * three lines; a Hide with no way back is a one-way door out of the panel, and
 * §1816 says the way back is *"the Tool Chest menu at the top of the Tool Chest
 * panel"* — the header, not the hidden set's own menu, which is gone with it.
 * So every check here is paired: hide it, prove it left, bring it back, prove
 * it returned.
 *
 * ⚠ The end state a user can actually reach and be stuck in is **every set
 * hidden**, where the panel body is empty and holds no control at all. That is
 * driven too.
 *
 * ⚠ `ContextMenu` binds `onPointerDown` and no `onClick`, so a scripted
 * `.click()` on an item does nothing — `choose()` uses a real mouse press, as
 * `probe-pagesmenu.mjs` does. ⚠ And an item scrolled outside its popup's own box
 * is not clickable at its own rect (rule 24) — `choose()` scrolls first and
 * asserts it is on target.
 *
 *   node tools/canvas-drive/probe-toolsets.mjs      (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();

const menuItems = () =>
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
    el.scrollIntoView({ block: "nearest" });
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    return { x: cx, y: cy, onTarget: el === hit || el.contains(hit) };
  }, label);
  if (!at || !at.onTarget) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(900);
  return true;
}

/**
 * The tool-set headings the panel is actually showing.
 *
 * ⚠⚠ **`textContent`, NOT `innerText`.** `.tbx-set-title` is styled
 * `text-transform: uppercase`, and `innerText` returns the RENDERED text — so
 * every heading came back as `RECENT TOOLS` while the menu labels it
 * `Recent Tools`, and comparing the two reported every set as missing from its
 * own menu. The feature was fine; the probe was reading CSS. ⚠ `textContent`
 * gives the text the DOM actually holds.
 */
const shownSets = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll(".tbx-set .tbx-set-title")].map((e) => e.textContent.trim()),
  );

const openSetsMenu = async () => {
  await d.page.locator('[aria-label="Tool sets"]').first().click();
  await d.page.waitForTimeout(600);
};

/* ── the menu exists, and lists every set the panel shows ────────────────── */

d.check(await d.openPanel("Takeoff Hanger"), "the Takeoff Hanger panel opened");

const sets0 = await shownSets();
d.check(sets0.length >= 4, `the panel shows several tool sets (${sets0.length})`);
d.check(sets0.includes("Recent Tools") && sets0.includes("My Tools"), "…including Recent Tools and My Tools");

await openSetsMenu();
let items = await menuItems();
d.check(items.length > 0, `the Tool sets menu opened (${items.length} items)`);

/**
 * ⚠⚠ **Every VISIBLE set is in the menu.** A set the panel renders but the menu
 * omits can be hidden from its own header and never brought back — the exact
 * failure the one-list invariant in `toolbox.test.ts` exists to prevent, checked
 * here through what is on screen rather than through the source.
 */
const labelled = items.map((i) => i.label.replace(/^✓\s*/, "").trim());
const missing = sets0.filter((s) => !labelled.includes(s));
d.check(missing.length === 0, `every shown set is listed in the menu (missing: ${missing.join(", ") || "none"})`);
d.check(
  items.some((i) => i.label.startsWith("✓")),
  "…and a shown set is ticked",
);
/** ⚠ THE CONTROL: nothing is hidden yet, so Show all must be refusing clicks. */
d.check(
  items.find((i) => i.label === "Show all tool sets")?.off === true,
  "Show all tool sets is DISABLED while nothing is hidden (THE CONTROL)",
);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── hide one from the menu, and bring it back ───────────────────────────── */

await openSetsMenu();
d.check(await choose("✓ My Tools"), "My Tools was un-ticked in the Tool sets menu");
const afterHide = await shownSets();
d.check(!afterHide.includes("My Tools"), `My Tools left the panel (${afterHide.length} sets remain)`);
d.check(afterHide.includes("Recent Tools"), "…and the other sets are untouched");

await openSetsMenu();
items = await menuItems();
d.check(
  items.some((i) => i.label.trim() === "My Tools"),
  "the hidden set is still LISTED in the menu — otherwise it is unreachable",
);
d.check(
  items.find((i) => i.label === "Show all tool sets")?.off === false,
  "…and Show all tool sets is now enabled",
);
d.check(await choose("My Tools"), "My Tools was ticked again");
d.check((await shownSets()).includes("My Tools"), "…and it came back");

/* ── hide from the SET'S OWN menu, §1816 ─────────────────────────────────── */

const headAt = await d.page.evaluate(() => {
  const head = [...document.querySelectorAll(".tbx-set")].find(
    (s) => s.querySelector(".tbx-set-title")?.textContent.trim() === "Recent Tools",
  );
  if (!head) return null;
  const r = head.querySelector(".tbx-set-head").getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
d.check(!!headAt, `Recent Tools' header is on screen (sets: ${(await shownSets()).join(", ")})`);
if (headAt) {
  await d.page.mouse.click(headAt.x, headAt.y, { button: "right" });
  await d.page.waitForTimeout(600);
}
items = headAt ? await menuItems() : [];
/**
 * ⚠⚠ This menu did not exist on Recent Tools at all — `onContextMenu` was wired
 * only when the set was a USER SECTION, so right-clicking Recent Tools, My Tools
 * or any catalog category answered nothing.
 */
d.check(items.some((i) => i.label === "Hide this tool set"), `Recent Tools has a set menu with Hide (${items.map((i) => i.label).join(" | ")})`);
d.check(headAt ? await choose("Hide this tool set") : false, "Hide this tool set was chosen");
d.check(!(await shownSets()).includes("Recent Tools"), "Recent Tools left the panel");

await openSetsMenu();
d.check(await choose("Show all tool sets"), "Show all tool sets was chosen");
const restored = await shownSets();
d.check(
  restored.includes("Recent Tools") && restored.includes("My Tools"),
  `Show all brought every set back (${restored.length} sets)`,
);
d.check(restored.length === sets0.length, `…and exactly the set it started with (${sets0.length} → ${restored.length})`);

/* ── ⚠ the stuck state: everything hidden ────────────────────────────────── */

/**
 * ⚠⚠ **The state a user can reach and be trapped in.** With every set hidden the
 * panel body has nothing in it — no set header, no control. If the way out were
 * anywhere but the panel HEADER, this is where it would be discovered, by a user
 * rather than by this probe.
 */
for (const title of restored) {
  await openSetsMenu();
  await choose(`✓ ${title}`);
}
d.check((await shownSets()).length === 0, "every tool set can be hidden at once");
const note = await d.page.evaluate(
  () => [...document.querySelectorAll(".pnl-note")].map((e) => e.innerText).join(" "),
);
d.check(/(?:every|all) tool sets? (?:is|are) hidden/i.test(note), `…and the empty panel SAYS so (“${note.trim().slice(0, 60)}…”)`);
d.check(/tool sets/i.test(note), "…and names the menu that gets out of it");

await openSetsMenu();
d.check(await choose("Show all tool sets"), "…and Show all is reachable from the header with the body empty");
d.check((await shownSets()).length === sets0.length, "the panel is back to where it started");

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("tool sets — the Tool Chest menu, Hide, and the way back"));

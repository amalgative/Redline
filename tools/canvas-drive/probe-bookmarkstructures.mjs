/**
 * PROBE — §1463 Bookmark Structures, first slice.
 *
 * ⚠⚠ **The behaviour worth driving is the SECOND add.** One add proves a
 * bookmark appeared; only the second shows the dynamic number advancing, the
 * branch being reused instead of duplicated, and — the part a unit test cannot
 * see — the MENU LABEL showing the name it will actually create. A menu offering
 * `G-000` while producing `G-001` is the F11 defect, and it is invisible to
 * anything that only inspects the tree afterwards.
 *
 * ⚠ The spec's own worked example is the gap case (`G-000, G-001, G-003` →
 * `G-004`, never `G-002`); that arithmetic is pinned in `structures.test.ts`.
 * This drives what the panel does with it.
 *
 *   node tools/canvas-drive/probe-bookmarkstructures.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open({ sample: "multipage.pdf" });

const menuItems = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('[role="menu"].context-menu [role="menuitem"]')].map((el) => ({
      label: el.innerText.trim(),
      off: el.getAttribute("aria-disabled") === "true" || el.className.includes("disabled"),
    })),
  );

/** ⚠ Real mouse press, scrolled into the popup and asserted on target (rule 24). */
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
    return { x: cx, y: cy, onTarget: !!hit && (el === hit || el.contains(hit)) };
  }, label);
  if (!at || !at.onTarget) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(900);
  return true;
}

/** Open the Bookmarks panel's BACKGROUND menu (a right-click on its body). */
async function openBgMenu() {
  const at = await d.page.evaluate(() => {
    /**
     * ⚠⚠ **`.bmk-panel` does not exist when the document has NO bookmarks** —
     * the panel renders an empty-state body instead. That is the state this
     * probe starts in, and targeting only `.bmk-panel` found nothing: the probe
     * read it as the Structures menu being absent when the menu was fine and
     * the panel simply had a different body. ⚠ It is also the state the
     * background menu was UNREACHABLE in until this commit.
     */
    const p = document.querySelector(".bmk-empty-body") || document.querySelector(".bmk-panel");
    if (!p) return null;
    const r = p.getBoundingClientRect();
    // Low in the body, away from any row.
    return { x: r.left + r.width / 2, y: Math.min(r.bottom - 12, r.top + r.height / 2) };
  });
  if (!at) return false;
  await d.page.mouse.click(at.x, at.y, { button: "right" });
  await d.page.waitForTimeout(700);
  return (await menuItems()).length > 0;
}

/** The bookmark titles the panel is showing, with their depth. */
const rows = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll('.bmk-wrap [role="treeitem"]')].map((e) => ({
      title: (e.getAttribute("aria-label") || e.innerText || "").trim().slice(0, 40),
      level: Number(e.getAttribute("aria-level") || 0),
    })),
  );

d.check(await d.openPanel("Bookmarks"), "the Bookmarks panel opened");

/* ── the structure is offered, and its label is what it will create ──────── */

d.check(await openBgMenu(), "the Bookmarks background menu opened");
let items = await menuItems();

const header = items.find((i) => /^Structure:/.test(i.label));
d.check(!!header, `the menu offers a Structure section (${header?.label})`);
/** ⚠ A heading, not a command — it must not be clickable. */
d.check(header?.off === true, "…and the section header is inert");

const first = items.find((i) => /General Information ▸ G-000$/.test(i.label));
d.check(!!first, `the first offer names the branch AND the leaf (${first?.label})`);
d.check(first?.off === false, "…and it is enabled with a document open");

/**
 * ⚠ Guarded. Mutation-proved: removing the empty-state background menu left
 * `first` undefined and the probe THREW — a non-zero exit that `run-all` reads
 * as a failure, but with a stack trace instead of a sentence. A probe should
 * report which check failed, not crash on the way to finding out.
 */
d.check(first ? await choose(first.label) : false, "the G-000 object was added");
let after = await rows();
d.check(
  after.some((r) => /General Information/.test(r.title)),
  `the BRANCH was created too (${after.map((r) => r.title).join(" | ")})`,
);
d.check(after.some((r) => /G-000/.test(r.title)), "…and the leaf under it");

/* ── ⚠⚠ the second add: the number advances, the branch does NOT repeat ──── */

d.check(await openBgMenu(), "the menu opened again");
items = await menuItems();
const second = items.find((i) => /General Information ▸ G-\d+$/.test(i.label));
/**
 * ⚠⚠ **THE CHECK THIS PROBE EXISTS FOR.** The label must already read `G-001`.
 * A menu that still said `G-000` and then produced `G-001` would pass every
 * check made on the tree afterwards, and be wrong in the only place the user
 * looks before clicking.
 */
d.check(
  /G-001$/.test(second?.label ?? ""),
  `the menu now offers G-001, the name it will actually create (${second?.label})`,
);
d.check(second ? await choose(second.label) : false, "…and it was added");

after = await rows();
const branches = after.filter((r) => /General Information/.test(r.title));
/** ⚠ Two headings is exactly what a Structure exists to prevent. */
d.check(branches.length === 1, `ONE "General Information" heading, not two (${branches.length})`);
d.check(after.some((r) => /G-000/.test(r.title)), "G-000 is still there");
d.check(after.some((r) => /G-001/.test(r.title)), "…and G-001 joined it");

/* ── a STATIC branch does not advance ────────────────────────────────────── */

d.check(await openBgMenu(), "the menu opened a third time");
items = await menuItems();
d.check(
  items.some((i) => /^General Information ▸/.test(i.label)),
  "the branch name is unchanged in every offer — only the leaf advances",
);
d.check(
  !items.some((i) => /General Informatio\d/.test(i.label)),
  "…and the heading was never numbered",
);
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

/* ── §1539 the Structures TREE in the panel, and §1504 Manage ────────────── */

/** The structure rows the panel is showing, with the name each will create. */
const structRows = () =>
  d.page.evaluate(() =>
    [...document.querySelectorAll("[data-structure-node]")].map((e) => ({
      id: e.getAttribute("data-structure-node"),
      label: e.getAttribute("aria-label"),
    })),
  );

/**
 * Click a button by its accessible label OR its visible text.
 *
 * ⚠ Not every button here carries an `aria-label` — "Manage…" is identified by
 * its text and a `title`. Matching only on `aria-label` found nothing and read
 * as the dialog failing to open.
 */
const clickByLabel = async (label) => {
  const at = await d.page.evaluate((want) => {
    const b = [...document.querySelectorAll("button")].find(
      (x) =>
        !x.disabled &&
        ((x.getAttribute("aria-label") || "").trim() === want ||
          (x.textContent || "").trim() === want),
    );
    if (!b) return null;
    b.scrollIntoView({ block: "nearest" });
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!at) return false;
  await d.page.mouse.click(at.x, at.y);
  await d.page.waitForTimeout(800);
  return true;
};

d.check(await clickByLabel("Structures"), "the Structures button opened the tree");
let sr = await structRows();
d.check(sr.length >= 4, `the structure's objects are listed (${sr.length})`);
/**
 * ⚠⚠ The row shows the name it WILL create, exactly as the menu does. G-000 and
 * G-001 already exist from the section above, so this must read G-002 — a tree
 * offering G-000 here would be the same F11 defect in a second surface.
 */
const gRow = sr.find((r) => /^G-\d+$/.test(r.label ?? ""));
d.check(/^G-002$/.test(gRow?.label ?? ""), `the row shows the name it will create (${gRow?.label})`);

d.check(gRow ? await clickByLabel(`Add ${gRow.label}`) : false, "the row's Add button was pressed");
after = await rows();
d.check(after.some((r) => /G-002/.test(r.title)), `G-002 was added from the tree (${after.length} rows)`);

/* ── Manage: an edit reaches the tree ────────────────────────────────────── */

d.check(await clickByLabel("Manage…") || await clickByLabel("Manage"), "Manage… opened");
const dlgOpen = await d.page.evaluate(() => !!document.querySelector(".modal"));
d.check(dlgOpen, "the Manage Structures dialog is on screen");

const objectRows = await d.page.evaluate(() =>
  [...document.querySelectorAll('.struct-tree [role="treeitem"]')].map((e) => e.textContent.trim().slice(0, 24)),
);
d.check(objectRows.length >= 4, `the dialog lists the structure's objects (${objectRows.length})`);

/**
 * ⚠ Add with nothing selected goes to the TOP level (§1524) — pinned in the
 * unit tests, driven here so the button is known to reach that code at all.
 */
const before = objectRows.length;
d.check(await clickByLabel("Add object"), "Add created an object");
const afterAdd = await d.page.evaluate(() =>
  document.querySelectorAll('.struct-tree [role="treeitem"]').length,
);
d.check(afterAdd === before + 1, `the object list grew by one (${before} → ${afterAdd})`);

/** ⚠ And it PERSISTED — the dialog writes through settings, not local state. */
// ⚠ Guarded: if the dialog never opened, this used to throw a stack trace
// instead of reporting which check failed.
await d.page.evaluate(() => {
  const m = document.querySelector(".modal");
  if (!m) return;
  const b = [...m.querySelectorAll("button")].find((x) => /Done/i.test(x.textContent));
  b?.click();
});
await d.page.waitForTimeout(800);
sr = await structRows();
d.check(
  sr.length === afterAdd,
  `the panel's tree shows the added object too (${sr.length} vs ${afterAdd})`,
);

/* ── §1516 Leaf Color, end to end ────────────────────────────────────────── */

/**
 * ⚠⚠ **The check this section exists for is that the colour is VISIBLE.**
 * A unit test can prove `node.color` is set and a round trip can prove `/C` is
 * written, and both stay green while the label renders near-black on this app's
 * near-black panel — which is exactly what the first draft shipped
 * (`leafColor: "#1a1a1a"` in the pre-installed structure). Only reading the
 * COMPUTED colour off a real row catches that.
 */

/** The computed colour of the bookmark row whose title matches. */
const labelColor = (title) =>
  d.page.evaluate((want) => {
    const row = [...document.querySelectorAll(".bmk-wrap [role=\"treeitem\"]")].find((e) =>
      ((e.getAttribute("aria-label") || e.innerText || "")).includes(want),
    );
    if (!row) return null;
    const el = row.querySelector(".bmk-label") || row;
    return getComputedStyle(el).color;
  }, title);

/** Parse `rgb(r, g, b)` into numbers. */
const rgb = (s) => (s ? (s.match(/\d+/g) || []).slice(0, 3).map(Number) : null);

d.check(await clickByLabel("Manage…") || await clickByLabel("Manage"), "Manage… reopened");
d.check(
  await d.page.evaluate(() => !!document.querySelector(".modal")),
  "the dialog is on screen for the colour section",
);

/** ⚠ Off by default — the state every user meets without touching the control. */
const toggleOff = await d.page.evaluate(() => {
  const t = document.querySelector('[aria-label="Colour bookmark names"]');
  return t ? t.getAttribute("aria-checked") !== "true" && !t.checked : null;
});
d.check(toggleOff === true, `the colour toggle starts OFF (${toggleOff})`);

d.check(await clickByLabel("Colour bookmark names"), "the colour toggle was switched on");

/**
 * ⚠ The ONE place this probe cannot use a real pointer: `<input type="color">`
 * opens an OS-native picker that lives outside the page. The VALUE is set
 * directly and the React onChange fired; everything downstream of it — the
 * write to settings, the add, the render — is driven for real below.
 */
await d.page.evaluate(() => {
  const el = document.querySelector('input[aria-label="Leaf colour"]');
  if (!el) return;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(el, "#ff6b35");
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
});
await d.page.waitForTimeout(600);

await d.page.evaluate(() => {
  const m = document.querySelector(".modal");
  const b = m && [...m.querySelectorAll("button")].find((x) => /Done/i.test(x.textContent));
  b?.click();
});
await d.page.waitForTimeout(700);

/* Add another leaf from the tree, with a real click, and read its colour. */
sr = await structRows();
const gNext = sr.find((r) => /^G-\d+$/.test(r.label ?? ""));
d.check(!!gNext, `a G- row is still offered (${gNext?.label})`);
d.check(gNext ? await clickByLabel(`Add ${gNext.label}`) : false, "…and it was added with the colour on");

const painted = rgb(await labelColor(gNext?.label ?? "G-"));
d.check(
  !!painted && painted[0] === 255 && painted[1] === 107 && painted[2] === 53,
  `the new bookmark's label is ACTUALLY #ff6b35 on screen (${painted?.join(",")})`,
);

/**
 * ⚠⚠ And the branch above it was NOT repainted — the rule the model pins, seen
 * where a user would see it. `mergeChain` reuses that heading, so painting it
 * would recolour a bookmark the user may have made by hand.
 */
const branch = rgb(await labelColor("General Information"));
d.check(
  !!branch && !(branch[0] === 255 && branch[1] === 107 && branch[2] === 53),
  `the BRANCH kept the panel's own colour (${branch?.join(",")})`,
);

/** ⚠ And an earlier bookmark, made before the colour was set, is untouched. */
const older = rgb(await labelColor("G-000"));
d.check(
  !!older && !(older[0] === 255 && older[1] === 107 && older[2] === 53),
  `G-000, added before the colour existed, was not repainted (${older?.join(",")})`,
);

d.check((await d.error()) === "", `no error banner (${await d.error()})`);

process.exit(await d.report("bookmark structures — the branch, the number advancing, and the leaf colour"));

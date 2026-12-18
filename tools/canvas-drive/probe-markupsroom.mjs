/**
 * PROBE — §H12's **displaced badge**: the Markups List's Room column.
 *
 * ## ⚠⚠⚠ WHY THIS COLUMN EXISTS AT ALL, BEFORE ANY ASSERTION BELOW MAKES SENSE
 *
 * On joining a room the snapshot replaces the scene, and any local markup the
 * room has never sent us is **kept** rather than dropped — because **the wire
 * cannot tell "the room never knew this" from "the room deleted it"**. A
 * snapshot lists live markups; tombstones are not in it. `ops.ts` stops only an
 * OLDER `put` against a tombstone, so a client that re-minted on its own would
 * RESURRECT deleted work under a fresh stamp.
 *
 * ▶ The owner's call (2026-09-10) was **show the user**: keep them, badge them
 * here, and let a person assert the intent an LWW system cannot infer.
 *
 * ## ⚠⚠⚠ IT DRIVES THE STORE, AND THAT IS NOT A SHORTCUT — IT IS THE ONLY DOOR
 *
 * `displaced` is written by exactly one thing: `applyWelcome`, on a `welcome`
 * frame from a real collaboration server. There is **no sequence of clicks,
 * drags or menu items that can make this badge appear** without the server
 * product running beside the app. So the probe writes the store the real client
 * writes — through `window.__amed.collab`, on the same footing as `aiApproval`
 * and `aiPanel`, which are exposed for this identical reason.
 *
 * ⚠ **What that proves and what it does not.** It proves the RENDERING half
 * against the real store: the column, the dash, the badge, the note, the sort,
 * and what Add does. It does **not** prove a markup crosses the wire — that is
 * `collabSync.test.ts` (26) and §H12.7's two-clients-one-room gate, which needs
 * the server product. This does not stand in for either, and saying so is the
 * point of `stage: "preview"` on the panel.
 *
 *   PW_MODULES=~/.cache/pw/node_modules URL=http://localhost:1440/ \
 *     node tools/canvas-drive/probe-markupsroom.mjs
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const { page } = d;

async function arm(label, group) {
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await page.waitForTimeout(250);
  const parent = page
    .locator(".menu-dropdown .menu-parent", { has: page.getByText(group, { exact: true }) })
    .first();
  if (await parent.isVisible().catch(() => false)) await parent.hover();
  await page.waitForTimeout(250);
  const item = page
    .locator(".menu-dropdown .menu-item:not(.disabled)", { has: page.getByText(label, { exact: true }) })
    .first();
  const ok = await item.isVisible().catch(() => false);
  if (ok) await item.click();
  await page.waitForTimeout(400);
  return ok;
}

const tid = (name) => page.locator(`[data-testid="${name}"]`).first();
const textOf = async (name) => ((await tid(name).count()) ? ((await tid(name).textContent())?.trim() ?? "") : "");

/** The 0-based column index of the header with this exact label, or -1. */
const columnIndex = (label) =>
  page.locator("thead tr th").evaluateAll(
    (ths, want) => ths.findIndex((t) => (t.textContent ?? "").trim() === want),
    label,
  );

/** The rendered text of that column's cell on row `row`. */
const cellText = async (row, col) =>
  (await page.locator("tbody tr").nth(row).locator("td").nth(col).innerText()).trim();

/* ── three markups, so "which row" is answerable ──────────────────────────── */

/**
 * ⚠ Re-armed before every box: `revertToSelectAfterDraw` defaults to TRUE, so
 * arming once and dragging three times draws one rectangle and then rubber-band
 * selects twice (`probe-lasso.mjs` paid for this).
 */
const BOXES = [
  { x: 80, y: 500, w: 80, h: 60 },
  { x: 250, y: 500, w: 80, h: 60 },
  { x: 420, y: 500, w: 80, h: 60 },
];
for (const b of BOXES) {
  d.check(await arm("Rectangle", "Draw"), "the Rectangle tool armed");
  await d.dragCanonical(b.x, b.y, b.x + b.w, b.y + b.h, { size: PAGE });
  await page.waitForTimeout(500);
}
d.check((await d.countRows()) === 3, `three markups are in the list (${await d.countRows()} rows)`);

/* ── ⚠ the column is HIDDEN by default ────────────────────────────────────── */

/**
 * ⚠⚠ **Hidden on purpose, and that is what makes the note below load-bearing.**
 * A Room column showing a dash on every row of a list most people never
 * collaborate in is noise, so it ships off — which means the badge is invisible
 * until somebody turns the column on, and nobody turns on a column they have no
 * reason to suspect exists.
 */
const preIndex = await columnIndex("Room");
d.check(preIndex === -1, `⚠ the Room column is hidden by default (index ${preIndex})`);

await page.locator(".mk-cols-btn").first().click();
await page.waitForTimeout(300);
const chooser = page.locator(".mk-cols-menu .mk-cols-item", { has: page.getByText("Room", { exact: true }) }).first();
d.check((await chooser.count()) > 0, "…but it is offered in the column chooser");
await chooser.locator("input[type=checkbox]").check();
await page.waitForTimeout(300);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

const col = await columnIndex("Room");
d.check(col > 0, `turning it on puts a Room header in the table (index ${col})`);

/* ── ⚠⚠ THREE states, and the third is not a blank ────────────────────────── */

/**
 * ⚠⚠ A user looking at an empty cell cannot tell *absent* from *not
 * applicable*. With no session every row must say so, and the dash must carry
 * the reason where a pointer can find it.
 */
d.check((await cellText(0, col)) === "—", "with no session every row reads “—”, not empty");
const dashTitle =
  (await page.locator("tbody tr").nth(0).locator("td").nth(col).locator("[title]").first().getAttribute("title")) ?? "";
d.check(/Not connected/.test(dashTitle), `…and the dash says WHY it is a dash — "${dashTitle}"`);
d.check((await tid("mk-displaced-note").count()) === 0, "nothing is displaced, so there is no warning");

/* ── ⚠⚠⚠ the control: displaced alone must not badge ──────────────────────── */

/**
 * ⚠⚠⚠ **THE CONTROL THIS PROBE WOULD BE WORTHLESS WITHOUT.** Every check below
 * sets two things at once — joined AND displaced — so a cell that badged on
 * `displaced.length` alone would pass all of them. A displaced list left over
 * from a session that has ended must read as "—", because the offer to send
 * something to a room you are not in is an offer that cannot be honoured.
 */
const markupIds = await page.evaluate(() => {
  const a = window.__amed;
  const docId = a.documents.getState().activeDocId;
  const ms = a.scene.getState().scenes[docId].markups;
  a.collab.setState({ displaced: [ms[1]], state: { phase: "idle" } });
  return ms.map((m) => m.id);
});
await page.waitForTimeout(400);
d.check(markupIds.length === 3, "the scene really holds the three markups the store was handed");
d.check(
  (await cellText(1, col)) === "—",
  "⚠⚠⚠ displaced but NOT in a room still reads “—” — the badge is gated on the connection",
);

/* ── the badge, with a session ────────────────────────────────────────────── */

await page.evaluate(() => window.__amed.collab.setState({ state: { phase: "joined", clock: 0 } }));
await page.waitForTimeout(400);

d.check((await cellText(0, col)) === "In room", "a markup the room has is named as in the room");
d.check((await tid("mk-room-add").count()) === 1, "⚠⚠ exactly ONE row is badged — the one that is displaced");
const addRow = await page
  .locator("tbody tr")
  .evaluateAll((rows) => rows.findIndex((r) => r.querySelector('[data-testid="mk-room-add"]')));
d.check(addRow === 1, `…and it is the row that was displaced (row ${addRow})`);

/**
 * ⚠⚠⚠ **THE BUTTON STATES THE CONSEQUENCE, NOT THE MECHANISM.** "Send to room"
 * is not an informed decision: what the user is actually choosing is whether to
 * risk restoring something a colleague deleted, which is the exact ambiguity the
 * wire cannot settle. If this sentence goes, the feature is a trap.
 */
const addTitle = (await tid("mk-room-add").getAttribute("title")) ?? "";
d.check(/deleted/.test(addTitle), `⚠⚠⚠ Add says what it may cost — "${addTitle.slice(0, 56)}…"`);
d.check(/cannot tell the two apart/.test(addTitle), "…and that the room itself cannot tell the difference");

/* ── ⚠⚠⚠ the note, which is the only reachable surface ────────────────────── */

const note = await textOf("mk-displaced-note");
d.check(note.length > 0, `⚠⚠⚠ the panel says something is displaced without the column on — "${note}"`);
d.check(/\b1\s+(?:local\s+)?markup\b/.test(note), "…it carries the COUNT, singular");
d.check(/Room column/.test(note), "…and points at where to act, because the column ships off");

/* ── ⚠⚠ the sort separates them ───────────────────────────────────────────── */

/**
 * ⚠⚠ **The displaced row is the MIDDLE one, deliberately.** Displace the last
 * and a sort that did nothing at all would leave it at an end, and "it is at an
 * end" would pass over a comparator that was never called.
 */
await page.locator("thead tr th").nth(col).click();
await page.waitForTimeout(400);
const sortedRow = await page
  .locator("tbody tr")
  .evaluateAll((rows) => rows.findIndex((r) => r.querySelector('[data-testid="mk-room-add"]')));
d.check(sortedRow === 0, `⚠⚠ sorting by Room brings the displaced row to the top (row ${sortedRow})`);

/* ── ⚠⚠⚠ Add with nothing behind it must NOT clear the warning ────────────── */

/**
 * ⚠⚠⚠ **THE ASSERTION WORTH THE MOST HERE.** There is no client in this browser
 * — the store was driven directly — so `pushToRoom` returns 0 and nothing was
 * sent. A badge that cleared anyway would be the worst available outcome: a user
 * told their work is safe in the room when it is on their machine alone. The
 * clearing is CONDITIONAL on the count, and this is what proves the condition is
 * real rather than decorative.
 */
await tid("mk-room-add").click();
await page.waitForTimeout(500);
d.check(
  (await tid("mk-room-add").count()) === 1,
  "⚠⚠⚠ Add with nothing sent leaves the badge standing — it does not lie about the outcome",
);
d.check((await textOf("mk-displaced-note")).length > 0, "…and the warning stays too");

/* ── and it goes away when the reason does ────────────────────────────────── */

/**
 * ⚠ The other half of the same rule: a badge that never clears is noise within a
 * day. Once the markup is in the room the row says so and the warning goes.
 */
await page.evaluate(() => window.__amed.collab.setState({ displaced: [] }));
await page.waitForTimeout(400);
d.check((await tid("mk-room-add").count()) === 0, "with nothing displaced no row is badged");
d.check((await tid("mk-displaced-note").count()) === 0, "…and the warning is gone");
d.check((await cellText(0, col)) === "In room", "…while the column still reports the room");

process.exit(await d.report("§H12 — the displaced badge: the Room column, what Add costs, and what it does not claim"));

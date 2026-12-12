/**
 * PROBE — the REPLY BOX: authoring a comment thread in the Markups List.
 *
 * ⚠⚠ **A unit test cannot judge this one.** `replyThread.test.ts` proves the
 * model, the helpers and the round trip through the file; what it cannot see is
 * whether a person can reach any of it. The read-only build shipped a thread
 * that rendered three IDENTICAL rows for a three-reply conversation and every
 * test was green — the defect was in what the row CHOSE to display, which only
 * looking at it reveals.
 *
 * ⚠ Driven on `fixtures/BB_replies.pdf` — a REAL Revu-authored thread, so this
 * also covers the case that matters most: replying underneath comments someone
 * else's tool wrote, and not being offered Edit on them.
 *
 *   node tools/canvas-drive/probe-replies.mjs      (see README.md for setup)
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";

const fixtures =
  process.env.AMED_FIXTURES ||
  fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-replies\.mjs$/, "fixtures");
const FILE = `${fixtures}/BB_replies.pdf`;
if (!existsSync(FILE)) {
  // ⚠ Exit 2 = "the harness could not start", which run-all.mjs prints as SKIP.
  // A gitignored fixture must not read as a failing feature.
  console.log(`SKIP — ${FILE} is absent`);
  process.exit(2);
}

const d = await open();

/** Open the Revu thread fixture through File ▸ Open, the route a person uses. */
const chooser = d.page.waitForEvent("filechooser");
await d.page.getByRole("button", { name: "File", exact: true }).click();
await d.page.waitForTimeout(300);
await d.page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => x.innerText.trim().startsWith("Open…"));
  b?.click();
});
await (await chooser).setFiles(FILE);
await d.page.waitForSelector("canvas", { timeout: 30_000 });
await d.page.waitForTimeout(6000);

/** Every Markups List row's text, markup rows and reply rows alike. */
const rows = () =>
  d.page.locator("tbody tr").evaluateAll((rs) =>
    rs
      .filter((r) => !/No markups yet/i.test(r.innerText))
      .map((r) => ({ reply: r.className.includes("mk-reply"), text: r.innerText.replace(/\s+/g, " ").trim() })),
  );

const menuItems = () =>
  d.page.evaluate(() =>
    [...(document.querySelector(".uisel-popup")?.querySelectorAll("[role=menuitem]") ?? [])].map((b) => ({
      label: b.innerText.trim(),
      disabled: b.getAttribute("aria-disabled") === "true" || b.className.includes("disabled"),
    })).filter((x) => x.label),
  );

/** ⚠ Menu items are `role=menuitem` with onPointerDown and no onClick — a
 *  scripted .click() does nothing, the trap probe-contextmenu.mjs records. */
async function chooseItem(label) {
  const box = await d.page.evaluate((want) => {
    const el = [...(document.querySelector(".uisel-popup")?.querySelectorAll("[role=menuitem]") ?? [])]
      .find((b) => b.innerText.trim() === want);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, label);
  if (!box) return false;
  await d.page.mouse.click(box.x, box.y);
  await d.page.waitForTimeout(600);
  return true;
}

async function rightClickRow(i) {
  const box = await d.page.locator("tbody tr").nth(i).boundingBox();
  if (!box) return false;
  await d.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  await d.page.waitForTimeout(500);
  return true;
}

const before = await rows();
d.check(before.length === 4, `the Revu thread renders 1 markup + 3 replies (got ${before.length} rows)`);
d.check(before.filter((r) => r.reply).length === 3, `3 reply rows (got ${before.filter((r) => r.reply).length})`);

/**
 * ⚠⚠ The three replies must read DIFFERENTLY. This is the exact defect the
 * read-only build shipped and every test missed: a thread whose rows all said
 * "Re: Rectangle". A count of rows cannot see it.
 */
const texts = before.filter((r) => r.reply).map((r) => r.text);
d.check(new Set(texts).size === 3, `the 3 replies read differently (${new Set(texts).size} distinct)`);

/**
 * ⚠⚠ **DEPTH-FIRST ORDER, measured in Revu 20 on 2026-08-20.** Its Markups List
 * puts a reply's children immediately after it, before the next sibling:
 *
 *   ▾ ↳ Re: Rectangle        Agreed, it is 2400 not 2450
 *       ↳ Re: Re: Rectangle  Nested: replying to the reply
 *     ↳ Re: Rectangle        Fixed on rev C
 *
 * We shipped FILE order with an indent, so "Nested" rendered last — indented
 * under "Fixed on rev C", claiming to answer a comment it does not answer.
 * ⚠ An indent WITHOUT the ordering is worse than a flat list.
 */
d.check(
  texts[0].includes("Agreed") && texts[1].includes("Nested") && texts[2].includes("Fixed on rev C"),
  `the thread is in Revu's depth-first order (got: ${texts.map((t) => t.slice(2, 18)).join(" | ")})`,
);
const startIndents = await d.page.evaluate(() =>
  [...document.querySelectorAll("tbody tr.mk-reply")].map((r) => {
    const pads = [...r.querySelectorAll("span")].map((s) => parseFloat(getComputedStyle(s).paddingLeft) || 0);
    return pads.length ? Math.max(...pads) : 0;
  }),
);
d.check(
  startIndents.length === 3 && startIndents[1] > startIndents[0] && startIndents[2] === startIndents[0],
  `…and only the NESTED one is indented (${startIndents.join(", ")})`,
);

// ── Reply to the markup ────────────────────────────────────────────────────
await rightClickRow(0);
const rowMenu = await menuItems();
d.check(rowMenu.some((i) => i.label === "Reply…" && !i.disabled), "the markup row offers an enabled Reply…");
d.check(await chooseItem("Reply…"), "Reply… opened");

const box = d.page.getByRole("textbox", { name: "Reply" });
d.check((await box.count()) === 1, "the reply box appeared");
await box.fill("Probe: confirmed on site.");
await d.page.getByRole("button", { name: "Reply", exact: true }).last().click();
await d.page.waitForTimeout(800);

const after = await rows();
d.check(after.length === 5, `the reply landed as a new row (${before.length} → ${after.length})`);
d.check(
  after.some((r) => r.reply && r.text.includes("Probe: confirmed on site.")),
  "the authored reply's TEXT is on the row — not a 'Re: …' placeholder",
);

// ── The authored reply is mine: Edit and Delete are offered ────────────────
const mineIdx = after.findIndex((r) => r.text.includes("Probe: confirmed on site."));
await rightClickRow(mineIdx);
const mineMenu = await menuItems();
d.check(mineMenu.some((i) => i.label === "Edit…" && !i.disabled), "my own reply offers an enabled Edit…");
d.check(mineMenu.some((i) => i.label === "Delete reply" && !i.disabled), "my own reply offers an enabled Delete");
await d.page.keyboard.press("Escape");
await d.page.waitForTimeout(300);

// ── A consultant's reply is NOT ────────────────────────────────────────────
const theirsIdx = after.findIndex((r) => r.reply && r.text.includes("Agreed, it is 2400"));
d.check(theirsIdx > 0, "Revu's own first reply is on a row");
await rightClickRow(theirsIdx);
const theirsMenu = await menuItems();
d.check(
  theirsMenu.some((i) => i.label === "Edit…" && i.disabled),
  "⚠⚠ a consultant's reply offers Edit… DISABLED — rewriting their words under their name is forgery",
);
d.check(
  theirsMenu.some((i) => i.label === "Reply to this…" && !i.disabled),
  "…but replying UNDER it is offered",
);
d.check(await chooseItem("Reply to this…"), "Reply to this… opened");

const box2 = d.page.getByRole("textbox", { name: "Reply" });
await box2.fill("Probe: nested under theirs.");
await d.page.getByRole("button", { name: "Reply", exact: true }).last().click();
await d.page.waitForTimeout(800);

const nested = await rows();
d.check(nested.length === 6, `the nested reply landed (${after.length} → ${nested.length})`);

/**
 * ⚠⚠ The INDENT is the whole point of a nested reply, and it is the one thing a
 * DOM row count cannot see. Measured off the rendered padding, not the model.
 */
const indents = await d.page.evaluate(() =>
  [...document.querySelectorAll("tbody tr.mk-reply")]
    .map((r) => {
      // ⚠ NOT `td:nth-child(2)`. The indent lives on the SUBJECT column's span,
      // and the column ORDER is user-configurable — the first version of this
      // check hard-coded column 2, found nothing, and reported `undefined →
      // undefined`, which reads like a missing indent rather than a missing
      // selector. Take the deepest padded span in the row instead.
      const pads = [...r.querySelectorAll("span")].map((s) => parseFloat(getComputedStyle(s).paddingLeft) || 0);
      return { text: r.innerText.replace(/\s+/g, " ").trim(), pad: pads.length ? Math.max(...pads) : -1 };
    })
    .filter((x) => x.pad >= 0),
);
const mineFlat = indents.find((x) => x.text.includes("Probe: confirmed on site."));
const mineNested = indents.find((x) => x.text.includes("Probe: nested under theirs."));
d.check(
  !!mineFlat && !!mineNested && mineNested.pad > mineFlat.pad,
  `a reply-to-a-reply is INDENTED past a markup-level one (${mineFlat?.pad} → ${mineNested?.pad})`,
);

/**
 * §543's badge, measured in PIXELS — it is drawn on the canvas and has no DOM.
 *
 * ⚠⚠ A reply changes neither the markup's bounds nor its style, so the scene
 * store's geometry repaint does not cover it. Without a subscription of its own
 * the count would be stale until the next pan — right after the one action most
 * likely to have changed it.
 */
const badgePixels = () =>
  d.page.evaluate(() => {
    for (const c of [...document.querySelectorAll("canvas")].reverse()) {
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      let img;
      try { img = ctx.getImageData(0, 0, c.width, c.height); } catch { continue; }
      const { data, width } = img;
      /**
       * ⚠⚠ The GLYPH, not the pill. "3" and "5" are both one digit, so the pill
       * is byte-identical in size and a blue-pixel count cannot tell them
       * apart — the first version of this check compared 79 px with 79 px and
       * reported a stale badge that was repainting correctly. What changes is
       * the WHITE digit carved out of the blue, so measure that: find the blue
       * region's bounding box, then count white pixels inside it.
       */
      let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, blue = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 200 && data[i + 2] > 190 && data[i + 1] > 120 && data[i + 1] < 200 && data[i] < 90) {
          blue++;
          const px = (i / 4) % width, py = Math.floor(i / 4 / width);
          if (px < x0) x0 = px; if (px > x1) x1 = px;
          if (py < y0) y0 = py; if (py > y1) y1 = py;
        }
      }
      if (blue <= 5) continue;
      let glyph = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = (y * width + x) * 4;
          if (data[i + 3] > 200 && data[i] > 220 && data[i + 1] > 220 && data[i + 2] > 220) glyph++;
        }
      }
      return { blue, glyph, w: x1 - x0 + 1, h: y1 - y0 + 1 };
    }
    return null;
  });

const badgeWith5 = await badgePixels();
d.check(!!badgeWith5, `the badge is painted for the 5-reply thread (${JSON.stringify(badgeWith5)})`);

// ── Undo puts the thread back ──────────────────────────────────────────────
await d.page.keyboard.press("Control+z");
await d.page.waitForTimeout(700);
d.check((await rows()).length === 5, "Ctrl+Z takes the nested reply back out");
await d.page.keyboard.press("Control+z");
await d.page.waitForTimeout(700);
d.check((await rows()).length === 4, "…and again, back to the Revu thread as imported");

/**
 * ⚠⚠ And the BADGE followed the undo, with no other gesture. This is the check
 * that proves the viewport subscribes to THREAD changes at all: the count went
 * 5 → 3, and a badge that only repaints on pan/zoom would still be painting the
 * wider 5-reply pill.
 */
const badgeWith3 = await badgePixels();
d.check(
  !!badgeWith3 && !!badgeWith5 && badgeWith3.glyph !== badgeWith5.glyph,
  `the badge REPAINTED as the thread shrank 5 → 3 — the DIGIT changed ` +
    `(glyph ${badgeWith5?.glyph} → ${badgeWith3?.glyph} px)`,
);

process.exit(await d.report("reply box — authoring a thread in the Markups List"));

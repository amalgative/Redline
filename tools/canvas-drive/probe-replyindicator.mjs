/**
 * PROBE — §543 *Always Show Reply Indicators*: the ON-SHEET badge and its hover
 * preview.
 *
 * ⚠⚠ **This one is almost entirely unjudgeable from a unit test.** The geometry
 * is covered by `scene/replyIndicator.test.ts`; what it cannot see is whether
 * anything is PAINTED, whether the badge is where the cursor thinks it is, and
 * whether the card survives moving the pointer onto it. The badge is drawn on the
 * canvas, so it has no DOM to assert against at all — this reads PIXELS.
 *
 * ⚠ The setting defaults ON, so the first check is that a Revu thread marks its
 * markup on the sheet with no configuration at all.
 *
 *   node tools/canvas-drive/probe-replyindicator.mjs   (see README.md for setup)
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { open } from "./drive.mjs";

const fixtures =
  process.env.AMED_FIXTURES ||
  fileURLToPath(import.meta.url).replace(/tools\/canvas-drive\/probe-replyindicator\.mjs$/, "fixtures");
const FILE = `${fixtures}/BB_replies.pdf`;
if (!existsSync(FILE)) {
  console.log(`SKIP — ${FILE} is absent`);
  process.exit(2);
}

const d = await open();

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

/**
 * Find the badge by its COLOUR on the interaction canvas.
 *
 * ⚠⚠ Reading pixels is the only honest check here, and it is what makes this
 * probe able to fail. A DOM query would find nothing whether the badge painted
 * or not, and "no element" is indistinguishable from "no feature".
 *
 * ⚠ The badge is `#00a2ff`-ish on white; scan every canvas and take the topmost
 * strongly-blue pixel cluster's centre.
 */
const findBadge = () =>
  d.page.evaluate(() => {
    for (const c of [...document.querySelectorAll("canvas")].reverse()) {
      const ctx = c.getContext("2d");
      if (!ctx) continue;
      let img;
      try { img = ctx.getImageData(0, 0, c.width, c.height); } catch { continue; }
      const { data, width, height } = img;
      const pts = [];
      for (let y = 0; y < height; y += 2) {
        for (let x = 0; x < width; x += 2) {
          const i = (y * width + x) * 4;
          const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
          // The badge fill: strong blue, low red, high alpha.
          if (a > 200 && b > 190 && g > 120 && g < 200 && r < 90) pts.push({ x, y });
        }
      }
      if (pts.length < 12) continue;
      const sx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
      const sy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
      const rect = c.getBoundingClientRect();
      const scale = rect.width / c.width;
      return { n: pts.length, x: rect.left + sx * scale, y: rect.top + sy * scale };
    }
    return null;
  });

/**
 * Open File ▸ Settings…, returns whether it opened.
 * ⚠ The panel is a MODAL with a backdrop that intercepts pointer events, so it
 * must be closed properly before anything else is clicked — Escape does not
 * close it, and the next click then times out against the backdrop.
 */
async function openSettings() {
  await d.page.getByRole("button", { name: "File", exact: true }).click();
  await d.page.waitForTimeout(400);
  // ⚠⚠ A LOCATOR, not a `.click()` inside `evaluate`. The raw form clicks
  // whatever matched FIRST in document order, sighted or not, and reports
  // success from having found *an* element — a false defect report on 2026-09-03.
  const __btn = d.page.locator("button", {
    hasText: new RegExp("^" + "Settings".replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
  }).first();
  const ok = await __btn.isVisible().catch(() => false);
  if (ok) await __btn.click();
  await d.page.waitForTimeout(900);
  return ok;
}

/** ⚠ "Done" — the panel's own control. Escape leaves the backdrop up. */
async function closeSettings() {
  await d.page.getByRole("button", { name: "Done", exact: true }).click();
  await d.page.waitForTimeout(900);
}

const badge = await findBadge();
d.check(!!badge, `a reply badge is PAINTED on the sheet with no configuration (${badge?.n ?? 0} px)`);

const card = () =>
  d.page.evaluate(() => {
    const el = document.querySelector(".reply-preview");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    /* Each reply row names its author in a <strong> (Viewport.tsx's reply card). */
    const authors = [...el.querySelectorAll("strong")].map((s) => (s.textContent ?? "").trim());
    return { text: el.innerText.replace(/\s+/g, " ").trim(), authors, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });

d.check((await card()) === null, "no preview card before hovering — it is a hover affordance, not always-on");

// ── Hover the badge ────────────────────────────────────────────────────────
if (badge) {
  await d.page.mouse.move(badge.x, badge.y);
  await d.page.waitForTimeout(700);
}
const shown = await card();
d.check(!!shown, "hovering the badge shows the preview card");
/**
 * ⚠⚠ The card must show the REPLIES, not the markup. The read-only build's
 * defect was a thread rendering three identical "Re: Rectangle" rows — the same
 * mistake here would be a card repeating the subject.
 */
d.check(
  !!shown && shown.text.includes("Agreed, it is 2400"),
  `the card shows a consultant's actual words (got: ${shown?.text?.slice(0, 80) ?? "—"})`,
);
/* ⚠ By STRUCTURE, not by a person's name: this read the fixture's author literally, and a
   name in a probe is a name in the published source (open-source prep, 2026-10-19). Every
   reply row must name SOMEBODY, and nobody's name may be blank. */
d.check(
  !!shown && shown.authors.length > 0 && shown.authors.every((a) => a.length > 0) && shown.authors.every((a) => shown.text.includes(a)),
  `the card attributes each reply to its author (authors: ${JSON.stringify(shown?.authors ?? [])})`,
);

// ── The card survives the pointer moving ONTO it ───────────────────────────
if (shown) {
  await d.page.mouse.move(shown.x, shown.y);
  await d.page.waitForTimeout(500);
}
d.check(
  (await card()) !== null,
  "⚠⚠ the card stays up when the pointer moves onto it — otherwise its own click target is unreachable",
);

// ── The setting turns it off, and back on ─────────────────────────────────
/**
 * ⚠⚠ **Checked HERE, before anything is selected.** The badge is found by its
 * COLOUR, and a selected markup's handles are the same `#00a2ff` — so running
 * this after the click-to-reveal step below reported 156 blue pixels and a
 * failing feature that was working perfectly. A colour detector has to be given
 * a scene with only one thing that colour in it, and the cheapest way to
 * guarantee that is to look before the selection exists.
 *
 * ⚠ The feature IS the toggle — §543 is "ALWAYS Show Reply Indicators". A badge
 * with no way to turn it off is half the spec line.
 *
 * ⚠ An earlier version of this check reported a SKIP as a green tick against a
 * `window` hook that never existed. A check that cannot fail is worse than no
 * check: it reads as coverage. This one fails loudly if Settings cannot be
 * reached.
 */
// ⚠ FILE ▸ Settings…, not a top-level button.
const opened = await openSettings();
if (!opened) {
  d.check(false, "could not open Settings to reach the Always-show-reply-indicators toggle");
} else {
  await d.page.waitForTimeout(900);
  const box = d.page.getByRole("checkbox", { name: /Always show reply indicators/i }).first();
  const found = await box.count();
  d.check(found === 1, `the §543 toggle exists in Settings (found ${found})`);
  if (found === 1) {
    d.check(await box.isChecked(), "…and it defaults ON — the indicator needs no configuration");

    await box.uncheck();
    await d.page.waitForTimeout(400);
    await closeSettings();
    const gone = await findBadge();
    d.check(gone === null, `⚠⚠ turning the toggle OFF removes the badge (${gone?.n ?? 0} blue px left)`);

    /**
     * ⚠ And BACK ON. Without this the check above passes for a badge that never
     * repaints at all — "it disappeared" and "it stopped drawing forever" look
     * identical from one measurement. This is the defect the probe actually
     * caught: the flag was read at paint time but nothing asked for a paint.
     */
    await openSettings();
    await d.page.getByRole("checkbox", { name: /Always show reply indicators/i }).first().check();
    await d.page.waitForTimeout(400);
    await closeSettings();
    const back = await findBadge();
    d.check(!!back, `⚠⚠ turning it back ON repaints the badge without another gesture (${back?.n ?? 0} px)`);
  }
}

// ── Clicking it opens the Markups List on that markup ──────────────────────
/**
 * ⚠⚠ **COLLAPSE THE LIST FIRST.** The first version of this check clicked the
 * card with the list already open, asserted "4 rows", and passed while proving
 * nothing — a vacuous check of exactly the kind this repo keeps finding by
 * mutation. The list must start hidden for "reveals" to mean anything.
 */
await d.page.getByRole("button", { name: "Markups list" }).click();
await d.page.waitForTimeout(500);
const rowsBefore = await d.page.locator("tbody tr").count();
d.check(rowsBefore === 0, `the Markups List really is collapsed before the click (${rowsBefore} rows)`);

// ⚠ Re-hover: collapsing the sheet resizes the viewport, so the badge has moved.
const badge2 = await findBadge();
d.check(!!badge2, "the badge is still painted after the list collapses (the sheet re-laid out)");
if (badge2) {
  await d.page.mouse.move(badge2.x, badge2.y);
  await d.page.waitForTimeout(700);
}
const onCard = await card();
d.check(!!onCard, "the card re-opens on the moved badge");
if (onCard) {
  await d.page.mouse.click(onCard.x, onCard.y);
  await d.page.waitForTimeout(800);
}
const rows = await d.page.locator("tbody tr").count();
d.check(rows > 0, `clicking the card REVEALS the collapsed Markups List (0 → ${rows} rows)`);
d.check((await card()) === null, "the card closes once it has been acted on");
d.check(
  await d.page.evaluate(() => !!document.querySelector("tbody tr.mk-selected")),
  "…and the markup the card belonged to is the selected row",
);


process.exit(await d.report("§543 — on-sheet reply indicators and the hover preview"));

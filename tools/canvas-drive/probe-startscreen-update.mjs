/**
 * PROBE — the start screen's **update button**.
 *
 * ▶ **The owner, 2026-10-01:** the update offer is a blue button beside New PDF and Open on the start screen whenever a newer version exists. The only offer until then was
 * the status bar's small `↑ Update available`.
 *
 * ## ⚠⚠ RULE 81 — WHAT ONLY A PROBE CAN ANSWER
 *
 * `startScreenUpdateOffer.test.ts` pins WHEN there is a button and what it says. Nothing in
 * the suite renders it. So: is it on screen, in the row with New PDF… and Open…, on top so
 * a click reaches it, BLUE (the accent — not the danger red, and not unpainted), and a DOOR
 * onto the one update panel rather than a second way to install. And is it ABSENT when
 * there is nothing to offer — a button that is always there is not an offer.
 *
 * ⚠ The Tauri updater cannot run in a browser, so the platform seam
 * (`useUpdaterStore.setHost`) is replaced with a fake, exactly as `probe-updater.mjs` does.
 * What this cannot see: a real feed, download or restart.
 *
 *   node --import tsx tools/canvas-drive/probe-startscreen-update.mjs   (see README.md)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;
await page.waitForTimeout(800);

const offer = () => page.locator(".start-actions [data-update-offer]");
const panel = () => page.locator("[data-update-panel]");
const stage = () => page.evaluate(async () => (await import("/src/state/updaterStore.ts")).useUpdaterStore.getState().stage);

/** Install a fake desktop host. `offerVersion` null = "you are up to date". */
async function withHost(offerVersion, { holdDownload = false } = {}) {
  await page.evaluate(
    async ({ v, hold }) => {
      const { useUpdaterStore } = await import("/src/state/updaterStore.ts");
      window.__upd = { download: 0, install: 0, release: null };
      useUpdaterStore.getState().setHost({
        isSupported: () => true,
        installSource: () => "windows-installer",
        /* ⚠ 9.9.9 — a version no build will ever be at, so it is always NEWER (probe-updater's note). */
        check: async () => (v ? { version: v, notes: "Fixes.", bytes: null } : null),
        download: async (p) => {
          window.__upd.download++;
          /* ⚠ 4 of 10 BEFORE the hold, so the label has a percentage to show while it waits. */
          if (hold) { p(4, 10); await new Promise((r) => (window.__upd.release = r)); }
          p(10, 10);
        },
        installAndRestart: async () => { window.__upd.install++; },
      });
      await useUpdaterStore.getState().runCheck(Date.now(), true, true);
    },
    { v: offerVersion, hold: holdDownload },
  );
  await page.waitForTimeout(500);
}

/* ── the state it lives in: no document open ───────────────────────────────── */

await page.locator(".dv-default-tab-action").first().click();
await page.waitForTimeout(1500);
d.check(await page.locator(".start-screen").isVisible(), "the start screen is on screen (no document open)");
const newPdf = page.locator(".start-actions button", { hasText: "New PDF" }).first();
d.check((await newPdf.count()) === 1, "…with New PDF… in its action row (the control for 'absent' below)");

/* ── NO OFFER, NO BUTTON ───────────────────────────────────────────────────── */

d.check((await stage()) === "idle", `nothing has been offered yet (${await stage()})`);
d.check((await offer().count()) === 0, "⚠⚠ with no offer there is NO update button — absent, not greyed");
await withHost(null);
d.check((await stage()) === "idle" && (await offer().count()) === 0, "…and a check that finds nothing newer leaves it absent");

/* ── AN OFFER: the button, where it is, what it looks like ─────────────────── */

await withHost("9.9.9");
d.check((await stage()) === "available", `the fake host offered a version (${await stage()})`);
d.check((await offer().count()) === 1 && (await offer().isVisible()), "⚠⚠ an offer puts the update button in the New PDF… / Open… row");
d.check(((await offer().textContent()) ?? "").trim() === "Update to 9.9.9", `…saying what it does and which version — ${JSON.stringify(await offer().textContent())}`);

const look = await page.evaluate(() => {
  const el = document.querySelector(".start-actions [data-update-offer]");
  const row = document.querySelector(".start-actions");
  const recent = document.querySelector(".start-recent");
  if (!el || !row) return null;
  /* ⚠ Tokens are resolved by PAINTING them, not by reading the custom property: `--accent` is
     written as a hex and a computed background comes back as rgb(), so a string compare of the
     two would fail on correct code. */
  const paint = (v) => {
    const s = document.createElement("span");
    s.style.backgroundColor = `var(${v})`;
    document.body.appendChild(s);
    const c = getComputedStyle(s).backgroundColor;
    s.remove();
    return c;
  };
  const b = el.getBoundingClientRect();
  const rr = row.getBoundingClientRect();
  const rec = recent?.getBoundingClientRect();
  const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  const cs = getComputedStyle(el);
  return {
    w: Math.round(b.width), h: Math.round(b.height),
    sameRow: b.top >= rr.top - 1 && b.bottom <= rr.bottom + 1,
    rightOfNew: !rec || b.bottom <= rec.top + 1,
    inViewport: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight,
    onTop: top === el || el.contains(top),
    bg: cs.backgroundColor, fg: cs.color, opacity: cs.opacity, visibility: cs.visibility,
    accent: paint("--accent"), danger: paint("--danger"),
  };
});
d.check(!!look && look.w >= 80 && look.h >= 20, `…with real size (${look?.w}×${look?.h})`);
d.check(!!look?.sameRow && !!look?.rightOfNew, "…inside the Start action row, above the recents");
d.check(!!look?.inViewport, "…inside the window, not pushed off its edge");
d.check(!!look?.onTop, "…and on top, so a click reaches it (elementFromPoint)");
d.check(look?.opacity === "1" && look?.visibility === "visible", `…fully opaque and visible (${look?.opacity}, ${look?.visibility})`);
d.check(/^rgb/.test(look?.accent ?? "") && look?.accent !== look?.danger, `the control: --accent and --danger resolve to different colours (${look?.accent} / ${look?.danger})`);
d.check(look?.bg === look?.accent, `⚠⚠ it is BLUE — its background is the accent (${look?.bg})`);
d.check(look?.bg !== look?.danger && look?.fg !== look?.danger, "…and NOT the danger colour: an update is not a warning");
d.check(look?.fg !== look?.bg, `…with text that is not the same colour as its fill (${look?.fg})`);

/* ── A DOOR onto the one panel — and nothing else ──────────────────────────── */

d.check((await panel().count()) === 0, "the offer did not open the panel by itself (§5: the user picks the moment)");
d.check((await page.locator("[data-update-indicator]").count()) === 1, "the status bar's indicator is still there too — it is all that is left once a document is open");
await offer().click();
await page.waitForTimeout(500);
d.check((await panel().count()) === 1 && (await panel().first().isVisible()), "⚠⚠ clicking it opens the update panel — the same one the status bar opens");
d.check(((await panel().first().textContent()) ?? "").includes("9.9.9"), "…naming the offered version");
d.check((await page.evaluate(() => window.__upd.download)) === 0 && (await page.evaluate(() => window.__upd.install)) === 0, "⚠⚠⚠ and the click itself downloaded NOTHING and installed NOTHING — consent stays in the panel");
await panel().first().getByRole("button", { name: "Later" }).click();
await page.waitForTimeout(300);
d.check((await panel().count()) === 0 && (await offer().count()) === 1, "'Later' closes the panel and the button stays — the offer stands");

/* ── it follows the download ───────────────────────────────────────────────── */

await withHost("9.9.9", { holdDownload: true });
await offer().click();
await page.waitForTimeout(400);
await panel().first().getByRole("button", { name: "Install and restart" }).click();
await page.waitForTimeout(400);
d.check((await stage()) === "downloading", `the download is in flight (${await stage()})`);
d.check(((await offer().textContent()) ?? "").trim() === "Downloading 9.9.9… 40%", `⚠⚠ while it downloads the button says the VERSION and the PERCENT DONE (the owner chose both) — ${JSON.stringify(await offer().textContent().catch(() => null))}`);
const during = await offer().evaluate((el) => { const b = el.getBoundingClientRect(); const row = el.parentElement.getBoundingClientRect(); return { fits: b.right <= row.right + 1, oneLine: b.height < 40 }; });
d.check(during.fits && during.oneLine, "…and the longer label still fits the row on one line");
await page.evaluate(() => window.__upd.release?.());
await page.waitForTimeout(500);
d.check((await stage()) === "ready", `the download finished (${await stage()})`);
d.check(((await offer().textContent()) ?? "").trim() === "Restart to update", `…and then asks for the restart — ${JSON.stringify(await offer().textContent().catch(() => null))}`);
d.check((await page.evaluate(() => window.__upd.install)) === 0, "…which has not happened: the restart is still the panel's second click");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);

/* ── the offer goes, the button goes ───────────────────────────────────────── */

await withHost(null);
d.check((await stage()) === "idle" && (await offer().count()) === 0, "⚠⚠ when there is no longer anything to offer, the button is GONE");
d.check((await newPdf.count()) === 1 && (await newPdf.isVisible()), "…and New PDF… is still there (the row itself did not go)");

d.check(!(await d.error()), `no error banner (${await d.error()})`);

process.exit(await d.report("the start screen's update button — absent without an offer, blue, on top, a door onto the panel"));

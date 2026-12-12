/**
 * PROBE — Redline is OPEN SOURCE from 0.7.5: nothing at start-up, and Help shows the licence.
 *
 * ⛔ Decided 2026-10-20: 0.7.5 ships open source, with the agreement removed (Apache-2.0, decided
 * 2026-10-10 for all three applications). The licence hub's record for Redline is open, so the
 * compiled-in document is the Apache licence and the licensing module draws NO gate.
 *
 * This replaced `probe-agreement.mjs`, which held the AGREEMENT's subtitle ("… · Beta license
 * agreement, text revised …", RULE 81 of 2026-09-14/27) and its acceptance footer. Neither exists
 * for an open product; what a person must see instead is held here, on the real page:
 *   - start-up draws the APPLICATION, with no overlay — even with storage cleared, the state the
 *     agreement used to appear in;
 *   - Help reads "License…" (never the agreement's name), and its dialog is the Apache text with
 *     Save a copy and no acceptance line;
 *   - Help ▸ About has a License row and no Agreement row, and never says "expire";
 *   - Help offers "Open an Issue on GitHub…" AFTER the two private emails, carrying the public
 *     warning as its hover text;
 *   - a real Escape closes both dialogs (the 2026-09-14 Escape defect, kept from the old probe).
 *
 *   node tools/canvas-drive/probe-licence.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

const E = await page.evaluate(async () => {
  const { EULA } = await import("/src/licensing/eula.ts");
  return { kind: EULA.kind ?? null, spdx: EULA.spdx ?? null, product: EULA.product, markdown: EULA.markdown };
});
const V = await page.evaluate(async () => {
  const { VERSION } = await import("/src/version.ts");
  return { display: VERSION.display };
});
d.check(E.kind === "open" && E.spdx === "Apache-2.0", `fixture: the compiled-in document is the open licence (${JSON.stringify({ kind: E.kind, spdx: E.spdx })})`);
d.check(/^\s*Apache License\s+Version 2\.0, January 2004/.test(E.markdown), "fixture: …and its text is the Apache licence");

/* ── start-up — the APPLICATION, with storage cleared (where the agreement used to appear) ── */
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.locator(".menubar").first().waitFor({ state: "visible", timeout: 15_000 });
await page.waitForTimeout(800);
const first = await page.evaluate(() => ({
  overlays: document.querySelectorAll(".lic-overlay").length,
  scroll: document.querySelectorAll(".eula-scroll").length,
  menubar: document.querySelectorAll(".menubar").length,
}));
d.check(first.menubar === 1, `fixture: the application is up after a reload with storage cleared (${JSON.stringify(first)})`);
d.check(first.overlays === 0 && first.scroll === 0, `⛔⛔ start-up shows NOTHING over the application — no agreement, no licence screen (${JSON.stringify(first)})`);

/* ── the Help menu ── */
await page.getByRole("button", { name: "Help", exact: true }).click();
await page.waitForTimeout(400);
const items = await page.evaluate(() =>
  [...document.querySelectorAll(".menu-item")]
    .map((m) => ({ label: m.querySelector(".menu-label")?.textContent?.trim() ?? "", title: m.getAttribute("title") }))
    .filter((x) => x.label),
);
const labels = items.map((i) => i.label);
d.check(labels.length > 5 && labels.includes("Acknowledgements…"), `fixture: the Help menu is open (${labels.join(" | ")})`);
d.check(labels.includes("License…"), `⛔ Help reads "License…" (${labels.join(" | ")})`);
d.check(!labels.some((l) => /End User Licen[cs]e Agreement/.test(l)), "⛔ …and never the agreement's name");
const at = (l) => labels.indexOf(l);
d.check(
  at("Report an Issue…") >= 0 && at("Request a Feature…") >= 0 && at("Open an Issue on GitHub…") > at("Request a Feature…") && at("Request a Feature…") > at("Report an Issue…"),
  `⛔ "Open an Issue on GitHub…" comes AFTER the two private emails (${labels.join(" | ")})`,
);
const gh = items.find((i) => i.label === "Open an Issue on GitHub…");
d.check(/GitHub issues are public and need a GitHub account/.test(gh?.title ?? ""), `⚠ …carrying the public warning as its hover text (${JSON.stringify(gh?.title)})`);

/* ── Help ▸ License… ── */
await page.locator(".menu-item").filter({ has: page.locator(".menu-label", { hasText: /^License…$/ }) }).first().click();
const sub = page.locator(".lic-card .lic-head .lic-quiet").first();
await sub.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
const dlg = await page.evaluate(() => ({
  sub: document.querySelector(".lic-card .lic-head .lic-quiet")?.textContent?.trim() ?? "",
  text: document.querySelector(".lic-card pre.eula-plain")?.textContent ?? "",
  accepted: document.querySelectorAll(".lic-accepted").length,
  save: [...document.querySelectorAll(".lic-card button")].filter((b) => /Save a copy/.test(b.textContent ?? "")).length,
}));
/* SIZE FIRST, then exact. */
d.check(dlg.sub.length > 10, `the subtitle has content — got ${JSON.stringify(dlg.sub)}`);
d.check(dlg.sub === `${E.product} ${V.display} · Apache License 2.0 (Apache-2.0)`, `⛔ the subtitle names the build and the licence — got ${JSON.stringify(dlg.sub)}`);
d.check(dlg.text.trim().length > 10_000 && dlg.text.trim() === E.markdown.trim(), `⛔ the dialog shows the licence text, whole (${dlg.text.length} chars shown)`);
d.check(dlg.accepted === 0, "⛔ …with no acceptance line — there is nothing to accept");
d.check(dlg.save === 1, "…and Save a copy is there");

const before = await page.locator(".lic-overlay").count();
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
const after = await page.locator(".lic-overlay").count();
d.check(before === 1 && after === 0, `⚠⚠ a real Escape closes the License dialog — ${before} open before, ${after} after`);

/* ── Help ▸ About ── */
await page.getByRole("button", { name: "Help", exact: true }).click();
await page.waitForTimeout(400);
await page.locator(".menu-item").filter({ has: page.locator(".menu-label", { hasText: /^About / }) }).first().click();
await page.locator(".lic-ident").first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
const about = await page.evaluate(() => ({
  rows: [...document.querySelectorAll("dt")].map((dt) => [dt.textContent?.trim() ?? "", dt.nextElementSibling?.textContent?.trim() ?? ""]),
  text: document.querySelector(".lic-card")?.textContent ?? "",
}));
const licence = about.rows.filter(([k]) => k === "License");
d.check(about.rows.length >= 3, `fixture: About has its rows (${JSON.stringify(about.rows)})`);
d.check(licence.length === 1 && licence[0][1] === "Apache License 2.0 (Apache-2.0)", `⛔ About has one License row naming Apache-2.0 — got ${JSON.stringify(licence)}`);
d.check(!about.rows.some(([k]) => k === "Agreement"), "⛔ …and no Agreement row");
// ⚠ The empty-subject hole is closed in the SAME expression: the About text must hold its copyright line.
d.check(!/expire|All rights reserved/i.test(about.text) && /Copyright © \d{4} Amalgative LLC/.test(about.text), "⛔ About never says 'expires' or reserves all rights");

const aboutOpen = await page.locator(".lic-overlay").count();
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
const aboutAfter = await page.locator(".lic-overlay").count();
d.check(aboutOpen === 1 && aboutAfter === 0, `⚠⚠ …and About too — ${aboutOpen} open before, ${aboutAfter} after`);

process.exit(await d.report("Open source from 0.7.5: nothing at start-up, Help shows the Apache licence, About names it, GitHub issues come after email, and Escape closes the dialogs"));

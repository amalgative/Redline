/**
 * PROBE — Help ▸ About shows the build's identity line, and until this version is
 * RELEASED its date is the BUILD date, not `releasedOn`'s placeholder.
 *
 * ⚠⚠ **RULE 81: no UI ships without a probe in the same commit.** On 2026-09-14 the
 * owner read About on the dev server as `Amalgative Redline 0.7.0 B1 (012cae9+,
 * 2026-08-18)` and asked whether it was right. It was not: 2026-08-18 is
 * `version.json`'s PLACEHOLDER `releasedOn` — 0.7.0 B1 has never been released —
 * and the owner chose the build date until a release. `releaseFacts` (releasePlan.mjs)
 * decides it; `releasePlan.test.ts` tests that rule. This proves the DIALOG shows it.
 *
 * ⚠⚠ AND THE DIALOG'S DATE ROWS, since 2026-09-14. It said "Released 2026-08-18" — the
 * placeholder — and was out of reach, being VENDORED. The licence hub fixed it
 * (amalgative-support 1b2710a: `builtOn`/`isReleased`, "Built"), Redline synced the
 * module and supplies both facts from `VERSION`, so the row now reads "Built <day>"
 * for an unreleased build. Once released the owner chose BOTH dates when they differ
 * ("Show both, all apps"). Both halves are checked below, against VERSION's facts.
 *
 *   node tools/canvas-drive/probe-about.mjs   (see README.md for setup)
 */
import { open } from "./drive.mjs";

const d = await open();
const { page } = d;

const V = await page.evaluate(async () => {
  const { VERSION } = await import("/src/version.ts");
  return { full: VERSION.full, releasedOn: VERSION.releasedOn, display: VERSION.display, commit: VERSION.commit };
});

await page.getByRole("button", { name: "Help", exact: true }).click();
await page.waitForTimeout(400);
const row = page
  .locator(".menu-item")
  .filter({ has: page.locator(".menu-label", { hasText: /^About / }) })
  .first();
d.check((await row.count()) === 1, "Help ▸ About … is on the menu");
await row.click();

const ident = page.locator(".lic-ident").first();
await ident.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
d.check(await ident.isVisible(), "the About dialog shows the identity line");
const text = ((await ident.textContent()) ?? "").trim();

/* SIZE FIRST, and the positive half every other check below leans on. */
d.check(text.length > 20, `the identity line has content — got ${JSON.stringify(text)}`);
d.check(text === V.full, `the dialog shows VERSION.full exactly — dialog ${JSON.stringify(text)}, VERSION ${JSON.stringify(V.full)}`);
d.check(
  new RegExp(`^Amalgative Redline ${V.display.replace(/\./g, "\\.")} \\(${V.commit}\\+?, (built )?\\d{4}-\\d{2}-\\d{2}\\)$`).test(text),
  `the line has the shape "<product> <version> (<commit>[+], [built ]<date>)" — got ${JSON.stringify(text)}`,
);
/* ── which date, decided from VERSION's own facts rather than a fixture ──
 * ⚠ This probe first assumed 0.7.0 B1 was unreleased, and went stale the day B1
 * shipped. The expected rows are now derived here, independently of
 * `buildDateRows` (licence/src/core/gate.ts), from the owner's rule of 2026-09-14:
 * an unreleased build shows "Built"; a released one shows "Released", and ALSO
 * "Built" when the build was made on another day ("Show both, all apps"). */
const facts = await page.evaluate(async () => {
  const { VERSION } = await import("/src/version.ts");
  return { builtOn: VERSION.builtOn, isReleased: VERSION.isReleased, releasedOn: VERSION.releasedOn };
});
d.check(typeof facts.isReleased === "boolean" && /^\d{4}-\d{2}-\d{2}$/.test(facts.builtOn ?? ""), `fixture: VERSION carries isReleased (${facts.isReleased}) and builtOn (${facts.builtOn})`);
const expected = facts.isReleased
  ? [["Released", facts.releasedOn], ...(facts.builtOn !== facts.releasedOn ? [["Built", facts.builtOn]] : [])]
  : [["Built", facts.builtOn]];

d.check(
  text.endsWith(facts.isReleased ? `, ${facts.releasedOn})` : `, built ${facts.builtOn})`),
  `⚠⚠ the identity line's date is ${facts.isReleased ? `the release date ${facts.releasedOn}` : `the BUILD date ${facts.builtOn}`} — got ${JSON.stringify(text)}`,
);

const rows = await page.evaluate(() =>
  [...document.querySelectorAll("dt")].map((dt) => [dt.textContent?.trim() ?? "", dt.nextElementSibling?.textContent?.trim() ?? ""]),
);
d.check(rows.length > 0, `fixture: the About dialog has label/value rows (${rows.length})`);
const dateRows = rows.filter(([k]) => k === "Released" || k === "Built");
d.check(
  JSON.stringify(dateRows) === JSON.stringify(expected),
  `⚠⚠⚠ the date rows are exactly ${JSON.stringify(expected)} — got ${JSON.stringify(dateRows)} (all rows ${JSON.stringify(rows)})`,
);

process.exit(await d.report("About shows the build identity and its Released/Built date rows"));

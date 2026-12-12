/**
 * PROBE — the dev server is a real `dev` channel for PANELS: planned panels honest,
 * and the Huddles panel (id `collaboration`) visible and ENABLED.
 *
 * ⚠⚠ **RULE 81: no UI ships without a probe in the same commit.** On 2026-09-13
 * the owner deferred Collaboration ("not active in 1.0, defer to 1.1 or later")
 * and chose to make the dev server a real `dev` channel. Until then the dev
 * server gated panels against `version.json`'s `"beta"` — so `stage.ts`'s
 * *"planned: visible in dev only"* could not happen anywhere, and a panel could
 * not be hidden from testers while staying usable to whoever builds it.
 *
 * ⚠⚠ **H1.9 (owner, 2026-09-23) TOOK `deferred` OFF COLLABORATION, AND IT WAS THE ONLY
 * DEFERRED PANEL.** It is now the **Huddles** panel, `stage: "preview"` — visible and
 * enabled in dev and beta, hidden in release — shipping in 0.7.3. So every clause here
 * that asserted "Collaboration is deferred" lost its subject and was REMOVED rather than
 * left to pass over nothing. ▶ **The deferred rule is now covered ONLY by the unit test's
 * synthetic panel** (`src/ui/panels/activityPanels.test.ts`, `syntheticDeferred`), and
 * that is not a gap this probe could fill: on the DEV channel a deferred panel is, by
 * design, indistinguishable on screen from the same panel without the field — both are
 * visible and enabled — and the rule only acts on beta, rc and release, which a dev
 * server cannot be. A synthetic deferred panel driven here would render identically
 * with and without the rule, i.e. a check that cannot fail. This probe asserts instead
 * that the register really has NO deferred panel, so the moment one returns it goes red
 * and asks for its dev-half clause back.
 *
 * ## ⚠⚠⚠ WHAT THIS PROBE CAN AND CANNOT SEE
 *
 * It drives the DEV SERVER, where `import.meta.env.DEV` is true. So it proves the
 * dev half: the channel switch took, a planned panel shows as disabled, and Huddles
 * is usable. **It cannot see a packaged beta or release build** — that half is
 * `src/ui/panels/activityPanels.test.ts`, which tests every channel explicitly.
 *
 * ## ⚠⚠⚠ THE DISCRIMINATOR IS DERIVED FROM THE REGISTER, AND IT USED TO BE TWO IDS
 *
 * It was `3D Model` and `Palettes`, named as literals: both `planned`, so both
 * HIDDEN when the dev server gated as beta and VISIBLE-AND-DISABLED once it
 * gated as dev. A probe that only checked Collaboration would pass whether or
 * not the switch happened, because Collaboration was enabled on `dev` and on the
 * old `beta` alike.
 *
 * ⚠⚠ **Palettes was BUILT on 2026-09-20** and 3D Model on 2026-09-19 — both `preview`
 * now — so two hardcoded ids was a discriminator with an expiry date nobody was
 * watching, and the honest replacement is **not a looser assertion**.
 *
 * ▶ **The instrument asks the register the question directly**: which panels does this
 * build show on `dev` that it would NOT show on `beta`, and which are enabled on one and
 * not the other? That set is what "the dev server is a dev channel" MEANS, and it
 * survives any panel changing stage. The loops over it are kept exactly as they were.
 *
 * ## ⚠⚠⚠ ON THIS TREE THAT SET IS EMPTY — SO THE PROBE SUPPLIES A SUBJECT, THE UNIT TEST'S WAY
 *
 * With Collaboration no longer deferred and no panel `planned` or `internal`, a `dev`
 * rail and a `beta` rail are IDENTICAL: nothing on screen distinguishes the two
 * channels, and the size-first check below would have failed (correctly — at zero
 * nothing can tell them apart). The previous header said what the answer must be: *"a
 * REPLACEMENT INSTRUMENT … NOT a relaxed assertion."*
 * ▶ **The replacement is a synthetic PLANNED panel in the RUNNING APP**: this probe sets
 * Palettes' `stage` to `planned` on the live register object the rail renders from
 * (this headless page only — no file under `src/` is touched, nothing HMRs), makes the
 * rail re-render, and reads the DOM. On `dev` a planned panel is on the rail and
 * DISABLED; on `beta` it would be HIDDEN — so the rail showing it disabled is a real
 * observation that the running app gates panels as `dev`. It is the same subject the
 * unit test uses (`{ ...byId("color-palettes"), stage: "planned" }`). The stage is
 * restored afterwards and the restore is asserted.
 * ⚠ It counts toward the size-first check only if the mutation REACHED the rail — a
 * mutation that missed the app's module instance must not be credited as a subject.
 *
 * ⚠⚠ **And it asserts the SIZE of the discriminator FIRST.** An empty set makes every
 * comparison pass over nothing — the vacuity shape CLAUDE.md records two same-day
 * instances of, both written by somebody being careful.
 *
 * ⚠ And the switch must be PANEL-ONLY: licensing still reads `VERSION.channel`,
 * because the expiry and EULA probes run on this same dev server.
 *
 *   node tools/canvas-drive/probe-panelchannel.mjs   (see README.md for setup)
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { menuRowDisabled, open } from "./drive.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const d = await open();
const { page } = d;

/* ── the channels, read from the running app rather than assumed ─────────── */

const channels = await page.evaluate(async () => {
  const { panelChannel } = await import("/src/ui/panels/activityPanels.ts");
  const { VERSION } = await import("/src/version.ts");
  return { panel: panelChannel(), version: VERSION.channel };
});
d.check(channels.panel === "dev", `⚠⚠⚠ the dev server gates PANELS as "dev" — got ${JSON.stringify(channels.panel)}`);
d.check(
  channels.version === "beta",
  `…and licensing still sees VERSION.channel "beta", untouched — got ${JSON.stringify(channels.version)}`,
);

/* ── the rail ─────────────────────────────────────────────────────────────── */

const rail = page.getByRole("toolbar").filter({ has: page.getByRole("button", { name: "Pages", exact: true }) }).first();
d.check((await rail.count()) > 0, "the activity rail is on screen");
const railButton = (label) => rail.getByRole("button", { name: label, exact: true }).first();
const disabledOf = async (loc) => ((await loc.count()) ? await loc.getAttribute("aria-disabled") : null);

/* ⚠ The control: a shipped panel is present and enabled, so an empty or
   mis-scoped rail cannot pass the checks below by returning nothing. */
d.check((await railButton("Pages").count()) === 1, "the control — Pages is on the rail");
d.check((await disabledOf(railButton("Pages"))) === "false", "…and enabled");

d.check((await railButton("Huddles").count()) === 1, "Huddles is on the rail in the dev server");
d.check((await disabledOf(railButton("Huddles"))) === "false", "…and ENABLED — `preview`, not deferred, since H1.9");
d.check((await railButton("Collaboration").count()) === 0, "…and the old label \"Collaboration\" is gone from the rail");

/* ── the deferred rule has no live subject — asserted, not just said ──────── */

const reg = await page.evaluate(async () => {
  const m = await import("/src/ui/panels/activityPanels.ts");
  const h = m.ACTIVITY_PANELS.find((p) => p.id === "collaboration");
  return {
    deferred: m.ACTIVITY_PANELS.filter((p) => p.deferred).map((p) => p.label),
    huddles: h ? { label: h.label, stage: h.stage, deferred: h.deferred ?? null } : null,
  };
});
d.check(
  reg.deferred.length === 0,
  `NO panel in the register is deferred — ${JSON.stringify(reg.deferred)}. If one returns, this probe needs its ` +
    `dev-half clause back (visible AND enabled in the dev server), and this header's claim is false.`,
);
d.check(
  reg.huddles?.label === "Huddles" && reg.huddles.stage === "preview" && reg.huddles.deferred === null,
  `the Huddles panel (id \`collaboration\`) is \`preview\` with no \`deferred\` — ${JSON.stringify(reg.huddles)}`,
);
/* ⚠ The pointer in the header, checked: the unit test must still BUILD a synthetic deferred
   panel. Matches a construction (a spread of a register entry with `deferred:` set), not a
   mention — a mention in prose would satisfy a looser pattern. */
const unit = readFileSync(join(ROOT, "src/ui/panels/activityPanels.test.ts"), "utf8");
d.check(
  /\{\s*\.\.\.byId\([^)]*\),\s*deferred:\s*"[^"]+"\s*\}/.test(unit),
  "…and the deferred rule is still exercised by the unit test's SYNTHETIC deferred panel (activityPanels.test.ts)",
);

/* ── THE DISCRIMINATOR, derived from the register in the running app ─────────
 *
 * ⚠ Computed in the page, not here: a list copied into this file is the thing
 * that just expired. `isPanelVisible`/`isPanelEnabled` are the same functions
 * the rail renders through, so what differs between the two channels is what the
 * register says differs — and the DOM below is the independent reader. */
const diff = await page.evaluate(async () => {
  const m = await import("/src/ui/panels/activityPanels.ts");
  const at = (ch) =>
    /* ⚠ `true`: "beta" here means a PACKAGED beta — the desktop app. This page is a plain
       browser, and without it the browser-only rule below would leak into this set. */
    new Map(m.ACTIVITY_PANELS.filter((p) => m.isPanelVisible(p, ch, true)).map((p) => [p.label, m.isPanelEnabled(p, ch, true)]));
  const dev = at("dev");
  const beta = at("beta");
  const out = { devOnly: [], enabledDiff: [], devVisible: [...dev.keys()], devDisabled: [] };
  for (const [label, enabled] of dev) {
    if (!beta.has(label)) out.devOnly.push(label);
    else if (beta.get(label) !== enabled) out.enabledDiff.push(label);
    if (!enabled) out.devDisabled.push(label);
  }
  return out;
});
d.check(diff.devVisible.length > 10, `the register itself parsed — ${diff.devVisible.length} panels visible in dev`);

for (const label of diff.devOnly) {
  d.check(
    (await railButton(label).count()) === 1,
    `⚠⚠⚠ THE DISCRIMINATOR — ${label} is on the rail in the dev server and would be HIDDEN on beta`,
  );
}
for (const label of diff.devDisabled) {
  d.check((await disabledOf(railButton(label))) === "true", `…and ${label} is DISABLED, because it is not built`);
}
/* ⚠⚠ **NO CONVERSE CHECK, AND THAT IS MEASURED RATHER THAN OMITTED.** The
   obvious pair — "a panel HIDDEN in dev is not on the rail" — is EMPTY BY
   CONSTRUCTION here: `stage.ts`'s `visible()` returns true for every stage when
   the channel is `dev` (*"a developer still sees the whole roadmap on the
   rail"*), so the set it would iterate can never have a member and the loop
   would report a clean run over nothing. A vacuous loop looks like coverage.
   ▶ The beta half — what a packaged build HIDES — is
   `src/ui/panels/activityPanels.test.ts`, which tests every channel explicitly
   and cannot be driven from a dev server at all. */
d.check(
  diff.devVisible.length === (await page.evaluate(async () =>
    (await import("/src/ui/panels/activityPanels.ts")).ACTIVITY_PANELS.length)),
  `every registered panel is visible in dev — ${diff.devVisible.length}, which is why there is no converse check`,
);

/* ⚠ Former discriminators, kept as CONTROLS rather than deleted: 3D Model is `preview`
   since the Model view was built (2026-09-19), Palettes since 2026-09-20 — so both must
   be visible and ENABLED. These are the assertions that would fail if somebody put
   either back to `planned` while this file still described it as built. The owner
   found Palettes missing on the dev server before `next/0.8.0` merged. */
d.check((await railButton("3D Model").count()) === 1, "3D Model is on the rail");
d.check((await disabledOf(railButton("3D Model"))) === "false", "…and ENABLED — it is `preview` now, not `planned`; see probe-model3d.mjs");
d.check((await railButton("Palettes").count()) === 1, "Palettes is on the rail");
d.check((await disabledOf(railButton("Palettes"))) === "false", "…and ENABLED — it is `preview`, not `planned`");

/* ⚠⚠ When the register has NO disabled panel (every non-shipped panel is `preview` on
   this tree), the rail must show zero disabled panel buttons — the DOM agreeing with
   the register, before the synthetic subject below adds one. */
if (diff.devDisabled.length === 0) {
  const railDisabled = await rail.locator('button[aria-disabled="true"]').count();
  d.check(
    railDisabled === 0,
    `the register says NO panel is disabled on dev, and the rail agrees — ${railDisabled} disabled button(s) on screen`,
  );
}

/* ── THE SYNTHETIC PLANNED PANEL, in the running app ─────────────────────────
 *
 * ⚠⚠ The module instance MUST be the rail's. Vite serves a module that has been
 * HMR-updated under `?t=<stamp>`, and a plain `import("/src/…/activityPanels.ts")`
 * would then be a SECOND instance whose objects the rail never reads — the mutation
 * would miss and the DOM check would fail looking like a product defect. So the URL is
 * read from the transformed `ActivityBar.tsx` the dev server serves: what the rail
 * imports. And the DOM check below is what decides whether it reached. */
const SUBJECT = "Palettes";
const setStage = (stage) =>
  page.evaluate(async ({ label, stage }) => {
    const src = await (await fetch("/src/ui/panels/ActivityBar.tsx")).text();
    const url = /from\s+"(\/src\/ui\/panels\/activityPanels\.ts[^"]*)"/.exec(src)?.[1] ?? "/src/ui/panels/activityPanels.ts";
    const m = await import(url);
    const p = m.ACTIVITY_PANELS.find((x) => x.label === label);
    if (!p) return null;
    p.stage = stage;
    return { url, dev: [m.isPanelVisible(p, "dev"), m.isPanelEnabled(p, "dev")], beta: m.isPanelVisible(p, "beta") };
  }, { label: SUBJECT, stage });
/** The rail re-reads panel state on `layout:changed`; opening and closing Pages emits it. */
const rerender = async () => {
  for (let i = 0; i < 2; i++) {
    await railButton("Pages").click();
    await page.waitForTimeout(400);
  }
};

let reached = false;
const planned = await setStage("planned");
try {
  d.check(!!planned, `the synthetic subject exists in the register — ${SUBJECT}`);
  /* In the register's own terms, first: on dev visible-and-disabled, on beta HIDDEN.
     That is what makes it a discriminator at all. */
  d.check(
    !!planned && planned.dev[0] === true && planned.dev[1] === false && planned.beta === false,
    `a PLANNED ${SUBJECT} is visible-but-disabled on dev and HIDDEN on beta, by the register — ${JSON.stringify(planned)}`,
  );
  await rerender();
  const onRail = (await railButton(SUBJECT).count()) === 1;
  const disabled = (await disabledOf(railButton(SUBJECT))) === "true";
  reached = onRail && disabled;
  d.check(
    reached,
    `⚠⚠⚠ THE DISCRIMINATOR, ON SCREEN — a planned ${SUBJECT} is on the rail and DISABLED (on beta it would be ` +
      `gone), so the running app gates panels as dev. on rail: ${onRail}, aria-disabled: ${await disabledOf(railButton(SUBJECT))}. ` +
      `If this fails, first check the mutation reached the rail's module (${planned?.url}).`,
  );

  /**
   * A disabled button must do nothing.
   * ⚠⚠ **NOT read off `aria-pressed`**, which the old version of this clause did:
   * `ActivityBar.tsx` computes it as `isPanelEnabled(it) && isPanelOpen(…)`, so for a
   * disabled panel it is `false` WHETHER OR NOT THE PANEL OPENED — a check that could
   * not fail. Read the PANEL itself: Palettes' own controls (`pal-target-*`) in the
   * dock. The control that this marker can see an open Palettes is after the restore.
   */
  if (reached) {
    const marker = page.locator('[data-testid^="pal-target-"]');
    const before = await marker.count();
    await railButton(SUBJECT).click({ force: true });
    await page.waitForTimeout(600);
    const after = await marker.count();
    d.check(before === 0 && after === 0, `clicking the disabled ${SUBJECT} opens nothing — its panel's controls on screen: ${before} → ${after}`);
  }

  /* The Window menu reads the same gate — its rows are rebuilt on every render. */
  await page.getByRole("button", { name: "Window", exact: true }).click();
  await page.waitForTimeout(400);
  await page.locator(".menu-parent").filter({ has: page.locator(".menu-label", { hasText: /^Panels$/ }) }).first().hover();
  await page.waitForTimeout(350);
  const plannedRow = page.locator(".menu-submenu .menu-item").filter({ has: page.locator(".menu-label", { hasText: new RegExp(`^${SUBJECT}$`) }) }).first();
  d.check((await plannedRow.count()) === 1 && (await menuRowDisabled(plannedRow)),
    `…and Window ▸ Panels lists the planned ${SUBJECT} DISABLED, matching the rail`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
} finally {
  await setStage("preview");
}
await rerender();
d.check((await disabledOf(railButton(SUBJECT))) === "false", `the synthetic stage is RESTORED — ${SUBJECT} is enabled on the rail again`);
/* ⚠ The CONTROL for "opens nothing": enabled again, the same click must open the panel and
   the same marker must see it — otherwise "0 controls on screen" above proved nothing. */
{
  const marker = page.locator('[data-testid^="pal-target-"]');
  await railButton(SUBJECT).click();
  await marker.first().waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
  const shown = await marker.count();
  d.check(shown > 0, `the control — enabled, the same click OPENS ${SUBJECT} and the marker sees it (${shown} controls)`);
  if (shown > 0) {
    await railButton(SUBJECT).click();
    await page.waitForTimeout(500);
  }
}

/**
 * ⚠⚠⚠ **SIZE FIRST — over what was actually OBSERVED.** The register-derived set, plus
 * the synthetic subject only if its mutation reached the rail. At zero, nothing above
 * can tell the two channels apart.
 */
const subjects = diff.devOnly.length + diff.enabledDiff.length + (reached ? 1 : 0);
d.check(
  subjects > 0,
  `⚠⚠⚠ THE DISCRIMINATOR IS NON-EMPTY — ${diff.devOnly.length} panel(s) from the register shown on dev and hidden on beta ` +
    `(${diff.devOnly.join(", ") || "none"}), ${diff.enabledDiff.length} enabled on one and not the other, ` +
    `${reached ? 1 : 0} synthetic planned panel observed on the rail. At ZERO nothing here can tell the two channels ` +
    `apart, and the answer is a REPLACEMENT INSTRUMENT, NOT a relaxed assertion.`,
);

/* ── ⚠⚠ the BROWSER build hides Huddles and the Plan Room (owner, 2026-09-23) ──────────────
 *
 * An https page cannot reach the http:// server on a firm's network they live on, so the web
 * build (redline.amalgative.com, beta) does not show them. ⚠ This page IS a browser — so the
 * half a dev server can prove is that the rule does NOT act here: both panels stay on the
 * rail, or their probes lose them. The web-beta half is asked of the register in this page
 * and asserted per channel in `activityPanels.test.ts`. */
const web = await page.evaluate(async () => {
  const m = await import("/src/ui/panels/activityPanels.ts");
  return {
    hiddenOnWebBeta: m.ACTIVITY_PANELS.filter((p) => m.isPanelVisible(p, "beta", true) && !m.isPanelVisible(p, "beta", false)).map((p) => p.label),
    desktopHere: m.isDesktopHost(),
  };
});
d.check(!web.desktopHere, "setup: this page is a plain browser, not the desktop app");
d.check(
  JSON.stringify(web.hiddenOnWebBeta) === JSON.stringify(["Huddles", "Plan Room"]),
  `⚠⚠ the web beta hides exactly Huddles and the Plan Room — ${JSON.stringify(web.hiddenOnWebBeta)}`,
);
for (const label of ["Huddles", "Plan Room"]) {
  d.check(
    (await railButton(label).count()) === 1 && (await disabledOf(railButton(label))) === "false",
    `⚠⚠ …and ${label} is still on the rail and ENABLED in the dev server, a browser too — the rule never acts on dev`,
  );
}

/* ── the Window menu reads the same gate ─────────────────────────────────── */

await page.getByRole("button", { name: "Window", exact: true }).click();
await page.waitForTimeout(400);
await page
  .locator(".menu-parent")
  .filter({ has: page.locator(".menu-label", { hasText: /^Panels$/ }) })
  .first()
  .hover();
await page.waitForTimeout(350);
const menuRow = (label) =>
  page
    .locator(".menu-submenu .menu-item")
    .filter({ has: page.locator(".menu-label", { hasText: new RegExp(`^${label}$`) }) })
    .first();

d.check((await menuRow("Huddles").count()) === 1, "Window ▸ Panels lists Huddles");
d.check(!(await menuRowDisabled(menuRow("Huddles"))), "…enabled, matching the rail");
d.check((await menuRow("Collaboration").count()) === 0, "…and no row still says \"Collaboration\"");
d.check((await menuRow("3D Model").count()) === 1, "Window ▸ Panels lists 3D Model");
d.check(!(await menuRowDisabled(menuRow("3D Model"))), "…enabled, matching the rail");
d.check((await menuRow("Palettes").count()) === 1, "Window ▸ Panels lists Palettes");
d.check(!(await menuRowDisabled(menuRow("Palettes"))), "…enabled again after the restore, matching the rail");
for (const label of diff.devOnly) {
  d.check((await menuRow(label).count()) === 1, `Window ▸ Panels lists ${label} in the dev server`);
}
for (const label of diff.devDisabled) {
  /* ⚠ The class, not `isDisabled()` — this probe's first run failed exactly here,
     which is how the trap in `drive.mjs` (`menuRowDisabled`) was found a third time. */
  if (await menuRow(label).count()) d.check(await menuRowDisabled(menuRow(label)), `…${label} is disabled`);
}

/* ── and Huddles actually opens, which "enabled" only claims ─────────────── */

const huddlesRow = menuRow("Huddles");
if ((await huddlesRow.count()) && !(await menuRowDisabled(huddlesRow))) {
  /* ⚠ The row TOGGLES the panel; it must be closed first or the click closes it. */
  const wasOpen = await page.locator('[data-testid="huddles-panel"]').first().isVisible().catch(() => false);
  d.check(!wasOpen, "the Huddles panel is closed before the menu click");
  await huddlesRow.click();
  const panel = page.locator('[data-testid="huddles-panel"]').first();
  await panel.waitFor({ state: "visible", timeout: 15_000 }).catch(() => {});
  d.check(await panel.isVisible(), "the Huddles panel OPENS in the dev server");
}

process.exit(await d.report("the dev server is a dev channel for panels — Huddles enabled, planned panels honest"));

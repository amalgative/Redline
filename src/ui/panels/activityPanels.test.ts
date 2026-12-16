import test from "node:test";
import assert from "node:assert/strict";
import { ACTIVITY_PANELS, effectiveStage, isPanelEnabled, isPanelVisible } from "./activityPanels.ts";
import type { Channel } from "../../licensing/core/types.ts";

/**
 * The panel stage gate on EVERY channel — and the deferred rule the owner asked
 * for on 2026-09-13: collaboration is not active in 1.0 and moves to 1.1 or later.
 *
 * ⚠⚠ **NO ASSERTION ON `isPanelPreview`, AND THAT IS A FINDING, NOT A GAP IN
 * THIS FILE.** Measured 2026-09-13: it has NO caller anywhere in `src/` — no UI
 * renders a "Preview" badge at all, whatever `stage.ts` says preview carries.
 * Asserting it here made it the one symbol `doorCensus` newly counted as
 * reachable only from tests (54 → 55), which was the census reporting truthfully
 * on a function with no door. Left as found; recorded in HANDOFF.
 *
 * ⚠ Unit tests run under node, where `import.meta.env` is undefined, so
 * `panelChannel()` resolves to `VERSION.channel` here. Every assertion below
 * passes the channel EXPLICITLY; the dev-server half is `probe-panelchannel.mjs`.
 */

const CHANNELS: Channel[] = ["dev", "beta", "rc", "release"];
const byId = (id: string) => {
  const p = ACTIVITY_PANELS.find((x) => x.id === id);
  assert.ok(p, `no activity panel "${id}" — did it get renamed?`);
  return p;
};

/* ⚠⚠ H1.9 (2026-09-23) took `deferred` OFF Collaboration — now the Huddles panel, shipping
   in 0.7.3 — and it was the only deferred panel. The rule is not dropped with it: like the
   planned rule below, it now runs over a SYNTHETIC deferred panel, so it can never be
   about nothing. */
const syntheticDeferred = { ...byId("collaboration"), stage: "preview" as const, deferred: "9.9", reason: "deferred" };

test("⚠⚠⚠ a deferred panel is usable in DEV and hidden on beta, rc and release", () => {
  assert.equal(isPanelVisible(syntheticDeferred, "dev"), true, "hidden in the dev server — the deferred work and its probes lose it");
  assert.equal(isPanelEnabled(syntheticDeferred, "dev"), true, "visible but unclickable in dev — `planned` semantics leaked in");
  for (const ch of ["beta", "rc", "release"] as Channel[]) {
    assert.equal(isPanelVisible(syntheticDeferred, ch), false, `⚠⚠⚠ a deferred panel is VISIBLE on ${ch}`);
    assert.equal(isPanelEnabled(syntheticDeferred, ch), false, `a deferred panel is enabled on ${ch}`);
  }
});

test("⚠⚠ the Collaboration panel (id `collaboration`) is visible on both web and desktop", () => {
  const collab = byId("collaboration");
  assert.equal(collab.label, "Collaboration");
  assert.equal(collab.deferred, undefined, "still deferred — testers would not see Collaboration");
  assert.equal(collab.desktopOnly, undefined, "Collaboration must be visible in the browser build as well as desktop");
  for (const ch of CHANNELS) {
    assert.equal(isPanelVisible(collab, ch, false), true, `Collaboration hidden in browser on ${ch}`);
    assert.equal(isPanelEnabled(collab, ch, false), true, `Collaboration disabled in browser on ${ch}`);
    assert.equal(isPanelVisible(collab, ch, true), true, `Collaboration hidden on desktop on ${ch}`);
    assert.equal(isPanelEnabled(collab, ch, true), true, `Collaboration disabled on desktop on ${ch}`);
  }
});

test("⚠⚠ the rule is DEFERRED-only — a preview panel without it still shows in beta", () => {
  /* The control. A "fix" that hid every preview panel from beta would pass the
     test above and silently change what testers get for every other preview. */
  const synthetic = { ...byId("collaboration"), stage: "preview" as const, deferred: undefined, desktopOnly: undefined, reason: "preview" };
  assert.equal(effectiveStage(synthetic, "beta"), "preview");
  assert.equal(isPanelVisible(synthetic, "beta"), true, "a plain preview panel is hidden on beta — the deferred rule is too broad");
  assert.equal(isPanelVisible(synthetic, "release"), false, "a preview panel shows in release — the vendored rule changed");
});

test("⚠ planned panels: visible-but-disabled in dev, hidden everywhere else — what stage.ts says", () => {
  /* ⚠ Real planned panels, PLUS a synthetic one: no panel is planned today, and a
     loop over only the real ones would pass over nothing. */
  const synthetic = { ...byId("color-palettes"), stage: "planned" as const, deferred: undefined };
  const planned = [...ACTIVITY_PANELS.filter((x) => x.stage === "planned" && !x.deferred), synthetic];
  assert.ok(planned.length > 0);
  for (const p of planned) {
    assert.equal(isPanelVisible(p, "dev"), true, `${p.id} hidden in dev — "the inventory stays honest" is false`);
    assert.equal(isPanelEnabled(p, "dev"), false, `${p.id} clickable in dev though it is not built`);
    for (const ch of ["beta", "rc", "release"] as Channel[]) assert.equal(isPanelVisible(p, ch), false, `${p.id} visible on ${ch}`);
  }
});

test("⚠ shipped panels are visible and enabled on every channel (respecting desktopOnly)", () => {
  for (const p of ACTIVITY_PANELS.filter((x) => x.stage === "shipped" && !x.desktopOnly)) {
    for (const ch of CHANNELS) {
      assert.equal(isPanelEnabled(p, ch, false), true, `${p.id} (shipped) not enabled in browser on ${ch}`);
    }
  }
  for (const p of ACTIVITY_PANELS.filter((x) => x.stage === "shipped" && x.desktopOnly)) {
    for (const ch of CHANNELS) {
      assert.equal(isPanelEnabled(p, ch, true), true, `${p.id} (shipped, desktopOnly) not enabled on desktop on ${ch}`);
    }
  }
});

/*
 * ⚠⚠ NO TEST HERE FOR THE POINT-FREE FILTER TRAP — AND THAT IS MEASURED, NOT
 * AN OMISSION. `ACTIVITY_PANELS.filter(isPanelVisible)` passes the array INDEX
 * as `channel`. A test comparing `visiblePanels()` with an explicit beta filter
 * was written, then mutation-tested on 2026-09-13 with the bug reintroduced —
 * and it PASSED: with no non-deferred `preview` panel, a garbage channel hides
 * exactly what `beta` hides, so the two sets are identical either way. A vacuous
 * test looks like coverage, so it was deleted.
 * ▶ The real guard is the compiler: the same mutation fails `tsc` with TS2769
 * ("No overload matches this call") — in `npm run build`, and in `npm test`'s
 * `tsc -p tsconfig.test.json`, because this file imports the module.
 */

/* ⚠ Verify the `desktopOnly` visibility rule over a synthetic panel so the guard stays live
   now that Collaboration is enabled on both web and desktop builds. */
test("⚠⚠ desktop-only panels: hidden in the BROWSER build on beta, rc and release — shown in the desktop app and in dev", () => {
  const syntheticDesktop = {
    ...byId("collaboration"),
    id: "collaboration" as const,
    desktopOnly: "synthetic desktop-only control",
  };
  assert.equal(isPanelVisible(syntheticDesktop, "dev", false), true, "hidden in the dev server — its probes lose it");
  assert.equal(isPanelEnabled(syntheticDesktop, "dev", false), true, "unclickable in the dev server");
  assert.equal(isPanelVisible(syntheticDesktop, "beta", false), false, "⚠⚠ desktopOnly VISIBLE in the browser beta");
  assert.equal(isPanelEnabled(syntheticDesktop, "beta", false), false, "desktopOnly enabled in the browser beta");
  assert.equal(isPanelVisible(syntheticDesktop, "beta", true), true, "⚠⚠ desktopOnly HIDDEN in the desktop beta — the rule is too broad");
  for (const ch of ["rc", "release"] as Channel[]) assert.equal(isPanelVisible(syntheticDesktop, ch, false), false, `desktopOnly visible in the browser on ${ch}`);
  /* The control: a shipped panel without the field is untouched by the host. */
  assert.equal(isPanelVisible(byId("pages"), "beta", false), true, "a plain panel vanished from the browser build — the rule is not scoped to the field");
});

#!/usr/bin/env node
/**
 * The COMMAND census — what a user or an assistant can actually invoke.
 *
 * ⚠⚠ **THIS IS NOT `tools/surface.mjs`, AND THE DIFFERENCE MATTERS.** That file
 * emits `{panels, tools, formats}` as sorted ids and exists for ONE reader:
 * `release.mjs`, which refuses a patch release that moves the public surface.
 * It is a release gate, deliberately coarse. This file exists to answer a
 * different question — *what can this app do, against what Bluebeam Revu and
 * Acrobat Pro do* — and needs titles, kinds, descriptions and shipped-ness.
 * Two censuses, two readers; neither is a substitute for the other.
 *
 * Usage:  node tools/command-census.mjs        (writes command-census.json)
 *
 * ⚠ The action list is taken from the LIVE REGISTRY — `registerConductorActions()`
 * then `conductor.list()` — not from a source scan. A regex over `actions.ts`
 * would have counted the same names right up until one stopped registering.
 *
 * ⚠⚠ **THE FLOORS BELOW ARE LOAD-BEARING AND THEY MEASURE WHAT WAS REACHED.**
 * A census WRITES rather than asserts, so it cannot fail — it can only produce
 * a confident file about nothing. If an import goes empty, a store changes
 * shape, or `registerConductorActions()` quietly stops registering, every count
 * here goes to zero and the document generated from it would read "Redline does
 * not have this" for the entire product. ⚠ They are floors under what the
 * reader REACHES, never under work REMAINING: a threshold measuring what is
 * left is crossed by success and goes quiet at exactly the wrong moment.
 * (Raised by the Amalgative Draft session, 2026-08-30, whose own census carries
 * one; the caveat is theirs too.)
 */
import { writeFileSync } from "node:fs";
import { conductor } from "../src/engine/conductor/conductor.ts";
import { registerConductorActions } from "../src/engine/conductor/actions.ts";
import { TOOL_GROUPS, isEnabled } from "../src/ui/toolList.ts";
import { ACTIVITY_PANELS } from "../src/ui/panels/activityPanels.ts";
import { LINE_STYLE_OPTS } from "../src/ui/lineStyles.ts";
import { UserSettingsSchema } from "../src/engine/settings/schema.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

registerConductorActions();
const actions = conductor.list().sort((a, b) => a.name.localeCompare(b.name));

const tools = TOOL_GROUPS.flatMap((g) =>
  g.tools.map((t) => ({ id: t.id, label: t.label, group: g.id, groupLabel: g.label, key: t.key ?? null, shipped: isEnabled(t) })),
);

const panels = ACTIVITY_PANELS.map((p) => ({ id: p.id, label: p.label, stage: p.stage, reason: p.reason ?? null }));

/*
 * ⚠⚠ **A CAPABILITY IS NOT ALWAYS A TOOL, AND MISSING THAT MISREPORTS THE
 * PRODUCT.** The revision cloud — the single most-used markup on a drawing
 * revision — is not in `TOOL_GROUPS` at all: it is `lineStyle: "cloud"` applied
 * to a rectangle, polygon or ellipse, which is also how Bluebeam does it. A
 * census of tools alone finds no "cloud" anywhere and an absence test built on
 * it reports Redline cannot draw one. Caught 2026-08-30 by a control asserting
 * "cloud" MUST be findable; without that control the register would have
 * shipped that claim.
 */
const lineStyles = LINE_STYLE_OPTS.map((o) => ({ id: o.value, label: o.label }));

/*
 * ⚠⚠ **AND A CAPABILITY IS NOT ALWAYS A COMMAND EITHER — TWICE MORE.** Measured
 * 2026-08-30 by grepping the source AGAINST this census and finding it wrong:
 *
 *  · **Volume** takeoff is not an action, a tool or a menu item. It is the
 *    `depth` FIELD on a markup — "for an AREA markup it's a thickness → Volume
 *    = area × depth" — which is also how Revu models it.
 *  · **Bates numbering** is not a command. It is the `{bates}` dynamic-stamp
 *    token plus a `bates` settings group (prefix / suffix / next / digits).
 *
 * A corpus of commands alone reported BOTH as absent, and the register would
 * have told a Revu user that Redline cannot do volume takeoff. So the settings
 * keys and the markup's own field names are surface too.
 */
const settings = Object.keys(UserSettingsSchema?._def?.innerType?.shape ?? UserSettingsSchema?.shape ?? {});

/* ⚠ A source scan, deliberately: these are TypeScript fields with no runtime
   existence. The floor below is what keeps it honest. */
const MARKUP_SRC = readFileSync(fileURLToPath(new URL("../src/engine/scene/markup.ts", import.meta.url)), "utf8");
const markupFields = [...new Set([...MARKUP_SRC.matchAll(/^\s{2}(\w+)\??:/gm)].map((m) => m[1]))].sort();

/*
 * ⚠⚠ **AND A THIRD TIME: MEASUREMENT MODES ARE NOT TOOLS.** Revu ships separate
 * Angle, Radius and Diameter measurement TOOLS. Redline has none — it has
 * `measureAs?: "diameter" | "radius" | "angle"` on a markup and a
 * `dimensionType` of linear/aligned/angular/radial/diameter. The capability is
 * there; the shape is different. A census that missed these reported the row
 * PRESENT on the strength of a markup's ROTATION field called `angle`, which is
 * a different thing entirely — right answer, wrong evidence, and the evidence
 * is what a reader checks.
 */
const measureModes = [...new Set([...MARKUP_SRC.matchAll(/measureAs\??:\s*([^;]+);/g)].flatMap((m) => [...m[1].matchAll(/"(\w+)"/g)].map((x) => x[1])))].sort();
const dimensionTypes = (() => {
  const dt = UserSettingsSchema?._def?.innerType?.shape?.dimension;
  const inner = dt?._def?.innerType?.shape ?? dt?.shape;
  const e = inner?.dimensionType;
  return e?._def?.innerType?._def?.values ?? e?._def?.values ?? [];
})();

/* ── the floors ─────────────────────────────────────────────────────────────
 * ⚠ Numbers chosen well BELOW the measured counts at the time of writing
 * (131 actions, 35 tools, 23 panels — measured 2026-08-30). A floor set at the current value fails on
 * every legitimate addition and gets raised without thought until it means
 * nothing; a floor set at "obviously the reader is broken" only ever fires for
 * that reason.
 */
const floor = (what, n, min) => {
  if (n < min) throw new Error(`command-census: only ${n} ${what} reached (floor ${min}) — the reader has stopped seeing them. This file WRITES rather than asserts, so without this throw it would emit a confident census of nothing and every "Redline does not have this" downstream would be an artefact of a broken import.`);
};
floor("conductor actions", actions.length, 100);
floor("tools", tools.length, 30);
floor("activity panels", panels.length, 15);
floor("line styles", lineStyles.length, 5);
floor("settings groups", settings.length, 15);
floor("markup fields", markupFields.length, 40);
floor("measurement modes", measureModes.length, 3);
floor("dimension types", dimensionTypes.length, 3);
/* ⚠ Not just a count: a census whose every entry is `undefined` has the right
   LENGTH and no content, which is the shape `String(t)` and `?? []` produce. */
if (!actions.every((a) => a.name && a.kind)) throw new Error("command-census: an action has no name or kind — the registry shape changed");
if (!tools.every((t) => t.id && t.label)) throw new Error("command-census: a tool has no id or label — TOOL_GROUPS shape changed");
if (!panels.every((p) => p.id && p.stage)) throw new Error("command-census: a panel has no id or stage — ACTIVITY_PANELS shape changed");
if (!lineStyles.every((l) => l.id && l.label)) throw new Error("command-census: a line style has no id or label — LINE_STYLE_OPTS shape changed");

writeFileSync(
  "command-census.json",
  JSON.stringify(
    {
      measuredBy: "node tools/command-census.mjs",
      actions,
      tools,
      panels,
      lineStyles,
      settings,
      markupFields,
      measureModes,
      dimensionTypes,
      counts: {
        actions: actions.length,
        actionsByKind: actions.reduce((a, x) => ((a[x.kind] = (a[x.kind] ?? 0) + 1), a), {}),
        tools: tools.length,
        toolsShipped: tools.filter((t) => t.shipped).length,
        panels: panels.length,
        panelsShipped: panels.filter((p) => p.stage === "shipped").length,
        lineStyles: lineStyles.length,
        settings: settings.length,
        markupFields: markupFields.length,
        measureModes: measureModes.length,
        dimensionTypes: dimensionTypes.length,
      },
    },
    null,
    2,
  ) + "\n",
);
console.log(
  `command-census: ${actions.length} actions, ${tools.filter((t) => t.shipped).length}/${tools.length} tools shipped, ` +
    `${panels.filter((p) => p.stage === "shipped").length}/${panels.length} panels shipped`,
);

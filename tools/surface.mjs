#!/usr/bin/env node
/**
 * The PUBLIC SURFACE census — what a user can reach, as a sorted table.
 *
 * ⚠⚠ **"Breaking change" is meaningless for a desktop app until you say
 * breaking WHAT.** It is not TypeScript exports — nobody imports these. It is
 * the panels, the tools, the conductor's actions, the settings keys and the
 * file formats: the things a user's muscle memory, an agent's instructions and
 * saved files depend on.
 *
 * `tools/release.mjs` diffs this against `surface.json` — the census as it stood
 * at the LAST RELEASE — and PRINTS what changed for users.
 * ⚠⚠ **A REPORT, NOT A GATE, since 2026-09-21** (owner: every release is the next version number, whatever it contains — every
 * release is a `patch`). It used to REFUSE a patch that moved the surface. The
 * one thing it still stops is a REMOVAL that `CHANGELOG.md`'s `### Removed` does
 * not mention — see `surfaceRemovalRefusal` in `releasePlan.mjs`.
 *
 * ⚠⚠⚠ **UNTIL 2026-09-21 THIS HEADER CLAIMED SETTINGS AND EMITTED NONE.** The
 * census was `{panels (shipped only), tools, formats}`: no settings keys, no
 * conductor actions, and no preview panel — so a `main` carrying `batch.macro`,
 * `hotfolder.*` and two preview panels regenerated a BYTE-IDENTICAL file. A
 * header describing what a census records is a claim; the keys below are the
 * record.
 *
 *   panels    { id: stage } for every panel a build on THIS channel shows —
 *             shipped AND preview on beta (every release to date is a beta, so a
 *             preview panel is surface for every user we have). Deferred panels
 *             resolve through `effectiveStage`, exactly as the rail does. The
 *             stage is the value, so `preview → shipped` reads as a change.
 *   tools     every tool id (unchanged from the first census).
 *   actions   every conductor action name — the names an agent, the MCP bridge
 *             and a macro call. Sequence's census records the same, same key.
 *   settings  every LEAF key path of the settings file (`units.system`), walked
 *             from `UserSettingsSchema` — a renamed key silently resets a user's
 *             saved value, which is exactly a surface change. Records and arrays
 *             are leaves: their entries are data, not keys.
 *   formats   { markups: MARKUPS_FORMAT_VERSION }.
 *
 * ⚠ Run with `--import ./scripts/test-hooks.mjs` (see package.json): the
 * conductor's actions reach the pdf.js renderer, whose Vite `?url` import Node
 * cannot load without the hook. Same as `npm run census`.
 *
 * Usage:  npm run surface   (writes surface.json)
 */
import { writeFileSync } from "node:fs";
import { ACTIVITY_PANELS, effectiveStage, isPanelVisible } from "../src/ui/panels/activityPanels.ts";
import { TOOLS } from "../src/ui/toolList.ts";
import { MARKUPS_FORMAT_VERSION } from "../src/engine/export/exportPdf.ts";
import { conductor } from "../src/engine/conductor/conductor.ts";
import { registerConductorActions } from "../src/engine/conductor/actions.ts";
import { UserSettingsSchema } from "../src/engine/settings/schema.ts";
import { VERSION } from "../src/version.ts";

const sorted = (xs) => [...new Set(xs)].sort();

/**
 * ⚠⚠ **AN ANTI-VACUITY FLOOR, AND IT EXISTS BECAUSE THIS SCRIPT WRITES RATHER
 * THAN ASSERTS.** A census that silently produces an EMPTY table is worse than
 * one that crashes: `release.mjs` diffs the result, and a gutted list reads as a
 * mass removal — which is loud only if somebody is cutting a release AND reads
 * the diff. A floor fails immediately, at the moment the wrong census is
 * written.
 *
 * Two ways the old code manufactured nothing from a fault, both now closed:
 * `(TOOLS ?? [])` turned a BROKEN IMPORT into an empty list with no error, and
 * `String(t)` turned a changed entry shape into `"[object Object]"` — a
 * confident census of nothing, and a confident census of garbage.
 *
 * ⚠ **The floor is under what the reader REACHES, never under work REMAINING**
 * — Draft's caveat, and it is the important half. A threshold measuring what is
 * left is crossed by SUCCESS and goes quiet at exactly the wrong moment.
 *
 * ⚠ Measured 2026-08-30: 20 shipped panels, 35 tools. Measured 2026-09-21 on
 * `main`: 21 beta-visible panels (20 shipped + `3d-model` preview), 39 tools, 145 conductor actions, 369 settings
 * keys. The floors sit well below that on purpose — they are asking "has this
 * stopped seeing things?", not pinning a count, and a floor that fires on
 * ordinary growth is a floor someone deletes.
 * ⚠ `settings` is the floor most worth having: the walk below reads zod
 * INTERNALS (`_def.typeName`), and a zod upgrade that renames them would leave
 * the root un-unwrapped and emit ONE key, `""`. The floor catches that; the
 * empty-id check catches the `""`.
 */
const FLOOR = { panels: 10, tools: 20, actions: 100, settings: 150 };

function census(name, xs, floor, idOf = (x) => x.id) {
  if (!Array.isArray(xs)) {
    throw new Error(`surface: ${name} is ${typeof xs}, not an array — the import is broken, and writing a census from it would record a product with no ${name}.`);
  }
  const ids = sorted(xs.map(idOf));
  const bad = ids.filter((id) => typeof id !== "string" || id.length === 0 || id === "[object Object]");
  if (bad.length) {
    throw new Error(`surface: ${bad.length} ${name} entry/entries have no usable id (${JSON.stringify(bad.slice(0, 3))}) — the entry SHAPE has changed, and stringifying it would write nonsense into surface.json.`);
  }
  if (ids.length < floor) {
    throw new Error(`surface: only ${ids.length} ${name} found, below the floor of ${floor} — the source sweep has stopped seeing them. Fix that before regenerating; a census of nothing reads to release.mjs as a mass removal.`);
  }
  return ids;
}

/**
 * Every leaf key path of the settings file, from the schema — not from
 * `DEFAULT_SETTINGS`, whose record-typed fields would contribute their DEFAULT
 * ENTRIES (data) as if they were keys.
 */
const WRAPPERS = new Set(["ZodDefault", "ZodCatch", "ZodOptional", "ZodNullable", "ZodReadonly", "ZodBranded"]);
function unwrap(s) {
  for (let i = 0; i < 50; i++) {
    const t = s?._def?.typeName;
    if (WRAPPERS.has(t)) s = s._def.innerType;
    else if (t === "ZodEffects") s = s._def.schema;
    else if (t === "ZodPipeline") s = s._def.in;
    else if (t === "ZodLazy") s = s._def.getter();
    else return s;
  }
  throw new Error("surface: a settings schema node would not unwrap in 50 steps — a cycle, or zod's internals changed shape");
}
function settingPaths(schema, path = "", out = []) {
  const s = unwrap(schema);
  if (s?._def?.typeName === "ZodObject") {
    for (const [k, v] of Object.entries(s.shape)) settingPaths(v, path ? `${path}.${k}` : k, out);
  } else {
    out.push(path);
  }
  return out;
}

registerConductorActions();
const channel = VERSION.channel;
/* ⚠ `true`: the surface is the DESKTOP app's. Under bare node there is no Tauri, so the
   default would drop every `desktopOnly` panel (Huddles, Plan Room) from the census. */
const panels = ACTIVITY_PANELS.filter((p) => isPanelVisible(p, channel, true));
const panelIds = census("panels", panels, FLOOR.panels);
const byId = new Map(panels.map((p) => [p.id, effectiveStage(p, channel, true)]));

writeFileSync(
  "surface.json",
  JSON.stringify(
    {
      /* ⚠ What a build on THIS channel shows — a `planned` panel is not surface
         until it is visible, and a `preview` one IS on beta. */
      panels: Object.fromEntries(panelIds.map((id) => [id, byId.get(id)])),
      tools: census("tools", TOOLS, FLOOR.tools),
      actions: census("actions", conductor.list(), FLOOR.actions, (a) => a.name),
      settings: census("settings", settingPaths(UserSettingsSchema), FLOOR.settings, (p) => p),
      formats: { markups: MARKUPS_FORMAT_VERSION },
    },
    null,
    2,
  ) + "\n",
);

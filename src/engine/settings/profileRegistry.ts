import { z } from "zod";
import {
  ALL_PANEL_IDS,
  ALL_TOOL_GROUP_IDS,
  ROLE_PRESETS,
  type WorkspaceView,
} from "./rolePresets";

/**
 * The `.amedprofile` registry — `Feature_list.md:18`:
 *
 *   > dynamic view profile registry (auto-discovers user-defined config files in
 *   > `~/.config/`)
 *
 * This module is the VALIDATION GATE and the MERGE. It does no IO at all;
 * `profileDiscovery.ts` reads the directory and hands the bytes here, which is
 * what lets every decision below be mutated and watched without a filesystem.
 *
 * ## ⚠⚠ "auto-discovers … in `~/.config/`" IS THE APP'S OWN CONFIG DIR
 *
 * Nothing here invents a path. Tauri's `app_config_dir()` is what every other
 * persisted preference in this app already resolves (`settings.json`,
 * `profiles.json`, `recent.json`, `session.json`, `license.json` — all
 * `commands/mod.rs`), and on Linux that IS `~/.config/<identifier>/`. The
 * registry is the `profiles/` directory inside it. ⚠ On macOS and Windows the
 * same call resolves elsewhere, which is correct and is why the path is asked
 * for rather than composed in TypeScript.
 *
 * ## ⚠⚠⚠ A BAD FILE COSTS ITSELF AND NOTHING ELSE
 *
 * `schema.ts`'s `survivors` records what this repo learnt the hard way: a
 * `.catch([])` on a collection is ALL-OR-NOTHING, and one malformed entry cost a
 * user's whole dictionary. The same rule applies to a directory of files — one
 * unparseable `.amedprofile` must not cost the other four. So every file is
 * parsed on its own and a failure produces a WARNING plus a dropped view, never
 * a throw and never an empty registry.
 *
 * ⚠ §23's prompt asks for *"log a warning and fallback to default
 * configurations, preventing UI crashes"*. The fallback here is that the five
 * built-in presets are always present and are never sourced from disk, so a
 * registry directory full of rubbish still leaves a working picker.
 *
 * ## ⚠ THE DELIBERATE GAPS
 *
 * - **TOML is not read.** §23's prompt says *"(JSON or TOML format)"*. This
 *   reads JSON only; a TOML parser is a dependency this app does not carry and
 *   `Feature_list.md:18` does not name a format at all.
 * - **"conflicting keybindings" is not checked**, because a view carries no
 *   keybindings — see `rolePresets.ts` on why a role view leaves
 *   `settings.shortcuts` alone. When role keymaps exist, the conflict check
 *   belongs here.
 */

/** The file extension the registry scans for. */
export const PROFILE_FILE_EXT = ".amedprofile";

/**
 * The `schema` discriminator every file must carry.
 *
 * ⚠ A marker rather than a guess: without it, any stray `.amedprofile` — a
 * half-written file, something from a different tool, a settings export somebody
 * renamed — parses as far as its first missing key and is reported as a
 * malformed PROFILE rather than as not-a-profile.
 */
export const PROFILE_FILE_SCHEMA = "amalgative.workspace-profile";

/**
 * Bumped when a change would make an old app and a new file disagree about what
 * a view MEANS — never for a field an old build can ignore.
 *
 * ⚠ A file from the FUTURE is refused with its own message. Reading it
 * optimistically is the failure this repo keeps finding in other clothes: a
 * plausible answer the caller cannot tell from a real one.
 */
export const PROFILE_FILE_VERSION = 1;

const PANEL_IDS = new Set<string>(ALL_PANEL_IDS);
const GROUP_IDS = new Set<string>(ALL_TOOL_GROUP_IDS);

const knownPanel = (id: string) => PANEL_IDS.has(id);
const knownGroup = (id: string) => GROUP_IDS.has(id);

/**
 * A record of id → boolean whose KEYS are checked against a known set.
 *
 * ⚠⚠ **An unknown key is an ERROR, not a dropped key.** `layout.activityPanels`
 * reads `absent → visible`, so a misspelt id is a key nothing ever looks at:
 * the panel the author meant to hide stays on screen and every gate stays green.
 * That is precisely the class §23's prompt calls *"invalid component IDs"*, and
 * the only place it can be caught is here, at the parse.
 */
const idRecord = (known: (id: string) => boolean, what: string) =>
  z.record(z.string(), z.boolean()).superRefine((rec, ctx) => {
    for (const id of Object.keys(rec)) {
      if (!known(id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `unknown ${what} id "${id}"` });
    }
  });

const idList = (known: (id: string) => boolean, what: string) =>
  z.array(z.string()).superRefine((ids, ctx) => {
    for (const id of ids) {
      if (!known(id)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `unknown ${what} id "${id}"` });
    }
  });

const EdgeEnum = z.enum(["top", "bottom", "left", "right"]);

/**
 * The layout keys a view may carry.
 *
 * ## ⚠⚠ `.strict()`, AND IT IS THE MOST VALUABLE LINE IN THE FILE
 *
 * `settings.layout` has keys a view has no business setting, and — more to the
 * point — a hand-written file's most likely defect is a MISSPELT key. A
 * permissive object accepts `activtyPanels`, merges it into the live layout as a
 * key nothing reads, and presents as "the view did nothing" with no error
 * anywhere. Strict turns that into one warning naming the key.
 *
 * ⚠ It is deliberately a SUBSET of `LayoutObject`, not a `.partial()` of it. A
 * `.partial()` would grow silently every time somebody adds a layout setting,
 * which is how a file format stops having a shape.
 */
export const ViewLayoutSchema = z
  .object({
    activityBar: EdgeEnum.optional(),
    drawers: EdgeEnum.optional(),
    toolbar: EdgeEnum.optional(),
    quickSettings: z.enum(["top", "bottom", "left", "right", "off"]).optional(),
    quickSettingsAlways: z.boolean().optional(),
    quickSettingsReserveSpace: z.boolean().optional(),
    toolGroups: idRecord(knownGroup, "tool group").optional(),
    toolGroupOrder: idList(knownGroup, "tool group").optional(),
    toolbarColumns: z.union([z.literal("auto"), z.literal(1), z.literal(2), z.literal(3)]).optional(),
    toolbarButtonSize: z.enum(["compact", "normal", "large", "xlarge", "xxlarge"]).optional(),
    commandToolGroups: z.record(z.string(), z.boolean()).optional(),
    commandToolGroupOrder: z.array(z.string()).optional(),
    customToolbars: z
      .array(
        z.object({
          id: z.string().min(1),
          label: z.string().min(1),
          visible: z.boolean().default(true),
          items: z.array(z.string()).default([]),
        }),
      )
      .optional(),
    hiddenTools: z.array(z.string()).optional(),
    activityPanels: idRecord(knownPanel, "panel").optional(),
    activityPanelOrder: idList(knownPanel, "panel").optional(),
    activityBarColumns: z.union([z.literal("auto"), z.literal(1), z.literal(2), z.literal(3)]).optional(),
    activityBarButtonSize: z.enum(["compact", "normal", "large", "xlarge", "xxlarge"]).optional(),
    startupPanel: z.enum(["none", "pages", "bookmarks", "layers"]).optional(),
    statusBar: z
      .object({
        markupList: z.boolean(),
        viewport: z.boolean(),
        // ⚠ Defaulted, not required: every profile written before Cursor mode existed omits it.
        cursorMode: z.boolean().default(true),
        layout: z.boolean(),
        pages: z.boolean(),
        zoom: z.boolean(),
        // ⚠ Defaulted, not required: every profile written before the Snap button existed has
        // no `snap`, and a required field would refuse them all.
        snap: z.boolean().default(true),
        scale: z.boolean(),
        pageSize: z.boolean().default(true),
        cursorLocation: z.boolean(),
        fileName: z.boolean(),
      })
      .optional(),
  })
  .strict();

/**
 * ⚠ `id` is constrained to what can also be a FILENAME. The Creator's export
 * names the file after the id, and an id carrying `/` or `..` would be a path
 * the user never asked to write to. The constraint lives here, on the schema, so
 * an imported file is held to it as well as an authored one.
 */
const IdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "must be lower-case letters, digits and hyphens, starting with a letter or digit");

export const ProfileFileSchema = z
  .object({
    schema: z.literal(PROFILE_FILE_SCHEMA),
    version: z.number().int().positive(),
    id: IdSchema,
    name: z.string().min(1).max(64),
    description: z.string().max(200).optional(),
    layout: ViewLayoutSchema,
  })
  .strict();

export type ProfileFile = z.infer<typeof ProfileFileSchema>;

/** What one candidate file turned into. ⚠ Never a throw — the outcome IS the channel. */
export type ProfileParse =
  | { kind: "ok"; view: WorkspaceView }
  | { kind: "rejected"; reason: string };

/** Map legacy standalone `"planroom"` panel references to unified `"collaboration"`. */
function normalizeLegacyProfileJson(rawJson: unknown): unknown {
  if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) return rawJson;
  const obj = rawJson as Record<string, unknown>;
  const layout = obj.layout;
  if (!layout || typeof layout !== "object" || Array.isArray(layout)) return rawJson;
  const l = { ...(layout as Record<string, unknown>) };
  let changed = false;

  if (l.activityPanels && typeof l.activityPanels === "object" && !Array.isArray(l.activityPanels)) {
    const ap = { ...(l.activityPanels as Record<string, unknown>) };
    if ("planroom" in ap) {
      if (!("collaboration" in ap)) ap.collaboration = ap.planroom;
      delete ap.planroom;
      l.activityPanels = ap;
      changed = true;
    }
  }
  if (Array.isArray(l.activityPanelOrder) && l.activityPanelOrder.includes("planroom")) {
    const nextOrder: unknown[] = [];
    for (const id of l.activityPanelOrder) {
      const mapped = id === "planroom" ? "collaboration" : id;
      if (!nextOrder.includes(mapped)) nextOrder.push(mapped);
    }
    l.activityPanelOrder = nextOrder;
    changed = true;
  }

  return changed ? { ...obj, layout: l } : rawJson;
}

/**
 * Parse one `.amedprofile`'s bytes.
 *
 * @param raw     the file's contents.
 * @param source  what to call it in a warning — the file name, normally.
 * @param path    the absolute path, carried on the view so the Creator can say
 *                where an entry came from.
 */
export function parseProfileFile(raw: string, source: string, path?: string): ProfileParse {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (e) {
    return { kind: "rejected", reason: `${source}: not valid JSON (${String(e)})` };
  }
  /**
   * ⚠ The version is read BEFORE the shape, so a file from a newer build is
   * reported as "made by a newer version" rather than as a pile of unknown-key
   * errors. Those two are different problems with different fixes.
   */
  const version = (json as { version?: unknown } | null)?.version;
  if (typeof version === "number" && version > PROFILE_FILE_VERSION) {
    return {
      kind: "rejected",
      reason: `${source}: made by a newer version of the app (file version ${version}, this build reads ${PROFILE_FILE_VERSION})`,
    };
  }
  const parsed = ProfileFileSchema.safeParse(normalizeLegacyProfileJson(json));
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 3)
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    const more = parsed.error.issues.length > 3 ? ` (+${parsed.error.issues.length - 3} more)` : "";
    return { kind: "rejected", reason: `${source}: ${issues}${more}` };
  }
  const file = parsed.data;
  return {
    kind: "ok",
    view: {
      id: file.id,
      name: file.name,
      description: file.description ?? "Discovered workspace view.",
      source: "file",
      path,
      layout: file.layout,
    },
  };
}

/** Serialize a view back to the file shape the registry reads. */
export function toProfileFile(view: WorkspaceView): ProfileFile {
  return {
    schema: PROFILE_FILE_SCHEMA,
    version: PROFILE_FILE_VERSION,
    id: view.id,
    name: view.name,
    description: view.description,
    layout: view.layout,
  };
}

/** The file name a view exports to. ⚠ Derived from the id, which `IdSchema` has
 *  already constrained to something that cannot escape a directory. */
export function profileFileName(id: string): string {
  return `${id}${PROFILE_FILE_EXT}`;
}

export interface Registry {
  /** The presets first, then the discovered views, in scan order. */
  views: WorkspaceView[];
  /** One line per dropped file. ⚠ Shown, not swallowed — see the header. */
  warnings: string[];
}

/**
 * Merge discovered files into the built-in presets.
 *
 * ## ⚠⚠ A FILE MAY NOT SHADOW A PRESET, AND THAT IS NOT A STYLE RULE
 *
 * The five presets are `Feature_list.md:17`'s named roles. A dropped-in file
 * called `role-legal-compliance` that quietly REPLACED the built-in one would
 * make "Legal & Compliance" mean two different things on two machines, with the
 * app reporting neither. It is refused, by name, in a warning.
 *
 * ⚠ Two files claiming the same id: the FIRST wins and the second is named.
 * Scan order is the directory's, so "first" is not meaningful to a user — which
 * is exactly why the loser is reported rather than dropped silently.
 */
export function buildRegistry(parsed: readonly ProfileParse[], presets: readonly WorkspaceView[] = ROLE_PRESETS): Registry {
  const views: WorkspaceView[] = [...presets];
  const warnings: string[] = [];
  const taken = new Map<string, WorkspaceView>(presets.map((p) => [p.id, p]));

  for (const entry of parsed) {
    if (entry.kind === "rejected") {
      warnings.push(entry.reason);
      continue;
    }
    const clash = taken.get(entry.view.id);
    if (clash) {
      warnings.push(
        clash.source === "preset"
          ? `${entry.view.path ?? entry.view.id}: id "${entry.view.id}" is a built-in role and cannot be replaced — rename it`
          : `${entry.view.path ?? entry.view.id}: id "${entry.view.id}" is already used by ${clash.path ?? clash.name} — ignored`,
      );
      continue;
    }
    taken.set(entry.view.id, entry.view);
    views.push(entry.view);
  }
  return { views, warnings };
}

/** Is this directory entry a candidate for the registry? */
export function isProfileFileName(name: string): boolean {
  return name.endsWith(PROFILE_FILE_EXT) && name.length > PROFILE_FILE_EXT.length;
}

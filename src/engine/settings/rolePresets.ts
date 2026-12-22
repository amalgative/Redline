import type { LayoutSettings } from "./schema";

/**
 * The five named role workspaces of `Feature_list.md:17`.
 *
 * ## ⚠⚠ THIS IS THE "FLAG" SHAPE, AND THAT IS WHY THE FILE EXISTS
 *
 * `ROADMAP.md` lists *"workspace profiles"* under **Done**, and that is true of
 * the MECHANISM — `state/profilesStore.ts` saves a named snapshot of the whole
 * settings template and `ui/ProfileSelect.tsx` switches between them. It is an
 * overstatement of `Feature_list.md:17`, which names **five specific roles**:
 *
 *   > role-based workspaces / profiles (AEC Coordination, Design/Creative,
 *   > Legal/Compliance, Finance/Accounting, and General Review)
 *
 * Before 2026-09-19 `grep -rniE 'AEC Coordination|Design/Creative' src` returned
 * nothing. `spec.md` §23's own banner records the same three gaps.
 *
 * ## ⚠⚠⚠ A ROLE VIEW IS A LAYOUT OVERLAY. A SAVED PROFILE IS A FULL SNAPSHOT.
 * ## THEY ARE DIFFERENT THINGS AND MERGING THEM WOULD DESTROY USER CONTENT.
 *
 * `profilesStore`'s `apply` REPLACES the whole `UserSettings` — theme, signature,
 * custom tools, dictionary, drawing defaults, everything. That is right for
 * *"save my current setup and put it back"*, and it is **wrong** for *"show me
 * the Legal workspace"*: a user who picks a role would silently lose their
 * signature, their custom tools and their measurement defaults, and nothing in
 * the app could reconstruct them. `schema.ts` names exactly that class —
 * *"CONTENT the user authored … whose silent replacement is indistinguishable
 * from a user who never had one"*.
 *
 * ▶ So a role view carries **`layout` only**, and applying one merges over the
 * live `settings.layout`. `Feature_list.md:19` agrees in its own words: the
 * Creator builds, imports and exports *"custom **layout** views"*.
 *
 * ## ⚠ THE DELIBERATE GAPS, STATED RATHER THAN LEFT SILENT
 *
 * Re-read of `Feature_list.md:17-19` and `spec.md:1673` on 2026-09-19:
 *
 * - **Hotkey sets are NOT switched.** `spec.md:1673`'s table says a profile
 *   toggles *"visible sidebars, toolbar menus, and active hotkey sets"*.
 *   `settings.shortcuts` is a map of the user's OWN re-bindings (`probe-shortcuts`
 *   drives it), so a preset writing into it would discard bindings the user
 *   chose, with no way back — the same content-loss argument as above. A role
 *   view leaves `shortcuts` untouched. Switching keymaps by role would need a
 *   second layer — a role keymap UNDER the user's own overrides — and this
 *   carries no such layer.
 * - **The spec §23 prompt's Left/Right/Bottom tri-split does not exist here** and
 *   is not modelled. This app has one activity-bar rail (any edge), drawers, a
 *   tool chest and a bottom sheet. §23's banner says the prompt is *"the ORIGINAL
 *   ASK, kept as a record; do not build from it"*, so the presets below are
 *   written against the surfaces this app actually has.
 * - **Two panels §23 names have no counterpart:** *"Quantity Link Controller"*
 *   (Finance) and *"Comments"* (General Review). Finance gets Measurements and
 *   the Takeoff Hanger; General Review gets Properties and the Markups List in
 *   the status bar. Neither is a faithful rendering of the prompt's ask.
 *
 * ## ⚠ Ids are written as STRING LITERALS on purpose
 *
 * `ACTIVITY_PANELS` lives in `ui/panels/activityPanels.ts` and `TOOL_GROUPS` in
 * `ui/toolList.ts`; importing either from `engine/` would invert the layering.
 * `rolePresets.test.ts` cross-checks every id here against those two lists
 * instead — a different instrument disagreeing, which is the only kind of check
 * this repo has ever caught anything with. A typo'd id is a red test, not an
 * invisible no-op (`activityPanels[unknownId]` is simply never read).
 */

/**
 * The layout keys a workspace view is allowed to carry.
 *
 * ## ⚠⚠ A NAMED SUBSET, NOT `Partial<LayoutSettings>`
 *
 * `profileRegistry.ts`'s `ViewLayoutSchema` validates exactly these keys and
 * `.strict()`s everything else, and the two must describe the same set or a
 * field would be writable by one route and refused by the other.
 * `profileRegistry.test.ts` compares the two key sets, which is the only place
 * the gap could be seen — neither compiler can.
 * A `Partial<LayoutSettings>` here would grow every time somebody adds a layout
 * setting, silently widening what a dropped-in file may change.
 */
export type ViewLayout = Partial<
  Pick<
    LayoutSettings,
    | "activityBar"
    | "drawers"
    | "toolbar"
    | "quickSettings"
    | "quickSettingsAlways"
    | "quickSettingsReserveSpace"
    | "toolGroups"
    | "toolGroupOrder"
    | "toolbarColumns"
    | "toolbarButtonSize"
    | "commandToolGroups"
    | "commandToolGroupOrder"
    | "customToolbars"
    | "hiddenTools"
    | "activityPanels"
    | "activityPanelOrder"
    | "activityBarColumns"
    | "activityBarButtonSize"
    | "startupPanel"
    | "statusBar"
  >
>;

/**
 * A named workspace view: a layout overlay with an identity.
 *
 * ⚠ `layout` is a PARTIAL. A key the view does not mention is left as the user
 * has it — that is what makes a view composable with the rest of the settings
 * rather than a second, competing settings file.
 */
export interface WorkspaceView {
  id: string;
  name: string;
  /** One line, shown under the name in the picker and the Creator. */
  description: string;
  /** Where this view came from. `preset` = built in; `file` = discovered. */
  source: "preset" | "file";
  /** The file it was discovered in, for a `file` view. Absent for a preset. */
  path?: string;
  layout: ViewLayout;
}

/**
 * Every activity-bar panel id, so a preset can say what it HIDES by naming what
 * it SHOWS.
 *
 * ⚠⚠ **A preset lists the panels it shows and everything else is set FALSE.**
 * The alternative — listing only the hidden ones — makes a preset's meaning
 * depend on what the app happens to ship next: a panel added later would appear
 * inside every role, including roles it has nothing to do with. Naming the
 * shown set makes a new panel's absence a decision somebody has to take.
 *
 * ⚠ This list is asserted equal to `ACTIVITY_PANELS`'s ids by
 * `rolePresets.test.ts`, so a panel added there and not here fails a gate.
 */
export const ALL_PANEL_IDS = [
  // Navigation
  "files",
  "pages",
  "bookmarks",
  "links",
  "search",
  "sets",
  "attachments",
  // Markup & Takeoff
  "properties",
  "toolbox",
  "stamp-collection",
  "measurements",
  "spaces",
  "color-palettes",
  "layers",
  // Field, Review & BIM
  "flags",
  "field-media",
  "compare",
  "3d-model",
  "stitching",
  "ai",
  // Forms, Signing & Prepress
  "forms",
  "signatures",
  "redaction",
  "print-production",
  // Collaboration & History
  "collaboration",
  "version-control",
  "audit-log",
] as const;

/** Every tool-group id on the tool chest. Asserted equal to `TOOL_GROUPS`. */
export const ALL_TOOL_GROUP_IDS = ["navigate", "annotate", "attach", "draw", "measure"] as const;

/**
 * Expand a shown-set into the record `layout.activityPanels` wants.
 *
 * ⚠ Every id gets an explicit boolean, including the shown ones. `absent →
 * visible` is the schema's rule, so writing only the `false` entries would work
 * — and would leave a view that cannot be told apart from a view that forgot to
 * mention a panel. The Creator round-trips these records through a file; an
 * explicit record is the one that survives it unambiguously.
 */
export function panelVisibility(shown: readonly string[]): Record<string, boolean> {
  const set = new Set(shown);
  const out: Record<string, boolean> = {};
  for (const id of ALL_PANEL_IDS) out[id] = set.has(id);
  return out;
}

/** The same for tool-chest groups. */
export function toolGroupVisibility(shown: readonly string[]): Record<string, boolean> {
  const set = new Set(shown);
  const out: Record<string, boolean> = {};
  for (const id of ALL_TOOL_GROUP_IDS) out[id] = set.has(id);
  return out;
}

/**
 * Build a preset from the two shown-orders.
 *
 * ⚠ The ORDER is the shown list itself — a role's first panel is the one it
 * leads with. `orderActivityPanels` puts unlisted ids after the listed ones, so
 * the hidden panels keep their natural order behind the visible block and a
 * user who re-enables one finds it where they expect.
 */
function preset(
  id: string,
  name: string,
  description: string,
  panels: readonly string[],
  groups: readonly string[],
  startupPanel: LayoutSettings["startupPanel"],
  statusBar?: Partial<LayoutSettings["statusBar"]>,
): WorkspaceView {
  return {
    id,
    name,
    description,
    source: "preset",
    layout: {
      activityPanels: panelVisibility(panels),
      activityPanelOrder: [...panels],
      toolGroups: toolGroupVisibility(groups),
      toolGroupOrder: [...groups],
      startupPanel,
      ...(statusBar ? { statusBar: { ...DEFAULT_STATUS_BAR, ...statusBar } } : {}),
    },
  };
}

/**
 * The status-bar defaults, repeated here because `layout.statusBar` is a whole
 * object in the schema rather than a record of optional keys — a partial one
 * would parse, with `.catch` filling the holes, and the filled values would be
 * the schema's rather than the ones this file chose.
 *
 * ⚠ Asserted field-for-field against `LayoutSchema`'s own defaults by
 * `rolePresets.test.ts`, so a default changed there and not here is a red test
 * rather than a preset quietly overriding a decision it never meant to touch.
 */
export const DEFAULT_STATUS_BAR: LayoutSettings["statusBar"] = {
  markupList: true,
  viewport: true,
  cursorMode: false,
  layout: true,
  pages: true,
  zoom: true,
  snap: true,
  scale: true,
  pageSize: true,
  cursorLocation: false,
  fileName: false,
};

/**
 * ⚠ The ids are STABLE and are written into exported `.amedprofile` files and
 * into `settings`-adjacent state. Renaming one orphans a user's selection; add a
 * new preset rather than re-spelling an old one.
 */
export const ROLE_PRESETS: WorkspaceView[] = [
  preset(
    "role-all",
    "All",
    "Show everything — all side panels, all tool groups, and every status bar control.",
    ALL_PANEL_IDS,
    ALL_TOOL_GROUP_IDS,
    "none",
    {
      markupList: true,
      viewport: true,
      cursorMode: true,
      layout: true,
      pages: true,
      zoom: true,
      snap: true,
      scale: true,
      pageSize: true,
      cursorLocation: true,
      fileName: true,
    },
  ),
  /**
   * §23: Pages / Bookmarks / Layers, Measurements / Hyperlinks, the Markups
   * List, and a toolbar of calibration, length, area, count, clouds, callouts
   * and hyperlinks. Clouds and callouts are in `annotate`, the rest in `measure`
   * and `draw`; `attach` (stamps, signatures, capture) is the one group a
   * coordinator does not lead with.
   */
  preset(
    "role-aec-coordination",
    "AEC Coordination",
    "Sheets, layers and takeoff — pages, bookmarks, layers, measurements and links, with the measure and draw tools forward.",
    ["pages", "bookmarks", "layers", "measurements", "links", "sets", "spaces", "toolbox", "files", "attachments", "field-media", "compare"],
    ["navigate", "measure", "draw", "annotate"],
    "pages",
    { markupList: true, scale: true, cursorLocation: true },
  ),
  /**
   * §23: Pages / Layers, Colour Palettes / Style Properties, pen, highlighter,
   * shapes and custom stamps. `color-palettes` is `stage: "shipped"` in
   * `ACTIVITY_PANELS`.
   */
  preset(
    "role-design-creative",
    "Design & Creative",
    "Drawing and styling — pages, layers, properties and palettes, with the pen, shape and stamp tools forward.",
    ["pages", "layers", "properties", "color-palettes", "stamp-collection", "files", "attachments", "print-production"],
    ["navigate", "annotate", "draw", "attach"],
    "layers",
  ),
  /**
   * §23: Bookmarks / Search, Redaction / Signatures, and a toolbar of redaction
   * box, Bates stamp, digital sign and verify. `flags` and `audit-log` are added
   * — a compliance reviewer's two other surfaces in this app, and both shipped.
   */
  preset(
    "role-legal-compliance",
    "Legal & Compliance",
    "Review and redact — bookmarks, search, redaction, signatures, flags and history, with the markup and stamp tools only.",
    ["bookmarks", "search", "redaction", "signatures", "flags", "audit-log", "files", "attachments", "compare"],
    ["navigate", "annotate", "attach"],
    "bookmarks",
    { markupList: true, fileName: true },
  ),
  /**
   * §23: Form Fields / Quantity Link Controller, Audit Log / Markups List, and
   * a toolbar of form fields, Excel live sync and calculations.
   *
   * ⚠ **There is no Quantity Link panel in this app**, and form fields are not a
   * tool-chest group — they are the Forms panel's own surface. This is the
   * loosest of the five against its §23 paragraph, and Measurements plus the
   * Takeoff Hanger stand in for the quantity half.
   */
  preset(
    "role-finance-accounting",
    "Finance & Accounting",
    "Forms and quantities — form fields, measurements, the Takeoff Hanger, sets and history, with measurement forward.",
    ["forms", "measurements", "toolbox", "sets", "spaces", "properties", "audit-log", "files"],
    ["navigate", "measure", "annotate"],
    "none",
    { markupList: true, scale: true },
  ),
  /**
   * §23: Pages / Bookmarks, Comments / Properties, highlighter, typewriter,
   * arrow and sticky note. All four of those tools are in `annotate` and `draw`.
   *
   * ⚠ **There is no Comments panel.** Replies live on a markup and are read in
   * the Markups List, which is why this is the one preset that turns the status
   * bar's Markups List entry on as part of its definition rather than leaving it
   * at the default.
   */
  preset(
    "role-general-review",
    "General Review",
    "Read and comment — pages, bookmarks, search, flags and properties, with the highlight, note and arrow tools.",
    ["pages", "bookmarks", "search", "flags", "properties", "files"],
    ["navigate", "annotate", "draw"],
    "pages",
    { markupList: true },
  ),
  preset(
    "role-field-tablet",
    "Field / Tablet",
    "On-site markup & punchlist review — large viewport, pages, flags, measurements, collaboration and properties.",
    ["pages", "flags", "measurements", "collaboration", "properties", "files", "field-media", "attachments"],
    ["navigate", "annotate", "draw", "measure"],
    "none",
    { markupList: true, zoom: true, snap: true, scale: true },
  ),
];

/**
 * Merge a view's layout over a live one.
 *
 * ⚠⚠ **A shallow merge of the TOP LEVEL, deliberately.** `activityPanels` and
 * `toolGroups` are records whose meaning is the whole map — a view that shows
 * six panels means "these six", not "these six plus whatever was on before" — so
 * a deep merge of those two would make every applied view cumulative and no view
 * would ever hide anything. `statusBar` is a fixed object and is replaced whole
 * for the same reason.
 *
 * ⚠ Keys the view does not mention are left alone: this is why `activityBar`,
 * `drawers`, `toolbar` (the EDGES the user docked things to) survive applying a
 * role. A role decides what is shown, not where the user keeps it.
 */
export function applyViewLayout(live: LayoutSettings, view: { layout: ViewLayout }): LayoutSettings {
  return { ...live, ...view.layout };
}

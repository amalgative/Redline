import { create } from "zustand";
import type { Markup, MarkupStyle, MarkupType } from "../scene/markup";
import { newId } from "../scene/markup";
import { groupBounds } from "../scene/align";
import { translateMarkup } from "../scene/transform";
import type { CustomTool } from "../settings/schema";
import { MEASURE_TOOL_IDS, resolveToolStyle } from "../settings/schema";
import { useSettingsStore } from "../../state/settingsStore";
import { settingsEdit } from "../settings/settingsHistory";
import { useSceneStore } from "../../state/sceneStore";
import type { ToolId } from "../../state/sceneStore";
import { SYMBOLS } from "../symbols/symbols";

/**
 * Toolbox engine: capture a markup's appearance as a
 * reusable tool, and re-apply a saved tool to the active drawing style. This is
 * the "Properties Mode" flavour (appearance only) — a tool stores a base drawing
 * tool + its style, and applying it sets the active tool and writes the style
 * into that tool's defaults (`resolveToolStyle` reads it back on the next draw).
 *
 * Two tool sets: **My Tools** persists in `settings.customTools` (portable with
 * the settings template); **Recent Tools** is the session-only store below.
 */

export type BaseTool = CustomTool["baseTool"];

/** Which panel a customTool / section belongs to — governs its scoped section
 *  list (`settings[panel].sections`) and which surface renders it. */
export type ToolPanel = "toolbox" | "stampCollection";

/**
 * Reorder keyed items by a saved key order (drag-reorder in Settings). Keys not
 * in `order` keep their natural order AFTER the listed ones, so a new catalog
 * category still appears even if the saved order predates it. Empty → unchanged.
 */
export function orderByKeys<T>(
  items: readonly T[],
  keyOf: (t: T) => string,
  order: readonly string[],
): T[] {
  if (!order.length) return [...items];
  const byKey = new Map(items.map((it) => [keyOf(it), it] as const));
  const seen = new Set<string>();
  const out: T[] = [];
  for (const k of order) {
    const it = byKey.get(k);
    if (it && !seen.has(k)) {
      out.push(it);
      seen.add(k);
    }
  }
  for (const it of items) if (!seen.has(keyOf(it))) out.push(it);
  return out;
}

/** Markup style keys copied into a saved tool (the appearance a tool re-applies). */
const STYLE_KEYS: (keyof MarkupStyle)[] = [
  "strokeColor", "strokeWidth", "strokeOpacity", "fillColor", "fillOpacity",
  "lineStyle", "dashScale", "dashArray", "customLine", "hatch", "hatchScale",
  "customHatch", "noStroke", "arrowHead", "leaderColor",
  "labelSize", "tickStyle", "dimEnd",
];

/** Map a markup type to the base drawing tool a saved tool re-activates. Covers
 *  the plain draw tools AND the measurement/takeoff tools (so a customised
 *  measuring tool can be saved). Returns null for types with no re-createable
 *  base (lengthdim, arc, callout, highlight, pen, symbol, image). `polylength`
 *  resolves to multilength here; captureTool refines a closed one to perimeter. */
export function markupTypeToBaseTool(type: MarkupType): BaseTool | null {
  switch (type) {
    case "line":
    case "rectangle":
    case "ellipse":
    case "arrow":
    case "text":
    case "polyline":
    case "polygon":
      return type;
    case "length":
      return "length";
    case "area":
      return "area";
    case "count":
      return "count";
    case "polylength":
      return "multilength";
    default:
      return null;
  }
}

/** Whether a markup can be saved as a Takeoff Hanger tool (shape/text presets). */
export function canCaptureTool(m: Markup | undefined | null): m is Markup {
  return !!m && markupTypeToBaseTool(m.type) !== null;
}

/** Whether a markup is a placed symbol that can be saved to the Stamp Collection. */
export function canCaptureStamp(m: Markup | undefined | null): m is Markup {
  return !!m && m.type === "symbol";
}

/** Build a composite-stamp CustomTool from an arbitrary selection: capture the
 *  markups normalised so the group's min-corner sits at the origin (id-less,
 *  ungrouped templates). Placement drops copies as one locked group. */
export function captureGroupStamp(markups: Markup[], name?: string): CustomTool | null {
  if (!markups.length) return null;
  const b = groupBounds(markups);
  const norm = markups.map((m) => {
    const t = translateMarkup(m, -b.minX, -b.minY) as Markup & { groupId?: string };
    const { groupId: _drop, ...rest } = t;
    return rest as Markup;
  });
  const subj = (markups[0].subject ?? "").trim();
  return {
    id: newId(),
    name: name || subj || "Stamp",
    baseTool: "group",
    style: {},
    markups: norm,
  };
}

/** Capture the selection as a composite stamp and add it to the Stamp Collection. */
export function saveMarkupsAsStamp(markups: Markup[], name?: string): CustomTool | null {
  const tool = captureGroupStamp(markups, name);
  return tool ? addToMyTools(tool) : null;
}

/** Pull the appearance style off a markup into a partial style bag. */
function styleOf(m: Markup): Partial<MarkupStyle> {
  const src = m as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of STYLE_KEYS) if (src[k] !== undefined) out[k] = src[k];
  return out as Partial<MarkupStyle>;
}

/** Text properties saved with a `text` tool (applied to `settings.text`). */
function textOf(m: Markup): CustomTool["text"] | undefined {
  if (m.type !== "text") return undefined;
  const t = m;
  return {
    fontFamily: t.fontFamily,
    fontSize: t.fontSize,
    color: t.textColor,
    bold: t.bold,
    italic: t.italic,
    underline: t.underline,
    align: t.align,
  } as CustomTool["text"];
}

/** Default name for a tool captured from a markup (its subject, else the type). */
function defaultToolName(m: Markup, base: BaseTool): string {
  const subj = (m.subject ?? "").trim();
  if (subj) return subj;
  return base[0].toUpperCase() + base.slice(1);
}

/** Build a CustomTool from a markup (null if the type can't be captured). A
 *  measurement markup also carries its takeoff tagging (subject/label/depth) so
 *  the saved preset re-tags the runs it draws. */
export function captureTool(m: Markup, name?: string): CustomTool | null {
  let base = markupTypeToBaseTool(m.type);
  if (!base) return null;
  if (m.type === "polylength" && m.closed) base = "perimeter";
  const tool: CustomTool = {
    id: newId(),
    name: name ?? defaultToolName(m, base),
    baseTool: base,
    style: styleOf(m),
    text: textOf(m),
  };
  if (MEASURE_TOOL_IDS.has(base)) {
    const mm = m as unknown as { label?: string; depth?: number };
    if (m.subject) tool.subject = m.subject;
    if (mm.label) tool.label = mm.label;
    if (mm.depth != null) tool.depth = mm.depth;
  }
  /**
   * §1826 **Drawing Mode** — Properties Mode switched OFF. The tool carries the
   * markup itself, normalised to the origin exactly as a composite stamp is, so
   * placing it reproduces the DIMENSIONS and text rather than only the look.
   *
   * ⚠ Reuses `captureGroupStamp`'s normalisation rather than repeating it: one
   * answer to "where is a captured markup's origin", not two that can drift.
   * `applyTool` routes anything carrying `markups` through the stamp placer.
   */
  if (!useSettingsStore.getState().settings.behavior.toolboxPropertiesMode) {
    const captured = captureGroupStamp([m], tool.name);
    if (captured?.markups?.length) tool.markups = captured.markups;
  }
  return tool;
}

/**
 * Append a tool to My Tools (persisted settings). Returns the stored tool.
 *
 * ⚠ Every My Tools / section mutation below is wrapped in {@link settingsEdit}
 * so it lands on the SETTINGS undo stack. What is deliberately NOT wrapped, and
 * why, is at {@link applyTool}.
 */
export function addToMyTools(tool: CustomTool): CustomTool {
  const stored = { ...tool, id: newId() };
  settingsEdit(`Add “${stored.name}”`, () => {
    useSettingsStore.getState().update((s) => ({ ...s, customTools: [...s.customTools, stored] }));
  });
  return stored;
}

/** Capture the markup and add it straight to My Tools (convenience). */
export function saveMarkupAsTool(m: Markup, name?: string): CustomTool | null {
  const tool = captureTool(m, name);
  return tool ? addToMyTools(tool) : null;
}

/** Build a symbol (stamp) CustomTool from a placed symbol markup (null if not a
 *  symbol). Keeps the glyph + its stroke colour so the saved stamp re-places it. */
export function captureSymbolTool(m: Markup, name?: string): CustomTool | null {
  if (m.type !== "symbol") return null;
  const subj = (m.subject ?? "").trim();
  return {
    id: newId(),
    name: name || subj || "Stamp",
    baseTool: "symbol",
    symbolId: m.symbolId,
    style: styleOf(m),
  };
}

/** Capture a placed symbol and add it to the Stamp Collection (My Stamps). */
export function saveMarkupAsStamp(m: Markup, name?: string): CustomTool | null {
  const tool = captureSymbolTool(m, name);
  return tool ? addToMyTools(tool) : null;
}

export function renameMyTool(id: string, name: string): void {
  settingsEdit(`Rename to “${name}”`, () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      customTools: s.customTools.map((t) => (t.id === id ? { ...t, name } : t)),
    }));
  });
}

/** Update an existing tool or stamp in My Tools in place (persisted via settings undo). */
export function updateMyTool(id: string, patch: Partial<Omit<CustomTool, "id">>): CustomTool | null {
  let updated: CustomTool | null = null;
  const label = patch.name ?? useSettingsStore.getState().settings.customTools.find((t) => t.id === id)?.name ?? "tool";
  settingsEdit(`Update “${label}”`, () => {
    useSettingsStore.getState().update((s) => {
      const next = s.customTools.map((t) => {
        if (t.id !== id) return t;
        updated = { ...t, ...patch, id: t.id };
        return updated;
      });
      return { ...s, customTools: next };
    });
  });
  return updated;
}

/**
 * Delete a saved tool or stamp.
 *
 * ⚠⚠ **Both guards on this verb were paid for by driving it.** The confirm
 * (defect 34, `ConfirmDialog` at the two call sites) stops the accidental
 * click; the settings undo stack is what makes the deliberate one recoverable.
 * Before either, a delete was one click and the `Ctrl+Z` after it took two
 * markups off the sheet instead.
 */
export function deleteMyTool(id: string): void {
  const doomed = useSettingsStore.getState().settings.customTools.find((t) => t.id === id);
  settingsEdit(`Delete “${doomed?.name ?? "tool"}”`, () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      customTools: s.customTools.filter((t) => t.id !== id),
    }));
  });
}

/**
 * Whether a custom tool belongs to a panel's partition. **Stamps — both library
 * symbols and composite `group` stamps — belong to the Stamp Collection;
 * everything else to the Takeoff Hanger.** Section names are scoped this way, so
 * a same-named section in the other panel is untouched by rename/delete.
 *
 * ⚠⚠ **This is the ONE rule, and it used to be one of three that disagreed.**
 * Composite stamps (`baseTool: "group"`, from "Add selected as stamp") arrived
 * after this helper, and each surface then answered the question for itself:
 * `StampCollectionPanel` listed `symbol || group`, `TakeoffHangerPanel` listed
 * `!== "symbol"`, and this said group was the Hanger's. So a composite stamp
 * appeared in BOTH panels, and — because rename/delete of a section route
 * through here — renaming a Stamp Collection section left every composite stamp
 * in it pointing at a section name that no longer existed. Measured: the symbol
 * beside it followed the rename, the composite did not.
 *
 * ⚠ Both panels import this now. A fourth surface must too; a local filter is
 * how the last one drifted.
 */
export function toolBelongsToPanel(t: CustomTool, panel: ToolPanel): boolean {
  const isStamp = t.baseTool === "symbol" || t.baseTool === "group";
  return panel === "stampCollection" ? isStamp : !isStamp;
}

/** The reserved "Favorites" section name (a pinned set inside My Tools). */
export const FAVORITES_SECTION = "Favorites";

/** Pin a hanger tool to Favorites. A saved My Tool is moved into the Favorites
 *  section; a catalog/default/recent tool is copied into My Tools there. Creates
 *  the section on first use. */
export function addToFavorites(tool: CustomTool): void {
  // ⚠ Two settings writes, ONE undo entry — `settingsEdit` nests, and the
  // outermost call is the one that records. Undoing this must not leave an
  // empty Favorites section behind.
  settingsEdit(`Add “${tool.name}” to Favorites`, () => {
    addMyToolsSection(FAVORITES_SECTION, "toolbox");
    const isMyTool = useSettingsStore.getState().settings.customTools.some((t) => t.id === tool.id);
    if (isMyTool) setToolSection(tool.id, FAVORITES_SECTION);
    else addToMyTools({ ...tool, section: FAVORITES_SECTION });
  });
}

/** Unpin a My Tool from Favorites (falls back to ungrouped My Tools). */
export function removeFromFavorites(id: string): void {
  settingsEdit("Remove from Favorites", () => setToolSection(id, undefined));
}

/** Move a My Tools entry into a custom section (null/undefined = ungrouped). */
export function setToolSection(id: string, section: string | undefined): void {
  settingsEdit(section ? `Move to “${section}”` : "Move to ungrouped", () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      customTools: s.customTools.map((t) => (t.id === id ? { ...t, section: section || undefined } : t)),
    }));
  });
}

/** Create a section in a panel (no-op if blank or a duplicate). Returns its name. */
export function addMyToolsSection(name: string, panel: ToolPanel = "toolbox"): string | null {
  const n = name.trim();
  if (!n) return null;
  settingsEdit(`New section “${n}”`, () => {
    useSettingsStore.getState().update((s) =>
      s[panel].sections.includes(n)
        ? s
        : { ...s, [panel]: { ...s[panel], sections: [...s[panel].sections, n] } },
    );
  });
  return n;
}

export function renameMyToolsSection(oldName: string, newName: string, panel: ToolPanel = "toolbox"): void {
  const n = newName.trim();
  if (!n || n === oldName) return;
  settingsEdit(`Rename section to “${n}”`, () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      [panel]: { ...s[panel], sections: s[panel].sections.map((x) => (x === oldName ? n : x)) },
      customTools: s.customTools.map((t) =>
        t.section === oldName && toolBelongsToPanel(t, panel) ? { ...t, section: n } : t,
      ),
    }));
  });
}

/** Delete a section; its tools fall back to ungrouped (never deleted). */
export function deleteMyToolsSection(name: string, panel: ToolPanel = "toolbox"): void {
  settingsEdit(`Delete section “${name}”`, () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      [panel]: { ...s[panel], sections: s[panel].sections.filter((x) => x !== name) },
      customTools: s.customTools.map((t) =>
        t.section === name && toolBelongsToPanel(t, panel) ? { ...t, section: undefined } : t,
      ),
    }));
  });
}

/**
 * Import a whole tool set (from Redline JSON or Bluebeam `.btx`) into a new
 * non-colliding custom section in a single undoable settings edit.
 */
export function importToolSet(
  name: string,
  tools: readonly CustomTool[],
  panel: ToolPanel = "toolbox",
): { section: string; added: number; skippedPanel: number } {
  const matching = tools.filter((t) => toolBelongsToPanel(t, panel));
  const skippedPanel = tools.length - matching.length;
  if (matching.length === 0) return { section: "", added: 0, skippedPanel };

  const existing = new Set(useSettingsStore.getState().settings[panel].sections);
  const base = name.trim() || "Imported Tools";
  let section = base;
  let n = 2;
  while (existing.has(section)) section = `${base} (${n++})`;

  settingsEdit(`Import tool set “${section}”`, () => {
    useSettingsStore.getState().update((s) => ({
      ...s,
      [panel]: { ...s[panel], sections: [...s[panel].sections, section] },
      customTools: [
        ...s.customTools,
        ...matching.map((t) => ({ ...t, id: newId(), section })),
      ],
    }));
  });
  return { section, added: matching.length, skippedPanel };
}

/**
 * Reorder a My Tools entry by one slot (dir -1 = up, +1 = down) **within the
 * list the panel is displaying** — `siblingIds` is that list, in display order.
 *
 * ⚠⚠ **One slot as the USER sees it, not one index in the array.**
 * `customTools` holds both panels' tools; the panels each show their own half.
 * Swapping with `i + dir` therefore swapped with whatever happened to be next in
 * the combined list — often a stamp the Hanger does not display — so "Move down"
 * did NOTHING visible and had to be clicked again, once per hidden neighbour,
 * with no feedback. Measured: `[Red Box, North Arrow, Blue Line]`, move Red Box
 * down, panel still reads `[Red Box, Blue Line]`.
 *
 * ⚠⚠ **And the first fix for that was one drift behind the UI — defect 33.** It
 * swapped with the next entry in the same PANEL partition, but a panel does not
 * render one list: SECTIONS split it into several displayed groups. So "Move
 * Down" on the last stamp of a section swapped it with a stamp in ANOTHER
 * section — ✅ measured on `:97`: the persisted order went `[single, two-box,
 * (Doors) two-box]` → `[single, (Doors) two-box, two-box]` and the screen was
 * **pixel-identical, AE 0 over the whole 1436x1130 tab**. A second click then
 * did nothing at all (settings.json byte-identical), because the entry had
 * reached the end of the array, and "Move Down" stayed enabled through both.
 *
 * ⚠ So the caller passes the group. Only the panel knows what it renders — the
 * ungrouped rows are `!t.section || !sections.includes(t.section)`, which no
 * engine-side reconstruction from `(panel, section)` would get right — and a
 * disabled bound computed from any other list is the same defect wearing the
 * shape of a greyed-out menu item. Non-adjacent entries simply trade places, so
 * every other group keeps its order.
 */
export function moveMyTool(id: string, dir: -1 | 1, siblingIds: readonly string[]): void {
  const at = siblingIds.indexOf(id);
  if (at < 0) return;
  const otherId = siblingIds[at + dir];
  // Either end of the displayed group: nothing to trade with. The menu greys
  // these out, and this is the same answer when it does not.
  if (otherId === undefined) return;
  settingsEdit(dir < 0 ? "Move Up" : "Move Down", () => {
    useSettingsStore.getState().update((s) => {
      const list = [...s.customTools];
      const i = list.findIndex((t) => t.id === id);
      const j = list.findIndex((t) => t.id === otherId);
      if (i < 0 || j < 0) return s;
      [list[i], list[j]] = [list[j], list[i]];
      return { ...s, customTools: list };
    });
  });
}

/** The panel view that renders a tool's NAME. Symbol view draws swatches only. */
export const NAME_VIEW = "detail";

/**
 * Show a panel's tool names, so an inline rename has somewhere to land.
 *
 * ⚠⚠ **Defect 32.** `Rename` sets the panel's `editing` id, and the input that
 * reveals is inside `{view === "detail" && …}` — while `stampCollection.view`
 * defaults to **`"symbol"`**. In the view the panel opens in, Rename changed
 * state and rendered **nothing at all**: ✅ measured on `:97` first (16 frames
 * across the click, no dialog and no inline field in any, names unchanged on
 * disk) and diagnosed afterwards. ⚠ And the state is not discarded — a click
 * from the PREVIOUS session was still pending hours later, and switching to
 * Detail view put the input on screen with the old name in it.
 *
 * ⚠ Of the three shapes this could take, renaming shows the names:
 *  - Symbol view **cannot host the field**. The cell is `width:auto` around a
 *    20-64px swatch in a wrapping grid, so an input there is unusable and
 *    reflows the row.
 *  - Symbol view shows **no name to edit** — the same gate hides `.tbx-tool-name`,
 *    which is why "both saved stamps are called Rectangle" was visible only in
 *    `settings.json`. A rename in it would be blind going in and coming out.
 *  - Disabling Rename with a reason (this repo's §H7 convention) is honest, but
 *    it leaves a basic verb unreachable until the user finds the ⋮ menu, and the
 *    reason string would have to teach the view system to say why.
 * ⚠ The switch is visible and reversible: the ⋮ menu marks the current view with
 * a ✓, and it is one click back. `toolbox.view` defaults to `"detail"` so the
 * Takeoff Hanger never showed this — its Rename is the same code, and it breaks
 * identically the moment a user picks Symbol view there.
 */
export function revealToolNames(panel: ToolPanel): void {
  useSettingsStore.getState().update((s) =>
    s[panel].view === NAME_VIEW ? s : { ...s, [panel]: { ...s[panel], view: NAME_VIEW } },
  );
}

/**
 * Apply a saved tool: activate its base drawing tool and write its style so the
 * next markup drawn uses that appearance. Text tools also push their font
 * settings into `settings.text`. Records the tool into Recent Tools.
 *
 * ⚠⚠ **NOT wrapped in `settingsEdit`, and the omission is the decision.** This
 * writes settings (`toolDefaults` / `text`) as a side effect of ARMING a tool,
 * which a user reads as picking up a pen, not as editing their tool library.
 * Wrapping it would put an entry on the settings stack for every click on every
 * swatch, so the `Ctrl+Z` after deleting a stamp would undo the arming that
 * followed it and the stamp would stay deleted — the same skip, one layer in.
 * The undoable set is **what the My Tools list contains and in what order**;
 * `revealToolNames` (view) and the Size slider (`iconSize`) are out for the same
 * reason, and `settingsHistory`'s patch diff is what keeps an undo from
 * reverting them by accident.
 */
/**
 * The SUBJECT a tool stamps on what it draws, or null when it stamps none of its own.
 *
 * ⚠⚠ ONE rule, read by `applyTool` (which pre-tags the markups) and by a tool-set legend
 * (§1814, `toolSetLegendSubjects`), so the legend counts exactly what the tools tagged. Only a
 * MEASUREMENT preset tags: an ordinary rectangle tool's markups carry the base default
 * ("Rectangle"), which every other rectangle on the sheet shares — a legend keyed on that would
 * count markups the tool set never made.
 */
export function toolPresetSubject(tool: CustomTool): string | null {
  if (!MEASURE_TOOL_IDS.has(tool.baseTool)) return null;
  if (!(tool.subject || tool.label || tool.depth != null)) return null;
  return tool.subject ?? tool.name;
}

/** §1814 — the subjects a tool-set legend counts: those its tools tag, each once. */
export function toolSetLegendSubjects(tools: readonly CustomTool[]): string[] {
  return [...new Set(tools.map(toolPresetSubject).filter((x): x is string => !!x))];
}

export function applyTool(tool: CustomTool): void {
  const base = tool.baseTool;
  const isMeasure = MEASURE_TOOL_IDS.has(base);
  useSettingsStore.getState().update((s) => {
    const next = { ...s };
    // The text tool draws from `settings.text`; measurement tools all share the
    // `toolDefaults.measure` appearance; every other base reads `toolDefaults[base]`.
    const styleSlot = isMeasure ? "measure" : base;
    if (base === "text") {
      if (tool.text) next.text = { ...s.text, ...tool.text };
    } else if (Object.keys(tool.style ?? {}).length) {
      const merged: Record<string, unknown> = {
        ...(s.toolDefaults as Record<string, object>)[styleSlot],
        ...tool.style,
      };
      if (tool.style.customLine !== undefined) delete merged.dashArray;
      else if (tool.style.dashArray !== undefined) delete merged.customLine;
      else if (tool.style.lineStyle !== undefined) {
        delete merged.customLine;
        delete merged.dashArray;
      }
      if (tool.style.customHatch !== undefined) delete merged.hatch;
      else if (tool.style.hatch !== undefined) delete merged.customHatch;
      else if ("fillColor" in tool.style) {
        delete merged.hatch;
        delete merged.customHatch;
        if (tool.style.hatchScale === undefined) delete merged.hatchScale;
      }
      next.toolDefaults = {
        ...s.toolDefaults,
        [styleSlot]: merged,
      };
    }
    return next;
  });
  // A symbol tool also selects which library glyph the SymbolTool will place.
  if (base === "symbol" && tool.symbolId) {
    useSceneStore.getState().setActiveSymbol(tool.symbolId);
  } else if (base === "group" || tool.markups?.length) {
    /**
     * ⚠ `tool.markups?.length` is the §1826 Drawing-Mode arm: a tool captured
     * with Properties Mode OFF carries its own geometry, and placing it must
     * drop that geometry rather than arm a bare drawing tool. It reaches the
     * same placer composite stamps use — the base tool is only what the markup
     * WAS, and re-arming it would throw away the dimensions the user switched
     * the mode off to keep.
     */
    // ⚠ SHIPS UNREACHED today, on purpose. `"group"` is NOT a `ToolId`, so the
    // `setActiveTool(base)` branch below would arm a tool that does not exist —
    // and only `StampCollectionPanel` places composite stamps, which calls
    // `setActiveStampGroup` itself and never comes through here. Handled anyway
    // so the seam cannot bite the next surface that reaches for `applyTool`;
    // no mutant kills this line, and that is stated rather than papered over.
    useSceneStore.getState().setActiveStampGroup(tool);
  } else {
    useSceneStore.getState().setActiveTool(base as ToolId);
  }
  // A measurement preset also pre-tags its markups with the trade/item subject so
  // they roll up per-trade in the Markups List. Set AFTER setActiveTool (which
  // clears a stale preset). Cleared when a non-measurement base is chosen.
  const presetSubject = toolPresetSubject(tool);
  if (presetSubject !== null) {
    useSceneStore.getState().setActiveTakeoff({
      tool: base as ToolId,
      subject: presetSubject,
      label: tool.label,
      depth: tool.depth,
      ...(tool.customDefaults ? { customDefaults: tool.customDefaults } : {}),
      ...(tool.assemblyId ? { assemblyId: tool.assemblyId } : {}),
    });
  } else {
    useSceneStore.getState().setActiveTakeoff(null);
  }
  useRecentToolsStore.getState().push(tool);
}

/**
 * Built-in, read-only starter tools — an always-present set of common AEC
 * markups. Apply directly, or copy into My Tools to customise. Stable ids so a
 * copy of a default reads distinctly from the original.
 */
export const DEFAULT_TOOLS: readonly CustomTool[] = [
  { id: "default-cloud", name: "Revision Cloud", baseTool: "rectangle",
    style: { strokeColor: "#e53935", strokeWidth: 2, lineStyle: "cloud", fillColor: null } },
  { id: "default-redbox", name: "Red Box", baseTool: "rectangle",
    style: { strokeColor: "#e53935", strokeWidth: 2, lineStyle: "solid", fillColor: null } },
  { id: "default-highlight", name: "Highlight", baseTool: "rectangle",
    style: { noStroke: true, strokeColor: "#fdd835", fillColor: "#fdd835", fillOpacity: 0.35, strokeWidth: 1 } },
  { id: "default-arrow", name: "Red Arrow", baseTool: "arrow",
    style: { strokeColor: "#e53935", strokeWidth: 2, arrowHead: "arrow" } },
  { id: "default-line", name: "Blue Line", baseTool: "line",
    style: { strokeColor: "#1e88e5", strokeWidth: 2, lineStyle: "solid" } },
  { id: "default-oval", name: "Green Oval", baseTool: "ellipse",
    style: { strokeColor: "#43a047", strokeWidth: 2, fillColor: null } },
  { id: "default-note", name: "Red Note", baseTool: "text",
    style: { strokeColor: "#e53935" }, text: { color: "#e53935", bold: true, fontSize: 14 } as CustomTool["text"] },
];

/** Symbol / stamp default tools, grouped by family (callouts, electrical,
 *  plumbing) — one per entry in the symbol registry. */
export const SYMBOL_TOOLS: readonly CustomTool[] = SYMBOLS.map((def) => ({
  id: `default-sym-${def.id}`,
  name: def.name,
  baseTool: "symbol" as const,
  symbolId: def.id,
  style: { strokeColor: def.color ?? "#1a1a1a", strokeWidth: 1.5 },
}));

// ── Recent Tools (session-only) ──────────────────────────────────────────────

/**
 * §1826 **Maximum Recents**, read at push time. Was `const MAX_RECENTS = 12`.
 * ⚠ Read rather than captured: the store is a module singleton created once, so
 * a captured value could never follow the setting.
 */
const maxRecents = (): number => useSettingsStore.getState().settings.toolbox.maxRecents;

/**
 * Trim `list` to at most `cap` entries **of each panel's kind**, preserving
 * order.
 *
 * ⚠⚠ **The cap used to be one number over one shared array, and stamps evicted
 * the hanger tools out of a list stamps are never shown in.** Measured: apply
 * three hanger tools then twelve stamps, and Recent Tools — which filters to
 * `toolBelongsToPanel(t, "toolbox")` — displayed **nothing**. The twelve that
 * displaced them appear in no Recents list anywhere, because the Stamp
 * Collection panel has no Recents section. So the user's Recent Tools emptied
 * itself while they worked and no surface could say why.
 *
 * ⚠ `lastHanger`, three lines below, already partitioned by exactly this rule —
 * the array beside it did not. One question, two answers, which is the defect
 * this whole file's tests are about.
 */
const capByPanel = (list: CustomTool[], cap: number): CustomTool[] => {
  const seen: Record<string, number> = { toolbox: 0, stampCollection: 0 };
  return list.filter((t) => {
    const panel: ToolPanel = toolBelongsToPanel(t, "toolbox") ? "toolbox" : "stampCollection";
    return ++seen[panel] <= cap;
  });
};

interface RecentToolsState {
  recents: CustomTool[];
  /** The last-applied non-symbol tool — re-fired by the rail Takeoff tool. */
  lastHanger: CustomTool | null;
  /** Record a used tool at the front (dedup by base+style), capped. */
  push: (tool: CustomTool) => void;
  /** Re-apply the cap after {@link maxRecents} is lowered. */
  trim: () => void;
  clear: () => void;
}

/**
 * What makes two used tools "the same" for the Recents list.
 *
 * ⚠⚠ **`symbolId` and `markups` are part of a tool's identity, and leaving them
 * out made Recent Stamps hold exactly ONE stamp.** The signature was base + style
 * + text + takeoff tagging — but every stamp of a family shares its style, so all
 * **45** red symbols in the library produced an identical signature and deduped
 * to a single entry. Place a Keynote, then a Detail Callout, then a Section Mark,
 * and Recents showed only the last: `MAX_RECENTS` is 12 and the effective
 * capacity for those 45 was 1.
 *
 * ⚠ Composite stamps were worse — `baseTool: "group"` with `style: {}` is the
 * same signature for EVERY one of them, so a whole Stamp Collection of composites
 * collapsed into one recent regardless of contents.
 *
 * ⚠ `name` is deliberately still absent: renaming a tool must not make it a
 * different one, which is the property the dedup exists to provide.
 *
 * ⚠⚠ **DEFECT 35 — and the style bag is why.** Recent Tools listed the same
 * tool twice: `Line` beside `Blue Line`, and `1/2" EMT Conduit` twice. Applying
 * a preset pushes the PRESET (a sparse bag — the takeoff catalog's conduit
 * carries **3** keys), and drawing with it pushes the CAPTURED markup, whose
 * bag is every key `styleOf` finds resolved on the drawn shape — **12**. Same
 * pen, same ink, two rows, and stringifying two sparse objects can differ on
 * KEY ORDER alone even when they hold the same pairs.
 *
 * So identity is the appearance the tool would DRAW, not the bag it happens to
 * carry: {@link effectiveStyle} resolves every key through the same
 * `resolveToolStyle` the drawing path uses, in a fixed order. A preset that
 * omits `fillOpacity` and a capture that states the default value are then one
 * tool, which is what a user sees. ⚠ Two tools that differ in any key a user
 * could see still differ — resolution only fills what was missing.
 */
const effectiveStyle = (t: CustomTool): unknown[] => {
  const resolved = resolveToolStyle(useSettingsStore.getState().settings, t.baseTool) as Record<string, unknown>;
  const own = (t.style ?? {}) as Record<string, unknown>;
  // ⚠ A fixed key ORDER, not Object.keys: the whole point is that two bags
  // holding the same pairs must produce the same string.
  return STYLE_KEYS.map((k) => own[k] ?? resolved[k] ?? null);
};

const sig = (t: CustomTool) =>
  [
    t.baseTool,
    JSON.stringify(effectiveStyle(t)),
    JSON.stringify(t.text ?? {}),
    t.subject ?? "",
    t.label ?? "",
    t.depth ?? "",
    t.symbolId ?? "",
    // A composite stamp IS its contents; two with different markups are two tools.
    t.markups ? JSON.stringify(t.markups) : "",
  ].join("|");

export const useRecentToolsStore = create<RecentToolsState>((set) => ({
  recents: [],
  lastHanger: null,
  push: (tool) =>
    set((st) => {
      const s = sig(tool);
      const prior = st.recents.find((t) => sig(t) === s);
      const deduped = st.recents.filter((t) => sig(t) !== s);
      /**
       * ⚠ **The dedup keeps the name it already had.** ✅ Driven on `:97` while
       * closing defect 35: apply `Blue Line`, draw with it, and the surviving
       * row was renamed **`Line`** — because the second push is the CAPTURED
       * markup, and a capture's name falls back to its base tool
       * (`defaultToolName`). Merging two rows into one is the fix; renaming the
       * survivor to the generic word is the fix taking something with it. Worse
       * on a takeoff preset, where `1/2" EMT Conduit` would have become
       * `Multi-Length` in the list that exists to re-fire it.
       *
       * ⚠ Consistent with `name` being outside {@link sig}: if the name cannot
       * make two tools different, it cannot be the thing a redraw overwrites.
       */
      const entry = { ...tool, name: prior?.name ?? tool.name, id: newId() };
      return {
        recents: capByPanel([entry, ...deduped], maxRecents()),
        // ⚠ The partition rule, not a second spelling of it. `!== "symbol"` let a
        // COMPOSITE stamp become the rail Takeoff tool's `lastHanger`, so that
        // button would have re-fired a stamp.
        lastHanger: toolBelongsToPanel(tool, "toolbox") ? tool : st.lastHanger,
      };
    }),
  /**
   * ⚠⚠ **Lowering the cap has to act NOW, not at the next push.** Without this
   * the setting reads as broken: set Maximum Recents to 4 with 12 rows on
   * screen and nothing happens until you apply another tool — and if you never
   * do, the list stays at 12 for the rest of the session. `push` is not the
   * only moment the cap can be violated; the moment the CAP moves is the other.
   */
  trim: () => set((st) => ({ recents: capByPanel(st.recents, maxRecents()) })),
  clear: () => set({ recents: [] }),
}));

/**
 * Set §1826's Maximum Recents, and apply it to the list already on screen.
 *
 * ⚠ The single owner of that pair. Two callers set this — the Toolbox panel's
 * properties menu and the Settings panel — and a second spelling of "write the
 * setting, then trim" is exactly how `toolBelongsToPanel` grew four spellings.
 */
export function setMaxRecents(n: number): void {
  const clamped = Math.max(1, Math.min(50, Math.round(n)));
  useSettingsStore.getState().update((s) => ({ ...s, toolbox: { ...s.toolbox, maxRecents: clamped } }));
  useRecentToolsStore.getState().trim();
}

/** Record a markup's current appearance into Recent Tools (on draw or after an
 *  edit), so a just-used/adjusted configuration resurfaces in the Takeoff Hanger.
 *  Symbols return null from captureTool and are skipped (they re-enter via
 *  activeSymbolId). */
export function recordRecentFromMarkup(m: Markup): void {
  const rt = captureTool(m);
  if (rt) useRecentToolsStore.getState().push(rt);
}

/**
 * Rail **Takeoff** tool: re-fire the most-recently-used Takeoff Hanger tool
 * (measurement preset or general shape/text preset). Falls back to the plain
 * Length tool when nothing's been used yet.
 */
export function activateHangerTool(): void {
  const last = useRecentToolsStore.getState().lastHanger;
  if (last) applyTool(last);
  else useSceneStore.getState().setActiveTool("length");
}

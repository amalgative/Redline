import { create } from "zustand";
import type { Markup, MarkupId, MarkupType } from "../engine/scene/markup";
import type { MarkupFormat } from "../engine/scene/format";
import type { CustomTool } from "../engine/settings/schema";
import { defaultLayers, type Layer, type LayerId } from "../engine/scene/layer";
import { lookupSymbolMeta } from "../engine/symbols/symbolLookup";

/**
 * The active tool. Beyond Select + the markup-drawing tools, this includes the
 * NAVIGATION tools (pan/zoom/textselect) — viewport modes that don't mutate the
 * scene (handled in the Viewport, not the markup command engine). Disabled
 * "coming soon" tools in the toolbar are NOT valid here (they never activate).
 */
export type ToolId =
  | "select"
  | "pan"
  | "zoom"
  | "textselect"
  | "loupe"
  // §328 — a free-form selection loop. Selects, never creates: it is a
  // NAVIGATION-family tool that happens to be drawn.
  | "lasso"
  // §556, §905 — sweeps away pen ink. Creates no markup and selects nothing; it
  // is the only tool whose whole effect is a DELETION, which is why it needs an
  // explicit id here rather than joining via MarkupType.
  | "eraser"
  /**
   * §348/§869 — Select Redact. Builds `type: "redaction"` markups out of a TEXT
   * SELECTION, so like `highlight` it has no entry in the tool registry and is
   * driven by `Viewport.tsx` (`isTextMarkTool`). It needs an explicit id here
   * for the same reason `eraser` does: it does not join via `MarkupType`,
   * because the markup it creates is named for the OTHER redaction tool.
   */
  | "redactselect"
  /**
   * Fill & Sign: stamps the active SAVED SIGNATURE as an image markup.
   *
   * ⚠ It needs an explicit id here for the same reason `eraser` does — it does
   * not join via `MarkupType`, because what it creates is an `image`, named for
   * the Insert Image tool.
   * ⚠⚠ A PICTURE of a signature, not a cryptographic one. Real signing
   * (`redline.sign.digitalIds`) is deferred as its own project, and the
   * signature FIELDS the Signatures panel places are a third, separate thing.
   */
  | "signature"
  | "setscale"
  | "setorigin" // §43.1 — where typed coordinates are measured from
  | "regionscale"
  // Transient mode: drag a rectangle to pick the region for Create Page Labels ▸
  // From Region. Creates no markup; hands the rect to the app via the tool ctx.
  | "labelregion"
  // Transient mode: drag a rectangle around a sheet's title block for Save a
  // Tagged Copy (Phase 3). Creates no markup; hands the rect to the app.
  | "titleblockregion"
  // Transient mode: drag a rectangle around a drawing schedule for Schedule Extractor.
  | "scheduleregion"
  // Transient mode: drag a rectangle to crop a high-DPI region for the AI Assistant.
  | "airegion"
  // Transient mode: drag a rectangle to set an unlinked flag's Snapshot View
  // action target (Feature_list.md §1635). Creates no markup.
  | "snapshotregion"
  | "croppage"
  // Drag a rectangle to ERASE the page content under it (Feature_list.md:340).
  // ⚠ Creates no markup, and unlike every other region tool it rewrites the
  // document's bytes — see `engine/edit/eraseRun.ts`.
  | "eraseregion"
  // Click a piece of the drawing's own text to edit it in place (spec.md §45.1).
  // ⚠ Creates no markup; like Erase Content it rewrites the document's bytes.
  | "edittext"
  // Click a LINE of the drawing's own text to re-wrap its paragraph (spec.md §45.2).
  // ⚠ Creates no markup; rewrites the document's bytes, like Edit Text.
  | "editparagraph"
  // Click, move, resize, replace, delete, or insert embedded raster images directly
  // in the PDF content stream (`engine/edit/pageImages.ts`).
  | "editimage"
  // Click on the sheet to pick (x, y) coordinates for `Edit ▸ PDF Content ▸ Insert Text Block…`.
  | "inserttext"
  // Click, drag, recolor, or delete existing PDF vector paths directly in the content stream.
  | "editvectors"
  | "formfield"
  // Drag a rectangle to define a clickable hyperlink area (Feature_list §1736).
  // Creates no markup — hyperlinks live in linksStore, not the scene.
  | "hyperlink"
  // Drag a rectangle around a symbol to use it as a Visual Search template
  // (Feature_list §1376). Creates no markup.
  | "visualregion"
  // Drag a rectangle to define a Space — a room/zone that auto-tags the markups
  // inside it (Feature_list §137). Creates no markup.
  | "space"
  // CLICK inside an enclosed shape on the drawing; the fill traces its boundary
  // and the app turns it into an Area measurement (Feature_list §649).
  | "dynamicfill"
  // Subtract a void from an EXISTING Area measurement (Feature_list §645, §647).
  // Creates no markup of its own — it modifies the one it is aimed at.
  | "polygoncutout"
  | "ellipsecutout"
  // Define a Space by clicking its corners — the L-shaped rooms the rectangle
  // tool cannot express. Creates no markup; Spaces live in spacesStore.
  | "spacepoly"
  | "matchline"
  | "stitchregion"
  // §171 — click the same feature on two sheets to align them. Creates no
  // markup; the picks accumulate in registrationStore until six are in.
  | "registerpoint"
  // Measure tools that build a shared markup type ("polylength") need explicit
  // ids; single-type tools (length, count, …) auto-join via MarkupType.
  | "multilength"
  | "perimeter"
  // Manual annotation dimension (Draw group): builds a "lengthdim" markup with
  // user-entered text instead of a computed length.
  | "dimension"
  // Places a library symbol (which one = `activeSymbolId`); builds a "symbol"
  // markup. The tool-chest "Stamp" button re-enters this with the last symbol.
  | "stamp"
  // Capture (snapshot) a page region into an "image" markup.
  | "capture"
  | MarkupType;

/**
 * Tools that MODIFY THE SELECTED MARKUP rather than draw one of their own — arming one
 * must not throw away the thing it is about to work on.
 *
 * ⛔⛔ **The cutout tools' "a selected Area wins" was UNREACHABLE until 2026-10-02.**
 * `cutoutTools.ts` `resolveTarget` prefers the selected Area and says why: hit-testing
 * picks *"whatever happens to be under the first vertex"*. But every route that arms a
 * tool — the Tools menu, the rail, a shortcut — comes through `setActiveTool`, which
 * cleared the selection for anything but Select. So the preferred branch could only be
 * reached by a unit test that built the context by hand, and on screen a cutout always
 * went to whichever Area was on top under the first click. With one Area nested inside
 * another (a room inside a floor plate) the outer one could not be cut at all where the
 * inner one covered it. Observed 2026-08-04 by `probe-cutouts.mjs` (*"1 selected → none
 * the moment the menu item is clicked"*), reported, never concluded.
 *
 * ⚠ The rule it is an exception to still holds for every DRAWING tool: the quick-settings
 * bar must show the new tool's defaults, not the last-selected markup's. A cutout tool
 * has no defaults of its own — it creates no markup — so there is nothing to show instead.
 * ⚠ Add a tool here only if it creates no markup AND reads `getSelectedMarkups()` to
 * choose what it modifies.
 */
export const ACTS_ON_SELECTION: ReadonlySet<ToolId> = new Set<ToolId>(["polygoncutout", "ellipsecutout"]);

/** A single document's scene: its markups, selection, layers, and active layer. */
export interface DocScene {
  markups: Markup[];
  selection: MarkupId[];
  /** Markup layers (flat). New markups are placed on `activeLayerId`. */
  layers: Layer[];
  activeLayerId: LayerId | null;
}

/** Stable empty scene for documents with no state yet (avoids new identities). */
export const EMPTY_SCENE: DocScene = Object.freeze({
  markups: [],
  selection: [],
  layers: [],
  activeLayerId: null,
});

/** A brand-new document's scene: one default layer, made active. */
function freshScene(): DocScene {
  const layers = defaultLayers();
  return { markups: [], selection: [], layers, activeLayerId: layers[0].id };
}

interface SceneStore {
  /** Per-document scenes, keyed by document id. */
  scenes: Record<string, DocScene>;
  /** The active tool is app-global — it applies to whichever document you draw in. */
  activeTool: ToolId;
  /** When the active tool is "symbol", which library glyph the SymbolTool places
   *  (set by the Toolbox when you pick a symbol tool). */
  activeSymbolId: string | null;
  /** Live pre-placement label for the active symbol (editable before stamping;
   *  advances automatically after placement when `activeSymbolAutoIncrement` is on). */
  activeSymbolLabel: string | null;
  /** Whether placing the active symbol advances `activeSymbolLabel` for the next click. */
  activeSymbolAutoIncrement: boolean;
  /** When the Stamp tool should place a COMPOSITE stamp (a saved group) instead of
   *  a single library symbol — the group CustomTool to drop. Set by picking a
   *  group stamp; cleared by picking a plain symbol. */
  activeStampGroup: CustomTool | null;
  /** Pending takeoff preset — the default Subject/Label a measurement tool tags
   *  its markups with (set by a Takeoff Tools measurement preset). `tool` is the
   *  measurement tool id it applies to, so a stale preset never leaks onto a
   *  different tool. Persists across revert-to-select so a run of the same preset
   *  stays tagged; cleared when a different drawing tool is chosen. */
  activeTakeoff: {
    tool: ToolId;
    subject: string;
    label?: string;
    depth?: number;
    customDefaults?: Record<string, string>;
    assemblyId?: string;
  } | null;
  /** Pending Subject/Name typed into the Properties panel BEFORE drawing — applied
   *  to the next markup the active tool draws (so a run lands pre-named). `tool`
   *  scopes it to one tool; persists across revert-to-select, cleared when a
   *  different drawing tool is chosen. `activeTakeoff` takes precedence. */
  pendingSubject: { tool: ToolId; text: string } | null;
  /** Pre-placement defaults for the Flag tool (typed in the Flags panel before clicking). */
  activeFlagDefaults: { label: string; color: string | null };
  /** Format Painter brush: the appearance copied from a markup (markup.copyFormat),
   *  awaiting a paint. Non-null = the brush is "armed" — a canvas click paints it
   *  onto the hit markup. Cleared by Escape / a tool change / re-invoking the menu. */
  formatBrush: MarkupFormat | null;

  createScene: (docId: string) => void;
  destroyScene: (docId: string) => void;
  setActiveTool: (t: ToolId) => void;
  /** Pick the symbol the SymbolTool will place next (also switches to "stamp"). */
  setActiveSymbol: (id: string) => void;
  /** Update the live pre-placement label of the currently armed stamp. */
  setActiveSymbolLabel: (label: string | null) => void;
  /** Toggle sequential auto-incrementing on commit for the currently armed stamp. */
  setActiveSymbolAutoIncrement: (on: boolean) => void;
  /** Arm the Stamp tool to place a composite group stamp (also switches to stamp). */
  setActiveStampGroup: (tool: CustomTool) => void;
  /** Set (or clear) the pending takeoff preset subject/label/depth. */
  setActiveTakeoff: (
    t: {
      tool: ToolId;
      subject: string;
      label?: string;
      depth?: number;
      customDefaults?: Record<string, string>;
      assemblyId?: string;
    } | null,
  ) => void;
  /** Set (or clear) the pending Subject/Name for the next drawn markup. */
  setPendingSubject: (t: { tool: ToolId; text: string } | null) => void;
  /** Update pre-placement defaults for the Flag tool. */
  setActiveFlagDefaults: (patch: Partial<{ label: string; color: string | null }>) => void;
  /** Arm (or clear, with null) the Format Painter brush. */
  setFormatBrush: (f: MarkupFormat | null) => void;

  addMarkup: (docId: string, m: Markup) => void;
  insertMarkups: (docId: string, ms: Markup[]) => void;
  /** Replace the whole markups array (for z-order reordering). */
  setMarkups: (docId: string, ms: Markup[]) => void;
  replaceMarkup: (docId: string, m: Markup) => void;
  removeMarkups: (docId: string, ids: MarkupId[]) => void;
  setSelection: (docId: string, ids: MarkupId[]) => void;
  reset: (docId: string) => void;

  /** Replace the whole layer list (load / undoable layer commands). */
  setLayers: (docId: string, layers: Layer[]) => void;
  /** Set the active layer new markups are placed on (view state, not undoable). */
  setActiveLayer: (docId: string, layerId: LayerId | null) => void;
}

/** Read a document's scene (never undefined). */
export function sceneOf(state: { scenes: Record<string, DocScene> }, docId: string | null): DocScene {
  if (!docId) return EMPTY_SCENE;
  return state.scenes[docId] ?? EMPTY_SCENE;
}

const patchScene = (
  scenes: Record<string, DocScene>,
  docId: string,
  fn: (scene: DocScene) => DocScene,
): Record<string, DocScene> => {
  const cur = scenes[docId] ?? freshScene();
  return { ...scenes, [docId]: fn(cur) };
};

/**
 * Document scene state, keyed by document id. Mutated only by commands
 * (undo/redo) and tools — never directly by React. Canvas layers subscribe to
 * this and redraw imperatively. Every mutation names the document it targets.
 */
export const useSceneStore = create<SceneStore>((set) => ({
  scenes: {},
  activeTool: "select",
  activeSymbolId: null,
  activeSymbolLabel: null,
  activeSymbolAutoIncrement: false,
  activeStampGroup: null,
  activeTakeoff: null,
  pendingSubject: null,
  activeFlagDefaults: { label: "", color: null },
  formatBrush: null,

  // Picking a plain symbol clears any armed group stamp, and vice-versa.
  setActiveSymbol: (id) => {
    const def = lookupSymbolMeta(id);
    set({
      activeSymbolId: id,
      activeSymbolLabel: def?.hasLabel ? (def.defaultLabel ?? "") : null,
      activeSymbolAutoIncrement: !!def?.autoIncrement,
      activeStampGroup: null,
      activeTool: "stamp",
    });
    if (def === undefined) {
      void import("../engine/symbols/symbols").then(({ getSymbol }) => {
        const loaded = getSymbol(id);
        if (loaded && useSceneStore.getState().activeSymbolId === id) {
          set({
            activeSymbolLabel: loaded.hasLabel ? (loaded.defaultLabel ?? "") : null,
            activeSymbolAutoIncrement: !!loaded.autoIncrement,
          });
        }
      });
    }
  },
  setActiveSymbolLabel: (activeSymbolLabel) => set({ activeSymbolLabel }),
  setActiveSymbolAutoIncrement: (activeSymbolAutoIncrement) => set({ activeSymbolAutoIncrement }),
  setActiveStampGroup: (tool) => set({ activeStampGroup: tool, activeTool: "stamp" }),
  setActiveTakeoff: (activeTakeoff) => set({ activeTakeoff }),
  setPendingSubject: (pendingSubject) => set({ pendingSubject }),
  setActiveFlagDefaults: (patch) => set((s) => ({ activeFlagDefaults: { ...s.activeFlagDefaults, ...patch } })),
  setFormatBrush: (formatBrush) => set({ formatBrush }),

  createScene: (docId) =>
    set((s) =>
      s.scenes[docId] ? s : { scenes: { ...s.scenes, [docId]: freshScene() } },
    ),
  destroyScene: (docId) =>
    set((s) => {
      if (!s.scenes[docId]) return s;
      const scenes = { ...s.scenes };
      delete scenes[docId];
      return { scenes };
    }),
  setActiveTool: (activeTool) =>
    set((s) => {
      // A takeoff preset / pending Subject stays active across revert-to-select (so
      // you can place a run of the same preset), but a switch to a DIFFERENT drawing
      // tool drops it — otherwise its Subject would leak onto an unrelated tool.
      const clears: Partial<SceneStore> = {};
      if (activeTool !== "select" && s.activeTakeoff && activeTool !== s.activeTakeoff.tool)
        clears.activeTakeoff = null;
      if (activeTool !== "select" && s.pendingSubject && activeTool !== s.pendingSubject.tool)
        clears.pendingSubject = null;
      // Switching to any non-select tool clears markup selection, so the
      // quick-settings bar shows the new tool's defaults rather than staying on
      // the previously-selected item. The Select tool keeps the selection —
      // and so does a tool that WORKS ON the selection (`ACTS_ON_SELECTION`).
      if (activeTool === "select" || ACTS_ON_SELECTION.has(activeTool)) return { activeTool, ...clears };
      let changed = false;
      const scenes: Record<string, DocScene> = {};
      for (const [id, sc] of Object.entries(s.scenes)) {
        if (sc.selection.length) {
          scenes[id] = { ...sc, selection: [] };
          changed = true;
        } else {
          scenes[id] = sc;
        }
      }
      return changed ? { activeTool, scenes, ...clears } : { activeTool, ...clears };
    }),

  addMarkup: (docId, m) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({ ...sc, markups: [...sc.markups, m] })),
    })),
  insertMarkups: (docId, ms) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({ ...sc, markups: [...sc.markups, ...ms] })),
    })),
  setMarkups: (docId, ms) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({ ...sc, markups: ms })),
    })),
  replaceMarkup: (docId, m) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({
        ...sc,
        markups: sc.markups.map((x) => (x.id === m.id ? m : x)),
      })),
    })),
  removeMarkups: (docId, ids) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => {
        const drop = new Set(ids);
        return {
          ...sc,
          markups: sc.markups.filter((m) => !drop.has(m.id)),
          selection: sc.selection.filter((id) => !drop.has(id)),
        };
      }),
    })),
  setSelection: (docId, ids) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({ ...sc, selection: ids })),
    })),
  reset: (docId) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({ ...sc, markups: [], selection: [] })),
    })),
  setLayers: (docId, layers) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({ ...sc, layers })),
    })),
  setActiveLayer: (docId, activeLayerId) =>
    set((s) => ({
      scenes: patchScene(s.scenes, docId, (sc) => ({ ...sc, activeLayerId })),
    })),
}));

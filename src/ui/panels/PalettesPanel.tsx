import { useRef, useState } from "react";
import { useT } from "../useT";
import type { DockviewPanelApi } from "dockview-react";
import { PanelTitle } from "./PanelTitle";
import { useDockOrientation } from "./useDockOrientation";
import { useSettingsStore } from "../../state/settingsStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { EMPTY_SCENE, useSceneStore } from "../../state/sceneStore";
import { settingsEdit } from "../../engine/settings/settingsHistory";
import { claimUndoScope } from "../../state/undoScopeStore";
import { confirmAction } from "../../state/confirmStore";
import { history } from "../../engine/commands/history";
import { ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { toolSlot, type UserSettings } from "../../engine/settings/schema";
import type { Markup } from "../../engine/scene/markup";
import { namedDash } from "../../engine/render/dash";
import { hatchGeometry } from "../../engine/scene/hatch";
import { addPaletteColor, allPalettes, createPalette, deletePalette, isBuiltinPalette, MAX_PALETTE_COLORS, removePaletteColor, renamePalette, type ColorPalette } from "../../engine/palettes/palettes";
import type { LineStyleSet, CustomLineStyle } from "../../engine/palettes/lineStyleSets";
import { LINE_STYLABLE, STYLABLE_CLOSED, normalizeLineStylableType } from "../../engine/palettes/lineStylePath";
import type { HatchPatternSet, CustomHatchPattern } from "../../engine/palettes/hatchSets";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";
import { type SetEditor } from "./palettes/paletteParts";
import { LineStyleSection } from "./palettes/LineStyleSection";
import { HatchSection } from "./palettes/HatchSection";

const claimSettingsUndo = claimUndoScope("settings");

/**
 * **Palettes panel (`color-palettes`) — 0.8.0+.**
 *
 * Manages three reusable style collections:
 *
 * - **Colour palettes** — saved stroke/fill swatch sets, applied to the
 *   selection or armed tool default.
 * - **§725 line styles** — multi-element line, text, and vector styles collected
 *   in sets (`engine/palettes/lineStyleSets.ts`), selectable in Properties and
 *   Settings pickers or applied directly from the panel.
 * - **§796 hatch patterns** — multi-family vector hatch patterns + `.pat` import
 *   (`engine/palettes/hatchSets.ts` & `patFile.ts`), selectable in Hatch pickers
 *   or applied directly from the panel.
 *
 * Both custom line styles and custom hatch patterns copy a snapshot
 * (`customLine` / `customHatch`) into each markup so existing drawings remain
 * self-contained across PDF & XFDF export/import.
 *
 * ## ⚠⚠ THE PREVIEWS READ ONE TABLE EACH, THEY DO NOT RESTATE ANY
 *
 * The built-in line styles call {@link namedDash} and the built-in hatches call
 * {@link hatchGeometry} — the same functions the canvas and the exporter use.
 * The custom previews call `lineStylePreview` and `patternSegments`, which are
 * the engine's own projections read by canvas & PDF writers.
 *
 * ## ⚠ WHY THIS PANEL DOES NOT FEED `ColorField`'s POPUP
 *
 * The obvious next step — a saved palette appearing in every colour control — is
 * deliberately NOT here. `ui/common/ColorField.tsx` is a PORTABLE file held
 * byte-identical with Draft and Sequence (`portableDrift.test.ts` pins it), its
 * header forbids importing anything outside `ui/common`, and changing it is a
 * cross-repo LANDING: two commits naming each other, the second repo's gate
 * expected red between them. That is a separate piece of work with a separate
 * gate, not something to smuggle into a panel commit.
 */
export function PalettesPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);

  const userPalettes = useSettingsStore((s) => s.settings.colorPalettes);
  const palettes = allPalettes(userPalettes);
  const lineStyleSets = useSettingsStore((s) => s.settings.lineStyleSets);
  const hatchSets = useSettingsStore((s) => s.settings.hatchPatternSets);

  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const scene = useSceneStore((s) => (activeDocId ? (s.scenes[activeDocId] ?? EMPTY_SCENE) : EMPTY_SCENE));
  const activeTool = useSceneStore((s) => s.activeTool);
  const selected = scene.markups.filter((m) => scene.selection.includes(m.id));

  /**
   * Which channel a swatch paints.
   *
   * ⚠ Local state, not a setting: it is a mode within one editing gesture, and a
   * mode that survives a restart is one a user meets already switched with
   * nothing on screen explaining why their next click filled a shape.
   */
  const [channel, setChannel] = useState<"stroke" | "fill">("stroke");
  const [tab, setTab] = useState<"colors" | "lines" | "hatches">("colors");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  /**
   * The empty-surface menu, per `panelMenu.test.ts`'s criterion: **a panel earns
   * one when it has a verb that acts WITHOUT a row.** *New palette* is exactly
   * that, and with no palettes authored the surface below the built-ins is the
   * only place to reach it — which is the state the rule was written for.
   *
   * ⚠ `uiItem`, not `actionItem`: creating a palette opens an inline name field,
   * which is a UI affordance and not a scriptable capability. That is convention
   * rule 5's stated exception, and naming the reason here is what keeps it from
   * becoming the default.
   */
  const bgMenu = usePanelMenu();
  const bgItems = [
    uiItem("New palette…", "opens an inline name field; there is no headless verb to dispatch", () =>
      setCreating(true),
    ),
  ];

  /**
   * Write one of the panel's three collections back through `settingsEdit`, so
   * it lands on the undo stack this panel has claimed.
   *
   * ⚠⚠ **One helper for three keys, not three helpers.** The three bodies
   * differed only by a settings key, which is the duplicated-rule shape
   * CLAUDE.md records three same-day instances of — *"three copies is how one
   * gets fixed alone"*. `editPalettes` below keeps its name because it is called
   * a dozen times above; it is now a partial application, not a second copy.
   */
  const editList = <K extends "colorPalettes" | "lineStyleSets" | "hatchPatternSets">(
    key: K,
    label: string,
    fn: (list: UserSettings[K]) => UserSettings[K],
    detail?: string,
  ) =>
    settingsEdit(
      label,
      () => useSettingsStore.getState().update((s) => ({ ...s, [key]: fn(s[key]) })),
      detail,
    );

  const editPalettes = (label: string, fn: (list: ColorPalette[]) => ColorPalette[], detail?: string) =>
    editList("colorPalettes", label, fn, detail);
  const editLineStyles: SetEditor<LineStyleSet[]> = (label, fn, detail) =>
    editList("lineStyleSets", label, fn, detail);
  const editHatches: SetEditor<HatchPatternSet[]> = (label, fn, detail) =>
    editList("hatchPatternSets", label, fn, detail);

  /**
   * Paint a colour onto the selection, or — with nothing selected — onto the
   * armed tool's default, exactly as the quick-settings bar's colour control
   * does.
   *
   * ⚠⚠ **One `ModifyMarkupsCommand`, not one per markup.** A palette click is a
   * single gesture and must undo as one; `PropertiesBar` coalesces a drag into
   * one command for the same reason, and this has no drag to coalesce.
   * ⚠ `noStroke: false` travels with a stroke colour, or picking a colour for a
   * shape whose outline is switched off changes a value nothing draws — the
   * control reads as broken while being perfectly correct.
   */
  const applyCustomLine = (style: CustomLineStyle) => {
    const stylable = selected.filter((m) => LINE_STYLABLE.has(normalizeLineStylableType(m.type)));
    if (activeDocId && stylable.length) {
      const before = stylable.map((m) => ({ ...m }));
      const after = before.map((m) => ({
        ...m,
        customLine: style,
        dashArray: undefined,
        noStroke: false,
      }) as Markup);
      history.execute(new ModifyMarkupsCommand(activeDocId, before, after));
      return;
    }
    settingsEdit("Custom line style", () =>
      useSettingsStore.getState().update((s) => {
        const slot = toolSlot(activeTool);
        const defaults = s.toolDefaults as unknown as Record<string, object>;
        return {
          ...s,
          toolDefaults: {
            ...s.toolDefaults,
            [slot]: { ...defaults[slot], customLine: style, dashArray: undefined },
          },
        };
      }),
    );
  };

  const applyCustomHatch = (pattern: CustomHatchPattern) => {
    const hatchable = selected.filter((m) => STYLABLE_CLOSED.has(m.type));
    if (activeDocId && hatchable.length) {
      const before = hatchable.map((m) => ({ ...m }));
      const after = before.map((m) => {
        const curFill = (m as { fillColor?: string | null }).fillColor;
        return {
          ...m,
          customHatch: pattern,
          hatch: undefined,
          ...(curFill === null ? { fillColor: "#1e88e5" } : {}),
        } as Markup;
      });
      history.execute(new ModifyMarkupsCommand(activeDocId, before, after));
      return;
    }
    settingsEdit("Custom hatch pattern", () =>
      useSettingsStore.getState().update((s) => {
        const slot = toolSlot(activeTool);
        const defaults = s.toolDefaults as unknown as Record<string, { fillColor?: string | null }>;
        const cur = defaults[slot];
        return {
          ...s,
          toolDefaults: {
            ...s.toolDefaults,
            [slot]: {
              ...cur,
              customHatch: pattern,
              hatch: undefined,
              ...(cur?.fillColor === null ? { fillColor: "#1e88e5" } : {}),
            },
          },
        };
      }),
    );
  };

  const applyColor = (hex: string) => {
    const patch =
      channel === "stroke"
        ? ({ strokeColor: hex, noStroke: false } as Partial<Markup>)
        : ({ fillColor: hex } as Partial<Markup>);
    if (activeDocId && selected.length) {
      const before = selected.map((m) => ({ ...m }));
      const after = before.map((m) => ({ ...m, ...patch }) as Markup);
      history.execute(new ModifyMarkupsCommand(activeDocId, before, after));
      return;
    }
    settingsEdit(channel === "stroke" ? "Stroke color" : "Fill color", () =>
      useSettingsStore.getState().update((s) => {
        const slot = toolSlot(activeTool);
        const defaults = s.toolDefaults as unknown as Record<string, object>;
        return { ...s, toolDefaults: { ...s.toolDefaults, [slot]: { ...defaults[slot], ...patch } } };
      }),
    );
  };

  /** The colour a "capture" would save — the first selected markup's, in the
   *  channel the swatches paint. ⚠ `null` when there is nothing to capture, so
   *  the button disables rather than saving a default nobody chose. */
  const capturable = (): string | null => {
    const m = selected[0] as unknown as { strokeColor?: string; fillColor?: string | null } | undefined;
    if (!m) return null;
    const v = channel === "stroke" ? m.strokeColor : m.fillColor;
    return typeof v === "string" ? v : null;
  };

  const firstUserPalette = userPalettes[0];

  const removeColour = (p: ColorPalette, hex: string) =>
    editPalettes("Remove color", (list) => removePaletteColor(list, p.id, hex), `${hex} from ${p.name}`);

  /**
   * The ROW menu — convention rule 3. A swatch's one verb is *remove*, which
   * only a user palette has.
   *
   * ⚠⚠ **`preventDefault` is called ONLY when a menu actually opens**, and the
   * order matters. `opensBackgroundMenu` reads `defaultPrevented` to decide
   * whether a right-click landed on a row or on empty space, so preventing it
   * first and then returning early on a built-in would suppress the background
   * menu too — a right-click on a built-in swatch would produce NOTHING, which
   * is the dead end `panelMenu.test.ts` exists to close, reached from inside the
   * panel that wires it.
   */
  const swatchMenu = (e: React.MouseEvent, p: ColorPalette, hex: string) => {
    if (isBuiltinPalette(p.id)) return;
    e.preventDefault();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [{ label: `Remove ${hex}`, onClick: () => removeColour(p, hex) }],
    });
  };

  const deleteSet = async (p: ColorPalette) => {
    const ok = await confirmAction({
      message: `Delete palette “${p.name}”? (Undo with Ctrl+Z)`,
      confirmLabel: "Delete",
    });
    if (ok) editPalettes("Delete palette", (list) => deletePalette(list, p.id), p.name);
  };

  const tabCount =
    tab === "colors"
      ? palettes.length
      : tab === "lines"
        ? lineStyleSets.length + 1
        : hatchSets.length + 1;

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`} onPointerDown={claimSettingsUndo}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.color-palettes" /></span>
        <span className="pnl-count">{tabCount}</span>
      </div>

      <div className="pnl-toolbar pnl-mode-row" role="tablist" aria-label="Asset type">
        {(
          [
            { id: "colors", label: "Colors" },
            { id: "lines", label: "Line Styles" },
            { id: "hatches", label: "Hatches" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`tool${tab === t.id ? " sel" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "colors" && (
        <>
          <div className="pnl-toolbar pal-target" role="group" aria-label="Apply color to">
            {(["stroke", "fill"] as const).map((c) => (
              <button
                key={c}
                type="button"
                className="pal-targetbtn"
                aria-pressed={channel === c}
                data-testid={`pal-target-${c}`}
                onClick={() => setChannel(c)}
              >
                {c === "stroke" ? "Stroke" : "Fill"}
              </button>
            ))}
            <span className="pnl-grow" />
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              data-testid="pal-new"
              onClick={() => setCreating(true)}
            >
              {tr("palettes.newPalette")}
            </button>
          </div>

          <p className="pnl-note">
            {selected.length
              ? `Applies to ${selected.length} selected markup${selected.length === 1 ? "" : "s"}.`
              : `No selection — sets ${activeTool} default ${channel}.`}
          </p>
        </>
      )}

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
        {tab === "colors" && (
          <>
            {creating && (
              <form
                className="pnl-inline"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = new FormData(e.currentTarget).get("name");
                  editPalettes("New palette", (list) => createPalette(list, String(name ?? "")));
                  setCreating(false);
                }}
              >
                <input
                  className="pnl-inline-input"
                  name="name"
                  defaultValue="My palette"
                  aria-label="New palette name"
                  data-testid="pal-new-name"
                  autoFocus
                />
                <button type="submit" className="pnl-btn pnl-btn--sm" data-testid="pal-new-ok">
                  Add
                </button>
                <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setCreating(false)}>
                  Cancel
                </button>
              </form>
            )}

            {palettes.map((p) => {
              const builtin = isBuiltinPalette(p.id);
              const cap = capturable();
              return (
                <section className="pal-set" key={p.id} data-testid={`pal-set-${p.id}`}>
                  <div className="pal-sethead">
                    {renaming === p.id ? (
                      <form
                        className="pnl-inline"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const name = new FormData(e.currentTarget).get("name");
                          editPalettes("Rename palette", (list) => renamePalette(list, p.id, String(name ?? "")));
                          setRenaming(null);
                        }}
                      >
                        <input className="pnl-inline-input" name="name" defaultValue={p.name} aria-label="Palette name" autoFocus />
                        <button type="submit" className="pnl-btn pnl-btn--sm">
                          Rename
                        </button>
                      </form>
                    ) : (
                      <span className="pal-name">{p.name}</span>
                    )}
                    <span className="pnl-count">{p.colors.length}</span>
                    {builtin ? (
                      <span className="pnl-sub">built-in</span>
                    ) : (
                      <>
                        {cap && (
                          <button
                            type="button"
                            className="pnl-btn2 pnl-btn2--sm"
                            title={`Capture ${cap} into “${p.name}”`}
                            onClick={() => editPalettes("Capture color", (list) => addPaletteColor(list, p.id, cap), cap)}
                          >
                            Capture
                          </button>
                        )}
                        <button type="button" className="pnl-btn2 pnl-btn2--sm" onClick={() => setRenaming(p.id)}>
                          Rename
                        </button>
                        <button type="button" className="pnl-btn2 pnl-btn2--sm danger" onClick={() => void deleteSet(p)}>
                          Delete
                        </button>
                      </>
                    )}
                  </div>

                  <div className="pal-grid">
                    {p.colors.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className="pal-sw"
                        style={{ background: c }}
                        aria-label={`${c} — apply as ${channel} color`}
                        title={builtin ? c : `${c} (right-click to remove)`}
                        onClick={() => applyColor(c)}
                        onContextMenu={(e) => swatchMenu(e, p, c)}
                      />
                    ))}
                    {!builtin && p.colors.length < MAX_PALETTE_COLORS && (
                      <label className="pal-add" title="Add a color to this palette">
                        +
                        <input
                          type="color"
                          aria-label={`Add a color to ${p.name}`}
                          data-testid={`pal-add-${p.id}`}
                          onChange={(e) => editPalettes("Add color", (list) => addPaletteColor(list, p.id, e.target.value))}
                        />
                      </label>
                    )}
                  </div>
                  {!builtin && p.colors.length === 0 && (
                    <p className="pnl-note">Empty. Click + or capture from a selected markup.</p>
                  )}
                </section>
              );
            })}

            <div className="pnl-btnrow">
              <button
                type="button"
                className="pnl-btn2 pnl-btn2--sm"
                data-testid="pal-capture"
                disabled={!firstUserPalette || capturable() === null}
                title={
                  !firstUserPalette
                    ? "Create a palette first"
                    : capturable() === null
                      ? `Select a markup with a ${channel} color to capture`
                      : `Save ${capturable()} into “${firstUserPalette.name}”`
                }
                onClick={() => {
                  const c = capturable();
                  if (c && firstUserPalette) {
                    editPalettes("Capture color", (list) => addPaletteColor(list, firstUserPalette.id, c), c);
                  }
                }}
              >
                Capture {channel} color
              </button>
            </div>
          </>
        )}

        {tab === "lines" && <LineStyleSection sets={lineStyleSets} edit={editLineStyles} onApply={applyCustomLine} />}
        {tab === "hatches" && <HatchSection sets={hatchSets} edit={editHatches} onApply={applyCustomHatch} />}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}

import { useEffect, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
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
import { LINE_STYLES } from "../../engine/scene/markup";
import { namedDash } from "../../engine/render/dash";
import { HATCH_IDS, HATCH_LABEL, hatchGeometry, type HatchId } from "../../engine/scene/hatch";
import { LINE_STYLE_OPTS } from "../lineStyles";
import {
  addPaletteColor,
  allPalettes,
  createPalette,
  deletePalette,
  isBuiltinPalette,
  MAX_PALETTE_COLORS,
  removePaletteColor,
  renamePalette,
  type ColorPalette,
} from "../../engine/palettes/palettes";
import {
  addElement,
  addLineStyle,
  allCustomLineStyles,
  createLineStyleSet,
  deleteLineStyle,
  deleteLineStyleSet,
  editElement,
  lineStylePreview,
  normalizeElement,
  removeElement,
  renameLineStyle,
  renameLineStyleSet,
  type CustomLineStyle,
  type LineStyleElement,
  type LineStyleSet,
} from "../../engine/palettes/lineStyleSets";
import {
  addFamily,
  addHatchPattern,
  addImportedPatterns,
  allCustomHatchPatterns,
  createHatchSet,
  deleteHatchPattern,
  deleteHatchSet,
  editFamily,
  normalizeFamily,
  patternSegments,
  removeFamily,
  renameHatchPattern,
  renameHatchSet,
  type CustomHatchPattern,
  type HatchFamily,
  type HatchPatternSet,
} from "../../engine/palettes/hatchSets";
import { parsePatFile, patSummary, type PatParse } from "../../engine/palettes/patFile";
import { parseNumberList, strictNumber } from "../../engine/palettes/setRules";
import { ContextMenu, type ContextMenuItem } from "../common/ContextMenu";
import { PanelMenu, uiItem, usePanelMenu } from "./panelMenu";

const claimSettingsUndo = claimUndoScope("settings");

/**
 * **Palettes panel (`color-palettes`) — 0.8.0.**
 *
 * ## ⚠⚠⚠ ALL THREE COLLECTIONS ARE BUILT. ONE CLAUSE OF EACH SPEC SECTION IS NOT.
 *
 * The activity register promised *"custom colour palettes, line styles and hatch
 * patterns"*. `9a728458` shipped the first and listed the other two read-only;
 * this pass built them. What is on screen now:
 *
 * - **Colour palettes** — saved sets, applied to the selection or the armed
 *   tool's default. ⚠ These are **not in `Feature_list.md` at all** (zero
 *   occurrences of the word over 2,094 lines); they come from `ROADMAP.md`
 *   row 18. `engine/palettes/palettes.ts` records that and what follows.
 * - **§725 line styles** — an editor whose styles carry *"multiple lines, text
 *   and vector content"*, collected in sets. `engine/palettes/lineStyleSets.ts`.
 * - **§796 hatch patterns** — an editor plus `.pat` import, collected in sets.
 *   `engine/palettes/hatchSets.ts` and `engine/palettes/patFile.ts`.
 *
 * ## ⚠⚠ THE LINE-STYLE AND HATCH CLAUSE THAT IS NOT BUILT, SAID ON SCREEN TOO
 *
 * §725 and §796 each END with a sentence about APPLICATION — a new style
 * *"will appear in the Style lists"*, a new pattern *"in the Hatch dropdowns"*.
 * **Neither is built**, because `MarkupStyle.lineStyle` and `MarkupStyle.hatch`
 * are closed unions that the canvas renderer, the exporter and the markup schema
 * all switch on. Each section carries a note saying so, `activityPanels.ts`'s
 * `reason` says it, ROADMAP row 18 says it, and `sourceHygiene.test.ts` holds
 * the claim with a probe that fires the day either ships.
 *
 * ⚠ Saying it in four places is the feature, not decoration: this repo shipped
 * Flag as complete from a one-line ROADMAP entry while `Feature_list.md`
 * §1554-1625 specified about twice as much.
 *
 * ## ⚠⚠ THE PREVIEWS READ ONE TABLE EACH, THEY DO NOT RESTATE ANY
 *
 * The built-in line styles call {@link namedDash} and the built-in hatches call
 * {@link hatchGeometry} — the same functions the canvas and the exporter use.
 * The CUSTOM previews call `lineStylePreview` and `patternSegments`, which are
 * the engine's own projections and will be what a renderer reads when the
 * application clause is built. Four previews, four readers, **zero new copies of
 * a geometry table** — the drift `hatch.ts` warns about, in the one surface
 * whose job is to show what these things look like.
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
    settingsEdit(channel === "stroke" ? "Stroke colour" : "Fill colour", () =>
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
    editPalettes("Remove colour", (list) => removePaletteColor(list, p.id, hex), `${hex} from ${p.name}`);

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
      message: `Delete the palette “${p.name}”? Ctrl+Z undoes it while this panel has the undo scope.`,
      confirmLabel: "Delete",
    });
    if (ok) editPalettes("Delete palette", (list) => deletePalette(list, p.id), p.name);
  };

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`} onPointerDown={claimSettingsUndo}>
      <div className="pnl-head">
        <span className="pnl-title">Palettes</span>
        <span className="pnl-count">{palettes.length}</span>
      </div>

      {/* Which channel a swatch paints. ⚠ `aria-pressed`, so a probe reads a
          VALUE rather than the absence of a class — a check that can only fail
          one way passes when the element is missing. */}
      <div className="pnl-toolbar pal-target" role="group" aria-label="Apply colour to">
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
          New palette
        </button>
      </div>

      <p className="pnl-note">
        {selected.length
          ? `Applies to ${selected.length} selected markup${selected.length === 1 ? "" : "s"}.`
          : `Nothing selected — a swatch sets the ${activeTool} tool's default ${channel} colour.`}
      </p>

      <div className="pnl-body pnl-scroll" onContextMenu={bgMenu.open}>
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
            <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => setCreating(false)}>
              Cancel
            </button>
          </form>
        )}

        {palettes.map((p) => {
          const builtin = isBuiltinPalette(p.id);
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
                  /* ⚠ Said out loud rather than left to be inferred from the
                     absent buttons: an empty space is not a reason. */
                  <span className="pnl-sub">built-in</span>
                ) : (
                  <>
                    <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => setRenaming(p.id)}>
                      Rename
                    </button>
                    <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => void deleteSet(p)}>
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
                    aria-label={`${c} — apply as ${channel} colour`}
                    title={builtin ? c : `${c} (right-click to remove)`}
                    onClick={() => applyColor(c)}
                    onContextMenu={(e) => swatchMenu(e, p, c)}
                  />
                ))}
                {!builtin && p.colors.length < MAX_PALETTE_COLORS && (
                  <label className="pal-add" title="Add a colour to this palette">
                    +
                    <input
                      type="color"
                      aria-label={`Add a colour to ${p.name}`}
                      data-testid={`pal-add-${p.id}`}
                      onChange={(e) => editPalettes("Add colour", (list) => addPaletteColor(list, p.id, e.target.value))}
                    />
                  </label>
                )}
              </div>
              {!builtin && p.colors.length === 0 && (
                <p className="pnl-note">Empty — use + to add a colour, or select a markup and capture its colour.</p>
              )}
            </section>
          );
        })}

        {/* ⚠ Disabled WITH its reason when there is nothing to capture, per the
            house rule the Folder panel sets: a greyed control that does not say
            why is the worst kind. */}
        <div className="pnl-btnrow">
          <button
            type="button"
            className="pnl-btn"
            data-testid="pal-capture"
            disabled={!firstUserPalette || capturable() === null}
            title={
              !firstUserPalette
                ? "Create a palette first — a captured colour needs somewhere to go"
                : capturable() === null
                  ? `Select a markup with a ${channel} colour to capture it`
                  : `Save ${capturable()} into “${firstUserPalette.name}”`
            }
            onClick={() => {
              const c = capturable();
              if (c && firstUserPalette) {
                editPalettes("Capture colour", (list) => addPaletteColor(list, firstUserPalette.id, c), c);
              }
            }}
          >
            Capture {channel} colour
          </button>
        </div>

        {/* ── §725 line styles and §796 hatch patterns: EDITORS, since 0.8.0 ── */}

        <LineStyleSection sets={lineStyleSets} edit={editLineStyles} />
        <HatchSection sets={hatchSets} edit={editHatches} />
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      <PanelMenu anchor={bgMenu.anchor} items={bgItems} onClose={bgMenu.close} />
    </div>
  );
}

/**
 * One hatch cell, drawn from {@link hatchGeometry} — the table `hatch.ts` calls
 * *"one geometry, two renderers"*.
 *
 * ⚠⚠ This is a THIRD reader of that table and deliberately not a third COPY of
 * it. The unit cell is 0..1 on both axes with y up (PDF convention), so the
 * `1 - y` here is the same flip `paintHatchCell` applies for the canvas; the
 * numbers are not restated anywhere.
 * ⚠ The preview draws one cell only, so the corner-to-corner duplicates that
 * exist to close a tiling seam are clipped by the viewBox. That is correct for a
 * thumbnail and is why this is not evidence about tiling.
 */
function HatchPreview({ id }: { id: HatchId }) {
  const g = hatchGeometry(id);
  const S = 16;
  return (
    <svg className="pal-preview" viewBox={`0 0 ${S} ${S}`} aria-hidden="true">
      {g.lines.map(([x1, y1, x2, y2], i) => (
        <line
          key={i}
          x1={x1 * S}
          y1={(1 - y1) * S}
          x2={x2 * S}
          y2={(1 - y2) * S}
          stroke="currentColor"
          strokeWidth="1"
        />
      ))}
      {(g.dots ?? []).map(([cx, cy], i) => (
        <circle key={i} cx={cx * S} cy={(1 - cy) * S} r={1.4} fill="currentColor" />
      ))}
    </svg>
  );
}

/**
 * How a section writes its collection back. ⚠ Named rather than inlined three
 * times: `label` reaches the undo stack and `detail` reaches the History panel,
 * and a section that forgot one would produce an undo entry saying nothing.
 */
type SetEditor<T> = (label: string, fn: (list: T) => T, detail?: string) => void;

/**
 * A small text field that REVERTS when what was typed cannot be stored.
 *
 * ## ⚠⚠⚠ THE REVERT IS THE FEATURE, NOT THE TIDYING
 *
 * Every engine mutator behind these fields refuses a patch that would not
 * validate and returns the list unchanged (`editElement`, `editFamily`). Without
 * the revert the store keeps the old value while the input keeps showing the new
 * one — **the panel would be telling the user their dash is `6 x 4` while the
 * preview beside it draws `6 4`**, with nothing anywhere saying which is real.
 * That is `precisionInput.ts`'s rule reached through a UI: a mis-parse is
 * silent, and here it is silent while looking accepted.
 *
 * ⚠ `onCommit` returns whether the value was TAKEN. It is the caller's job to
 * ask the same validator the store will ask, so the two cannot disagree.
 */
function Field({
  value,
  label,
  testid,
  onCommit,
  width = 68,
}: {
  value: string;
  label: string;
  testid?: string;
  onCommit: (text: string) => boolean;
  width?: number;
}) {
  const [draft, setDraft] = useState(value);
  // ⚠ Re-seeded when the stored value changes under us — an undo is exactly
  // that, and a field that ignored it would show the undone value forever.
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      className="pal-num"
      style={{ width }}
      value={draft}
      aria-label={label}
      title={label}
      data-testid={testid}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (!onCommit(draft)) setDraft(value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(value);
      }}
    />
  );
}

/** The head of a set block: an inline rename, a count, and the set's own verbs. */
function SetHead({
  name,
  count,
  onRename,
  onDelete,
  children,
}: {
  name: string;
  count: number;
  onRename: (next: string) => void;
  onDelete: () => void;
  children?: React.ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="pal-sethead">
      {renaming ? (
        <form
          className="pnl-inline"
          onSubmit={(e) => {
            e.preventDefault();
            onRename(String(new FormData(e.currentTarget).get("name") ?? ""));
            setRenaming(false);
          }}
        >
          <input className="pnl-inline-input" name="name" defaultValue={name} aria-label="Set name" autoFocus />
          <button type="submit" className="pnl-btn pnl-btn--sm">
            Rename
          </button>
        </form>
      ) : (
        <span className="pal-name">{name}</span>
      )}
      <span className="pnl-count">{count}</span>
      {children}
      <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => setRenaming(true)}>
        Rename
      </button>
      <button type="button" className="pnl-btn pnl-btn--sm" onClick={onDelete}>
        Delete
      </button>
    </div>
  );
}

/** An inline "name it" form, shared by every *New …* verb in the two sections. */
function NewNameForm({ placeholder, testid, onDone }: { placeholder: string; testid: string; onDone: (name: string) => void }) {
  return (
    <form
      className="pnl-inline"
      onSubmit={(e) => {
        e.preventDefault();
        onDone(String(new FormData(e.currentTarget).get("name") ?? ""));
      }}
    >
      <input
        className="pnl-inline-input"
        name="name"
        defaultValue={placeholder}
        aria-label={placeholder}
        data-testid={`${testid}-name`}
        autoFocus
      />
      <button type="submit" className="pnl-btn pnl-btn--sm" data-testid={`${testid}-ok`}>
        Add
      </button>
    </form>
  );
}

/* ══ §725 — LINE STYLES ═══════════════════════════════════════════════════ */

/**
 * **`Feature_list.md` §725 — the line style editor.**
 *
 * ## ⚠⚠ WHAT IS BUILT HERE, CLAUSE BY CLAUSE
 *
 * - *"a line style editor allowing you to create your own line styles"* — built.
 * - *"can contain multiple lines, text and vector content"* — built; three
 *   element kinds, added and removed and edited per style.
 * - *"collected in sets"* — built, on `palettes.ts`'s set model.
 * - *"it will appear in the Style lists in the linesytles menu"* — built
 *   2026-10-02 (`ui/lineStyleChoices.ts`, drawn by `palettes/lineStylePath.ts`).
 *   A markup carries a SNAPSHOT (`customLine`), so the note at the foot of this
 *   section says editing here changes no markup already drawn.
 *
 * ## ⚠ THE EIGHT BUILT-INS ARE STILL READ FROM `namedDash`
 *
 * Unchanged from `9a728458`: the inventory calls the same function the canvas
 * and the exporter use. This section ADDS authoring beside it and does not
 * restate the eight — a third table of dash arrays is the drift `dash.ts` was
 * written to end.
 */
function LineStyleSection({ sets, edit }: { sets: LineStyleSet[]; edit: SetEditor<LineStyleSet[]> }) {
  const [creatingSet, setCreatingSet] = useState(false);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // ⚠ `allCustomLineStyles`, not a hand-rolled reduce here and another one in
  // the hatch section: the flatten is the engine's, and it is the same function
  // a Style list will read when §725's application clause is built.
  const total = allCustomLineStyles(sets).length;

  return (
    <section className="pal-set" data-testid="pal-linestyles">
      <div className="pal-sethead">
        <span className="pal-name">Line styles</span>
        <span className="pnl-count" data-testid="pal-ls-count">
          {LINE_STYLES.length + total}
        </span>
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="pal-new-linestyle-set" onClick={() => setCreatingSet(true)}>
          New set
        </button>
      </div>

      {creatingSet && (
        <NewNameForm
          placeholder="My line styles"
          testid="pal-new-linestyle-set"
          onDone={(name) => {
            edit("New line-style set", (list) => createLineStyleSet(list, name), name);
            setCreatingSet(false);
          }}
        />
      )}

      <p className="pnl-sub">Built in ({LINE_STYLES.length}) — read-only</p>
      {/* ⚠⚠ Its OWN testid, and the probe needed it: `.pal-invrow` is now the
          row class for built-ins AND for authored styles, so a count scoped to
          the section counted nine where it meant eight. An instrument that
          cannot tell the two apart is one that reports a custom style as a
          built-in. Found by the probe going red, not by reading. */}
      <ul className="pal-inv" role="list" data-testid="pal-ls-builtin">
        {LINE_STYLE_OPTS.map((o) => (
          <li className="pal-invrow" key={o.value}>
            <svg className="pal-preview" viewBox="0 0 64 12" aria-hidden="true">
              {/* ⚠ `namedDash` — the SAME function the canvas and the exporter
                  read. A hand-copied array here would be a third table. */}
              <line
                x1="2"
                y1="6"
                x2="62"
                y2="6"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray={(namedDash(o.value) ?? []).join(" ") || undefined}
              />
            </svg>
            <span className="pal-invlabel">{o.label}</span>
          </li>
        ))}
      </ul>

      {sets.map((set) => (
        <div className="pal-subset" key={set.id} data-testid={`pal-ls-set-${set.id}`}>
          <SetHead
            name={set.name}
            count={set.styles.length}
            onRename={(n) => edit("Rename line-style set", (list) => renameLineStyleSet(list, set.id, n), n)}
            onDelete={() => edit("Delete line-style set", (list) => deleteLineStyleSet(list, set.id), set.name)}
          >
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              data-testid={`pal-new-linestyle-${set.id}`}
              onClick={() => setCreatingIn(set.id)}
            >
              New style
            </button>
          </SetHead>

          {creatingIn === set.id && (
            <NewNameForm
              placeholder="My style"
              testid="pal-new-linestyle"
              onDone={(name) => {
                edit("New line style", (list) => addLineStyle(list, set.id, name), name);
                setCreatingIn(null);
              }}
            />
          )}

          {set.styles.length === 0 && <p className="pnl-note">Empty — use <strong>New style</strong> to author one.</p>}

          <ul className="pal-inv" role="list">
            {set.styles.map((st) => (
              <li className="pal-style" key={st.id} data-testid={`pal-ls-${st.id}`}>
                <div className="pal-invrow">
                  <CustomLinePreview style={st} />
                  <span className="pal-invlabel">{st.name}</span>
                  <span className="pnl-grow" />
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    aria-expanded={open === st.id}
                    data-testid={`pal-ls-edit-${st.id}`}
                    onClick={() => setOpen(open === st.id ? null : st.id)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    onClick={() => edit("Delete line style", (list) => deleteLineStyle(list, set.id, st.id), st.name)}
                  >
                    Delete
                  </button>
                </div>

                {open === st.id && (
                  <div className="pal-els">
                    <div className="pnl-btnrow">
                      <Field
                        value={st.name}
                        label="Style name"
                        width={110}
                        onCommit={(t) => {
                          edit("Rename line style", (list) => renameLineStyle(list, set.id, st.id, t), t);
                          return t.trim().length > 0;
                        }}
                      />
                      {(["line", "text", "vector"] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          className="pnl-btn pnl-btn--sm"
                          data-testid={`pal-ls-add-${k}`}
                          title={`Add a ${k} element — §725's "multiple lines, text and vector content"`}
                          onClick={() => edit(`Add ${k} element`, (list) => addElement(list, set.id, st.id, k), st.name)}
                        >
                          + {k}
                        </button>
                      ))}
                    </div>
                    {st.elements.map((el) => (
                      <ElementRow
                        key={el.id}
                        el={el}
                        onPatch={(patch, label) => {
                          if (normalizeElement({ ...el, ...patch }) === null) return false;
                          edit(label, (list) => editElement(list, set.id, st.id, el.id, patch), st.name);
                          return true;
                        }}
                        onRemove={() => edit("Remove element", (list) => removeElement(list, set.id, st.id, el.id), st.name)}
                      />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}

      {/* §725's last clause, built 2026-10-02 — where the styles go, and that a markup keeps its own copy. */}
      <p className="pnl-note" data-testid="pal-ls-use">
        The eight built-in styles are read-only. Your styles appear in the <strong>Style</strong> list of
        lines, polylines, polygons, rectangles and ellipses. Choosing one copies it into that markup, so
        editing or deleting a style here does not change markups already drawn. Its sizes are as designed
        at a line width of 1 pt and grow with the markup's width.
      </p>
    </section>
  );
}

/**
 * One element's fields.
 *
 * ⚠ `onPatch` returns whether the patch was TAKEN, and it asks
 * `normalizeElement` — the same validator the store's mutator asks. Two
 * validators would be two instruments pointed the same way right up until they
 * disagreed, and the one that disagreed would be the invisible one.
 */
function ElementRow({
  el,
  onPatch,
  onRemove,
}: {
  el: LineStyleElement;
  onPatch: (patch: Record<string, unknown>, label: string) => boolean;
  onRemove: () => void;
}) {
  const num = (text: string, key: string, label: string) => {
    const n = strictNumber(text);
    return n === null ? false : onPatch({ [key]: n }, label);
  };
  return (
    <div className="pal-el" data-testid={`pal-el-${el.id}`}>
      <span className="pal-elkind">{el.kind}</span>
      {el.kind === "line" && (
        <>
          <Field
            value={el.dash.join(" ")}
            label="Dash pattern, in points — empty is solid"
            testid={`pal-el-dash-${el.id}`}
            width={82}
            onCommit={(t) => {
              const d = parseNumberList(t, 0, 1000, 16);
              return d === null ? false : onPatch({ dash: d }, "Dash pattern");
            }}
          />
          <Field value={String(el.width)} label="Line width, in points" width={44} onCommit={(t) => num(t, "width", "Line width")} />
        </>
      )}
      {el.kind === "text" && (
        <>
          <Field
            value={el.text}
            label="Text"
            width={58}
            onCommit={(t) => onPatch({ text: t }, "Element text")}
          />
          <Field value={String(el.size)} label="Text size, in points" width={44} onCommit={(t) => num(t, "size", "Text size")} />
          <Field value={String(el.interval)} label="Repeat every, in points" width={44} onCommit={(t) => num(t, "interval", "Repeat interval")} />
        </>
      )}
      {el.kind === "vector" && (
        <>
          <Field
            value={el.points.map(([x, y]) => `${x},${y}`).join(" ")}
            label="Points as x,y pairs in the run's own frame"
            width={110}
            onCommit={(t) => {
              const flat = parseNumberList(t, -1000, 1000, 64);
              if (flat === null || flat.length < 4 || flat.length % 2 !== 0) return false;
              const pts: [number, number][] = [];
              for (let i = 0; i < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
              return onPatch({ points: pts }, "Vector points");
            }}
          />
          <Field value={String(el.interval)} label="Repeat every, in points" width={44} onCommit={(t) => num(t, "interval", "Repeat interval")} />
        </>
      )}
      <Field value={String(el.offset)} label="Offset across the line, in points" width={44} onCommit={(t) => num(t, "offset", "Element offset")} />
      <button type="button" className="pnl-btn pnl-btn--sm" aria-label={`Remove the ${el.kind} element`} onClick={onRemove}>
        ✕
      </button>
    </div>
  );
}

/**
 * A custom style's preview, drawn from {@link lineStylePreview}.
 *
 * ⚠⚠ The projection is the engine's, not this component's. `scene/hatch.ts`
 * states the rule — *"one geometry, two renderers"* — and records the drift
 * happening anyway in the same commit as the warning. A preview that placed its
 * own marks would be a second table of the same numbers in the one surface whose
 * whole job is to show what the style looks like.
 */
function CustomLinePreview({ style }: { style: CustomLineStyle }) {
  const W = 64;
  const H = 16;
  const { strokes, marks } = lineStylePreview(style, W, 24);
  const mid = H / 2;
  return (
    <svg className="pal-preview" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {strokes.map((s, i) => (
        <line
          key={i}
          x1="1"
          y1={mid + s.offset}
          x2={W - 1}
          y2={mid + s.offset}
          stroke="currentColor"
          strokeWidth={s.width}
          strokeDasharray={s.dash.join(" ") || undefined}
        />
      ))}
      {marks.map((m, i) =>
        m.text !== undefined ? (
          <text key={i} x={m.at} y={mid + m.offset + (m.size ?? 6) / 3} fontSize={m.size} fill="currentColor" textAnchor="middle">
            {m.text}
          </text>
        ) : (
          <polyline
            key={i}
            points={(m.points ?? []).map(([x, y]) => `${m.at + x},${mid + m.offset + y}`).join(" ")}
            fill="none"
            stroke="currentColor"
            strokeWidth="1"
          />
        ),
      )}
    </svg>
  );
}

/* ══ §796 — HATCH PATTERNS ════════════════════════════════════════════════ */

/**
 * **`Feature_list.md` §796 — the hatch pattern editor and `.pat` import.**
 *
 * ## ⚠⚠ CLAUSE BY CLAUSE
 *
 * - *"preloaded with several default hatch patterns"* — the six from
 *   `scene/hatch.ts`, listed read-only and drawn through `hatchGeometry`.
 * - *"a hatch pattern editor allowing users to create their own patterns"* —
 *   built; a pattern is line families, each with an angle, an origin, offsets
 *   and a dash.
 * - *"AutoCAD patterns (.pat files) may be imported"* — built, by
 *   `engine/palettes/patFile.ts`, which **refuses what it cannot read and says
 *   so**.
 * - *"collected in sets"* — built.
 * - *"it will appear in the Hatch lists in the hatch dropdowns"* — built
 *   2026-10-02 (`ui/hatchChoices.ts`). A markup carries a SNAPSHOT
 *   (`customHatch`), the owner's "Copied into each markup", so the note at the
 *   foot of this section says editing here changes no markup already drawn.
 */
function HatchSection({ sets, edit }: { sets: HatchPatternSet[]; edit: SetEditor<HatchPatternSet[]> }) {
  const [creatingSet, setCreatingSet] = useState(false);
  const [creatingIn, setCreatingIn] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [report, setReport] = useState<PatParse | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const total = allCustomHatchPatterns(sets).length;
  const destination = sets[0];

  /**
   * Read a `.pat` file and land what survived.
   *
   * ⚠⚠ **The report is set BEFORE anything is stored and is shown whether or not
   * anything came in.** An import that reports only its successes is how a
   * half-read file looks fine — §H's rule here is detect · retain · report, and
   * a count of what did NOT come in is the report.
   */
  const importPat = async (file: File | null) => {
    if (!file || !destination) return;
    const text = await file.text().catch(() => null);
    const parsed = parsePatFile(text);
    setReport(parsed);
    if (parsed.patterns.length) {
      edit(
        "Import .pat patterns",
        (list) => addImportedPatterns(list, destination.id, parsed.patterns),
        `${parsed.patterns.length} into ${destination.name}`,
      );
    }
  };

  return (
    <section className="pal-set" data-testid="pal-hatches">
      <div className="pal-sethead">
        <span className="pal-name">Hatch patterns</span>
        <span className="pnl-count" data-testid="pal-hatch-count">
          {HATCH_IDS.length + total}
        </span>
        <button type="button" className="pnl-btn pnl-btn--sm" data-testid="pal-new-hatch-set" onClick={() => setCreatingSet(true)}>
          New set
        </button>
        {/* ⚠ Disabled WITH its reason when there is nowhere to import INTO, per
            the house rule the Folder panel sets and `pal-capture` follows. */}
        <button
          type="button"
          className="pnl-btn pnl-btn--sm"
          data-testid="pal-import-pat"
          disabled={!destination}
          title={
            destination
              ? `Import .pat hatch patterns into “${destination.name}”. Anything unreadable is refused and listed, never guessed at.`
              : "Create a set first — imported patterns need somewhere to go"
          }
          onClick={() => fileRef.current?.click()}
        >
          Import .pat…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".pat,text/plain"
          hidden
          aria-label="Import .pat hatch patterns"
          data-testid="pal-pat-file"
          onChange={(e) => {
            void importPat(e.target.files?.[0] ?? null);
            // ⚠ Cleared so importing the SAME file twice fires `change` again.
            e.target.value = "";
          }}
        />
      </div>

      {creatingSet && (
        <NewNameForm
          placeholder="My patterns"
          testid="pal-new-hatch-set"
          onDone={(name) => {
            edit("New hatch set", (list) => createHatchSet(list, name), name);
            setCreatingSet(false);
          }}
        />
      )}

      {report && (
        <p
          className={`pnl-note ${report.fileRefusal || report.refused.length ? "pnl-note--warn" : ""}`}
          role="status"
          data-testid="pal-pat-report"
        >
          {patSummary(report)}
        </p>
      )}

      <p className="pnl-sub">Built in ({HATCH_IDS.length}) — read-only</p>
      {/* ⚠ Its own testid — see the line-style section's note. */}
      <ul className="pal-inv" role="list" data-testid="pal-hatch-builtin">
        {HATCH_IDS.map((id) => (
          <li className="pal-invrow" key={id}>
            <HatchPreview id={id} />
            <span className="pal-invlabel">{HATCH_LABEL[id]}</span>
          </li>
        ))}
      </ul>

      {sets.map((set) => (
        <div className="pal-subset" key={set.id} data-testid={`pal-hatch-set-${set.id}`}>
          <SetHead
            name={set.name}
            count={set.patterns.length}
            onRename={(n) => edit("Rename hatch set", (list) => renameHatchSet(list, set.id, n), n)}
            onDelete={() => edit("Delete hatch set", (list) => deleteHatchSet(list, set.id), set.name)}
          >
            <button
              type="button"
              className="pnl-btn pnl-btn--sm"
              data-testid={`pal-new-hatch-${set.id}`}
              onClick={() => setCreatingIn(set.id)}
            >
              New pattern
            </button>
          </SetHead>

          {creatingIn === set.id && (
            <NewNameForm
              placeholder="My pattern"
              testid="pal-new-hatch"
              onDone={(name) => {
                edit("New hatch pattern", (list) => addHatchPattern(list, set.id, name), name);
                setCreatingIn(null);
              }}
            />
          )}

          {set.patterns.length === 0 && (
            <p className="pnl-note">
              Empty — use <strong>New pattern</strong>, or <strong>Import .pat…</strong> above.
            </p>
          )}

          <ul className="pal-inv" role="list">
            {set.patterns.map((pt) => (
              <li className="pal-style" key={pt.id} data-testid={`pal-hp-${pt.id}`}>
                <div className="pal-invrow">
                  <CustomHatchPreview pattern={pt} />
                  <span className="pal-invlabel">{pt.name}</span>
                  <span className="pnl-grow" />
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    aria-expanded={open === pt.id}
                    data-testid={`pal-hp-edit-${pt.id}`}
                    onClick={() => setOpen(open === pt.id ? null : pt.id)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className="pnl-btn pnl-btn--sm"
                    onClick={() => edit("Delete hatch pattern", (list) => deleteHatchPattern(list, set.id, pt.id), pt.name)}
                  >
                    Delete
                  </button>
                </div>

                {open === pt.id && (
                  <div className="pal-els">
                    <div className="pnl-btnrow">
                      <Field
                        value={pt.name}
                        label="Pattern name"
                        width={110}
                        onCommit={(t) => {
                          edit("Rename hatch pattern", (list) => renameHatchPattern(list, set.id, pt.id, t), t);
                          return t.trim().length > 0;
                        }}
                      />
                      <button
                        type="button"
                        className="pnl-btn pnl-btn--sm"
                        data-testid="pal-hp-add-family"
                        title="Add a family of parallel lines — the .pat definition line"
                        onClick={() => edit("Add line family", (list) => addFamily(list, set.id, pt.id), pt.name)}
                      >
                        + line family
                      </button>
                    </div>
                    {pt.families.map((f, i) => (
                      <FamilyRow
                        key={i}
                        f={f}
                        index={i}
                        last={pt.families.length <= 1}
                        onPatch={(patch, label) => {
                          if (normalizeFamily({ ...f, ...patch }) === null) return false;
                          edit(label, (list) => editFamily(list, set.id, pt.id, i, patch), pt.name);
                          return true;
                        }}
                        onRemove={() => edit("Remove line family", (list) => removeFamily(list, set.id, pt.id, i), pt.name)}
                      />
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}

      <p className="pnl-note" data-testid="pal-hatch-use">
        The six built-in patterns are read-only. Your patterns appear in the <strong>Hatch</strong> list
        of any filled shape or area. Choosing one copies it into that markup, so editing or deleting a
        pattern here does not change markups already drawn.
      </p>
    </section>
  );
}

/** One `.pat` definition line, as fields. ⚠ Indexed, because a family has no
 *  identity beyond its position — see `editFamily`. */
function FamilyRow({
  f,
  index,
  last,
  onPatch,
  onRemove,
}: {
  f: HatchFamily;
  index: number;
  last: boolean;
  onPatch: (patch: Partial<HatchFamily>, label: string) => boolean;
  onRemove: () => void;
}) {
  const pair = (text: string, key: "origin" | "delta", label: string): boolean => {
    const v = parseNumberList(text, -1e6, 1e6, 2);
    return v === null || v.length !== 2 ? false : onPatch({ [key]: [v[0], v[1]] as [number, number] }, label);
  };
  return (
    <div className="pal-el" data-testid={`pal-fam-${index}`}>
      <span className="pal-elkind">{index + 1}</span>
      <Field
        value={String(f.angle)}
        label="Angle, in degrees"
        testid={`pal-fam-angle-${index}`}
        width={44}
        onCommit={(t) => {
          const n = strictNumber(t);
          return n === null ? false : onPatch({ angle: n }, "Hatch angle");
        }}
      />
      <Field value={f.origin.join(" ")} label="Origin, x and y" width={62} onCommit={(t) => pair(t, "origin", "Hatch origin")} />
      <Field
        value={f.delta.join(" ")}
        label="Offset along the line, then spacing between lines"
        testid={`pal-fam-delta-${index}`}
        width={62}
        onCommit={(t) => pair(t, "delta", "Hatch spacing")}
      />
      <Field
        value={f.dash.join(" ")}
        label="Dash lengths — negative is a gap, zero is a dot, empty is continuous"
        width={82}
        onCommit={(t) => {
          const d = parseNumberList(t, -1e6, 1e6, 16);
          return d === null ? false : onPatch({ dash: d }, "Hatch dash");
        }}
      />
      <button
        type="button"
        className="pnl-btn pnl-btn--sm"
        disabled={last}
        aria-label={`Remove line family ${index + 1}`}
        title={last ? "A pattern needs at least one family — an empty preview reads as broken" : "Remove this family"}
        onClick={onRemove}
      >
        ✕
      </button>
    </div>
  );
}

/**
 * A custom pattern's preview, drawn from {@link patternSegments}.
 *
 * ⚠ Same `1 - y` flip as {@link HatchPreview}: the projection is mathematical
 * (y up, the PDF convention) and SVG grows downward. Only the mapping differs.
 * ⚠⚠ A truncated pattern SAYS SO rather than showing a clipped fill as if it
 * were the whole one — a pattern that looks plausible and is not is the exact
 * harm this whole section is arranged against.
 */
function CustomHatchPreview({ pattern }: { pattern: CustomHatchPattern }) {
  const S = 16;
  const { lines, truncated } = patternSegments(pattern, S);
  return (
    <svg
      className="pal-preview"
      viewBox={`0 0 ${S} ${S}`}
      role="img"
      aria-label={truncated ? `${pattern.name} — too dense to preview` : pattern.name}
      data-truncated={truncated ? "true" : "false"}
    >
      {lines.map(([x1, y1, x2, y2], i) => (
        <line key={i} x1={x1} y1={S - y1} x2={x2} y2={S - y2} stroke="currentColor" strokeWidth="0.6" />
      ))}
      {truncated && (
        <text x={S / 2} y={S / 2 + 3} fontSize="7" textAnchor="middle" fill="currentColor">
          !
        </text>
      )}
    </svg>
  );
}

import { useRef } from "react";
import { useT } from "./useT";
import { bus } from "../ipc/bus";
import { sceneOf, useSceneStore } from "../state/sceneStore";
import { useDocumentsStore } from "../state/documentsStore";
import { EMPTY_FORM_FIELDS, useFormsUiStore } from "../state/formsUiStore";
import { orderByRow } from "../engine/forms/forms";
import { validateFormFields } from "../engine/forms/formValidation";
import { useSettingsStore } from "../state/settingsStore";
import {
  POINTS_PER_SHEET,
  TOTAL_POINTS,
  useRegistrationStore,
} from "../state/registrationStore";
import { history } from "../engine/commands/history";
import { ModifyMarkupsCommand } from "../engine/commands/markupCommands";
import { resolveToolStyle, toolSlot } from "../engine/settings/schema";
import { MAX_GAP_CLOSE_PTS } from "../engine/measure/dynamicFill";
import { recordRecentFromMarkup } from "../engine/toolbox/toolbox";
import type { ArrowHead, CalloutMarkup, CommentPos, DimEnd, LabelPos, LineStyle, Markup, TickStyle } from "../engine/scene/markup";
import { appendCalloutLeader } from "../engine/scene/transform";
import { clearBoxOwnedOverrides } from "../engine/scene/textSpan";
import { Select } from "./common/Select";
import { SizeSelect } from "./common/SizeSelect";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { Tooltip } from "./common/Tooltip";
import { FontPicker } from "./FontPicker";
import { useFontStore } from "../state/fontStore";
import { styleToggles } from "../engine/fonts/fontCatalog";
import type { HatchId } from "../engine/scene/hatch";
import { customHatchOf, type CustomHatchPattern } from "../engine/palettes/hatchSets";
import { hatchChoices, hatchChoiceValue } from "./hatchChoices";
import { lineStyleChoices, lineStyleChoiceValue } from "./lineStyleChoices";
import { HatchPatternSwatch, LineStyleSwatch } from "./panels/palettes/swatchPreviews";
import type { CustomLineStyle } from "../engine/palettes/lineStyleSets";

const FONT_SIZES = [6, 8, 9, 10, 11, 12, 14, 16, 18, 24, 36, 48, 72];
const STROKE_WIDTHS = [0.5, 1, 1.5, 2, 3, 4, 6, 8, 12];
/** §649 Gap Close presets, in points — the range stops at MAX_GAP_CLOSE_PTS. */
const GAP_CLOSE_PRESETS = [0, 0.5, 1, 1.5, 2, 3, 4];
/**
 * Display names for tool ids that capitalise badly.
 *
 * The fallback is `id[0].toUpperCase() + id.slice(1)`, which is right for
 * "Area" / "Line" but produced "Dynamicfill tool", "Multilength tool" and
 * "Textselect tool" — every id that is two words run together.
 */
const TOOL_LABELS: Record<string, string> = {
  dynamicfill: "Dynamic Fill",
  multilength: "Multi-Length",
  polylength: "Poly-Length",
  lengthdim: "Length Dimension",
  textselect: "Text Select",
  polygoncutout: "Polygon Cutout",
  ellipsecutout: "Ellipse Cutout",
  setscale: "Set Scale",
  setorigin: "Set Origin",
  regionscale: "Region Scale",
  redactselect: "Text Redact",
  formfield: "Form Field",
  spacepoly: "Polygon Space",
  stitchregion: "Stitch Region",
  labelregion: "Label Region",
  titleblockregion: "Title Block Region",
  scheduleregion: "Schedule Region",
  airegion: "AI Region Crop",
  snapshotregion: "Snapshot Region",
  croppage: "Crop Page",
  eraseregion: "Erase Content",
  visualregion: "Visual Region",
  // §45.1 / §45.2 — "Edittext tool" had been on screen since Edit Text shipped.
  edittext: "Edit Text",
  editparagraph: "Edit Paragraph",
};
const alignGlyph = (d: string) => (
  <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
    <path d={d} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
  </svg>
);
const ALIGN_OPTS: { value: "left" | "center" | "right"; glyph: React.ReactNode }[] = [
  { value: "left", glyph: alignGlyph("M2 3h12M2 7h8M2 11h10") },
  { value: "center", glyph: alignGlyph("M2 3h12M4 7h8M3 11h10") },
  { value: "right", glyph: alignGlyph("M2 3h12M6 7h8M4 11h10") },
];

/**
 * Quick-settings / properties bar (top, below the menu). Context-sensitive: when
 * markups are selected it edits THEM (live-preview + one undoable step per
 * interaction); otherwise it edits the active drawing tool's DEFAULT style so the
 * next markup inherits it. Controls shown depend on the target type (stroke/fill
 * shapes vs. text).
 */

// ⚠ Keyed by markup type OR armed tool id — `type` below is whichever applies.
// "dynamicfill" is here because a fill produces an Area, which has a fill colour;
// without it the tool showed stroke controls only, and the fill's own colour was
// unreachable from the bar that claimed to be editing the tool.
const FILL_TYPES = new Set(["rectangle", "ellipse", "polygon", "area", "highlight", "dynamicfill"]);
const NAV_TOOLS = new Set([
  "select", "pan", "zoom", "textselect", "loupe", "lasso", "eraser",
  "redactselect", "signature", "setscale", "setorigin", "regionscale",
  "labelregion", "titleblockregion", "scheduleregion", "airegion", "snapshotregion", "croppage", "eraseregion", "edittext",
  "editparagraph", "formfield", "hyperlink", "visualregion", "space",
  "spacepoly", "polygoncutout", "ellipsecutout", "matchline",
  "stitchregion", "capture", "stamp", "image",
]);

interface ShapeStyle {
  strokeColor: string;
  strokeWidth: number;
  strokeOpacity: number;
  fillColor: string | null;
  fillOpacity: number;
  /** §"Hatch / fill patterns". Absent = a flat fill, as it always was. */
  hatch?: HatchId;
  /** The hatch cell multiplier. Absent = 1. */
  hatchScale?: number;
  /** §796 — a custom pattern's snapshot; wins over `hatch`. */
  customHatch?: CustomHatchPattern;
  /** §725 — a custom line style's snapshot; wins over `lineStyle`. */
  customLine?: CustomLineStyle;
  lineStyle: LineStyle;
  dashScale?: number;
  noStroke?: boolean;
  arrowHead?: ArrowHead;
  leaderColor?: string;
  labelSize?: number;
  tickStyle?: TickStyle;
  dimEnd?: DimEnd;
  labelColor?: string;
  labelBg?: string | null;
  labelBgOpacity?: number;
  labelPos?: LabelPos;
  labelComment?: string;
  labelCommentPos?: CommentPos;
  labelRotate?: boolean;
  labelGap?: boolean;
  showSegmentLabels?: boolean;
  showTotalLabel?: boolean;
  showCentroid?: boolean;
}
const DIM_END_OPTS: { value: DimEnd; label: string }[] = [
  { value: "arrow", label: "Arrow" },
  { value: "tick", label: "Tick" },
  { value: "dot", label: "Dot" },
  { value: "tickarrow", label: "Tick + Arrow" },
  { value: "tickdash", label: "Tick + Dash" },
  { value: "none", label: "None" },
];
const LABEL_POS_OPTS: { value: LabelPos; label: string }[] = [
  { value: "above", label: "Above" },
  { value: "on", label: "On line" },
  { value: "below", label: "Below" },
];
const COMMENT_POS_OPTS: { value: CommentPos; label: string }[] = [
  { value: "before", label: "Before" },
  { value: "after", label: "After" },
  { value: "above", label: "Above" },
  { value: "below", label: "Below" },
];
const ARROWHEAD_OPTS: { value: ArrowHead; label: string }[] = [
  { value: "arrow", label: "Filled" },
  { value: "open", label: "Open" },
  { value: "dot", label: "Dot" },
  { value: "bar", label: "Bar" },
  { value: "none", label: "None" },
];
const TICK_OPTS: { value: TickStyle; label: string }[] = [
  { value: "tick", label: "Tick" },
  { value: "dot", label: "Dot" },
  { value: "none", label: "None" },
];
const MEASURE_TYPES = new Set(["length", "polylength", "area", "count", "lengthdim"]);
// Which measurement types expose the rich dimension-label styling controls.
const HAS_LABEL_STYLE = new Set(["length", "polylength", "area", "lengthdim", "dimension"]);
// Straight linear dimensions (a single line direction → position/rotate/gap apply).
const STRAIGHT_DIM = new Set(["length", "lengthdim", "dimension"]);
// Dimensions with a leader + terminators.
const HAS_TERMINATORS = new Set(["lengthdim", "dimension"]);
const LABEL_SIZES = [9, 10, 11, 12, 14, 16, 20, 24];

interface Controls {
  stroke: boolean;
  width: boolean;
  lineStyle: boolean;
  fill: boolean;
  text: boolean;
}

/** Which controls a target type exposes. */
function controlsFor(type: string): Controls {
  if (type === "text") return { stroke: false, width: false, lineStyle: false, fill: false, text: true };
  // A callout is a text box + a leader: text controls PLUS the box/leader stroke
  // and box fill.
  if (type === "callout") return { stroke: true, width: true, lineStyle: true, fill: true, text: true };
  if (type === "count") return { stroke: true, width: false, lineStyle: false, fill: false, text: false };
  const fill = FILL_TYPES.has(type);
  return { stroke: true, width: true, lineStyle: true, fill, text: false };
}

export function PropertiesBar() {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const activeTool = useSceneStore((s) => s.activeTool);
  const formatArmed = useSceneStore((s) => s.formatBrush != null);
  // ⚠ A primitive-free object selector is fine here: the store replaces the
  // session object on every pick, so identity changes exactly when it should.
  const regSession = useRegistrationStore((s) => s.session);
  // §62.2 — which styles the chosen family really has. ⚠ A hook, so up here with the
  // others: this component returns early below, and a hook after that would change
  // the hook order between renders.
  const fontFamilies = useFontStore((s) => (s.status === "ready" ? s.families : null));
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const scene = useSceneStore((s) => sceneOf(s, activeDocId));
  const settings = useSettingsStore((s) => s.settings);
  const activeFillField = useFormsUiStore((s) => s.activeFillField);
  const editFieldsMode = useFormsUiStore((s) => s.editFieldsMode);
  const docFormFields = useFormsUiStore((s) => (activeDocId ? s.docFields[activeDocId] : undefined)) ?? EMPTY_FORM_FIELDS;
  const hatchSets = settings.hatchPatternSets;
  const lineStyleSets = settings.lineStyleSets;

  // Undo coalescing for selection edits: capture `before` on first change of an
  // interaction, live-replace (repaints via the scene subscription), commit one
  // ModifyMarkupsCommand on release.
  const beforeRef = useRef<Markup[] | null>(null);

  const selection = scene.selection;
  const selectedIds = scene.markups.filter((m) => selection.includes(m.id)).map((m) => m.id);
  const selected = scene.markups.filter((m) => selectedIds.includes(m.id));
  const hasSel = selected.length > 0;

  const formPages = [...new Set(docFormFields.map((f) => f.page))].sort((a, b) => a - b);
  const fillableFields = formPages.flatMap((pg) =>
    orderByRow(
      docFormFields.filter(
        (f) => f.page === pg && !f.hidden && !f.readOnly && f.type !== "signature" && f.type !== "button",
      ),
    ),
  );
  const isFormFillContext =
    !!activeDocId &&
    !editFieldsMode &&
    activeFillField?.docId === activeDocId &&
    fillableFields.length > 0;

  // Turned off entirely in Settings ▸ Interface ▸ Layout.
  const edge = settings.layout.quickSettings;
  if (edge === "off" && !isFormFillContext) return null;
  const effEdge = edge === "off" ? "top" : edge;
  // Auto-hide when a navigation tool is active and nothing is selected — unless
  // "Always show" is on (then it edits the global default style). When "reserve
  // space" is on we keep the bar in the layout and hide only its CONTROLS, so the
  // activity/tool bars and document don't jump as it appears/disappears.
  // ⚠ The bar itself stays painted (owner, 2026-09-14: its colour must not change
  // between selected and not). It used to be `visibility: hidden` on the whole bar,
  // which left a strip of the app background — a different colour — in its place.
  const autoHidden = !settings.layout.quickSettingsAlways && !hasSel && !formatArmed && !isFormFillContext && NAV_TOOLS.has(activeTool);
  if (autoHidden && !settings.layout.quickSettingsReserveSpace) return null;
  // Left/right dock the bar vertically (controls stack); top/bottom horizontal.
  const orient = effEdge === "left" || effEdge === "right" ? "vertical" : "horizontal";
  // Tooltips point away from the bar's edge (below a top bar, above a bottom bar,
  // etc.) so they're consistent and never run off-screen.
  const tip: "top" | "bottom" | "left" | "right" =
    effEdge === "top" ? "bottom" : effEdge === "bottom" ? "top" : effEdge === "left" ? "right" : "left";

  const type = hasSel ? selected[0].type : (activeTool as string);
  /** Every type the Style list would apply to — custom line styles are offered only when all can draw one. */
  const styleTypes: string[] = hasSel ? selected.map((m) => m.type) : [activeTool as string];
  // The multilength/perimeter tool ids build a "polylength" markup — gate the
  // measurement/label controls on that so the tool-active bar matches a selected
  // markup's bar (otherwise those tools show a reduced control set).
  const gateType = type === "multilength" || type === "perimeter" ? "polylength" : type;
  const ctrls = controlsFor(type);

  // ── Selection live-edit plumbing ──────────────────────────────────────────
  const currentSelected = () => {
    const sc = sceneOf(useSceneStore.getState(), activeDocId);
    return selectedIds.map((id) => sc.markups.find((m) => m.id === id)).filter(Boolean) as Markup[];
  };
  const begin = () => {
    if (!beforeRef.current) beforeRef.current = currentSelected().map((m) => ({ ...m }));
  };
  const applyLive = (patch: Partial<Markup>) => {
    if (!activeDocId) return;
    const store = useSceneStore.getState();
    for (const m of currentSelected()) {
      const next = { ...m, ...patch } as Markup;
      /**
       * ⚠⚠ A BOX-level text control must not be silently SHADOWED by per-run
       * overrides (`engine/scene/textSpan.ts`). Pressing Bold on a box whose
       * runs each declare their own weight would otherwise change nothing
       * visible. `clearBoxOwnedOverrides` hands the patched fields back to the
       * box and leaves every other run distinction alone; it is a no-op on a
       * markup with no `spans`, which is every text markup until a §24.0 panel
       * puts some there.
       */
      if (next.type === "text" || next.type === "callout") {
        const spans = clearBoxOwnedOverrides(next, patch as Record<string, unknown>);
        if (spans && spans.length) next.spans = spans;
        else delete next.spans;
      }
      store.replaceMarkup(activeDocId, next);
    }
  };
  const commit = () => {
    if (!activeDocId || !beforeRef.current) return;
    const before = beforeRef.current;
    beforeRef.current = null;
    const after = currentSelected();
    const changed = before.some((b, i) => JSON.stringify(b) !== JSON.stringify(after[i]));
    if (changed) {
      history.execute(new ModifyMarkupsCommand(activeDocId, before, after));
      if (after.length === 1) recordRecentFromMarkup(after[0]);
    }
  };

  /** Edit the target: selection (live) or the tool default. `settle` commits now
   *  (for one-shot controls: selects, checkboxes, and color/number on blur). */
  const edit = (markupPatch: Partial<Markup>, toolWrite: () => void, settle: boolean) => {
    if (hasSel) {
      begin();
      applyLive(markupPatch);
      if (settle) commit();
    } else {
      toolWrite();
    }
  };

  // Append a new leader branch to the selected callout, pointing to a staggered
  // default target (drag its grip to place). One undoable step.
  const addLeader = () => {
    if (!activeDocId) return;
    const sel = currentSelected();
    if (sel.length !== 1 || sel[0].type !== "callout") return;
    const c = sel[0] as CalloutMarkup;
    history.execute(new ModifyMarkupsCommand(activeDocId, [{ ...c }], [appendCalloutLeader(c)]));
  };

  const setToolShape = (p: Partial<ShapeStyle>) =>
    useSettingsStore.getState().update((s) => {
      const slot = toolSlot(activeTool);
      return { ...s, toolDefaults: { ...s.toolDefaults, [slot]: { ...(s.toolDefaults as Record<string, object>)[slot], ...p } } };
    });
  const setTextDefault = (p: Record<string, unknown>) =>
    useSettingsStore.getState().update((s) => ({ ...s, text: { ...s.text, ...p } }));

  // ── Current values to display ─────────────────────────────────────────────
  const shape: ShapeStyle = hasSel
    ? (selected[0] as unknown as ShapeStyle)
    : resolveToolStyle(settings, activeTool);
  // Text view (maps markup textColor/fillColor ↔ the tool default's color).
  const t = settings.text;
  const first = selected[0];
  const textView =
    hasSel && first && (first.type === "text" || first.type === "callout")
      ? {
          fontFamily: first.fontFamily,
          fontSize: first.fontSize,
          color: first.textColor,
          bold: first.bold,
          italic: first.italic,
          underline: first.underline,
          align: first.align,
          highlight: first.fillColor,
        }
      : {
          fontFamily: t.fontFamily,
          fontSize: t.fontSize,
          color: t.color,
          bold: t.bold,
          italic: t.italic,
          underline: t.underline,
          align: t.align,
          highlight: (t.highlight ?? null) as string | null,
        };
  const styleAvailable = styleToggles(fontFamilies, textView.fontFamily, textView.bold, textView.italic);

  const label = hasSel
    ? tr("pbar.selected", { count: selected.length })
    : isFormFillContext
      ? "Form Field"
      : `${TOOL_LABELS[type] ?? `${type[0].toUpperCase()}${type.slice(1)}`} tool`;

  return (
    <div
      className={`props-bar props-bar--${orient} props-bar--${effEdge}${autoHidden ? " props-bar--idle" : ""}`}
      role="toolbar"
      aria-label={tr("pbar.ariaLabel")}
      aria-hidden={autoHidden || undefined}
    >
      <span className="props-label" title={tr("pbar.editingTarget")}>{label}</span>

      {isFormFillContext && activeDocId && (() => {
        const validation = validateFormFields(docFormFields);
        const curIdx = fillableFields.findIndex((f) => f.id === activeFillField.id);
        const idx = curIdx >= 0 ? curIdx : 0;
        const active = fillableFields[idx]!;
        const focusField = (targetId: string, openEditor: boolean) => {
          bus.emit("forms:focusField", { docId: activeDocId, fieldId: targetId, openEditor });
        };
        return (
          <span
            className="props-group"
            data-testid="vp-form-nav-bar"
            role="group"
            aria-label="Form field navigation"
          >
            <button
              type="button"
              className="tool"
              data-testid="vp-form-prev"
              onClick={() => focusField(fillableFields[(idx - 1 + fillableFields.length) % fillableFields.length]!.id, true)}
            >
              {tr("pbar.prev")}
            </button>
            <button
              type="button"
              className="tool"
              data-testid="vp-form-next"
              onClick={() => focusField(fillableFields[(idx + 1) % fillableFields.length]!.id, true)}
            >
              {tr("pbar.next")}
            </button>
            <button
              type="button"
              className="tool"
              data-testid="vp-form-close"
              onClick={() => {
                const ui = useFormsUiStore.getState();
                ui.setActiveFillField(null, null);
                ui.setSelectedField(activeDocId, null);
                bus.emit("forms:closeEditor", undefined);
              }}
            >
              {tr("pbar.done")}
            </button>
            {validation.totalRequired > 0 && (
              <>
                <button
                  type="button"
                  className="tool"
                  data-testid="vp-form-validate"
                  onClick={() => {
                    const ui = useFormsUiStore.getState();
                    ui.clearDocWarnings(activeDocId);
                    for (const mf of validation.missingRequired) {
                      ui.setFieldWarning(activeDocId, mf.name, { kind: "required", message: "Required field is empty" });
                    }
                    ui.triggerRequiredPulse();
                    if (validation.missingRequired[0]) focusField(validation.missingRequired[0].id, false);
                  }}
                >
                  {tr("pbar.check")}
                </button>
                <button
                  type="button"
                  className="tool"
                  data-testid="vp-form-next-req"
                  disabled={validation.missingRequired.length === 0}
                  title={
                    validation.missingRequired.length === 0
                      ? "All required fields are filled"
                      : "Jump to next unfilled required field"
                  }
                  onClick={() => {
                    if (validation.missingRequired[0]) focusField(validation.missingRequired[0].id, true);
                  }}
                >
                  {tr("pbar.nextReq")}
                </button>
              </>
            )}
            <span className="hint">
              {idx + 1} / {fillableFields.length}
              {active.name ? ` · ${active.name}` : ""}
            </span>
            {validation.totalRequired > 0 && (
              <span className="hint" data-testid="vp-form-req-count">
                {validation.missingRequired.length === 0
                  ? tr("pbar.allReqFilled")
                  : tr("pbar.reqLeft", { count: validation.missingRequired.length })}
              </span>
            )}
          </span>
        );
      })()}

      {formatArmed && (
        <span className="props-group">
          <span className="props-ctl" style={{ gap: 6 }}>
            <strong>{tr("pbar.formatPainter")}</strong>
            <span>{tr("pbar.clickMarkup")}</span>
          </span>
          <button
            type="button"
            className="tool"
            onClick={() => useSceneStore.getState().setFormatBrush(null)}
          >
            {tr("pbar.cancel")}
          </button>
        </span>
      )}

      {!(isFormFillContext && !hasSel) && (
        <>
      {/* Callout: the leader (arrow) colour comes first, then the box ("Callout"
          below); it's separate from the box outline and box fill. */}
      {type === "callout" && (
        <span className="props-group">
          <Tooltip placement={tip} content="Leader (arrow) color">
            <label className="props-ctl">
              <span className="props-ico">{tr("pbar.leader")}</span>
              <ColorField
                text={colorFieldText}
                value={shape.leaderColor ?? shape.strokeColor}
                ariaLabel="Leader color"
                defaultColor={shape.strokeColor}
                onChange={(v) => {
                  const leaderColor = v ?? shape.strokeColor;
                  edit({ leaderColor } as Partial<Markup>, () => setToolShape({ leaderColor }), false);
                }}
                onCommit={() => hasSel && commit()}
              />
            </label>
          </Tooltip>
        </span>
      )}

      {ctrls.stroke && (
        <span className="props-group">
          <Tooltip
            placement={tip}
            content={
              type === "callout"
                ? "Callout box outline color (None = no outline; fill stays)"
                : ctrls.fill
                  ? "Stroke / outline color (None = no outline)"
                  : "Stroke color"
            }
          >
            <label className="props-ctl">
              <span className="props-ico">{type === "callout" ? tr("pbar.callout") : tr("pbar.line")}</span>
              <ColorField
                text={colorFieldText}
                value={shape.noStroke ? null : shape.strokeColor}
                ariaLabel={type === "callout" ? "Callout box color" : "Stroke color"}
                defaultColor={shape.strokeColor}
                // Only shapes with a fill can sensibly have no outline.
                allowNone={ctrls.fill}
                onChange={(v) => {
                  const patch = v === null ? { noStroke: true } : { strokeColor: v, noStroke: false };
                  edit(patch as Partial<Markup>, () => setToolShape(patch), false);
                }}
                onCommit={() => hasSel && commit()}
              />
            </label>
          </Tooltip>
        </span>
      )}

      {/* §171 — the registration prompt. ⚠ It lives HERE, beside the armed tool,
          because every dialog is modal and the canvas cannot be clicked while
          one is open; the Overlay dialog dismisses itself and this takes over.
          It names the sheet and the point at every step: pick 1 must be the same
          feature as pick 4, and getting that wrong gives a confident, plausible,
          completely wrong alignment. */}
      {!hasSel && activeTool === "registerpoint" && regSession && (
        <span className="props-group">
          <span className="props-ctl" style={{ gap: 8 }}>
            <strong>
              {/*
                * ⚠ "done" is a claim about the SOLVE, not about the counting.
                * Saying it over a failed one is the same lie the dialog told.
                *
                * ⚠⚠⚠ **AND THE "done" ARM WAS DEAD, WHICH THE 2026-09-03 COVERAGE
                * REPORT FOUND AND THE 2026-09-01 FIX CREATED.** This block needs
                * `activeTool === "registerpoint"`, and the six-pick handler in
                * `App.tsx` calls `setActiveTool("select")` **on a SOLVE** — only
                * a FAILED solve stays in the tool, which is exactly what that
                * fix was for. Both places that arm the tool call `begin()`
                * first, resetting `picks` to `[]`, so
                * `registerpoint && picks.length >= TOTAL_POINTS` can only ever
                * hold over a failure. **A success message that cannot be
                * reached is the same defect the comment two screens down in
                * `App.tsx` describes — one branch over.**
                *
                * ⚠ It comes back the day a solve stays in the tool.
                * `probe-registration.mjs` asserts that it does not, so whoever
                * changes it is told here rather than shipping a counter that
                * says nothing.
                */}
              {regSession.picks.length >= TOTAL_POINTS
                ? "6 of 6 — not solved"
                : `Point ${(regSession.picks.length % POINTS_PER_SHEET) + 1} of ${POINTS_PER_SHEET}`}
            </strong>
            <span>
              {regSession.picks.length >= TOTAL_POINTS
                ? /*
                   * ⚠⚠ The two failures are NOT collapsed, because
                   * `RegistrationFailure`'s own docstring forbids it — *"Each
                   * needs a different fix, so they are distinguished rather than
                   * collapsed into 'invalid points'"*. `degenerate` used to fall
                   * through to "Reopen … to apply it", which is false: there is
                   * nothing to apply.
                   */
                  regSession.failure === "collinear"
                  ? "Those points lie on a line — undo and pick three that form a triangle."
                  : regSession.failure === "degenerate"
                    ? "Those points collapse the sheet — undo and pick three that sit far apart on both."
                    : /* ⚠ Names the dialog the session actually came from. It said
                         "Overlay Pages" to everyone, including the two-thirds of
                         sessions that start in Compare. */
                      `Reopen ${regSession.origin === "compare" ? "Compare Documents" : "Overlay Pages"} to apply it.`
                : `on ${regSession.picks.length < POINTS_PER_SHEET ? regSession.baseName : regSession.overName} — click the same feature on both sheets, in the same order.`}
            </span>
          </span>
          <button
            className="tool"
            disabled={!regSession.picks.length}
            onClick={() => useRegistrationStore.getState().undoPick()}
          >
            Undo point
          </button>
          <button
            className="tool"
            onClick={() => {
              useRegistrationStore.getState().cancel();
              useSceneStore.getState().setActiveTool("select");
            }}
          >
            Cancel
          </button>
        </span>
      )}

      {/* §649 Gap Close — a TOOL setting, not a markup property. §1022 ("Dynamic
          Fills have no properties of their own") is why it sits here beside the
          armed tool rather than on the Area it creates: it decides how the fill
          is found, and once found the markup is an ordinary Area. Shown only
          while the tool is armed, because it does nothing to an existing one. */}
      {!hasSel && activeTool === "dynamicfill" && (
        <span className="props-group">
          <Tooltip
            placement={tip}
            content="Gap Close — seal openings up to this wide before flooding. Raise it when a fill escapes through a doorway."
          >
            <label className="props-ctl">
              <span className="props-ico">{tr("pbar.gap")}</span>
              <SizeSelect
                value={settings.behavior.dynamicFillGapClose}
                presets={GAP_CLOSE_PRESETS}
                min={0}
                suffix="pt"
                ariaLabel="Gap Close"
                onChange={(v) =>
                  useSettingsStore.getState().update((s) => ({
                    ...s,
                    behavior: {
                      ...s.behavior,
                      // Clamped here as well as in `gapClosePixels`: a typed value
                      // reaches settings directly, and past MAX_GAP_CLOSE_PTS the
                      // dilation merges a whole plan into one region that still
                      // passes `maxFraction` — a confident wrong area, not a refusal.
                      dynamicFillGapClose: Math.min(MAX_GAP_CLOSE_PTS, Math.max(0, v)),
                    },
                  }))
                }
              />
            </label>
          </Tooltip>
        </span>
      )}

      {ctrls.width && (
        <span className="props-group">
          <Tooltip placement={tip} content="Stroke width (points)">
            <label className="props-ctl">
              <SizeSelect
                value={shape.strokeWidth}
                presets={STROKE_WIDTHS}
                min={0.25}
                suffix="pt"
                ariaLabel="Stroke width"
                onChange={(strokeWidth) => edit({ strokeWidth }, () => setToolShape({ strokeWidth }), false)}
                onCommit={() => hasSel && commit()}
              />
            </label>
          </Tooltip>
        </span>
      )}

      {ctrls.lineStyle && (() => {
        const activeLineChoice = lineStyleChoiceValue(shape, styleTypes, lineStyleSets);
        return (
          <span className="props-group">
            <Select<string>
              value={activeLineChoice}
              ariaLabel="Line style"
              tooltip="Line style" tooltipPlacement={tip}
              /**
               * ⚠⚠ **`dashArray: undefined` alongside it, and that is the whole
               * reason the carried array is safe.** An imported markup can hold a
               * foreign file's own dash, which WINS over `lineStyle`
               * (`render/dash.ts`) — so picking a style without clearing it would
               * change the enum and draw exactly the same line. A dropdown that
               * does nothing is this repo's §H7 rule inverted: a control enabled
               * for no reason that does nothing when used.
               */
              onChange={(v) => {
                /* §725 — each entry carries its patch (`lineStyleChoices`): a built-in clears
                   `customLine` as well as `dashArray`, a custom style sets its snapshot. */
                const choice = lineStyleChoices(shape, styleTypes, lineStyleSets).find((c) => c.value === v);
                if (!choice || choice.value === "custom:kept") return;
                edit(choice.patch, () => setToolShape(choice.patch), true);
              }}
              options={lineStyleChoices(shape, styleTypes, lineStyleSets).map((c) => ({
                value: c.value,
                label: (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <LineStyleSwatch lineStyle={c.patch.lineStyle} customLine={c.patch.customLine} />
                    <span>{c.label}</span>
                  </span>
                ),
              }))}
            />
            {shape.lineStyle !== "solid" && !activeLineChoice.startsWith("custom:") && (
              <Tooltip placement={tip} content="Line pattern scale (dash / cloud size)">
                <label className="props-ctl">
                  <span className="props-ico">⇔</span>
                  <input
                    type="range"
                    aria-label="Line pattern scale"
                    min={0.25}
                    max={4}
                    step={0.25}
                    value={shape.dashScale ?? 1}
                    onChange={(e) => {
                      const dashScale = Number(e.target.value);
                      edit({ dashScale }, () => setToolShape({ dashScale }), false);
                    }}
                    onMouseUp={() => hasSel && commit()}
                  />
                </label>
              </Tooltip>
            )}
          </span>
        );
      })()}

      {type === "arrow" && (
        <span className="props-group">
          <Select<ArrowHead>
            value={shape.arrowHead ?? "arrow"}
            ariaLabel="Arrowhead"
            tooltip="Arrowhead style" tooltipPlacement={tip}
            onChange={(v) => edit({ arrowHead: v } as Partial<Markup>, () => setToolShape({ arrowHead: v }), true)}
            options={ARROWHEAD_OPTS}
          />
        </span>
      )}

      {ctrls.stroke && (
        <span className="props-group">
          <Tooltip placement={tip} content="Stroke opacity">
            <label className="props-ctl">
              <span className="props-ico">◑</span>
            <input
              type="range"
              aria-label="Stroke opacity"
              min={0}
              max={1}
              step={0.05}
              value={shape.strokeOpacity}
              onChange={(e) => {
                const strokeOpacity = Number(e.target.value);
                edit({ strokeOpacity }, () => setToolShape({ strokeOpacity }), false);
              }}
              onMouseUp={() => hasSel && commit()}
            />
            </label>
          </Tooltip>
        </span>
      )}

      {ctrls.fill && (
        <span className="props-group">
          <Tooltip placement={tip} content="Fill color (None = no fill)">
            <label className="props-ctl">
              <span className="props-ico">{tr("pbar.fill")}</span>
              <ColorField
                text={colorFieldText}
                value={shape.fillColor}
                ariaLabel="Fill color"
                defaultColor={shape.strokeColor ?? "#ffff00"}
                onChange={(fillColor) => edit({ fillColor }, () => setToolShape({ fillColor }), false)}
                onCommit={() => hasSel && commit()}
              />
            </label>
          </Tooltip>
          {/*
            §"Hatch / fill patterns" — the register's ABSENT row, and the
            surface that closes it.

            ⚠⚠ **Gated on `fillColor !== null`, exactly as Fill opacity is.**
            A hollow markup has nothing to pattern, and the engine skips it —
            so offering the control there would be a picker whose every choice
            does nothing, which is the shape this repo spent 2026-09-03 pulling
            out of the register.

            ⚠ Pattern AUTHORING is not here and must not arrive here: it lives
            in the Palettes panel (`engine/palettes/hatchSets.ts`).
            ▶ §796's last clause — *"it will appear in the Hatch lists"* — is built
            (2026-10-02): the palette's patterns follow the six built-ins, and choosing
            one copies a SNAPSHOT into the markup (the owner's decision: copied into each markup). The old reason this list stayed six — both renderers switched on
            a closed name — is gone: `customHatchOf` feeds the canvas painter and the
            PDF writer one walk. ⚠ A markup whose pattern is not in YOUR palette (edited
            since, deleted, or from a colleague) still lists ITS pattern, marked as kept
            in the markup — never as "Solid", which would be a lie about what it draws.
          */}
          {shape.fillColor !== null && (
            <Select<string>
              value={hatchChoiceValue(shape, hatchSets)}
              /* ⚠⚠ "Hatch" is in the label ON PURPOSE. The register's row is
                 "Hatch / fill patterns" and `register-gaps.mjs` matches the
                 token `hatch` against surface strings — but more to the point,
                 a Revu user looking for this searches for "hatch". Labelling it
                 "Fill pattern" alone would leave the row measuring ABSENT while
                 the feature shipped, and the fix for that is the WORDING, never
                 adding "fill pattern" to the matcher: tuning the instrument to
                 fit the answer is how a register starts lying. */
              ariaLabel="Hatch / fill pattern"
              tooltip="Hatch / fill pattern — differentiates regions by pattern, not only color"
              tooltipPlacement={tip}
              onChange={(v) => {
                /* ⚠ `undefined`, not "none", so an unhatched markup carries no
                   key at all and reads back exactly as it did before this
                   field existed. ⚠ Choosing one kind CLEARS the other: a stale
                   `customHatch` would otherwise keep winning over the built-in
                   just chosen, and the dropdown would read as broken. */
                const choice = hatchChoices(shape, hatchSets).find((c) => c.value === v);
                if (!choice || choice.value === "custom:kept") return;
                const patch = { hatch: choice.hatch, customHatch: choice.customHatch };
                edit(patch, () => setToolShape(patch), true);
              }}
              options={hatchChoices(shape, hatchSets).map((c) => ({
                value: c.value,
                label: (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <HatchPatternSwatch hatch={c.hatch} customHatch={c.customHatch} />
                    <span>{c.label}</span>
                  </span>
                ),
              }))}
            />
          )}
          {/*
            ⚠⚠⚠ **THIS CONTROL WAS MISSING FOR ONE COMMIT, AND THAT IS THE
            POINT.** `hatchScale` shipped in the model, on both persistence
            paths and in `markupPatch` — reachable by the ASSISTANT and by
            nobody else. **A fifth capability with no door**, built in the same
            session as `docs/CAPABILITIES_WITHOUT_DOORS.md`, and it is exactly
            Preflight's shape: the browser build has no AI transport, so a user
            without an API key could not set it at all. ▶ the owner, 2026-09-04.

            ⚠ Gated on a PATTERN, not merely on a fill: a cell size with no
            pattern to size is a control whose every value does nothing. Scale
            follows hatch as hatch follows fill.
          */}
          {shape.fillColor !== null && (shape.hatch || customHatchOf(shape)) && (
            <Tooltip placement={tip} content="Hatch scale — how large the pattern's cell is">
              <label className="props-ctl">
                <span className="props-ico">▦</span>
                <input
                  type="range"
                  aria-label="Hatch scale"
                  min={0.5}
                  max={3}
                  step={0.25}
                  value={shape.hatchScale ?? 1}
                  onChange={(e) => {
                    const hatchScale = Number(e.target.value);
                    edit({ hatchScale }, () => setToolShape({ hatchScale }), false);
                  }}
                  onMouseUp={() => hasSel && commit()}
                />
              </label>
            </Tooltip>
          )}
          {shape.fillColor !== null && (
            <Tooltip placement={tip} content="Fill opacity">
              <label className="props-ctl">
                <span className="props-ico">◒</span>
                <input
                  type="range"
                  aria-label="Fill opacity"
                  min={0}
                  max={1}
                  step={0.05}
                  value={shape.fillOpacity}
                  onChange={(e) => {
                    const fillOpacity = Number(e.target.value);
                    edit({ fillOpacity }, () => setToolShape({ fillOpacity }), false);
                  }}
                  onMouseUp={() => hasSel && commit()}
                />
              </label>
            </Tooltip>
          )}
        </span>
      )}

      {type === "highlight" && (
        <span className="props-group">
          <Select<"line" | "word">
            value={settings.behavior.highlightClickMode ?? "line"}
            ariaLabel="Click highlights"
            tooltip="Click highlights a whole line/run or a single word"
            tooltipPlacement={tip}
            onChange={(v) =>
              useSettingsStore.getState().update((s) => ({
                ...s,
                behavior: { ...s.behavior, highlightClickMode: v },
              }))
            }
            options={[
              { value: "line", label: "Click: line" },
              { value: "word", label: "Click: word" },
            ]}
          />
        </span>
      )}

      {MEASURE_TYPES.has(gateType) && (
        <span className="props-group">
          <Tooltip placement={tip} content="Measurement label size">
            <label className="props-ctl">
              <span className="props-ico">Aa</span>
              <SizeSelect
                value={shape.labelSize ?? 11}
                presets={LABEL_SIZES}
                min={6}
                suffix="px"
                ariaLabel="Label size"
                onChange={(labelSize) => edit({ labelSize } as Partial<Markup>, () => setToolShape({ labelSize }), false)}
                onCommit={() => hasSel && commit()}
              />
            </label>
          </Tooltip>
          {gateType === "length" && (
            <Select<TickStyle>
              value={shape.tickStyle ?? "tick"}
              ariaLabel="End-tick style"
              tooltip="End-tick style"
              tooltipPlacement={tip}
              onChange={(v) => edit({ tickStyle: v } as Partial<Markup>, () => setToolShape({ tickStyle: v }), true)}
              options={TICK_OPTS}
            />
          )}
        </span>
      )}

      {HAS_LABEL_STYLE.has(gateType) && (
        <>
          <span className="props-group">
            {HAS_TERMINATORS.has(gateType) && (
              <Select<DimEnd>
                value={shape.dimEnd ?? "arrow"}
                ariaLabel="Dimension terminators"
                tooltip="Line terminators"
                tooltipPlacement={tip}
                onChange={(v) => edit({ dimEnd: v } as Partial<Markup>, () => setToolShape({ dimEnd: v }), true)}
                options={DIM_END_OPTS}
              />
            )}
            {STRAIGHT_DIM.has(gateType) && (
            <Select<LabelPos>
              value={shape.labelPos ?? "on"}
              ariaLabel="Label position"
              tooltip="Label position"
              tooltipPlacement={tip}
              onChange={(v) => edit({ labelPos: v } as Partial<Markup>, () => setToolShape({ labelPos: v }), true)}
              options={LABEL_POS_OPTS}
            />
            )}
            {STRAIGHT_DIM.has(gateType) && (
            <>
            <Tooltip placement={tip} content="Rotate label parallel to the dimension line">
              <button
                className={`props-toggle${shape.labelRotate ? " on" : ""}`}
                aria-pressed={!!shape.labelRotate}
                aria-label="Rotate label parallel to line"
                onClick={() =>
                  edit(
                    { labelRotate: !shape.labelRotate } as Partial<Markup>,
                    () => setToolShape({ labelRotate: !shape.labelRotate }),
                    true,
                  )
                }
              >
                {alignGlyph("M2 13L14 3")}
              </button>
            </Tooltip>
            <Tooltip placement={tip} content="Break the dimension line behind the label">
              <button
                className={`props-toggle${shape.labelGap ? " on" : ""}`}
                aria-pressed={!!shape.labelGap}
                aria-label="Break line behind label"
                onClick={() =>
                  edit(
                    { labelGap: !shape.labelGap } as Partial<Markup>,
                    () => setToolShape({ labelGap: !shape.labelGap }),
                    true,
                  )
                }
              >
                {alignGlyph("M1 8h5M11 8h4")}
              </button>
            </Tooltip>
            </>
            )}
          </span>
          <span className="props-group">
            <Tooltip placement={tip} content="Label text color">
              <label className="props-ctl">
                <span className="props-ico">A</span>
                <ColorField
                  text={colorFieldText}
                  value={shape.labelColor ?? "#111111"}
                  allowNone={false}
                  defaultColor="#111111"
                  ariaLabel="Label text color"
                  onChange={(v) => edit({ labelColor: v ?? undefined } as Partial<Markup>, () => setToolShape({ labelColor: v ?? undefined }), false)}
                  onCommit={() => hasSel && commit()}
                />
              </label>
            </Tooltip>
            <Tooltip placement={tip} content="Label highlight (None = no chip)">
              <label className="props-ctl">
                <span className="props-ico">H</span>
                <ColorField
                  text={colorFieldText}
                  value={shape.labelBg === undefined ? shape.strokeColor : shape.labelBg}
                  defaultColor={shape.strokeColor}
                  ariaLabel="Label highlight color"
                  onChange={(v) => edit({ labelBg: v } as Partial<Markup>, () => setToolShape({ labelBg: v }), false)}
                  onCommit={() => hasSel && commit()}
                />
              </label>
            </Tooltip>
            {(shape.labelBg === undefined ? shape.strokeColor : shape.labelBg) !== null && (
              <Tooltip placement={tip} content="Highlight opacity">
                <label className="props-ctl">
                  <span className="props-ico">◒</span>
                  <input
                    type="range"
                    aria-label="Highlight opacity"
                    min={0}
                    max={1}
                    step={0.05}
                    value={shape.labelBgOpacity ?? 1}
                    onChange={(e) => {
                      const labelBgOpacity = Number(e.target.value);
                      edit({ labelBgOpacity } as Partial<Markup>, () => setToolShape({ labelBgOpacity }), false);
                    }}
                    onMouseUp={() => hasSel && commit()}
                  />
                </label>
              </Tooltip>
            )}
          </span>
          {/* §952 "Show Caption" — Revu's `/Cap`, which this model calls
              `showTotalLabel`. ⚠ It sits OUTSIDE the note group below, because
              that group is hidden for a manual Dimension while the caption
              applies to every type that draws a label: `labelText.ts` honours
              the field for all of them (it was polylength-only until
              2026-08-06, which made an imported Revu markup ignore its own
              `/Cap`). ⚠ `!== false` throughout — absent means SHOWN, so the
              pressed state must not read an unset field as off. */}
          <span className="props-group">
            <Tooltip placement={tip} content="Show the measurement's caption">
              <button
                className={`props-toggle${shape.showTotalLabel !== false ? " on" : ""}`}
                aria-pressed={shape.showTotalLabel !== false}
                aria-label="Show caption"
                onClick={() =>
                  edit(
                    { showTotalLabel: !(shape.showTotalLabel !== false) } as Partial<Markup>,
                    () => setToolShape({ showTotalLabel: !(shape.showTotalLabel !== false) }),
                    true,
                  )
                }
              >
                {alignGlyph("M1 8h14M1 5v6M15 5v6")}
              </button>
            </Tooltip>
          </span>
          {/* §978 "Show Centroid" — the measurement's GEOMETRIC centre.
              ⚠⚠ **The polarity is the opposite of Show Caption above, and that
              is the trap.** §978 reads "When enabled", so absent means OFF and
              the pressed state is `=== true`. Show Caption next door defaults
              to SHOWN and tests `!== false`; copying that idiom here would show
              the toggle lit on every area markup ever drawn, and switching it
              "off" would write the value that means on.
              ⚠ Area only — §978 sits under the spec's Area block (§954-978),
              and a path with no enclosed area has no geometric centre. */}
          {gateType === "area" && (
            <span className="props-group">
              <Tooltip placement={tip} content="Show the measurement's geometric center">
                <button
                  className={`props-toggle${shape.showCentroid === true ? " on" : ""}`}
                  aria-pressed={shape.showCentroid === true}
                  aria-label="Show centroid"
                  onClick={() =>
                    edit(
                      { showCentroid: !(shape.showCentroid === true) } as Partial<Markup>,
                      () => setToolShape({ showCentroid: !(shape.showCentroid === true) }),
                      true,
                    )
                  }
                >
                  {alignGlyph("M8 2v12M2 8h12")}
                </button>
              </Tooltip>
            </span>
          )}
          {/* Note text is edited inline on the label (double-click); the bar only
              controls where that note sits relative to the value. A manual
              Dimension has no separate note (its text IS the label), so the whole
              group is hidden for it. */}
          {gateType !== "dimension" && (
          <span className="props-group">
            {gateType === "polylength" && (
              <>
                <Tooltip placement={tip} content="Show a length label on each segment">
                  <button
                    className={`props-toggle${shape.showSegmentLabels ? " on" : ""}`}
                    aria-pressed={!!shape.showSegmentLabels}
                    aria-label="Show per-segment labels"
                    onClick={() =>
                      edit(
                        { showSegmentLabels: !shape.showSegmentLabels } as Partial<Markup>,
                        () => setToolShape({ showSegmentLabels: !shape.showSegmentLabels }),
                        true,
                      )
                    }
                  >
                    {alignGlyph("M1 8h14M5 6v4M10 6v4")}
                  </button>
                </Tooltip>
              </>
            )}
            <Select<CommentPos>
              value={shape.labelCommentPos ?? "after"}
              ariaLabel="Note position"
              tooltip="Note position"
              tooltipPlacement={tip}
              onChange={(v) => edit({ labelCommentPos: v } as Partial<Markup>, () => setToolShape({ labelCommentPos: v }), true)}
              options={COMMENT_POS_OPTS}
            />
          </span>
          )}
        </>
      )}

      {ctrls.text && (
        <>
          <span className="props-group">
            {/* §62.2 — the computer's fonts, searchable, each drawn in itself. */}
            <FontPicker
              value={textView.fontFamily}
              tooltipPlacement={tip}
              onChange={(v) => edit({ fontFamily: v } as Partial<Markup>, () => setTextDefault({ fontFamily: v }), true)}
            />
            <Tooltip placement={tip} content="Font size (points)">
              <label className="props-ctl">
                <SizeSelect
                  value={textView.fontSize}
                  presets={FONT_SIZES}
                  min={4}
                  suffix="pt"
                  ariaLabel="Font size"
                  onChange={(fontSize) => edit({ fontSize } as Partial<Markup>, () => setTextDefault({ fontSize }), false)}
                  onCommit={() => hasSel && commit()}
                />
              </label>
            </Tooltip>
            <Tooltip placement={tip} content="Text color">
              <span className="props-ctl">
                <ColorField
                  text={colorFieldText}
                  allowNone={false}
                  ariaLabel="Text color"
                  value={textView.color}
                  onChange={(v) => v && edit({ textColor: v } as Partial<Markup>, () => setTextDefault({ color: v }), false)}
                  onCommit={() => hasSel && commit()}
                />
              </span>
            </Tooltip>
          </span>
          <span className="props-group">
            <Tooltip placement={tip} content={styleAvailable.bold ? "Bold" : `Bold — ${textView.fontFamily} has no bold face`}>
              <button
                className={`props-toggle${textView.bold ? " on" : ""}`}
                aria-pressed={textView.bold}
                aria-label="Bold"
                disabled={!styleAvailable.bold}
                onClick={() => edit({ bold: !textView.bold } as Partial<Markup>, () => setTextDefault({ bold: !textView.bold }), true)}
              >
                <b>B</b>
              </button>
            </Tooltip>
            <Tooltip placement={tip} content={styleAvailable.italic ? "Italic" : `Italic — ${textView.fontFamily} has no italic face`}>
              <button
                className={`props-toggle${textView.italic ? " on" : ""}`}
                aria-pressed={textView.italic}
                aria-label="Italic"
                disabled={!styleAvailable.italic}
                onClick={() => edit({ italic: !textView.italic } as Partial<Markup>, () => setTextDefault({ italic: !textView.italic }), true)}
              >
                <i>I</i>
              </button>
            </Tooltip>
            <Tooltip placement={tip} content="Underline">
              <button
                className={`props-toggle${textView.underline ? " on" : ""}`}
                aria-pressed={textView.underline}
                aria-label="Underline"
                onClick={() => edit({ underline: !textView.underline } as Partial<Markup>, () => setTextDefault({ underline: !textView.underline }), true)}
              >
                <u>U</u>
              </button>
            </Tooltip>
          </span>
          <span className="props-group">
            {ALIGN_OPTS.map((a) => (
              <Tooltip key={a.value} placement={tip} content={`Align ${a.value}`}>
                <button
                  className={`props-toggle${textView.align === a.value ? " on" : ""}`}
                  aria-pressed={textView.align === a.value}
                  aria-label={`Align ${a.value}`}
                  onClick={() => edit({ align: a.value } as Partial<Markup>, () => setTextDefault({ align: a.value }), true)}
                >
                  {a.glyph}
                </button>
              </Tooltip>
            ))}
          </span>
          {/* Highlight (text box fill). On a selection it edits the markup; with
              just the Text tool active it sets the default for the next text.
              Callouts use the separate box Fill control instead. */}
          {type === "text" && (
            <span className="props-group">
              <Tooltip placement={tip} content="Text highlight color (None = no highlight)">
                <label className="props-ctl">
                  <span className="props-ico">{tr("pbar.highlight")}</span>
                  <ColorField
                    text={colorFieldText}
                    value={textView.highlight}
                    ariaLabel="Highlight color"
                    onChange={(fillColor) => edit({ fillColor } as Partial<Markup>, () => setTextDefault({ highlight: fillColor }), false)}
                    onCommit={() => hasSel && commit()}
                  />
                </label>
              </Tooltip>
            </span>
          )}
        </>
      )}

      {hasSel && selected.length === 1 && selected[0].type === "callout" && (
        <span className="props-group">
          <Tooltip placement={tip} content="Add another leader arrow to this callout">
            <button className="props-toggle" aria-label="Add leader" onClick={addLeader}>
              {tr("pbar.addLeader")}
            </button>
          </Tooltip>
        </span>
      )}
        </>
      )}
    </div>
  );
}

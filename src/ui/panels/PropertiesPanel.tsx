import { useEffect, useRef, useState } from "react";
import { useT } from "../useT";
import { FileAttachments } from "./FileAttachments";
import { FileProperties } from "./FileProperties";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useModel3DStore } from "../../state/model3dStore";
import { bus } from "../../ipc/bus";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import { useFontStore } from "../../state/fontStore";
import { styleToggles } from "../../engine/fonts/fontCatalog";
import { clearBoxOwnedOverrides } from "../../engine/scene/textSpan";
import { FontPicker } from "../FontPicker";
import { history } from "../../engine/commands/history";
import { ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { recordRecentFromMarkup } from "../../engine/toolbox/toolbox";
import { MEASURE_TOOL_IDS, resolveToolStyle } from "../../engine/settings/schema";
import { markupBounds, type LineStyle, type Markup, type MarkupPhoto } from "../../engine/scene/markup";
import {
  addPhotoToMarkup,
  compressPhotoBlob,
  removePhotoFromMarkup,
  updatePhotoCaption,
} from "../../engine/scene/markupPhotos";
import {
  addAudioToMarkup,
  removeAudioFromMarkup,
  updateAudioLabel,
} from "../../engine/scene/markupAudio";
import {
  addVideoToMarkup,
  removeVideoFromMarkup,
  updateVideoLabel,
} from "../../engine/scene/markupVideo";
import { CameraCaptureButton, VideoClipsSection, VoiceNotesSection } from "../MediaCaptureControls";
import { useModalEscape } from "../useModalEscape";
import { ColorField } from "../common/ColorField";
import { useColorFieldText } from "../colorFieldText";
import { SizeSelect } from "../common/SizeSelect";
import { Select } from "../common/Select";
import type { HatchId } from "../../engine/scene/hatch";
import { customHatchOf, type CustomHatchPattern } from "../../engine/palettes/hatchSets";
import type { CustomLineStyle } from "../../engine/palettes/lineStyleSets";
import { hatchChoices, hatchChoiceValue } from "../hatchChoices";
import { lineStyleChoices, lineStyleChoiceValue } from "../lineStyleChoices";
import { HatchPatternSwatch, LineStyleSwatch } from "./palettes/swatchPreviews";
import { labelPatch, markupLabel } from "../../engine/scene/markupLabel";
import { TOOLS } from "../toolList";

const FONT_SIZES = [6, 8, 9, 10, 11, 12, 14, 16, 18, 24, 36, 48, 72];

const TYPE_LABELS: Record<string, string> = {
  text: "Text Box",
  note: "Sticky Note",
  cloud: "Revision Cloud",
  model3d: "3D Model",
  symbol: "Symbol",
  redaction: "Redaction",
};

function readableLabel(id: string): string {
  return TYPE_LABELS[id] ?? TOOLS.find((t) => t.id === id)?.label ?? `${id[0]?.toUpperCase() ?? ""}${id.slice(1)}`;
}

/**
 * Properties panel (Feature_list "panels ▸ Properties"): a vertical editor for
 * the selected markup(s) — the quick-settings bar's style logic re-laid out in a
 * drawer, plus the general metadata (subject / status / layer / comments) and a
 * read-only geometry read-out the bar doesn't show. Type-specific text/measure
 * controls stay in the quick bar. Edits live-preview and commit ONE undoable
 * ModifyMarkupsCommand across the whole selection.
 */

const WIDTH_PRESETS = [0.5, 1, 2, 3, 4, 6, 8, 12];
const pct = (v: number | undefined, dflt = 1) => Math.round((v ?? dflt) * 100);
const fmt = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1));
const NAV_TOOLS = new Set([
  "select", "pan", "zoom", "textselect", "loupe", "lasso", "eraser",
  "redactselect", "signature", "setscale", "setorigin", "regionscale",
  "labelregion", "titleblockregion", "scheduleregion", "airegion", "snapshotregion", "croppage", "eraseregion", "edittext",
  "editparagraph", "formfield", "hyperlink", "visualregion", "space",
  "spacepoly", "polygoncutout", "ellipsecutout", "matchline",
  "stitchregion", "capture", "stamp", "image", "registerpoint",
]);
const FILL_TYPES = new Set(["rectangle", "ellipse", "polygon", "area", "highlight"]);
/** The style-override slot in settings.toolDefaults for a drawing tool. */
function toolSlot(tool: string): "measure" | "line" | "rectangle" | "ellipse" | "arrow" | "global" {
  if (MEASURE_TOOL_IDS.has(tool)) return "measure";
  if (tool === "line" || tool === "rectangle" || tool === "ellipse" || tool === "arrow") return tool;
  return "global";
}

export function PropertiesPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const scene = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId] : undefined));
  const activeTool = useSceneStore((s) => s.activeTool);
  const pendingSubject = useSceneStore((s) => s.pendingSubject);
  const settings = useSettingsStore((s) => s.settings);
  const statuses = settings.markupStatuses;
  const hatchSets = settings.hatchPatternSets;
  const lineStyleSets = settings.lineStyleSets;
  const fontFamilies = useFontStore((s) => s.families);
  const [defaultSaved, setDefaultSaved] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [lightboxPhoto, setLightboxPhoto] = useState<MarkupPhoto | null>(null);
  const [camActive, setCamActive] = useState(false);
  const photoInputRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useModalEscape(!!lightboxPhoto, () => setLightboxPhoto(null));

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamActive(false);
  };

  useEffect(() => () => stopCamera(), []);

  // Undo coalescing: capture `before` on the first change of an interaction,
  // live-replace (repaints via the scene subscription), commit once on release.
  const beforeRef = useRef<Markup[] | null>(null);

  const selectedIds = scene ? scene.selection.filter((id) => scene.markups.some((m) => m.id === id)) : [];
  const selected = scene ? scene.markups.filter((m) => selectedIds.includes(m.id)) : [];
  const first = selected[0] as (Markup & Record<string, unknown>) | undefined;
  const multi = selected.length > 1;
  const selectedBimNode = useModel3DStore((s) => (activeDocId ? (s.selectedNodeByDoc[activeDocId] ?? null) : null));
  useEffect(() => {
    setDefaultSaved(false);
    stopCamera();
    setPhotoError(null);
    setLightboxPhoto(null);
  }, [first?.id]);

  const currentSelected = () => {
    if (!activeDocId) return [];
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
      // A single edited markup's new appearance resurfaces in Recent Tools.
      if (after.length === 1) recordRecentFromMarkup(after[0]);
    }
  };
  /** One-shot edit (Select / checkbox / input-blur): begin+apply+commit together. */
  const set = (patch: Partial<Markup>) => {
    begin();
    applyLive(patch);
    commit();
  };

  // Tool-defaults editing (no selection): write the active tool's default style
  // slot so the NEXT markup inherits it, and set the pending Subject/Name.
  const setToolShape = (p: Record<string, unknown>) =>
    useSettingsStore.getState().update((s) => {
      const slot = toolSlot(activeTool);
      return { ...s, toolDefaults: { ...s.toolDefaults, [slot]: { ...(s.toolDefaults as Record<string, object>)[slot], ...p } } };
    });
  const setPending = (text: string) =>
    useSceneStore.getState().setPendingSubject(text.trim() ? { tool: activeTool, text: text.trim() } : null);
  const setTextDefault = (p: Record<string, unknown>) =>
    useSettingsStore.getState().update((s) => ({ ...s, text: { ...s.text, ...p } }));

  const saveAsDefault = (m: Markup & Record<string, unknown>) => {
    const slot = toolSlot(m.type);
    const shapePatch: Record<string, unknown> = {
      strokeColor: (m.strokeColor as string) ?? "#000000",
      strokeWidth: (m.strokeWidth as number) ?? 1,
      strokeOpacity: (m.strokeOpacity as number) ?? 1,
      noStroke: !!m.noStroke,
      lineStyle: (m.lineStyle as LineStyle) ?? "solid",
      customLine: m.customLine,
      fillColor: (m.fillColor as string | null) ?? null,
      fillOpacity: (m.fillOpacity as number) ?? 1,
      hatch: m.hatch,
      hatchScale: m.hatchScale,
      customHatch: m.customHatch,
    };
    useSettingsStore.getState().update((s) => ({
      ...s,
      toolDefaults: {
        ...s.toolDefaults,
        [slot]: { ...(s.toolDefaults as Record<string, object>)[slot], ...shapePatch },
      },
      ...(m.type === "text" || m.type === "callout"
        ? {
            text: {
              ...s.text,
              fontFamily: (m.fontFamily as string) ?? s.text.fontFamily,
              fontSize: (m.fontSize as number) ?? s.text.fontSize,
              color: (m.textColor as string) ?? s.text.color,
              bold: Boolean(m.bold),
              italic: Boolean(m.italic),
              underline: Boolean(m.underline),
              align: ((m.align as "left" | "center" | "right") ?? s.text.align),
            },
          }
        : {}),
    }));
    setDefaultSaved(true);
    setTimeout(() => setDefaultSaved(false), 1500);
  };

  const renderTextControls = (
    tv: {
      fontFamily: string;
      fontSize: number;
      color: string;
      bold: boolean;
      italic: boolean;
      underline: boolean;
      align: "left" | "center" | "right";
    },
    onPatch: (p: Record<string, unknown>, isTextDefault: boolean) => void,
    onLiveColor: (c: string) => void,
    onCommitColor: () => void,
  ) => {
    const avail = styleToggles(fontFamilies, tv.fontFamily, tv.bold, tv.italic);
    return (
      <section className="pnl-section">
        <div className="pnl-subhead">{tr("props.text")}</div>
        <div className="pnl-field">
          <span>Font</span>
          <FontPicker value={tv.fontFamily} onChange={(v) => onPatch({ fontFamily: v }, true)} />
        </div>
        <label className="pnl-field">
          <span>Size</span>
          <SizeSelect
            value={tv.fontSize}
            presets={FONT_SIZES}
            min={4}
            suffix="pt"
            ariaLabel="Font size"
            onChange={(fontSize) => onPatch({ fontSize }, false)}
            onCommit={onCommitColor}
          />
        </label>
        <label className="pnl-field">
          <span>Text color</span>
          <ColorField
            text={colorFieldText}
            value={tv.color}
            ariaLabel="Text color"
            onChange={(v) => { if (v) onLiveColor(v); }}
            onCommit={onCommitColor}
          />
        </label>
        <div className="pnl-btnrow" style={{ flexWrap: "wrap" }}>
          <button
            type="button"
            className={`tool${tv.bold ? " active" : ""}`}
            aria-pressed={tv.bold}
            disabled={!avail.bold}
            title={avail.bold ? "Bold" : `Bold unavailable for ${tv.fontFamily}`}
            onClick={() => onPatch({ bold: !tv.bold }, true)}
          >
            <b>B</b>
          </button>
          <button
            type="button"
            className={`tool${tv.italic ? " active" : ""}`}
            aria-pressed={tv.italic}
            disabled={!avail.italic}
            title={avail.italic ? "Italic" : `Italic unavailable for ${tv.fontFamily}`}
            onClick={() => onPatch({ italic: !tv.italic }, true)}
          >
            <i>I</i>
          </button>
          <button
            type="button"
            className={`tool${tv.underline ? " active" : ""}`}
            aria-pressed={tv.underline}
            title="Underline"
            onClick={() => onPatch({ underline: !tv.underline }, true)}
          >
            <u>U</u>
          </button>
          {(["left", "center", "right"] as const).map((a) => (
            <button
              key={a}
              type="button"
              className={`tool${tv.align === a ? " active" : ""}`}
              aria-pressed={tv.align === a}
              title={`Align ${a}`}
              onClick={() => onPatch({ align: a }, true)}
            >
              {a[0].toUpperCase()}
            </button>
          ))}
        </div>
      </section>
    );
  };

  if (!activeDocId) {
    return (
      <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation} pnl-empty`}>
        No document open
      </div>
    );
  }
  // No selection: if a drawing tool is active, edit ITS defaults (appearance +
  // a Subject/Name applied to the next drawn markup); otherwise prompt to select.
  if (!first) {
    if (NAV_TOOLS.has(activeTool)) {
      // Nothing selected: show the DOCUMENT's properties rather than a dead end.
      // §1109 files File Attachments under Properties ▸ File Properties, and this
      // is where a user looking for document-level information lands.
      return (
        <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
          <div className="pnl-head">
            <span className="pnl-title">Document</span>
          </div>
          <div className="pnl-body pnl-scroll">
            <p className="pnl-note">Select a markup to edit its properties.</p>
            <FileProperties docId={activeDocId} />
            <FileAttachments docId={activeDocId} />
          </div>
        </div>
      );
    }
    const ts = resolveToolStyle(settings, activeTool) as Record<string, unknown>;
    const hasFill = FILL_TYPES.has(activeTool);
    const isText = activeTool === "text";
    const toolLabel = readableLabel(activeTool);
    return (
      <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
        <div className="pnl-head">
          <span className="pnl-title">{toolLabel} tool</span>
        </div>
        <div className="pnl-body">
          <section className="pnl-section">
            <div className="pnl-subhead">{tr("props.defaults")}</div>
            <p className="pnl-note">Applies to the next markup you draw.</p>
            <label className="pnl-field">
              <span>Name</span>
              <input
                key={`pending-${activeTool}`}
                className="pnl-inp"
                defaultValue={pendingSubject && pendingSubject.tool === activeTool ? pendingSubject.text : ""}
                placeholder="(subject for drawn markups)"
                onBlur={(e) => setPending(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </label>
          </section>
          {(activeTool === "text" || activeTool === "callout") &&
            renderTextControls(
              settings.text,
              (p) => setTextDefault(p),
              (c) => setTextDefault({ color: c }),
              () => {},
            )}
          {!isText && (
            <section className="pnl-section">
              <div className="pnl-subhead">{tr("props.appearance")}</div>
              <label className="pnl-field">
                <span>Stroke</span>
                <ColorField
                  text={colorFieldText}
                  value={ts.noStroke ? null : ((ts.strokeColor as string) ?? "#000000")}
                  ariaLabel="Stroke color"
                  allowNone={hasFill}
                  onChange={(v) => setToolShape(v == null ? { noStroke: true } : { noStroke: false, strokeColor: v })}
                  onCommit={() => {}}
                />
              </label>
              <label className="pnl-field">
                <span>Width</span>
                <SizeSelect
                  value={(ts.strokeWidth as number) ?? 1}
                  presets={WIDTH_PRESETS}
                  ariaLabel="Stroke width"
                  suffix="pt"
                  min={0.25}
                  onChange={(n) => setToolShape({ strokeWidth: n })}
                  onCommit={() => {}}
                />
              </label>
              <label className="pnl-field">
                <span>Line style</span>
                <Select<string>
                  value={lineStyleChoiceValue(
                    { lineStyle: (ts.lineStyle as LineStyle) ?? "solid", customLine: ts.customLine as CustomLineStyle | undefined },
                    [activeTool],
                    lineStyleSets,
                  )}
                  ariaLabel="Line style"
                  onChange={(v) => {
                    const shapeArg = { lineStyle: (ts.lineStyle as LineStyle) ?? "solid", customLine: ts.customLine };
                    const choice = lineStyleChoices(shapeArg, [activeTool], lineStyleSets).find((c) => c.value === v);
                    if (!choice || choice.value === "custom:kept") return;
                    setToolShape(choice.patch);
                  }}
                  options={lineStyleChoices(
                    { lineStyle: (ts.lineStyle as LineStyle) ?? "solid", customLine: ts.customLine },
                    [activeTool],
                    lineStyleSets,
                  ).map((c) => ({
                    value: c.value,
                    label: (
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <LineStyleSwatch lineStyle={c.patch.lineStyle} customLine={c.patch.customLine} />
                        <span>{c.label}</span>
                      </span>
                    ),
                  }))}
                />
              </label>
              <label className="pnl-field">
                <span>Opacity</span>
                <input
                  key={`tool-so-${activeTool}`}
                  className="pnl-inp pnl-num"
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  defaultValue={pct(ts.strokeOpacity as number)}
                  onBlur={(e) => setToolShape({ strokeOpacity: Math.max(0, Math.min(100, Number(e.target.value))) / 100 })}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
              </label>
              {hasFill && (
                <label className="pnl-field">
                  <span>Fill</span>
                  <ColorField
                    text={colorFieldText}
                    value={(ts.fillColor as string | null) ?? null}
                    ariaLabel="Fill color"
                    allowNone
                    onChange={(v) => setToolShape({ fillColor: v })}
                    onCommit={() => {}}
                  />
                </label>
              )}
              {hasFill && ts.fillColor != null && (
                <label className="pnl-field">
                  <span>Hatch</span>
                  <Select<string>
                    value={hatchChoiceValue(
                      {
                        hatch: ts.hatch as HatchId | undefined,
                        customHatch: ts.customHatch as CustomHatchPattern | undefined,
                        fillColor: (ts.fillColor as string | null) ?? null,
                      },
                      hatchSets,
                    )}
                    ariaLabel="Hatch / fill pattern"
                    onChange={(v) => {
                      const shapeArg = {
                        hatch: ts.hatch as HatchId | undefined,
                        customHatch: ts.customHatch,
                        fillColor: (ts.fillColor as string | null) ?? null,
                      };
                      const choice = hatchChoices(shapeArg, hatchSets).find((c) => c.value === v);
                      if (!choice || choice.value === "custom:kept") return;
                      setToolShape({ hatch: choice.hatch, customHatch: choice.customHatch });
                    }}
                    options={hatchChoices(
                      {
                        hatch: ts.hatch as HatchId | undefined,
                        customHatch: ts.customHatch,
                        fillColor: (ts.fillColor as string | null) ?? null,
                      },
                      hatchSets,
                    ).map((c) => ({
                      value: c.value,
                      label: (
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <HatchPatternSwatch hatch={c.hatch} customHatch={c.customHatch} />
                          <span>{c.label}</span>
                        </span>
                      ),
                    }))}
                  />
                </label>
              )}
              {hasFill &&
                ts.fillColor != null &&
                (ts.hatch ||
                  customHatchOf({ customHatch: ts.customHatch, fillColor: (ts.fillColor as string | null) ?? "#000" })) && (
                  <label className="pnl-field">
                    <span>Hatch scale</span>
                    <input
                      key={`tool-hs-${activeTool}`}
                      className="pnl-inp pnl-num"
                      type="number"
                      min={0.5}
                      max={3}
                      step={0.25}
                      defaultValue={(ts.hatchScale as number) ?? 1}
                      onBlur={(e) =>
                        setToolShape({
                          hatchScale: Math.max(0.5, Math.min(3, Number(e.target.value) || 1)),
                        })
                      }
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    />
                  </label>
                )}
            </section>
          )}
        </div>
      </div>
    );
  }

  const commitMarkupReplace = (next: Markup) => {
    if (!activeDocId || !first) return;
    history.execute(new ModifyMarkupsCommand(activeDocId, [first], [next]));
  };

  const attachPhotoFiles = async (files: FileList | null) => {
    if (!files?.length || !first) return;
    setPhotoBusy(true);
    setPhotoError(null);
    try {
      let cur: Markup = first;
      for (const f of [...files]) {
        const ph = await compressPhotoBlob(f);
        cur = addPhotoToMarkup(cur, ph);
      }
      commitMarkupReplace(cur);
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : String(e));
    } finally {
      setPhotoBusy(false);
    }
  };

  const startCamera = async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
    setPhotoError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      setCamActive(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : "Camera access was not granted.");
      stopCamera();
    }
  };

  const snapCamera = async () => {
    const vid = videoRef.current;
    if (!vid || !first) return;
    const w = vid.videoWidth || 1280;
    const h = vid.videoHeight || 720;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, w, h);
    stopCamera();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (!blob) return;
    try {
      const ph = await compressPhotoBlob(blob);
      commitMarkupReplace(addPhotoToMarkup(first, ph));
    } catch (e) {
      setPhotoError(e instanceof Error ? e.message : String(e));
    }
  };

  const b = markupBounds(first);
  const typeLabel = readableLabel(first.type);
  const layerOpts = (scene?.layers ?? []).map((l) => ({ value: l.id, label: l.name }));
  const allTextual = selected.every((m) => m.type === "text" || m.type === "callout");

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title">{multi ? `${selected.length} selected` : typeLabel}</span>
        {!multi && (
          <button
            type="button"
            className="pnl-head-btn"
            title="Save this markup's appearance as tool default"
            onClick={() => saveAsDefault(first)}
          >
            {defaultSaved ? "Saved" : "Set as Default"}
          </button>
        )}
      </div>
      <div className="pnl-body">
        <section className="pnl-section">
          <div className="pnl-subhead">{tr("props.general")}</div>
          <label className="pnl-field">
            <span>Subject</span>
            <input
              key={`${first.id}-subj`}
              className="pnl-inp"
              defaultValue={multi ? "" : first.subject}
              placeholder={multi ? "(multiple)" : ""}
              onBlur={(e) => set({ subject: e.target.value } as Partial<Markup>)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
          </label>
          {/* Label — every type (owner, 2026-10-03). It was a symbol-only field: a symbol's
              label is the text in its glyph, and still is. `markupLabel.ts` keeps ONE label
              per markup, so this is the same value the Markups List's Label column shows.
              ⚠ Single selection only: the patch is per markup (other types keep theirs beside
              their custom-column values), so one patch cannot be applied to several. */}
          {!multi && (
            <label className="pnl-field">
              <span>Label</span>
              <input
                key={`${first.id}-lbl-${markupLabel(first)}`}
                className="pnl-inp"
                aria-label="Label"
                defaultValue={markupLabel(first)}
                placeholder="(none)"
                onBlur={(e) => {
                  if (e.target.value.trim() !== markupLabel(first)) set(labelPatch(first, e.target.value));
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </label>
          )}
          <label className="pnl-field">
            <span>Status</span>
            <Select<string>
              value={(first.status as string) ?? ""}
              ariaLabel="Status"
              onChange={(v) => set({ status: v } as Partial<Markup>)}
              options={[{ value: "", label: "— None —" }, ...statuses.map((s) => ({ value: s, label: s }))]}
            />
          </label>
          {layerOpts.length > 0 && (
            <label className="pnl-field">
              <span>Layer</span>
              <Select<string>
                value={(first.layerId as string) ?? layerOpts[0].value}
                ariaLabel="Layer"
                onChange={(v) => set({ layerId: v } as Partial<Markup>)}
                options={layerOpts}
              />
            </label>
          )}
          <label className="pnl-field">
            <span>Comments</span>
            <textarea
              key={`${first.id}-cmt-${first.type === "note" ? String(first.content ?? "") : ""}`}
              className="pnl-inp pnl-textarea"
              rows={2}
              defaultValue={
                multi ? "" : (((first.type === "note" ? first.content : first.comments) as string) ?? "")
              }
              placeholder={multi ? "(multiple)" : ""}
              onBlur={(e) =>
                set(
                  (first.type === "note"
                    ? { content: e.target.value }
                    : { comments: e.target.value }) as Partial<Markup>,
                )
              }
            />
          </label>
          <div className="pnl-kv">
            <span>Author</span>
            <span>{multi ? "—" : (first.author as string)}</span>
          </div>
          <div className="pnl-kv">
            <span>Date</span>
            <span>{multi ? "—" : new Date(first.createdAt as number).toLocaleDateString()}</span>
          </div>
          <div className="pnl-kv">
            <span>Page</span>
            <span>{multi ? "—" : (first.page as number) + 1}</span>
          </div>
        </section>

        {allTextual &&
          renderTextControls(
            {
              fontFamily: (first.fontFamily as string) ?? settings.text.fontFamily,
              fontSize: (first.fontSize as number) ?? settings.text.fontSize,
              color: (first.textColor as string) ?? settings.text.color,
              bold: Boolean(first.bold),
              italic: Boolean(first.italic),
              underline: Boolean(first.underline),
              align: ((first.align as "left" | "center" | "right") ?? settings.text.align),
            },
            (p, commitNow) => {
              if (commitNow) set(p as Partial<Markup>);
              else {
                begin();
                applyLive(p as Partial<Markup>);
              }
            },
            (c) => {
              begin();
              applyLive({ textColor: c } as Partial<Markup>);
            },
            commit,
          )}

        <section className="pnl-section">
          <div className="pnl-subhead">{tr("props.appearance")}</div>
          <label className="pnl-field">
            <span>Stroke</span>
            <ColorField
              text={colorFieldText}
              value={first.noStroke ? null : ((first.strokeColor as string) ?? "#000000")}
              ariaLabel="Stroke color"
              onChange={(v) => {
                begin();
                applyLive((v == null ? { noStroke: true } : { noStroke: false, strokeColor: v }) as Partial<Markup>);
              }}
              onCommit={commit}
            />
          </label>
          <label className="pnl-field">
            <span>Width</span>
            <SizeSelect
              value={(first.strokeWidth as number) ?? 1}
              presets={WIDTH_PRESETS}
              ariaLabel="Stroke width"
              suffix="pt"
              min={0.25}
              onChange={(n) => {
                begin();
                applyLive({ strokeWidth: n } as Partial<Markup>);
              }}
              onCommit={commit}
            />
          </label>
          <label className="pnl-field">
            <span>Line style</span>
            <Select<string>
              value={lineStyleChoiceValue(
                { lineStyle: (first.lineStyle as LineStyle) ?? "solid", customLine: first.customLine },
                selected.map((m) => m.type),
                lineStyleSets,
              )}
              ariaLabel="Line style"
              onChange={(v) => {
                const shapeArg = { lineStyle: (first.lineStyle as LineStyle) ?? "solid", customLine: first.customLine };
                const choice = lineStyleChoices(shapeArg, selected.map((m) => m.type), lineStyleSets).find(
                  (c) => c.value === v,
                );
                if (!choice || choice.value === "custom:kept") return;
                set(choice.patch as Partial<Markup>);
              }}
              options={lineStyleChoices(
                { lineStyle: (first.lineStyle as LineStyle) ?? "solid", customLine: first.customLine },
                selected.map((m) => m.type),
                lineStyleSets,
              ).map(({ value, label }) => ({ value, label }))}
            />
          </label>
          <label className="pnl-field">
            <span>Opacity</span>
            <input
              key={`${first.id}-so`}
              className="pnl-inp pnl-num"
              type="number"
              min={0}
              max={100}
              step={5}
              defaultValue={pct(first.strokeOpacity as number)}
              onBlur={(e) => set({ strokeOpacity: Math.max(0, Math.min(100, Number(e.target.value))) / 100 } as Partial<Markup>)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            />
          </label>
          <label className="pnl-field">
            <span>Fill</span>
            <ColorField
              text={colorFieldText}
              value={(first.fillColor as string | null) ?? null}
              ariaLabel="Fill color"
              allowNone
              onChange={(v) => {
                begin();
                applyLive({ fillColor: v } as Partial<Markup>);
              }}
              onCommit={commit}
            />
          </label>
          {first.fillColor != null && (
            <label className="pnl-field">
              <span>Hatch</span>
              <Select<string>
                value={hatchChoiceValue(
                  {
                    hatch: first.hatch as HatchId | undefined,
                    customHatch: first.customHatch,
                    fillColor: (first.fillColor as string | null) ?? null,
                  },
                  hatchSets,
                )}
                ariaLabel="Hatch / fill pattern"
                onChange={(v) => {
                  const shapeArg = {
                    hatch: first.hatch as HatchId | undefined,
                    customHatch: first.customHatch,
                    fillColor: (first.fillColor as string | null) ?? null,
                  };
                  const choice = hatchChoices(shapeArg, hatchSets).find((c) => c.value === v);
                  if (!choice || choice.value === "custom:kept") return;
                  set({ hatch: choice.hatch, customHatch: choice.customHatch } as Partial<Markup>);
                }}
                options={hatchChoices(
                  {
                    hatch: first.hatch as HatchId | undefined,
                    customHatch: first.customHatch,
                    fillColor: (first.fillColor as string | null) ?? null,
                  },
                  hatchSets,
                ).map(({ value, label }) => ({ value, label }))}
              />
            </label>
          )}
          {first.fillColor != null &&
            (first.hatch ||
              customHatchOf({ customHatch: first.customHatch, fillColor: (first.fillColor as string | null) ?? "#000" })) && (
              <label className="pnl-field">
                <span>Hatch scale</span>
                <input
                  key={`${first.id}-hs`}
                  className="pnl-inp pnl-num"
                  type="number"
                  min={0.5}
                  max={3}
                  step={0.25}
                  defaultValue={(first.hatchScale as number) ?? 1}
                  onBlur={(e) =>
                    set({
                      hatchScale: Math.max(0.5, Math.min(3, Number(e.target.value) || 1)),
                    } as Partial<Markup>)
                  }
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
              </label>
            )}
          {first.fillColor != null && (
            <label className="pnl-field">
              <span>Fill opacity</span>
              <input
                key={`${first.id}-fo`}
                className="pnl-inp pnl-num"
                type="number"
                min={0}
                max={100}
                step={5}
                defaultValue={pct(first.fillOpacity as number)}
                onBlur={(e) => set({ fillOpacity: Math.max(0, Math.min(100, Number(e.target.value))) / 100 } as Partial<Markup>)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            </label>
          )}
        </section>

        {!multi && first && (
          <section className="pnl-section">
            <div className="pnl-subhead">
              <span>Site Photos</span>
              {(first.photos?.length ?? 0) > 0 && <span className="pnl-count">{first.photos!.length}</span>}
            </div>
            <input
              ref={photoInputRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: "none" }}
              onChange={(e) => {
                void attachPhotoFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <div className="pnl-actions">
              <button
                type="button"
                className="tool"
                disabled={photoBusy}
                onClick={() => photoInputRef.current?.click()}
                title="Attach one or more site photos to this markup"
              >
                {photoBusy ? "Attaching…" : "+ Add Photo…"}
              </button>
              <CameraCaptureButton
                label="📷 Capture"
                disabled={photoBusy}
                onCaptured={(ph) => commitMarkupReplace(addPhotoToMarkup(first, ph))}
                onError={(msg) => setPhotoError(msg)}
              />
              {typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && (
                <button
                  type="button"
                  className="tool"
                  disabled={camActive}
                  onClick={() => void startCamera()}
                  title="Capture a site photo from live camera preview"
                >
                  Live Cam
                </button>
              )}
            </div>
            {camActive && (
              <div className="pnl-cam-box">
                <video ref={videoRef} className="pnl-cam-preview" playsInline muted />
                <div className="pnl-actions">
                  <button type="button" className="pnl-btn pnl-btn--sm" onClick={() => void snapCamera()}>
                    Snap Photo
                  </button>
                  <button type="button" className="tool" onClick={stopCamera}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {photoError && <p className="pnl-note err">{photoError}</p>}
            {(first.photos?.length ?? 0) > 0 && (
              <div className="pnl-photo-grid">
                {first.photos!.map((ph) => (
                  <div key={ph.id} className="pnl-photo-card">
                    <button
                      type="button"
                      className="pnl-photo-thumb-btn"
                      onClick={() => setLightboxPhoto(ph)}
                      title="View full photo"
                    >
                      <img src={ph.src} alt={ph.caption || "Site photo"} className="pnl-photo-thumb" />
                    </button>
                    <input
                      type="text"
                      className="pnl-photo-cap"
                      defaultValue={ph.caption ?? ""}
                      placeholder="Caption…"
                      aria-label="Photo caption"
                      onBlur={(e) => {
                        if (e.target.value.trim() !== (ph.caption ?? "")) {
                          commitMarkupReplace(updatePhotoCaption(first, ph.id, e.target.value));
                        }
                      }}
                      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                    />
                    <button
                      type="button"
                      className="pnl-photo-del"
                      aria-label="Remove photo"
                      title="Remove photo"
                      onClick={() => commitMarkupReplace(removePhotoFromMarkup(first, ph.id))}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {!multi && first && (
          <VoiceNotesSection
            audioNotes={first.audioNotes}
            onAdd={(clip) => commitMarkupReplace(addAudioToMarkup(first, clip))}
            onRemove={(audioId) => commitMarkupReplace(removeAudioFromMarkup(first, audioId))}
            onRename={(audioId, lbl) => commitMarkupReplace(updateAudioLabel(first, audioId, lbl))}
          />
        )}

        {!multi && first && (
          <VideoClipsSection
            videos={first.videos}
            onAdd={(clip) => commitMarkupReplace(addVideoToMarkup(first, clip))}
            onRemove={(videoId) => commitMarkupReplace(removeVideoFromMarkup(first, videoId))}
            onRename={(videoId, lbl) => commitMarkupReplace(updateVideoLabel(first, videoId, lbl))}
          />
        )}

        {!multi && first && (first.bimElementId || first.bimPinId || selectedBimNode) && (
          <section className="pnl-section" data-testid="props-bim-section">
            <div className="pnl-subhead">{tr("props.bimLink")}</div>
            {first.bimElementId || first.bimPinId ? (
              <>
                {first.bimElementId && (
                  <div className="pnl-kv">
                    <span>Element</span>
                    <span>{first.bimElementId}</span>
                  </div>
                )}
                {first.bimPinId && (
                  <div className="pnl-kv">
                    <span>3D Pin</span>
                    <span>{first.bimPinId}</span>
                  </div>
                )}
                {selectedBimNode && selectedBimNode.id === first.bimElementId && (
                  <>
                    <div className="pnl-kv">
                      <span>Name</span>
                      <span>{selectedBimNode.label}</span>
                    </div>
                    {selectedBimNode.ifcType && (
                      <div className="pnl-kv">
                        <span>IFC Type</span>
                        <span>{selectedBimNode.ifcType}</span>
                      </div>
                    )}
                  </>
                )}
              </>
            ) : (
              <p className="pnl-note">Not linked to a 3D element yet.</p>
            )}
            <div className="pnl-btnrow pnl-btnrow--wrap">
              {(first.bimElementId || first.bimPinId) && (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="props-bim-inspect"
                  onClick={() => {
                    if (!activeDocId) return;
                    useModel3DStore.getState().setPendingFocus({
                      docId: activeDocId,
                      ...(first.bimElementId ? { elementId: first.bimElementId } : {}),
                      ...(first.bimPinId ? { pinId: first.bimPinId } : {}),
                    });
                    bus.emit("panel:open", { id: "3d-model" });
                    window.setTimeout(() => {
                      if (first.bimPinId) bus.emit("model3d:focusPin", { pinId: first.bimPinId });
                      else if (first.bimElementId) bus.emit("model3d:focusElement", { elementId: first.bimElementId });
                    }, 80);
                  }}
                >
                  Inspect in 3D
                </button>
              )}
              {selectedBimNode && selectedBimNode.id !== first.bimElementId && (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="props-bim-link"
                  onClick={() => commitMarkupReplace({ ...first, bimElementId: selectedBimNode.id })}
                >
                  Link to {selectedBimNode.label}
                </button>
              )}
              {(first.bimElementId || first.bimPinId) && (
                <button
                  type="button"
                  className="pnl-btn2 pnl-btn2--sm"
                  data-testid="props-bim-unlink"
                  onClick={() =>
                    commitMarkupReplace({
                      ...first,
                      bimElementId: undefined,
                      bimPinId: undefined,
                      bimViewpointId: undefined,
                    })
                  }
                >
                  Unlink
                </button>
              )}
            </div>
          </section>
        )}

        <section className="pnl-section">
          <div className="pnl-subhead">Geometry <span className="pnl-unit">(pt)</span></div>
          {multi ? (
            <p className="pnl-note">Select one markup to view geometry.</p>
          ) : (
            <>
              <div className="pnl-kv"><span>X</span><span>{fmt(b.minX)}</span></div>
              <div className="pnl-kv"><span>Y</span><span>{fmt(b.minY)}</span></div>
              <div className="pnl-kv"><span>Width</span><span>{fmt(b.maxX - b.minX)}</span></div>
              <div className="pnl-kv"><span>Height</span><span>{fmt(b.maxY - b.minY)}</span></div>
            </>
          )}
        </section>
      </div>
      {lightboxPhoto && (
        <div className="modal-backdrop" onClick={() => setLightboxPhoto(null)}>
          <div
            className="modal modal--wide"
            role="dialog"
            aria-modal="true"
            aria-label="Site Photo"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="modal-head">
              <strong>{lightboxPhoto.caption || "Site Photo"}</strong>
            </header>
            <div className="modal-body">
              <img src={lightboxPhoto.src} alt={lightboxPhoto.caption || "Site photo"} className="pnl-photo-lightbox" />
              <p className="hint">
                Captured {new Date(lightboxPhoto.takenAt).toLocaleString()} · {lightboxPhoto.width} × {lightboxPhoto.height} px
              </p>
            </div>
            <footer className="modal-foot">
              <span className="spacer" />
              <button type="button" className="btn" onClick={() => setLightboxPhoto(null)}>
                Close
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}

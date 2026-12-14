import { useRef } from "react";
import { FileAttachments } from "./FileAttachments";
import { FileProperties } from "./FileProperties";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { sceneOf, useSceneStore } from "../../state/sceneStore";
import { useSettingsStore } from "../../state/settingsStore";
import { history } from "../../engine/commands/history";
import { ModifyMarkupsCommand } from "../../engine/commands/markupCommands";
import { recordRecentFromMarkup } from "../../engine/toolbox/toolbox";
import { MEASURE_TOOL_IDS, resolveToolStyle } from "../../engine/settings/schema";
import { markupBounds, type LineStyle, type Markup } from "../../engine/scene/markup";
import { ColorField } from "../common/ColorField";
import { COLOR_FIELD_TEXT } from "../colorFieldText";
import { SizeSelect } from "../common/SizeSelect";
import { Select } from "../common/Select";
import type { HatchId } from "../../engine/scene/hatch";
import { customHatchOf, type CustomHatchPattern } from "../../engine/palettes/hatchSets";
import type { CustomLineStyle } from "../../engine/palettes/lineStyleSets";
import { hatchChoices, hatchChoiceValue } from "../hatchChoices";
import { lineStyleChoices, lineStyleChoiceValue } from "../lineStyleChoices";
import { labelPatch, markupLabel } from "../../engine/scene/markupLabel";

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
  "labelregion", "snapshotregion", "croppage", "eraseregion", "edittext",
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

  // Undo coalescing: capture `before` on the first change of an interaction,
  // live-replace (repaints via the scene subscription), commit once on release.
  const beforeRef = useRef<Markup[] | null>(null);

  const selectedIds = scene ? scene.selection.filter((id) => scene.markups.some((m) => m.id === id)) : [];
  const selected = scene ? scene.markups.filter((m) => selectedIds.includes(m.id)) : [];
  const first = selected[0] as (Markup & Record<string, unknown>) | undefined;
  const multi = selected.length > 1;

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
    for (const m of currentSelected()) store.replaceMarkup(activeDocId, { ...m, ...patch } as Markup);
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
    const toolLabel = `${activeTool[0].toUpperCase()}${activeTool.slice(1)}`;
    return (
      <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
        <div className="pnl-head">
          <span className="pnl-title">{toolLabel} tool</span>
        </div>
        <div className="pnl-body">
          <section className="pnl-section">
            <div className="pnl-subhead">Defaults</div>
            <p className="pnl-note">Set up this tool before drawing. Applies to the next markup you draw.</p>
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
          {!isText && (
            <section className="pnl-section">
              <div className="pnl-subhead">Appearance</div>
              <label className="pnl-field">
                <span>Stroke</span>
                <ColorField
                  text={COLOR_FIELD_TEXT}
                  value={ts.noStroke ? null : ((ts.strokeColor as string) ?? "#000000")}
                  ariaLabel="Stroke colour"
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
                  ).map(({ value, label }) => ({ value, label }))}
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
                    text={COLOR_FIELD_TEXT}
                    value={(ts.fillColor as string | null) ?? null}
                    ariaLabel="Fill colour"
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
                    ).map(({ value, label }) => ({ value, label }))}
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

  const b = markupBounds(first);
  const typeLabel = `${first.type[0].toUpperCase()}${first.type.slice(1)}`;
  const layerOpts = (scene?.layers ?? []).map((l) => ({ value: l.id, label: l.name }));

  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title">{multi ? `${selected.length} selected` : typeLabel}</span>
      </div>
      <div className="pnl-body">
        <section className="pnl-section">
          <div className="pnl-subhead">General</div>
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
              key={`${first.id}-cmt`}
              className="pnl-inp pnl-textarea"
              rows={2}
              defaultValue={multi ? "" : ((first.comments as string) ?? "")}
              placeholder={multi ? "(multiple)" : ""}
              onBlur={(e) => set({ comments: e.target.value } as Partial<Markup>)}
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

        <section className="pnl-section">
          <div className="pnl-subhead">Appearance</div>
          <label className="pnl-field">
            <span>Stroke</span>
            <ColorField
              text={COLOR_FIELD_TEXT}
              value={first.noStroke ? null : ((first.strokeColor as string) ?? "#000000")}
              ariaLabel="Stroke colour"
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
              text={COLOR_FIELD_TEXT}
              value={(first.fillColor as string | null) ?? null}
              ariaLabel="Fill colour"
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

        <section className="pnl-section">
          <div className="pnl-subhead">Geometry <span className="pnl-unit">(pt)</span></div>
          {multi ? (
            <p className="pnl-note">Select a single markup to see its position and size.</p>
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
    </div>
  );
}

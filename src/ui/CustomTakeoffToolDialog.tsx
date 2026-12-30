import { useEffect, useMemo, useState } from "react";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";
import { Select } from "./common/Select";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { FontPicker } from "./FontPicker";
import { ToolSwatch } from "./panels/toolboxParts";
import { LINE_STYLE_OPTS } from "./lineStyles";
import { HATCHABLE, HATCH_IDS, HATCH_LABEL, type HatchId } from "../engine/scene/hatch";
import { type ArrowHead, type DimEnd, type LineStyle, type TickStyle } from "../engine/scene/markup";
import { MEASURE_TOOL_IDS, type CustomTool } from "../engine/settings/schema";
import { ESTIMATING_COL_IDS } from "../engine/scene/estimating";
import { useSettingsStore } from "../state/settingsStore";
import {
  addMyToolsSection,
  addToMyTools,
  applyTool,
  updateMyTool,
  type BaseTool,
} from "../engine/toolbox/toolbox";

interface Props {
  open: boolean;
  editing?: CustomTool | null;
  defaultSection?: string;
  onClose: () => void;
}

type HangerBaseTool = Exclude<BaseTool, "symbol" | "group">;

const BASE_TOOL_OPTIONS: readonly { value: HangerBaseTool; label: string }[] = [
  { value: "length", label: "Takeoff — Length" },
  { value: "multilength", label: "Takeoff — Polylength" },
  { value: "perimeter", label: "Takeoff — Perimeter" },
  { value: "area", label: "Takeoff — Area" },
  { value: "count", label: "Takeoff — Count" },
  { value: "line", label: "Draw — Line" },
  { value: "arrow", label: "Draw — Arrow" },
  { value: "polyline", label: "Draw — Polyline" },
  { value: "rectangle", label: "Draw — Rectangle" },
  { value: "ellipse", label: "Draw — Ellipse" },
  { value: "polygon", label: "Draw — Polygon" },
  { value: "text", label: "Draw — Text" },
];

const BASE_DEFAULT_NAME: Record<HangerBaseTool, string> = {
  length: "Length Takeoff",
  multilength: "Polylength Takeoff",
  perimeter: "Perimeter Takeoff",
  area: "Area Takeoff",
  count: "Count Marker",
  line: "Custom Line",
  arrow: "Custom Arrow",
  polyline: "Custom Polyline",
  rectangle: "Custom Rectangle",
  ellipse: "Custom Ellipse",
  polygon: "Custom Polygon",
  text: "Custom Callout Text",
};

const PALETTE_SWATCHES = ["#ef4a4a", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#0f766e", "#1e293b"] as const;
const NEW_SECTION_VALUE = "__new__";

const CLOSED_FILL_BASES = new Set<HangerBaseTool>(["rectangle", "ellipse", "polygon", "area", "count", "text"]);
const OUTLINE_OPT_BASES = new Set<HangerBaseTool>(["rectangle", "ellipse", "polygon", "area", "text"]);
const LINE_STYLE_BASES = new Set<HangerBaseTool>([
  "line",
  "arrow",
  "polyline",
  "rectangle",
  "ellipse",
  "polygon",
  "length",
  "multilength",
  "perimeter",
  "area",
]);

const ARROW_HEAD_OPTS: readonly { value: ArrowHead; label: string }[] = [
  { value: "arrow", label: "Filled Arrow" },
  { value: "open", label: "Open Arrow" },
  { value: "dot", label: "Dot" },
  { value: "bar", label: "Bar" },
  { value: "none", label: "None" },
];

const DIM_END_OPTS: readonly { value: DimEnd; label: string }[] = [
  { value: "arrow", label: "Arrows" },
  { value: "tick", label: "Ticks" },
  { value: "dot", label: "Dots" },
  { value: "tickarrow", label: "Tick + Arrow" },
  { value: "tickdash", label: "Tick + Dash" },
  { value: "none", label: "None" },
];

const TICK_STYLE_OPTS: readonly { value: TickStyle; label: string }[] = [
  { value: "tick", label: "Ticks" },
  { value: "dot", label: "Dots" },
  { value: "none", label: "None" },
];

const ALIGN_OPTS: readonly { value: "left" | "center" | "right"; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "center", label: "Center" },
  { value: "right", label: "Right" },
];

/**
 * Custom Takeoff Hanger Tool Maker (`Takeoff Hanger ▸ "+ New Tool…"` / `Edit…`).
 * Authors reusable drawing and measurement/takeoff tools with live preview,
 * style, hatch pattern, typography, and takeoff metadata (Subject / Label / Depth).
 */
export function CustomTakeoffToolDialog({ open, editing = null, defaultSection, onClose }: Props) {
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const sections = useSettingsStore((s) => s.settings.toolbox.sections);
  const defaultFont = useSettingsStore((s) => s.settings.text.fontFamily);

  const [baseTool, setBaseTool] = useState<HangerBaseTool>("area");
  const [name, setName] = useState("Area Takeoff");
  const [section, setSection] = useState<string>("");
  const [newSectionName, setNewSectionName] = useState("");
  const [subject, setSubject] = useState("");
  const [label, setLabel] = useState("");
  const [depthStr, setDepthStr] = useState("");
  const [unitCostStr, setUnitCostStr] = useState("");
  const [wastePctStr, setWastePctStr] = useState("");
  const [laborHrsStr, setLaborHrsStr] = useState("");
  const [laborRateStr, setLaborRateStr] = useState("");

  const [strokeColor, setStrokeColor] = useState("#2563eb");
  const [strokeWidth, setStrokeWidth] = useState(2);
  const [strokeOpacityPct, setStrokeOpacityPct] = useState(100);
  const [noStroke, setNoStroke] = useState(false);

  const [hasFill, setHasFill] = useState(true);
  const [fillColor, setFillColor] = useState("#2563eb");
  const [fillOpacityPct, setFillOpacityPct] = useState(25);

  const [lineStyle, setLineStyle] = useState<LineStyle>("solid");
  const [arrowHead, setArrowHead] = useState<ArrowHead>("arrow");
  const [dimEnd, setDimEnd] = useState<DimEnd>("arrow");
  const [tickStyle, setTickStyle] = useState<TickStyle>("tick");

  const [hatch, setHatch] = useState<HatchId | "">("");
  const [hatchScale, setHatchScale] = useState(1);

  const [fontFamily, setFontFamily] = useState(defaultFont || "Helvetica");
  const [fontSize, setFontSize] = useState(12);
  const [bold, setBold] = useState(false);
  const [italic, setItalic] = useState(false);
  const [align, setAlign] = useState<"left" | "center" | "right">("left");

  useModalEscape(open, onClose);

  useEffect(() => {
    if (!open) return;
    if (editing && editing.baseTool !== "symbol" && editing.baseTool !== "group") {
      const bt = editing.baseTool as HangerBaseTool;
      const st = editing.style ?? {};
      const tx = editing.text ?? {};
      setBaseTool(bt);
      setName(editing.name);
      setSection(editing.section ?? "");
      setNewSectionName("");
      setSubject(editing.subject ?? "");
      setLabel(editing.label ?? "");
      setDepthStr(editing.depth != null ? String(editing.depth) : "");
      setUnitCostStr(editing.customDefaults?.[ESTIMATING_COL_IDS.unitCost] ?? "");
      setWastePctStr(editing.customDefaults?.[ESTIMATING_COL_IDS.wastePct] ?? "");
      setLaborHrsStr(editing.customDefaults?.[ESTIMATING_COL_IDS.laborHrs] ?? "");
      setLaborRateStr(editing.customDefaults?.[ESTIMATING_COL_IDS.laborRate] ?? "");
      setStrokeColor(st.strokeColor ?? "#2563eb");
      setStrokeWidth(st.strokeWidth ?? 2);
      setStrokeOpacityPct(Math.round((st.strokeOpacity ?? 1) * 100));
      setNoStroke(Boolean(st.noStroke));
      const fc = st.fillColor ?? null;
      setHasFill(fc !== null);
      setFillColor(fc ?? st.strokeColor ?? "#2563eb");
      setFillOpacityPct(Math.round((st.fillOpacity ?? 0.25) * 100));
      setLineStyle((st.lineStyle as LineStyle) ?? "solid");
      setArrowHead((st.arrowHead as ArrowHead) ?? "arrow");
      setDimEnd((st.dimEnd as DimEnd) ?? "arrow");
      setTickStyle((st.tickStyle as TickStyle) ?? "tick");
      setHatch((st.hatch as HatchId) ?? "");
      setHatchScale(st.hatchScale ?? 1);
      setFontFamily(tx.fontFamily ?? defaultFont ?? "Helvetica");
      setFontSize(tx.fontSize ?? 12);
      setBold(Boolean(tx.bold));
      setItalic(Boolean(tx.italic));
      setAlign((tx.align as "left" | "center" | "right") ?? "left");
    } else {
      setBaseTool("area");
      setName("Area Takeoff");
      setSection(defaultSection ?? "");
      setNewSectionName("");
      setSubject("");
      setLabel("");
      setDepthStr("");
      setUnitCostStr("");
      setWastePctStr("");
      setLaborHrsStr("");
      setLaborRateStr("");
      setStrokeColor("#2563eb");
      setStrokeWidth(2);
      setStrokeOpacityPct(100);
      setNoStroke(false);
      setHasFill(true);
      setFillColor("#2563eb");
      setFillOpacityPct(25);
      setLineStyle("solid");
      setArrowHead("arrow");
      setDimEnd("arrow");
      setTickStyle("tick");
      setHatch("");
      setHatchScale(1);
      setFontFamily(defaultFont || "Helvetica");
      setFontSize(12);
      setBold(false);
      setItalic(false);
      setAlign("left");
    }
  }, [open, editing, defaultSection, defaultFont]);

  const isMeasure = MEASURE_TOOL_IDS.has(baseTool);
  const supportsFill = CLOSED_FILL_BASES.has(baseTool);
  const supportsNoStroke = OUTLINE_OPT_BASES.has(baseTool);
  const supportsLineStyle = LINE_STYLE_BASES.has(baseTool);
  const supportsHatch = (HATCHABLE as readonly string[]).includes(baseTool);
  const supportsDepth =
    baseTool === "length" ||
    baseTool === "multilength" ||
    baseTool === "perimeter" ||
    baseTool === "area";

  const builtDraft: CustomTool = useMemo(() => {
    const resolvedName = name.trim() || BASE_DEFAULT_NAME[baseTool];
    const resolvedSection =
      section === NEW_SECTION_VALUE
        ? newSectionName.trim() || undefined
        : section || undefined;
    const style: CustomTool["style"] = {
      strokeColor,
      strokeWidth: Math.max(0.5, Math.min(24, strokeWidth)),
      strokeOpacity: Math.max(0.05, Math.min(1, strokeOpacityPct / 100)),
      ...(supportsNoStroke ? { noStroke } : {}),
      ...(supportsFill
        ? {
            fillColor: hasFill ? fillColor : null,
            fillOpacity: hasFill ? Math.max(0.05, Math.min(1, fillOpacityPct / 100)) : 0,
          }
        : {}),
      ...(supportsLineStyle ? { lineStyle } : {}),
      ...(baseTool === "arrow" ? { arrowHead } : {}),
      ...(isMeasure ? { dimEnd, tickStyle } : {}),
      ...(supportsHatch && hatch ? { hatch, hatchScale: Math.max(0.25, Math.min(4, hatchScale)) } : {}),
    };
    const parsedDepth = Number(depthStr);
    const hasDepth = supportsDepth && depthStr.trim() !== "" && Number.isFinite(parsedDepth) && parsedDepth > 0;
    const customDefaults: Record<string, string> = {};
    if (isMeasure) {
      if (unitCostStr.trim()) customDefaults[ESTIMATING_COL_IDS.unitCost] = unitCostStr.trim();
      if (wastePctStr.trim()) customDefaults[ESTIMATING_COL_IDS.wastePct] = wastePctStr.trim();
      if (laborHrsStr.trim()) customDefaults[ESTIMATING_COL_IDS.laborHrs] = laborHrsStr.trim();
      if (laborRateStr.trim()) customDefaults[ESTIMATING_COL_IDS.laborRate] = laborRateStr.trim();
    }
    const out: CustomTool = {
      id: editing?.id ?? "draft",
      name: resolvedName,
      baseTool,
      style,
      ...(resolvedSection ? { section: resolvedSection } : {}),
      ...(subject.trim() ? { subject: subject.trim() } : {}),
      ...(label.trim() ? { label: label.trim() } : {}),
      ...(hasDepth ? { depth: parsedDepth } : {}),
      ...(Object.keys(customDefaults).length ? { customDefaults } : {}),
      ...(baseTool === "text"
        ? {
            text: {
              fontFamily,
              fontSize: Math.max(6, Math.min(96, fontSize)),
              color: strokeColor,
              bold,
              italic,
              align,
            },
          }
        : {}),
    };
    return out;
  }, [
    editing,
    name,
    baseTool,
    section,
    newSectionName,
    strokeColor,
    strokeWidth,
    strokeOpacityPct,
    supportsNoStroke,
    noStroke,
    supportsFill,
    hasFill,
    fillColor,
    fillOpacityPct,
    supportsLineStyle,
    lineStyle,
    arrowHead,
    isMeasure,
    dimEnd,
    tickStyle,
    supportsHatch,
    hatch,
    hatchScale,
    supportsDepth,
    depthStr,
    unitCostStr,
    wastePctStr,
    laborHrsStr,
    laborRateStr,
    subject,
    label,
    fontFamily,
    fontSize,
    bold,
    italic,
    align,
  ]);

  if (!open) return null;

  const commit = (armAfter: boolean) => {
    let targetSection = builtDraft.section;
    if (section === NEW_SECTION_VALUE && newSectionName.trim()) {
      const created = addMyToolsSection(newSectionName.trim(), "toolbox");
      targetSection = created ?? undefined;
    }
    const payload: CustomTool = { ...builtDraft, section: targetSection };
    const saved = editing
      ? updateMyTool(editing.id, {
          name: payload.name,
          baseTool: payload.baseTool,
          style: payload.style,
          text: payload.text,
          subject: payload.subject,
          label: payload.label,
          depth: payload.depth,
          customDefaults: payload.customDefaults,
          section: payload.section,
        })
      : addToMyTools(payload);
    if (armAfter && saved) applyTool(saved);
    onClose();
  };

  const handleBaseToolChange = (next: HangerBaseTool) => {
    const prevDefault = BASE_DEFAULT_NAME[baseTool];
    setBaseTool(next);
    if (!name.trim() || name === prevDefault) {
      setName(BASE_DEFAULT_NAME[next]);
    }
  };

  const sectionOptions = [
    { value: "", label: "My Tools (ungrouped)" },
    ...sections.map((s) => ({ value: s, label: s })),
    { value: NEW_SECTION_VALUE, label: "+ New section…" },
  ];

  const hatchOptions = [
    { value: "", label: "None (solid/transparent)" },
    ...HATCH_IDS.map((id) => ({ value: id, label: HATCH_LABEL[id] })),
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label={editing ? tr("dlg.customTool.edit") : tr("dlg.customTool.create")}
        data-testid="custom-takeoff-tool-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{editing ? tr("dlg.customTool.edit") : tr("dlg.customTool.create")}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <div className="stp-preview-box">
            <ToolSwatch tool={builtDraft} size={96} />
          </div>

          <label className="frow">
            <span>Base tool</span>
            <Select<HangerBaseTool>
              value={baseTool}
              ariaLabel="Base tool"
              onChange={handleBaseToolChange}
              options={[...BASE_TOOL_OPTIONS]}
            />
          </label>

          <label className="frow">
            <span>Tool name</span>
            <input
              type="text"
              autoFocus
              value={name}
              placeholder={BASE_DEFAULT_NAME[baseTool]}
              data-testid="tmk-name"
              onChange={(e) => setName(e.target.value)}
            />
          </label>

          <label className="frow">
            <span>Tool set section</span>
            <Select<string>
              value={section}
              ariaLabel="Tool set section"
              onChange={setSection}
              options={sectionOptions}
            />
          </label>

          {section === NEW_SECTION_VALUE && (
            <label className="frow">
              <span>New section name</span>
              <input
                type="text"
                value={newSectionName}
                placeholder={tr("ctk.namePlaceholder")}
                onChange={(e) => setNewSectionName(e.target.value)}
              />
            </label>
          )}

          <label className="frow">
            <span>Subject</span>
            <input
              type="text"
              value={subject}
              placeholder={isMeasure ? "e.g. Slab on Grade (Markups List & Legend)" : "Optional rollup subject"}
              data-testid="tmk-subject"
              onChange={(e) => setSubject(e.target.value)}
            />
          </label>

          <label className="frow">
            <span>Label</span>
            <input
              type="text"
              value={label}
              placeholder={tr("ctk.shortTagPlaceholder")}
              data-testid="tmk-label"
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>

          {supportsDepth && (
            <label className="frow">
              <span>Depth (wall / volume)</span>
              <input
                type="number"
                min={0}
                step="any"
                value={depthStr}
                placeholder={tr("ctk.depthPlaceholder")}
                onChange={(e) => setDepthStr(e.target.value)}
              />
            </label>
          )}

          {isMeasure && (
            <div className="frow">
              <span>Estimating defaults</span>
              <div className="dlg-row-inline--wrap">
                <input
                  type="number"
                  className="dlg-num-xs"
                  min={0}
                  step="any"
                  value={unitCostStr}
                  placeholder={tr("ctk.unitCostPlaceholder")}
                  aria-label={tr("ctk.unitCostAria")}
                  onChange={(e) => setUnitCostStr(e.target.value)}
                />
                <input
                  type="number"
                  className="dlg-num-xs"
                  min={0}
                  step="any"
                  value={wastePctStr}
                  placeholder={tr("ctk.wastePlaceholder")}
                  aria-label={tr("ctk.wasteAria")}
                  onChange={(e) => setWastePctStr(e.target.value)}
                />
                <input
                  type="number"
                  className="dlg-num-xs"
                  min={0}
                  step="any"
                  value={laborHrsStr}
                  placeholder={tr("ctk.labHrsPlaceholder")}
                  aria-label={tr("ctk.labHrsAria")}
                  onChange={(e) => setLaborHrsStr(e.target.value)}
                />
                <input
                  type="number"
                  className="dlg-num-xs"
                  min={0}
                  step="any"
                  value={laborRateStr}
                  placeholder={tr("ctk.labRatePlaceholder")}
                  aria-label={tr("ctk.labRateAria")}
                  onChange={(e) => setLaborRateStr(e.target.value)}
                />
              </div>
            </div>
          )}

          <div className="frow">
            <span>{baseTool === "text" ? "Text / Border color" : "Stroke color"}</span>
            <div className="dlg-row-inline--wrap">
              {PALETTE_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`pnl-color-dot${strokeColor === c ? " sel" : ""}`}
                  style={{ backgroundColor: c }}
                  onClick={() => setStrokeColor(c)}
                  aria-label={`Stroke color ${c}`}
                />
              ))}
              <ColorField
                text={colorFieldText}
                allowNone={false}
                ariaLabel="Custom stroke color"
                value={strokeColor}
                onChange={(v) => v && setStrokeColor(v)}
              />
              {supportsNoStroke && (
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={noStroke}
                    onChange={(e) => setNoStroke(e.target.checked)}
                  />
                  <span>No outline</span>
                </label>
              )}
            </div>
          </div>

          {!noStroke && (
            <label className="frow">
              <span>Stroke width &amp; opacity</span>
              <div className="dlg-row-inline">
                <input
                  type="number"
                  className="dlg-num-sm"
                  min={0.5}
                  max={24}
                  step={0.5}
                  aria-label={tr("ctk.strokeWidthAria")}
                  value={strokeWidth}
                  onChange={(e) => setStrokeWidth(Number(e.target.value) || 1)}
                />
                <span className="hint">pt</span>
                <input
                  type="number"
                  className="dlg-num-sm"
                  min={10}
                  max={100}
                  step={5}
                  aria-label={tr("ctk.strokeOpacityAria")}
                  value={strokeOpacityPct}
                  onChange={(e) => setStrokeOpacityPct(Math.max(10, Math.min(100, Number(e.target.value) || 100)))}
                />
                <span className="hint">%</span>
              </div>
            </label>
          )}

          {supportsLineStyle && (
            <label className="frow">
              <span>Line style</span>
              <Select<LineStyle>
                value={lineStyle}
                ariaLabel="Line style"
                onChange={setLineStyle}
                options={LINE_STYLE_OPTS}
              />
            </label>
          )}

          {baseTool === "arrow" && (
            <label className="frow">
              <span>Arrowhead</span>
              <Select<ArrowHead>
                value={arrowHead}
                ariaLabel="Arrowhead"
                onChange={setArrowHead}
                options={[...ARROW_HEAD_OPTS]}
              />
            </label>
          )}

          {isMeasure && (
            <label className="frow">
              <span>Measure ends &amp; ticks</span>
              <div className="pnl-actions">
                <Select<DimEnd>
                  value={dimEnd}
                  ariaLabel="Dimension end style"
                  onChange={setDimEnd}
                  options={[...DIM_END_OPTS]}
                />
                <Select<TickStyle>
                  value={tickStyle}
                  ariaLabel="Segment tick style"
                  onChange={setTickStyle}
                  options={[...TICK_STYLE_OPTS]}
                />
              </div>
            </label>
          )}

          {supportsFill && (
            <div className="frow">
              <span>Fill</span>
              <div className="dlg-row-inline--wrap">
                <label className="dlg-check">
                  <input
                    type="checkbox"
                    checked={hasFill}
                    onChange={(e) => setHasFill(e.target.checked)}
                  />
                  <span>Enabled</span>
                </label>
                {hasFill && (
                  <>
                    {PALETTE_SWATCHES.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`pnl-color-dot${fillColor === c ? " sel" : ""}`}
                        style={{ backgroundColor: c }}
                        onClick={() => setFillColor(c)}
                        aria-label={`Fill color ${c}`}
                      />
                    ))}
                    <ColorField
                      text={colorFieldText}
                      allowNone={false}
                      ariaLabel="Custom fill color"
                      value={fillColor}
                      onChange={(v) => v && setFillColor(v)}
                    />
                    <input
                      type="number"
                      className="dlg-num-sm"
                      min={5}
                      max={100}
                      step={5}
                      aria-label={tr("ctk.fillOpacityAria")}
                      value={fillOpacityPct}
                      onChange={(e) => setFillOpacityPct(Math.max(5, Math.min(100, Number(e.target.value) || 25)))}
                    />
                    <span className="hint">%</span>
                  </>
                )}
              </div>
            </div>
          )}

          {supportsHatch && (
            <label className="frow">
              <span>Hatch pattern</span>
              <div className="dlg-row-inline">
                <Select<string>
                  value={hatch}
                  ariaLabel="Hatch pattern"
                  onChange={(v) => setHatch(v as HatchId | "")}
                  options={hatchOptions}
                />
                {hatch && (
                  <>
                    <input
                      type="number"
                      className="dlg-num-sm"
                      min={0.25}
                      max={4}
                      step={0.25}
                      aria-label={tr("ctk.hatchScaleAria")}
                      value={hatchScale}
                      onChange={(e) => setHatchScale(Math.max(0.25, Math.min(4, Number(e.target.value) || 1)))}
                    />
                    <span className="hint">× scale</span>
                  </>
                )}
              </div>
            </label>
          )}

          {baseTool === "text" && (
            <>
              <label className="frow">
                <span>Font</span>
                <FontPicker value={fontFamily} onChange={setFontFamily} />
              </label>
              <div className="frow">
                <span>Text size &amp; style</span>
                <div className="dlg-row-inline">
                  <input
                    type="number"
                    className="dlg-num-xs"
                    min={6}
                    max={96}
                    step={1}
                    aria-label={tr("ctk.fontSizeAria")}
                    value={fontSize}
                    onChange={(e) => setFontSize(Math.max(6, Math.min(96, Number(e.target.value) || 12)))}
                  />
                  <span className="hint">pt</span>
                  <button
                    type="button"
                    className={bold ? "tool active" : "tool"}
                    aria-pressed={bold}
                    onClick={() => setBold((v) => !v)}
                  >
                    <strong>B</strong>
                  </button>
                  <button
                    type="button"
                    className={italic ? "tool active" : "tool"}
                    aria-pressed={italic}
                    onClick={() => setItalic((v) => !v)}
                  >
                    <em>I</em>
                  </button>
                  <Select<"left" | "center" | "right">
                    value={align}
                    ariaLabel="Text alignment"
                    onChange={setAlign}
                    options={[...ALIGN_OPTS]}
                  />
                </div>
              </div>
            </>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="tool" data-testid="tmk-save" onClick={() => commit(false)}>
            Save
          </button>
          <button type="button" className="btn" data-testid="tmk-save-use" onClick={() => commit(true)}>
            Save &amp; Use
          </button>
        </footer>
      </div>
    </div>
  );
}

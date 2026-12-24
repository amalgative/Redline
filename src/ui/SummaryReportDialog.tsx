import { useMemo, useState } from "react";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";
import { useSettingsStore } from "../state/settingsStore";
import {
  DEFAULT_ESTIMATING_OVERHEAD,
  hasEstimatingColumns,
  type EstimatingOverheadConfig,
} from "../engine/scene/estimating";
import {
  DEFAULT_SUMMARY_OPTIONS,
  type SummaryGroupBy,
  type SummaryOptions,
} from "../engine/export/summaryReport";
import {
  ALL_SUMMARY_COLUMNS,
  BUILTIN_SUMMARY_TEMPLATES,
  mergeSummaryTemplates,
  resolveSummaryColumns,
  type SummaryColumnId,
  type SummaryFormat,
} from "../engine/export/summaryTemplates";

/**
 * Markups Summary (§402, §1911).
 *
 * Supports reusable templates across PDF, CSV, and Spreadsheet (.xlsx) formats,
 * configurable columns, Space/Layer grouping, cover totals, and takeoff waste %.
 */
interface Props {
  open: boolean;
  documentName: string;
  markupCount: number;
  selectedCount?: number;
  onClose: () => void;
  onGenerate: (opts: SummaryOptions & { format: SummaryFormat }) => void;
}

export function SummaryReportDialog({ open, documentName, markupCount, selectedCount = 0, onClose, onGenerate }: Props) {
  const t = useT();
  const savedTemplates = useSettingsStore((s) => s.settings.summaryReportTemplates);
  const customCols = useSettingsStore((s) => s.settings.markupCustomColumns);
  const updateSettings = useSettingsStore((s) => s.update);
  const templates = useMemo(() => mergeSummaryTemplates(savedTemplates), [savedTemplates]);
  const showEstimating = useMemo(() => hasEstimatingColumns(customCols), [customCols]);

  const [selectedTemplateId, setSelectedTemplateId] = useState<string>(BUILTIN_SUMMARY_TEMPLATES[0]!.id);
  const [format, setFormat] = useState<SummaryFormat>("pdf");
  const [opts, setOpts] = useState<SummaryOptions>({ ...DEFAULT_SUMMARY_OPTIONS });
  const [estimating, setEstimating] = useState<EstimatingOverheadConfig>({ ...DEFAULT_ESTIMATING_OVERHEAD });
  const [savingName, setSavingName] = useState<string | null>(null);

  useModalEscape(open, onClose);
  if (!open) return null;

  const activeTemplate = templates.find((t) => t.id === selectedTemplateId);
  const activeCols = resolveSummaryColumns(opts.columns);

  const applyTemplate = (id: string) => {
    setSelectedTemplateId(id);
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    setFormat(tpl.format);
    setOpts((prev) => ({
      ...prev,
      groupBy: tpl.groupBy,
      columns: [...tpl.columns],
      onlyWithComments: tpl.onlyWithComments,
      includePhotos: tpl.includePhotos,
      includeCoverTotals: tpl.includeCoverTotals,
      wasteFactorPct: tpl.wasteFactorPct ?? 0,
    }));
  };

  const toggleColumn = (colId: SummaryColumnId) => {
    const next = activeCols.includes(colId)
      ? activeCols.filter((c) => c !== colId)
      : ALL_SUMMARY_COLUMNS.map((c) => c.id).filter((id) => id === colId || activeCols.includes(id));
    if (next.length === 0) return;
    setOpts((prev) => ({ ...prev, columns: next }));
  };

  const selectAllColumns = () => {
    setOpts((prev) => ({ ...prev, columns: ALL_SUMMARY_COLUMNS.map((c) => c.id) }));
  };

  const resetDefaultColumns = () => {
    setOpts((prev) => ({ ...prev, columns: [...resolveSummaryColumns(DEFAULT_SUMMARY_OPTIONS.columns)] }));
  };

  const commitSaveTemplate = () => {
    const name = (savingName ?? "").trim();
    if (!name) return;
    const id = `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    updateSettings((s) => ({
      ...s,
      summaryReportTemplates: [
        ...(s.summaryReportTemplates ?? []),
        {
          id,
          name,
          format,
          groupBy: opts.groupBy,
          columns: [...activeCols],
          onlyWithComments: opts.onlyWithComments,
          includePhotos: opts.includePhotos !== false,
          includeCoverTotals: opts.includeCoverTotals !== false,
          wasteFactorPct: opts.wasteFactorPct ?? 0,
        },
      ],
    }));
    setSelectedTemplateId(id);
    setSavingName(null);
  };

  const deleteCustomTemplate = () => {
    if (!activeTemplate || activeTemplate.builtIn) return;
    updateSettings((s) => ({
      ...s,
      summaryReportTemplates: (s.summaryReportTemplates ?? []).filter((t) => t.id !== activeTemplate.id),
    }));
    applyTemplate(BUILTIN_SUMMARY_TEMPLATES[0]!.id);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal sum-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Markups Summary"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head"><strong>Markups &amp; Takeoff Summary</strong></header>
        <div className="modal-body">
          <div className="frow">
            <span>Template</span>
            <div className="sum-template-bar">
              <Select<string>
                value={selectedTemplateId}
                ariaLabel="Report template"
                onChange={applyTemplate}
                options={templates.map((t) => ({
                  value: t.id,
                  label: t.builtIn ? t.name : `${t.name} (Custom)`,
                }))}
              />
              <button
                type="button"
                className="tool"
                onClick={() => setSavingName(opts.title.trim() || "Custom Takeoff")}
                title="Save current settings as a reusable template"
              >
                Save…
              </button>
              {activeTemplate && !activeTemplate.builtIn && (
                <button
                  type="button"
                  className="tool danger"
                  onClick={deleteCustomTemplate}
                  title="Delete custom template"
                >
                  Delete
                </button>
              )}
            </div>
          </div>

          {savingName !== null && (
            <div className="frow sum-save-row">
              <span>Preset name</span>
              <div className="sum-template-bar">
                <input
                  type="text"
                  value={savingName}
                  placeholder="Template name"
                  onChange={(e) => setSavingName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") commitSaveTemplate(); }}
                />
                <button type="button" className="btn" onClick={commitSaveTemplate}>Save</button>
                <button type="button" className="tool" onClick={() => setSavingName(null)}>Cancel</button>
              </div>
            </div>
          )}

          <label className="frow">
            <span>Title</span>
            <input
              type="text"
              autoFocus
              placeholder={documentName}
              value={opts.title}
              onChange={(e) => setOpts({ ...opts, title: e.target.value })}
            />
          </label>

          <label className="frow">
            <span>Format</span>
            <Select<SummaryFormat>
              value={format}
              ariaLabel="Report format"
              onChange={setFormat}
              options={[
                { value: "pdf", label: "PDF Report (.pdf)" },
                { value: "xlsx", label: "Spreadsheet (.xlsx)" },
                { value: "csv", label: "CSV Table (.csv)" },
              ]}
            />
          </label>

          <label className="frow">
            <span>Group by</span>
            <Select<SummaryGroupBy>
              value={opts.groupBy}
              ariaLabel="Group by"
              onChange={(groupBy) => setOpts({ ...opts, groupBy })}
              options={[
                { value: "page", label: "Page" },
                { value: "subject", label: "Subject" },
                { value: "author", label: "Author" },
                { value: "space", label: "Space" },
                { value: "layer", label: "Layer" },
                { value: "costCode", label: t("summary.costCode") },
                { value: "none", label: "Nothing — one list" },
              ]}
            />
          </label>

          <div className="frow sum-frow--top">
            <span>Columns</span>
            <div className="sum-cols-card">
              <div className="sum-cols-head">
                <span className="hint">{activeCols.length} of {ALL_SUMMARY_COLUMNS.length} selected</span>
                <div className="sum-cols-actions">
                  <button
                    type="button"
                    className="pnl-linkbtn"
                    onClick={selectAllColumns}
                    disabled={activeCols.length === ALL_SUMMARY_COLUMNS.length}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    className="pnl-linkbtn"
                    onClick={resetDefaultColumns}
                  >
                    Defaults
                  </button>
                </div>
              </div>
              <div className="sum-cols">
                {ALL_SUMMARY_COLUMNS.map((c) => {
                  const checked = activeCols.includes(c.id);
                  return (
                    <label key={c.id} className={`sum-col-chip${checked ? " is-checked" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleColumn(c.id)}
                      />
                      <span>{c.label}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          <label className="frow">
            <span>Waste %</span>
            <div className="sum-waste-row">
              <input
                type="number"
                className="sum-waste-input"
                min={0}
                max={500}
                step={1}
                value={opts.wasteFactorPct ?? 0}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setOpts({ ...opts, wasteFactorPct: Number.isFinite(n) ? Math.max(0, Math.min(500, n)) : 0 });
                }}
              />
              <span className="hint">% added to takeoff quantities</span>
            </div>
          </label>

          {showEstimating && format === "xlsx" && (
            <div className="frow">
              <span>Estimating (%)</span>
              <div className="sum-est-row">
                <input
                  type="number"
                  className="sum-est-input"
                  min={0}
                  max={200}
                  step="any"
                  aria-label="Overhead %"
                  placeholder="OH %"
                  value={estimating.overheadPct}
                  onChange={(e) => setEstimating((p) => ({ ...p, overheadPct: Math.max(0, Number(e.target.value) || 0) }))}
                />
                <span className="hint">OH</span>
                <input
                  type="number"
                  className="sum-est-input"
                  min={0}
                  max={200}
                  step="any"
                  aria-label="Profit %"
                  placeholder="Profit %"
                  value={estimating.profitPct}
                  onChange={(e) => setEstimating((p) => ({ ...p, profitPct: Math.max(0, Number(e.target.value) || 0) }))}
                />
                <span className="hint">Profit</span>
                <input
                  type="number"
                  className="sum-est-input"
                  min={0}
                  max={50}
                  step="any"
                  aria-label="Material Tax %"
                  placeholder="Tax %"
                  value={estimating.taxPct}
                  onChange={(e) => setEstimating((p) => ({ ...p, taxPct: Math.max(0, Number(e.target.value) || 0) }))}
                />
                <span className="hint">Tax</span>
              </div>
            </div>
          )}

          <div className="sum-options">
            {selectedCount > 0 && (
              <label className="sum-opt-row">
                <input
                  type="checkbox"
                  data-testid="summary-selected-only"
                  checked={!!opts.selectedOnly}
                  onChange={(e) => setOpts({ ...opts, selectedOnly: e.target.checked })}
                />
                <span>{t("summary.selectedOnly")} ({selectedCount})</span>
              </label>
            )}

            <label className="sum-opt-row">
              <input
                type="checkbox"
                checked={opts.onlyWithComments}
                onChange={(e) => setOpts({ ...opts, onlyWithComments: e.target.checked })}
              />
              <span>Only markups with a comment</span>
            </label>

            <label className="sum-opt-row">
              <input
                type="checkbox"
                checked={opts.includeCoverTotals !== false}
                onChange={(e) => setOpts({ ...opts, includeCoverTotals: e.target.checked })}
              />
              <span>Include cover totals / takeoff rollup</span>
            </label>

            {format === "pdf" && (
              <label className="sum-opt-row">
                <input
                  type="checkbox"
                  checked={opts.includePhotos !== false}
                  onChange={(e) => setOpts({ ...opts, includePhotos: e.target.checked })}
                />
                <span>Include attached site photos</span>
              </label>
            )}
          </div>
        </div>
        <footer className="modal-foot">
          <span className="sum-foot-count">
            {opts.selectedOnly && selectedCount > 0
              ? `${selectedCount} selected markup${selectedCount === 1 ? "" : "s"}`
              : `${markupCount} markup${markupCount === 1 ? "" : "s"} in this document`}
          </span>
          <span className="spacer" />
          <button className="tool" onClick={onClose}>Cancel</button>
          <button
            className="btn"
            onClick={() => {
              onGenerate({ ...opts, format, ...(showEstimating ? { estimating } : {}) });
              onClose();
            }}
            disabled={markupCount === 0}
            title={markupCount === 0 ? "Add at least one markup first" : undefined}
          >
            Generate
          </button>
        </footer>
      </div>
    </div>
  );
}

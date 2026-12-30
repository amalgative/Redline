import { useT } from "../useT";
import {
  SLOPE_UNITS,
  convertSlope,
  formatSlope,
  hasSlope,
  isValidSlope,
  slopeError,
  slopeMultiplier,
  type SlopeUnit,
} from "../../engine/measure/slope";
import { ringArea, validCutouts } from "../../engine/measure/cutouts";
import { useEffect, useRef, useState } from "react";
import type { DockviewPanelApi } from "dockview-react";
import { useDockOrientation } from "./useDockOrientation";
import { useDocumentsStore } from "../../state/documentsStore";
import { useSceneStore } from "../../state/sceneStore";
import { useCalibrationStore } from "../../state/calibrationStore";
import { useSettingsStore } from "../../state/settingsStore";
import { conductor } from "../../engine/conductor/conductor";
import { formatLength, lengthUnitLabel } from "../../engine/measure/format";
import { regionContains, type ScaleCalibration } from "../../engine/measure/calibration";
import type { PageOrigin } from "../../engine/measure/pageOrigin";
import { bus } from "../../ipc/bus";
import { hasTauri, pickSaveAnyFile, writeFileBytes } from "../../ipc/commands";
import { useAppStore } from "../../state/store";
import { useSpacesStore } from "../../state/spacesStore";
import { SCALE_GROUPS, visibleScalePresets, scaleFromDefinition, PAPER_UNITS } from "../../engine/measure/scalePresets";
import type { RealUnit } from "../../engine/measure/units";
import { measureAnchor } from "../../engine/measure/measurement";
import { markupBounds } from "../../engine/scene/markup";
import { parsePageRange } from "../../engine/export/pageOps";
import { Select } from "../common/Select";
import { setDepth, setRiseDrop } from "../../engine/measure/riseDrop";
import {
  evaluateAssemblyForMarkup,
  resolveAssemblies,
  rollupAssemblies,
} from "../../engine/measure/assemblies";
import { computeEmbodiedCarbon6dReport } from "../../engine/measure/embodiedCarbon6d";
import { effectiveMarkupMultiplier } from "../../engine/measure/typicalFloorMatrix";
import { PanelTitle } from "./PanelTitle";

/**
 * Measurements panel (Feature_list "panels ▸ measurement"): the measurement
 * CONTROL surface for the active document — NOT a takeoff table (that lives in
 * the Markups List). Two sections:
 *   • Page Scale — the current page's scale + precision, with Calibrate / Region
 *     Scale and "apply this scale to all pages".
 *   • Measurement Properties — Subject / Depth (editable) + computed value /
 *     width / height for the selected measurement.
 * All quantity math + calibration live in the measurement engine; chrome only.
 */

const MEASURE_TYPES = new Set(["length", "lengthdim", "polylength", "area", "count"]);
const DEPTH_TYPES = new Set(["area", "length", "lengthdim", "polylength"]);
/** §1061 applies to material that RUNS — linear takeoffs only, never an area. */
const LINEAR_TYPES = new Set(["length", "lengthdim", "polylength"]);
/** Real-world units for the one-off custom-scale entry. */
const REAL_UNIT_OPTS: { value: RealUnit; label: string }[] = [
  { value: "inch", label: "in" },
  { value: "foot", label: "ft" },
  { value: "yard", label: "yd" },
  { value: "mile", label: "mi" },
  { value: "millimeter", label: "mm" },
  { value: "centimeter", label: "cm" },
  { value: "meter", label: "m" },
  { value: "kilometer", label: "km" },
];

interface MItem {
  id: string;
  unit: string;
  label: string | null;
  depth?: number;
  volume?: string;
  calWidth?: number;
  calHeight?: number;
}

export function MeasurementsPanel({ api }: { api: DockviewPanelApi }) {
  const tr = useT();
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const page = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId)?.currentPage ?? 0);
  const docCal = useCalibrationStore((s) => (activeDocId ? s.byDoc[activeDocId] : undefined));
  const units = useSettingsStore((s) => s.settings.units);
  const customAssemblies = useSettingsStore((s) => s.settings.takeoffAssemblies);
  const assemblies = resolveAssemblies(customAssemblies);
  const scalePresetCfg = useSettingsStore((s) => s.settings.scalePresets);
  const presets = visibleScalePresets(scalePresetCfg.hidden, scalePresetCfg.custom);
  const selection = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId]?.selection : undefined));
  const markups = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId]?.markups : undefined));

  const [slopeErr, setSlopeErr] = useState<string | null>(null);
  const pageCal = docCal?.pages[page];
  const cal = pageCal ?? docCal?.default;
  const scope = pageCal ? "page" : docCal?.default ? "set" : null;
  const scaleText = cal
    ? cal.name && !cal.isAnisotropic
      ? cal.name
      : cal.isAnisotropic
        ? `H 1" = ${formatLength(72 * cal.scaleX, cal, units)}   ·   V 1" = ${formatLength(72 * cal.scaleY, cal, units)}`
        : `1" = ${formatLength(72 * cal.scaleX, cal, units)}`
    : null;

  const pageCount = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId)?.pageCount ?? 1);
  // Where a picked preset / applied scale lands: just this page, every page, or a
  // page range. Governs both the preset dropdown and the Apply button.
  const [applyScope, setApplyScope] = useState<"page" | "all" | "range">("all");
  const [applyRange, setApplyRange] = useState("");
  const [originOpen, setOriginOpen] = useState(false);

  const setTool = (t: "setscale" | "regionscale" | "setorigin") => useSceneStore.getState().setActiveTool(t);
  const setUnits = (patch: Partial<typeof units>) =>
    useSettingsStore.getState().update((s) => ({ ...s, units: { ...s.units, ...patch } }));

  /**
   * Drop the fraction precision a PDF's `/Measure` seeded onto this document,
   * everywhere it was seeded.
   *
   * The document's precision beats the user's setting — which is right on open,
   * and wrong the moment the user picks one deliberately. Without this the
   * Precision control would silently do nothing on any imported drawing.
   */
  const clearFilePrecision = () => {
    if (!activeDocId) return;
    const store = useCalibrationStore.getState();
    const dc = store.ofDoc(activeDocId);
    const strip = <T extends ScaleCalibration>(c: T): T => {
      const { fractionalPrecision: _drop, ...rest } = c;
      return rest as T;
    };
    store.setDoc(activeDocId, {
      ...dc,
      default: dc.default ? strip(dc.default) : dc.default,
      pages: Object.fromEntries(Object.entries(dc.pages ?? {}).map(([p, c]) => [p, strip(c)])),
      regions: (dc.regions ?? []).map((r) => ({ ...r, calibration: strip(r.calibration) })),
    });
  };

  // Apply a scale to the chosen scope: this page (page override), all pages (set
  // default + clear per-page overrides so it's uniform), or a page range.
  const applyCalTo = (c: ScaleCalibration | null | undefined) => {
    if (!activeDocId || !c) return;
    const store = useCalibrationStore.getState();
    if (applyScope === "all") {
      const dc = store.ofDoc(activeDocId);
      store.setDoc(activeDocId, { ...dc, default: c, pages: {} });
    } else if (applyScope === "range") {
      for (const p of parsePageRange(applyRange, pageCount)) store.setPage(activeDocId, p, c);
    } else {
      store.setPage(activeDocId, page, c);
    }
  };
  const currentPresetId = (cal?.name ? presets.find((p) => p.name === cal.name) : undefined)?.id ?? "";
  // A preset is STAGED on pick (not applied until Apply) so browsing scales
  // doesn't keep changing the page under you. Falls back to the applied scale.
  const [pendingPresetId, setPendingPresetId] = useState("");
  useEffect(() => setPendingPresetId(""), [page, activeDocId]);
  const applyStaged = () => {
    const p = presets.find((x) => x.id === pendingPresetId);
    applyCalTo(p ? p.cal : cal);
    setPendingPresetId("");
  };

  // One-off custom scale ("(paper) = (real)") — applies to the scope but is NOT
  // saved to the profile (that's Settings ▸ Defaults ▸ Scales).
  const [showCustom, setShowCustom] = useState(false);
  const [custom, setCustom] = useState({ paperVal: "1", paperUnit: "inch", realVal: "1", realUnit: "foot" as RealUnit });
  const applyCustom = () => {
    const c = scaleFromDefinition(Number(custom.paperVal), custom.paperUnit, Number(custom.realVal), custom.realUnit);
    if (c) applyCalTo(c);
  };

  // Whether the current units style uses a fractional denominator (1/n") vs.
  // decimal places — the precision control switches to match.
  const fractional = units.system === "imperial" && units.imperialUnit !== "feet-decimal";

  // The single selected measurement (if any) + its computed values.
  const selId = selection && selection.length === 1 ? selection[0] : null;
  const selMarkup = selId && markups ? markups.find((m) => m.id === selId) : null;
  const isMeasure = !!selMarkup && MEASURE_TYPES.has(selMarkup.type);
  const [selItem, setSelItem] = useState<MItem | null>(null);
  useEffect(() => {
    if (!activeDocId || !isMeasure) {
      setSelItem(null);
      return;
    }
    let alive = true;
    void conductor.dispatch("measure.list", { docId: activeDocId }).then((r) => {
      if (!alive || !r.ok) return;
      const items = (r.result as { items: MItem[] }).items;
      setSelItem(items.find((i) => i.id === selId) ?? null);
    });
    return () => {
      alive = false;
    };
  }, [activeDocId, selId, isMeasure, markups, docCal, units]);

  const commit = (patch: Record<string, unknown>) => {
    if (activeDocId && selId) void conductor.dispatch("markup.modify", { docId: activeDocId, id: selId, patch });
  };

  // The scale level governing the selected measurement (region > page > set), used
  // to reset it. Computed from the reactive docCal so it stays live.
  const selAnchor =
    selMarkup &&
    (measureAnchor(selMarkup) ??
      (() => {
        const b = markupBounds(selMarkup);
        return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
      })());
  const selRegion =
    selMarkup && selAnchor && docCal
      ? docCal.regions.find((r) => regionContains(r, selMarkup.page, selAnchor.x, selAnchor.y))
      : undefined;
  const selScope: "region" | "page" | "set" | null = !selMarkup
    ? null
    : selRegion
      ? "region"
      : docCal?.pages[selMarkup.page]
        ? "page"
        : docCal?.default
          ? "set"
          : null;
  // Reset the scale governing the selected measurement — drop its region (if inside
  // one), else its page override, else the whole-set default. Reverts to the next
  // level down (or uncalibrated when clearing the set default).
  const resetSelScale = () => {
    if (!activeDocId || !selMarkup) return;
    const store = useCalibrationStore.getState();
    if (selRegion) store.removeRegion(activeDocId, selRegion.id);
    else if (docCal?.pages[selMarkup.page]) store.clearPage(activeDocId, selMarkup.page);
    else if (docCal?.default) store.clearDefault(activeDocId);
  };

  /*
   * §43.1.6 — the Origin section.
   *
   * ⚠⚠ **This panel DISPLAYS origins; it does not decide where one goes.** "Lower
   * left" is a fact about the sheet's ROTATION, and the rotated page box lives in
   * the Viewport's layout — so the action is a bus request and the Viewport answers
   * it. A second copy of that decision here is the shape of defect `regionAt` was
   * lifted out of the store to prevent: two readings of one cascade, agreeing until
   * they do not.
   *
   * ⚠ There is deliberately NO "set" row. §43.1.1: a point on one sheet is not a
   * point on another, so there is no document-wide origin to show — unlike the
   * scale cascade directly above, which has one. Showing an empty "set" level here
   * would advertise a level that cannot exist.
   */
  const pageOrigin = docCal?.origins?.[page];
  const regionsHere = (docCal?.regions ?? []).filter((r) => r.page === page);
  /** ⚠ Canonical points, the space an origin is STORED in — not converted, and labelled `pt` so it cannot be read as the drawing's units. */
  const originText = (o: PageOrigin): string =>
    `0,0 at ${o.point.x.toFixed(1)}, ${o.point.y.toFixed(1)} pt · +X ${Number(o.angleDeg.toFixed(1))}°`;
  const originAct = (kind: "default" | "clear", regionId?: string) => {
    if (!activeDocId) return;
    bus.emit(kind === "default" ? "origin:setDefault" : "origin:clear", {
      docId: activeDocId,
      page,
      ...(regionId ? { regionId } : {}),
    });
  };

  if (!activeDocId) {
    return (
      <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation} pnl-empty`}>
        No document open
      </div>
    );
  }

  const depth = (selMarkup as { depth?: number } | null)?.depth;
  const riseDrop = (selMarkup as { riseDrop?: number } | null)?.riseDrop;
  return (
    <div ref={wrapRef} className={`pnl-wrap pnl-wrap--${orientation}`}>
      <div className="pnl-head">
        <span className="pnl-title"><PanelTitle id="panel.measurements" /></span>
      </div>
      <div className="pnl-body">
        <section className="pnl-section">
          <div className="pnl-subhead">{tr("meas.pageScale")}</div>
          <div className="pnl-kv">
            <span>Page</span>
            <span>
              {page + 1}
              {scope && <em className="pnl-scope"> ({scope})</em>}
            </span>
          </div>
          <div className={`pnl-scale${cal ? "" : " pnl-scale-off"}`}>{scaleText ?? "Not calibrated"}</div>
          <div className="pnl-btnrow">
            <button className="pnl-btn2" onClick={() => setTool("setscale")}>
              Calibrate…
            </button>
            <button className="pnl-btn2" onClick={() => setTool("regionscale")}>
              Region Scale…
            </button>
          </div>
          <label className="pnl-field">
            <span>Preset scale</span>
            <Select<string>
              value={pendingPresetId || currentPresetId}
              ariaLabel="Preset scale"
              onChange={setPendingPresetId}
              options={[
                { value: "", label: currentPresetId ? "— Custom / calibrated —" : "— Choose a preset —" },
                // All groups are always listed (headers are non-selectable), so any
                // scale is reachable whatever the document's units are set to.
                // A "My scales" group appears when the user has saved custom scales.
                ...[...SCALE_GROUPS, "Custom" as const].flatMap((g) => {
                  const inGroup = presets.filter((p) => p.group === g);
                  if (!inGroup.length) return [];
                  const hdr = g === "Custom" ? "My scales" : g;
                  return [
                    { value: `__hdr:${g}`, label: `— ${hdr} —`, disabled: true },
                    ...inGroup.map((p) => ({ value: p.id, label: p.label })),
                  ];
                }),
              ]}
            />
          </label>
          <button className="pnl-linkbtn" onClick={() => setShowCustom((v) => !v)}>
            {showCustom ? "▾ Custom scale" : "▸ Custom scale"}
          </button>
          {showCustom && (
            <label className="pnl-field">
              <span>Scale (paper = real)</span>
              <span className="scale-def">
                <input
                  className="pnl-inp"
                  type="number"
                  min={0}
                  step="any"
                  aria-label="Paper amount"
                  value={custom.paperVal}
                  onChange={(e) => setCustom((c) => ({ ...c, paperVal: e.target.value }))}
                />
                <Select<string>
                  value={custom.paperUnit}
                  ariaLabel="Paper unit"
                  onChange={(v) => setCustom((c) => ({ ...c, paperUnit: v }))}
                  options={PAPER_UNITS.map((u) => ({ value: u.value, label: u.label }))}
                />
                <span className="scale-eq">=</span>
                <input
                  className="pnl-inp"
                  type="number"
                  min={0}
                  step="any"
                  aria-label="Real amount"
                  value={custom.realVal}
                  onChange={(e) => setCustom((c) => ({ ...c, realVal: e.target.value }))}
                />
                <Select<RealUnit>
                  value={custom.realUnit}
                  ariaLabel="Real unit"
                  onChange={(v) => setCustom((c) => ({ ...c, realUnit: v }))}
                  options={REAL_UNIT_OPTS}
                />
              </span>
              <button className="pnl-btn2 pnl-wide" onClick={applyCustom}>
                Apply custom scale
              </button>
            </label>
          )}
          <label className="pnl-field">
            <span>Apply to</span>
            <Select<"page" | "all" | "range">
              value={applyScope}
              ariaLabel="Apply scale to"
              onChange={setApplyScope}
              options={[
                { value: "page", label: `This page (${page + 1})` },
                { value: "all", label: "All pages" },
                { value: "range", label: "Page range…" },
              ]}
            />
          </label>
          {applyScope === "range" && (
            <label className="pnl-field">
              <span>Pages</span>
              <input
                className="pnl-inp"
                type="text"
                placeholder={`e.g. 1-3, 5 (of ${pageCount})`}
                value={applyRange}
                onChange={(e) => setApplyRange(e.target.value)}
              />
            </label>
          )}
          <button
            className="pnl-btn2 pnl-wide"
            onClick={applyStaged}
            disabled={!pendingPresetId && !cal}
            title={
              pendingPresetId
                ? "Apply preset to selected pages"
                : "Apply current scale to selected pages"
            }
          >
            {pendingPresetId ? "Apply preset" : "Apply current scale"}
          </button>
          <label className="pnl-field">
            <span>Precision</span>
            {fractional ? (
              <Select<string>
                // The EFFECTIVE precision: a drawing that states its own (from
                // /Measure on import) overrides the setting, so showing the
                // setting here would contradict the labels on the sheet.
                value={String(cal?.fractionalPrecision ?? units.fractionalPrecision)}
                ariaLabel="Fractional precision"
                onChange={(v) => {
                  setUnits({ fractionalPrecision: Number(v) as typeof units.fractionalPrecision });
                  // Choosing a precision explicitly retires the one the file
                  // seeded — otherwise the document's would keep winning and
                  // this control would appear to do nothing.
                  clearFilePrecision();
                }}
                options={[2, 4, 8, 16, 32, 64].map((d) => ({ value: String(d), label: `1/${d}"` }))}
              />
            ) : (
              <Select<string>
                value={String(units.decimalPlaces)}
                ariaLabel="Decimal places"
                onChange={(v) => setUnits({ decimalPlaces: Number(v) })}
                options={[0, 1, 2, 3, 4, 5, 6].map((d) => ({
                  value: String(d),
                  label: d === 0 ? "0 (whole)" : `${d} decimal${d === 1 ? "" : "s"}`,
                }))}
              />
            )}
          </label>
          <div className="pnl-toolbar">
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="meas-place-legend"
              disabled={!activeDocId}
              title={activeDocId ? tr("meas.placeLegendTitle") : tr("meas.openDocFirst")}
              onClick={() => bus.emit("legend:place", { scope: "page" })}
            >
              {tr("meas.placeDynamicLegend")}
            </button>
            <button
              type="button"
              className="pnl-btn2 pnl-btn2--sm"
              data-testid="meas-export-amqty"
              disabled={!activeDocId || !markups?.length}
              title={activeDocId ? tr("meas.exportAmqtyTitle") : tr("meas.openDocFirst")}
              onClick={() => {
                if (!activeDocId) return;
                void (async () => {
                  try {
                    const { buildTakeoffAmqtyDocument } = await import("../../engine/export/quantityLink");
                    const docMeta = useDocumentsStore.getState().documents.find((d) => d.id === activeDocId);
                    const docName = docMeta?.name ?? "takeoff.pdf";
                    const base = docName.replace(/\.pdf$/i, "");
                    const settings = useSettingsStore.getState().settings;
                    const { bytes, doc } = buildTakeoffAmqtyDocument([
                      {
                        docName,
                        markups: markups ?? [],
                        calibration: docCal ?? null,
                        spaces: useSpacesStore.getState().ofDoc(activeDocId).spaces,
                        customColumns: settings.markupCustomColumns,
                        assemblies: settings.takeoffAssemblies,
                      },
                    ], { projectName: base });
                    if (doc.links.length === 0) {
                      useAppStore.getState().setNotice("No takeoff quantities found to export.");
                      return;
                    }
                    const fileName = `${base}.amqty`;
                    if (hasTauri()) {
                      const target = await pickSaveAnyFile(fileName);
                      if (!target) return;
                      await writeFileBytes(target, bytes, "application/json");
                    } else {
                      const blob = new Blob([bytes], { type: "application/json" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = fileName;
                      a.click();
                      URL.revokeObjectURL(url);
                    }
                    const { useProjectWorkspaceStore } = await import("../../state/projectWorkspaceStore");
                    const hasRecordJob = Boolean(
                      useProjectWorkspaceStore.getState().manifest?.assets.some((a) => a.kind === "record-doc"),
                    );
                    useAppStore.getState().setNotice(
                      `Exported ${doc.links.length} takeoff quantit${doc.links.length === 1 ? "y" : "ies"} to ${fileName}.`,
                      hasRecordJob ? "openRecord" : null,
                    );
                  } catch (e) {
                    useAppStore.getState().setError(e instanceof Error ? e.message : String(e));
                  }
                })();
              }}
            >
              {tr("markups.exportAmqty")}
            </button>
          </div>
        </section>

        <section className="pnl-section">
          <div className="pnl-subhead">{tr("meas.properties")}</div>
          {!isMeasure || !selMarkup ? (
            <p className="pnl-note">Select a measurement to edit its properties.</p>
          ) : (
            <>
              <label className="pnl-field">
                <span>Subject</span>
                <input
                  key={`${selId}-subj`}
                  className="pnl-inp"
                  defaultValue={selMarkup.subject}
                  onBlur={(e) => commit({ subject: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
              </label>
              {selItem?.label && (
                <div className="pnl-kv">
                  <span>Value</span>
                  <span>{selItem.label}</span>
                </div>
              )}
              {DEPTH_TYPES.has(selMarkup.type) && (
                <label className="pnl-field">
                  <span>Depth</span>
                  <input
                    key={`${selId}-depth-${depth ?? ""}`}
                    className="pnl-inp"
                    type="number"
                    min="0"
                    step="any"
                    defaultValue={depth ?? ""}
                    onBlur={(e) => commit(setDepth(e.target.value === "" ? null : Number(e.target.value)))}
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                </label>
              )}
              {LINEAR_TYPES.has(selMarkup.type) && (
                <label className="pnl-field">
                  <span>Rise/Drop</span>
                  <input
                    key={`${selId}-risedrop-${riseDrop ?? ""}`}
                    className="pnl-inp"
                    type="number"
                    step="any"
                    placeholder="0"
                    defaultValue={riseDrop ?? ""}
                    onBlur={(e) =>
                      commit(setRiseDrop(e.target.value === "" ? null : Number(e.target.value)))
                    }
                    onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  />
                </label>
              )}
              {DEPTH_TYPES.has(selMarkup.type) && (
                <label className="pnl-field">
                  <span>Slope</span>
                  <span className="slope-entry">
                    <Select<SlopeUnit>
                      className="pnl-inp"
                      ariaLabel="Slope unit"
                      value={selMarkup.slope?.unit ?? "pitch"}
                      onChange={(v) =>
                        commit({
                          slope: convertSlope(
                            selMarkup.slope ?? { unit: "pitch", value: 0 },
                            v,
                          ),
                        })
                      }
                      options={SLOPE_UNITS.map((u) => ({ value: u.id, label: u.label }))}
                    />
                    <input
                      key={`${selId}-slope-${selMarkup.slope?.unit ?? "pitch"}-${selMarkup.slope?.value ?? ""}`}
                      className="pnl-inp"
                      type="number"
                      step="any"
                      aria-label="Slope value"
                      defaultValue={selMarkup.slope?.value ?? ""}
                      onBlur={(e) => {
                        const unit = selMarkup.slope?.unit ?? "pitch";
                        if (e.target.value === "")
                          return commit({ slope: { unit, value: 0 } });
                        const next = { unit, value: Number(e.target.value) };
                        if (!isValidSlope(next)) {
                          setSlopeErr(slopeError(next) ?? "Invalid slope value.");
                          return;
                        }
                        setSlopeErr(null);
                        commit({ slope: next });
                      }}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    />
                  </span>
                </label>
              )}
              {DEPTH_TYPES.has(selMarkup.type) && (
                <>
                  {slopeErr && <p className="hint warn">{slopeErr}</p>}
                  <div className="ai-chip-row" data-testid="meas-pitch-presets">
                    {(
                      [
                        ["Flat", 0],
                        ["4:12", 4],
                        ["6:12", 6],
                        ["8:12", 8],
                        ["12:12", 12],
                      ] as const
                    ).map(([lbl, val]) => (
                      <button
                        key={lbl}
                        type="button"
                        className="ai-chip"
                        onClick={() => {
                          setSlopeErr(null);
                          commit({ slope: { unit: "pitch", value: val } });
                        }}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {selMarkup.type === "area" && selMarkup.cutouts && selMarkup.cutouts.length > 0 && (() => {
                const gross = ringArea(selMarkup.points);
                const valid = validCutouts(selMarkup.points, selMarkup.cutouts);
                const cutSum = valid.reduce((acc, r) => acc + ringArea(r), 0);
                const net = Math.max(0, gross - cutSum);
                const pct = gross > 0 ? ((cutSum / gross) * 100).toFixed(1) : "0.0";
                return (
                  <div className="pnl-section" data-testid="meas-cutouts-breakdown">
                    <div className="pnl-subhead">Cutouts ({selMarkup.cutouts.length})</div>
                    <div className="pnl-kv">
                      <span>Gross / Deducted</span>
                      <span>100% / −{pct}%</span>
                    </div>
                    <div className="pnl-kv">
                      <span>Net ratio</span>
                      <span>{gross > 0 ? ((net / gross) * 100).toFixed(1) : "0.0"}%</span>
                    </div>
                    <div className="pnl-btnrow pnl-btnrow--wrap">
                      {selMarkup.cutouts.map((_, idx) => (
                        <button
                          key={idx}
                          type="button"
                          className="tool"
                          aria-label={`Remove cutout ${idx + 1}`}
                          onClick={() => {
                            const next = selMarkup.cutouts!.filter((__, i) => i !== idx);
                            commit({ cutouts: next.length ? next : undefined });
                          }}
                        >
                          Remove #{idx + 1}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="tool"
                        onClick={() => commit({ cutouts: undefined })}
                      >
                        Clear All
                      </button>
                    </div>
                  </div>
                );
              })()}
              {hasSlope(selMarkup.slope) && (
                <div className="pnl-kv">
                  <span>Slope factor</span>
                  <span title="Plan quantities are multiplied by this">
                    {formatSlope(selMarkup.slope)} · ×{slopeMultiplier(selMarkup.slope).toFixed(4)}
                  </span>
                </div>
              )}
              {selItem?.volume && (
                <div className="pnl-kv">
                  <span>Volume</span>
                  <span>{selItem.volume}</span>
                </div>
              )}
              {selItem?.calWidth != null && (
                <div className="pnl-kv">
                  <span>Width</span>
                  <span>
                    {selItem.calWidth.toFixed(2)} <span className="pnl-unit">{lengthUnitLabel(units)}</span>
                  </span>
                </div>
              )}
              {selItem?.calHeight != null && (
                <div className="pnl-kv">
                  <span>Height</span>
                  <span>
                    {selItem.calHeight.toFixed(2)} <span className="pnl-unit">{lengthUnitLabel(units)}</span>
                  </span>
                </div>
              )}
              <div className="pnl-kv">
                <span>Scale</span>
                <span>{selScope ? `from ${selScope}` : "Not calibrated"}</span>
              </div>
              <button
                className="pnl-btn2 pnl-wide"
                onClick={resetSelScale}
                disabled={!selScope}
                title={
                  selScope === "region"
                    ? "Remove viewport scale"
                    : selScope === "page"
                      ? "Remove page scale override"
                      : selScope === "set"
                        ? "Clear document scale"
                        : "This measurement has no scale to reset"
                }
              >
                Reset scale
              </button>
              <label className="pnl-field">
                <span>Takeoff Assembly</span>
                <span data-testid="measure-assembly-select">
                  <Select
                    className="pnl-inp"
                    ariaLabel="Takeoff Assembly"
                    value={selMarkup.assemblyId ?? ""}
                    onChange={(v) => commit({ assemblyId: v || null })}
                    options={[
                      { value: "", label: "None" },
                      ...assemblies.map((a) => ({ value: a.id, label: a.name })),
                    ]}
                  />
                </span>
              </label>
              {(() => {
                const asm = assemblies.find((a) => a.id === selMarkup.assemblyId);
                if (!asm) return null;
                const lines = evaluateAssemblyForMarkup(asm, selMarkup, docCal ?? null);
                return (
                  <div className="pnl-section" data-testid="measure-assembly-bom">
                    <div className="pnl-subhead">{tr("meas.assemblyBom")}</div>
                    {lines.map((l) => (
                      <div className="pnl-kv" key={l.componentId}>
                        <span>{l.componentName}</span>
                        <span>
                          {l.quantity} {l.unit}
                          {l.totalCost !== undefined ? ` ($${l.totalCost.toFixed(2)})` : ""}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })()}
              {(() => {
                const mult = effectiveMarkupMultiplier(selMarkup);
                const pct = Number(selMarkup.custom?.percentComplete ?? "0") || 0;
                const singleBom = rollupAssemblies([selMarkup], assemblies, docCal ?? null);
                const carbon = computeEmbodiedCarbon6dReport({
                  projectTitle: "Selected",
                  bom: singleBom,
                  markups: [selMarkup],
                });
                const c = selMarkup.custom ?? {};
                return (
                  <div className="pnl-section" data-testid="measure-5d-6d-inspector">
                    <div className="pnl-subhead">5D / 6D Field &amp; Carbon</div>
                    <label className="pnl-field">
                      <span>Typical Multiplier (×)</span>
                      <input
                        type="number"
                        min={1}
                        max={500}
                        step={1}
                        className="pnl-inp"
                        data-testid="measure-typical-mult-input"
                        value={mult}
                        onChange={(e) => {
                          const v = Math.max(1, Math.min(500, Number(e.target.value) || 1));
                          const nextCustom = { ...(selMarkup.custom ?? {}) };
                          if (v === 1) delete nextCustom.takeoffMultiplier;
                          else nextCustom.takeoffMultiplier = String(v);
                          commit({ custom: nextCustom });
                        }}
                      />
                    </label>
                    <label className="pnl-field">
                      <span>Field % Complete</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={5}
                        className="pnl-inp"
                        data-testid="measure-field-pct-input"
                        value={pct}
                        onChange={(e) => {
                          const v = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                          commit({
                            status: v >= 100 ? "Completed" : v > 0 ? "In Progress" : selMarkup.status,
                            custom: { ...(selMarkup.custom ?? {}), percentComplete: String(v) },
                          });
                        }}
                      />
                    </label>
                    {carbon.totalKgCo2e > 0 && (
                      <div className="pnl-kv">
                        <span>6D Carbon (A1–A3)</span>
                        <span>{carbon.totalKgCo2e.toFixed(1)} kgCO2e</span>
                      </div>
                    )}
                    {c.concreteCy && (
                      <div className="pnl-kv">
                        <span>Concrete / Formwork</span>
                        <span>{c.concreteCy} CY · {c.formworkSfca ?? "0"} SFCA</span>
                      </div>
                    )}
                    {(c.rebarTons || c.steelTons) && (
                      <div className="pnl-kv">
                        <span>Rebar / Steel</span>
                        <span>{c.rebarTons ?? "0"} T / {c.steelTons ?? "0"} T</span>
                      </div>
                    )}
                    {(c.cutCy || c.fillCy) && (
                      <div className="pnl-kv">
                        <span>Earthwork Cut / Fill</span>
                        <span>{c.cutCy ?? "0"} / {c.fillCy ?? "0"} CY</span>
                      </div>
                    )}
                  </div>
                );
              })()}
            </>
          )}
        </section>

        <section className="pnl-section">
          <button
            type="button"
            className="pnl-disclosure"
            aria-expanded={originOpen}
            onClick={() => setOriginOpen((v) => !v)}
          >
            <span className="pnl-disclosure-caret" aria-hidden="true">{originOpen ? "▾" : "▸"}</span>
            <span>Origin</span>
            {!originOpen && (
              <span className="pnl-disclosure-summary">{pageOrigin ? "set" : "none"}</span>
            )}
          </button>
          {originOpen && (
            <>
              <p className="pnl-note">
                Sets <b>0,0</b> and <b>+X</b> for typed coordinates (per page or viewport).
              </p>
              <div className="pnl-kv">
                <span>Page {page + 1}</span>
                <span>
                  <em className="pnl-scope">({pageOrigin ? "page" : "none"})</em>
                </span>
              </div>
              <div className={`pnl-scale${pageOrigin ? "" : " pnl-scale-off"}`}>
                {pageOrigin ? originText(pageOrigin) : "No origin on this page"}
              </div>
              <div className="pnl-btnrow pnl-btnrow--wrap">
                <button className="pnl-btn2" onClick={() => setTool("setorigin")}>
                  Set Origin…
                </button>
                <button
                  className="pnl-btn2"
                  disabled={!cal}
                  title={cal ? "Set 0,0 at lower-left corner" : "Calibrate page scale first"}
                  onClick={() => originAct("default")}
                >
                  Lower Left
                </button>
                <button
                  className="pnl-btn2"
                  disabled={!pageOrigin}
                  title="Clear page origin (undoable)"
                  onClick={() => originAct("clear")}
                >
                  Clear
                </button>
              </div>
              {regionsHere.length > 0 && (
                <>
                  {regionsHere.map((r, i) => (
                    <div key={r.id}>
                      <div className="pnl-kv">
                        <span>{r.calibration.name ? `Viewport — ${r.calibration.name}` : `Viewport ${i + 1}`}</span>
                        <span>
                          <em className="pnl-scope">({r.origin ? "viewport" : "none"})</em>
                        </span>
                      </div>
                      <div className={`pnl-scale${r.origin ? "" : " pnl-scale-off"}`}>
                        {r.origin ? originText(r.origin) : "No origin in this Viewport"}
                      </div>
                      <div className="pnl-btnrow pnl-btnrow--wrap">
                        <button
                          className="pnl-btn2"
                          title="Set 0,0 at viewport's lower-left"
                          onClick={() => originAct("default", r.id)}
                        >
                          Lower Left
                        </button>
                        <button
                          className="pnl-btn2"
                          disabled={!r.origin}
                          title="Clear viewport origin (undoable)"
                          onClick={() => originAct("clear", r.id)}
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

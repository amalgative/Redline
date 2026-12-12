import {
  SLOPE_UNITS,
  convertSlope,
  formatSlope,
  hasSlope,
  isValidSlope,
  slopeMultiplier,
  type SlopeUnit,
} from "../../engine/measure/slope";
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
import { SCALE_GROUPS, visibleScalePresets, scaleFromDefinition, PAPER_UNITS } from "../../engine/measure/scalePresets";
import type { RealUnit } from "../../engine/measure/units";
import { measureAnchor } from "../../engine/measure/measurement";
import { markupBounds } from "../../engine/scene/markup";
import { parsePageRange } from "../../engine/export/pageOps";
import { Select } from "../common/Select";
import { setDepth, setRiseDrop } from "../../engine/measure/riseDrop";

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
  const wrapRef = useRef<HTMLDivElement>(null);
  const orientation = useDockOrientation(api, wrapRef);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const page = useDocumentsStore((s) => s.documents.find((d) => d.id === s.activeDocId)?.currentPage ?? 0);
  const docCal = useCalibrationStore((s) => (activeDocId ? s.byDoc[activeDocId] : undefined));
  const units = useSettingsStore((s) => s.settings.units);
  const scalePresetCfg = useSettingsStore((s) => s.settings.scalePresets);
  const presets = visibleScalePresets(scalePresetCfg.hidden, scalePresetCfg.custom);
  const selection = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId]?.selection : undefined));
  const markups = useSceneStore((s) => (activeDocId ? s.scenes[activeDocId]?.markups : undefined));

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
        <span className="pnl-title">Measurements</span>
      </div>
      <div className="pnl-body">
        <section className="pnl-section">
          <div className="pnl-subhead">Page Scale</div>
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
            {showCustom ? "▾ Custom scale (one-off)" : "▸ Custom scale (one-off)"}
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
                ? "Apply the chosen preset scale to the pages selected above"
                : "Apply the current scale to the pages selected above (e.g. after calibrating one page)"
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
        </section>

        <section className="pnl-section">
          <div className="pnl-subhead">Origin</div>
          <p className="pnl-note">
            Where <b>0,0</b> is for typed coordinates, and which way <b>+X</b> runs. One per page, and
            one per Viewport — inside a Viewport only its own origin applies, never the page&apos;s.
            With no origin, an absolute coordinate like <code>20,10</code> is refused rather than
            guessed, and the cursor readout stays in points.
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
          <div className="pnl-btnrow">
            <button className="pnl-btn2" onClick={() => setTool("setorigin")}>
              Set Origin…
            </button>
            <button
              className="pnl-btn2"
              disabled={!cal}
              title={
                cal
                  ? "Put 0,0 at the lower-left corner of the sheet as displayed, with +X along it"
                  : "Calibrate this sheet first — an origin with no scale would place every coordinate at the wrong size"
              }
              onClick={() => originAct("default")}
            >
              Lower Left
            </button>
            <button
              className="pnl-btn2"
              disabled={!pageOrigin}
              title="Remove this page's origin. Typed absolute coordinates are refused again and the readout returns to points. Undoable."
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
                  <div className="pnl-btnrow">
                    <button
                      className="pnl-btn2"
                      title="Put this Viewport's 0,0 at the lower-left corner of ITS OWN rectangle, at its own scale"
                      onClick={() => originAct("default", r.id)}
                    >
                      Lower Left
                    </button>
                    <button
                      className="pnl-btn2"
                      disabled={!r.origin}
                      title="Remove this Viewport's origin. Coordinates inside it are refused again — the page's origin is NOT a fallback here. Undoable."
                      onClick={() => originAct("clear", r.id)}
                    >
                      Clear
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
        </section>

        <section className="pnl-section">
          <div className="pnl-subhead">Measurement Properties</div>
          {!isMeasure || !selMarkup ? (
            <p className="pnl-note">Select a single measurement to edit its Subject and Depth.</p>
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
                    /**
                     * ⚠⚠ **The VALUE is in the key, and that is not decoration.**
                     * These are UNCONTROLLED inputs (`defaultValue`), so React
                     * re-reads the prop only when the element remounts. With a
                     * key of just `${selId}-depth` the box kept showing a number
                     * the model no longer had: setting a Rise/Drop cleared the
                     * depth in the store and **the Depth field went on displaying
                     * it**. The exclusion was correct and invisible, which is
                     * indistinguishable from an exclusion that does not work.
                     * ⚠ Found by `probe-risedrop.mjs`; no unit test can see it,
                     * because the defect is entirely in the re-render.
                     */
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
              {/**
                * §1061 Rise/Drop — the total amount of rise and/or drop, added
                * to the length total, for pipe or conduit running between floors.
                *
                * ⚠ **LINEAR only.** §1061 is about material that runs up or down;
                * there is no reading under which a vertical run adds to a square
                * footage, and `computeMeasurement` refuses it for an area too.
                * The gate is in both places on purpose — a control the engine
                * ignores is worse than no control.
                *
                * ⚠⚠ **Signed, so `min` is NOT 0.** A drop is negative. The Depth
                * field above is `min="0"` because there is no negative thickness;
                * copying that here would refuse half the feature.
                *
                * ⚠ Writes through `setRiseDrop`, which CLEARS the depth §1059 and
                * §1061 each declare it exclusive with. The panel does not enforce
                * that itself — `markup.modify` is on the MCP surface and a client
                * can set either field directly.
                */}
              {LINEAR_TYPES.has(selMarkup.type) && (
                <label className="pnl-field">
                  <span>Rise/Drop</span>
                  <input
                    // ⚠ Value in the key — see the Depth field above.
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
                    <select
                      className="pnl-inp"
                      aria-label="Slope unit"
                      value={selMarkup.slope?.unit ?? "pitch"}
                      onChange={(e) =>
                        // ⚠ CONVERT rather than reset: switching the dropdown is
                        // a change of notation, not of the roof. A 6:12 that
                        // silently became 6° is a 4× material error.
                        commit({
                          slope: convertSlope(
                            selMarkup.slope ?? { unit: "pitch", value: 0 },
                            e.target.value as SlopeUnit,
                          ),
                        })
                      }
                    >
                      {SLOPE_UNITS.map((u) => (
                        <option key={u.id} value={u.id} title={u.hint}>
                          {u.label}
                        </option>
                      ))}
                    </select>
                    <input
                      key={`${selId}-slope`}
                      className="pnl-inp"
                      type="number"
                      step="any"
                      aria-label="Slope value"
                      defaultValue={selMarkup.slope?.value ?? ""}
                      onBlur={(e) => {
                        const unit = selMarkup.slope?.unit ?? "pitch";
                        // ⚠ Clearing commits a FLAT slope rather than
                        // `undefined`: the patch goes through a zod schema, and
                        // whether an explicit undefined survives a strip-unknown
                        // parse is not something to rely on. Flat has multiplier
                        // 1 and `hasSlope` reads it as no slope.
                        if (e.target.value === "")
                          return commit({ slope: { unit, value: 0 } });
                        const next = { unit, value: Number(e.target.value) };
                        // Refuse rather than store a value that makes every
                        // downstream total infinite.
                        if (!isValidSlope(next)) return;
                        commit({ slope: next });
                      }}
                      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                    />
                  </span>
                </label>
              )}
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
                    ? "Remove the region scale this measurement sits in (revert to the page/set scale)"
                    : selScope === "page"
                      ? "Remove this page's scale override (revert to the set scale)"
                      : selScope === "set"
                        ? "Clear the document scale — all measurements become uncalibrated"
                        : "This measurement has no scale to reset"
                }
              >
                Reset scale
              </button>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

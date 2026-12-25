import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { bus, type AppEvents } from "../ipc/bus";
import { useCalibrationStore } from "../state/calibrationStore";
import { useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import {
  calibrationFromReference,
  mergeAxisScale,
  regionContains,
  type ScaleCalibration,
} from "../engine/measure/calibration";
import type { RealUnit } from "../engine/measure/units";
import { newId } from "../engine/scene/markup";
import { Select } from "./common/Select";
import { useModalEscape } from "./useModalEscape";

type Req = AppEvents["calibrate:request"];

/**
 * Which axis this measurement calibrates. `both` = isotropic (one scale).
 * `x`/`y` set ONLY that axis and preserve the other — draw a horizontal
 * reference then a vertical one to build an anisotropic (civil-profile) scale.
 */
type Axis = "both" | "x" | "y";

/** Entry unit: a real unit, or the feet-inches composite entry mode. */
type EntryUnit = RealUnit | "ftin";

const UNIT_OPTIONS: { value: EntryUnit; label: string }[] = [
  { value: "ftin", label: "Feet + inches" },
  { value: "foot", label: "Feet (decimal)" },
  { value: "inch", label: "Inches" },
  { value: "yard", label: "Yards" },
  { value: "mile", label: "Miles" },
  { value: "millimeter", label: "Millimeters" },
  { value: "centimeter", label: "Centimeters" },
  { value: "meter", label: "Meters" },
  { value: "kilometer", label: "Kilometers" },
];

/** Default entry unit from the user's Units settings. */
function defaultUnit(): EntryUnit {
  const u = useSettingsStore.getState().settings.units;
  if (u.system === "metric") return u.metricUnit;
  return u.imperialUnit === "feet-inches" ? "ftin" : u.imperialUnit === "inches" ? "inch" : "foot";
}

/**
 * Calibration dialog (spec §26). Opened by the Set Scale / Region Scale tools via
 * the `calibrate:request` bus event with the two measured canonical points; the
 * user enters that segment's real-world length + unit, and we store the scale at
 * the chosen level (page / whole set / region). Length can be entered as
 * feet + inches (architectural) or a single decimal value in any unit.
 */
type Scope = "page" | "set";

export function CalibrationDialog() {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [req, setReq] = useState<Req | null>(null);
  const [length, setLength] = useState("");
  const [feet, setFeet] = useState("");
  const [inches, setInches] = useState("");
  const [unit, setUnit] = useState<EntryUnit>("foot");
  const [scope, setScope] = useState<Scope>("page");
  const [axis, setAxis] = useState<Axis>("both");

  useEffect(() => {
    return bus.on("calibrate:request", (r) => {
      setReq(r);
      setLength("");
      setFeet("");
      setInches("");
      setUnit(defaultUnit());
      setScope("page");
      setAxis("both");
    });
  }, []);

  // Distance between the two measured points, in PDF points (canonical).
  const pointsDistance = useMemo(() => {
    if (!req) return 0;
    const [a, b] = req.points;
    return Math.hypot(b.x - a.x, b.y - a.y);
  }, [req]);

  const close = () => setReq(null);
  useModalEscape(!!req, close, { capture: true });

  useEffect(() => {
    if (!req) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [req]);

  if (!req) return null;

  // Resolve the entered length to a value + a real unit for calibrationFromReference.
  const ftin = unit === "ftin";
  const realUnit: RealUnit = ftin ? "foot" : unit;
  const value = ftin
    ? (Number(feet) || 0) + (Number(inches) || 0) / 12 // → decimal feet
    : Number(length);
  const valid = Number.isFinite(value) && value > 0 && pointsDistance > 0;

  const isRegion = !!req.regionRect;
  const anisotropic = axis !== "both";
  const axisScale = value / pointsDistance; // entered real units per PDF point

  /** Midpoint of the measured reference line (for finding a region to merge into). */
  const mid = { x: (req.points[0].x + req.points[1].x) / 2, y: (req.points[0].y + req.points[1].y) / 2 };

  /** The calibration in effect at the target page/set scope (preserve the other axis). */
  const currentPageCal = (): ScaleCalibration | undefined => {
    const dc = useCalibrationStore.getState().ofDoc(req.docId);
    return scope === "set" ? dc.default ?? undefined : dc.pages[req.page] ?? dc.default ?? undefined;
  };

  const applyPageOrSet = () => {
    const store = useCalibrationStore.getState();
    const cal =
      axis === "both"
        ? calibrationFromReference(pointsDistance, value, realUnit)
        : mergeAxisScale(currentPageCal(), axis, axisScale, realUnit);
    if (scope === "set") store.setDefault(req.docId, cal);
    else store.setPage(req.docId, req.page, cal);
  };

  const applyRegion = () => {
    const store = useCalibrationStore.getState();
    // An axis-only region measurement merges into the region containing this
    // reference (adding the second axis); otherwise it starts a new region.
    if (anisotropic) {
      const existing = store
        .regionsOnPage(req.docId, req.page)
        .find((r) => regionContains(r, req.page, mid.x, mid.y));
      if (existing) {
        store.updateRegion(req.docId, existing.id, mergeAxisScale(existing.calibration, axis, axisScale, realUnit));
        return;
      }
    }
    const cal =
      axis === "both"
        ? calibrationFromReference(pointsDistance, value, realUnit)
        : mergeAxisScale(undefined, axis, axisScale, realUnit); // isotropic seed on this axis
    store.addRegion(req.docId, { id: newId(), page: req.page, rect: req.regionRect!, calibration: cal });
  };

  const apply = () => {
    if (!valid) return;
    if (isRegion) applyRegion();
    else applyPageOrSet();
    useSceneStore.getState().setActiveTool("select");
    close();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") apply();
    else if (e.key === "Escape") close();
  };

  return (
    <div className="modal-backdrop" onClick={close}>
      <div
        ref={dialogRef}
        className="modal"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={isRegion ? tr("dlg.calib.titleRegion") : tr("dlg.calib.title", { page: req.page + 1 })}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{isRegion ? tr("dlg.calib.titleRegion") : tr("dlg.calib.title", { page: req.page + 1 })}</strong>
        </header>
        <div className="modal-body">
          <p className="hint">
            The line you drew measures <strong>{pointsDistance.toFixed(1)} pt</strong>.
            Enter its real-world length to calibrate {isRegion ? "this region" : "this page"}.
          </p>
          {ftin ? (
            <label className="frow">
              <span>Real length</span>
              <span className="cal-ftin">
                <input
                  type="number"
                  min={0}
                  step="any"
                  autoFocus
                  aria-label="Feet"
                  value={feet}
                  onChange={(e) => setFeet(e.target.value)}
                  onKeyDown={onKey}
                />
                <span className="cal-ftin-sym">ft</span>
                <input
                  type="number"
                  min={0}
                  step="any"
                  aria-label="Inches"
                  value={inches}
                  onChange={(e) => setInches(e.target.value)}
                  onKeyDown={onKey}
                />
                <span className="cal-ftin-sym">in</span>
              </span>
            </label>
          ) : (
            <label className="frow">
              <span>Real length</span>
              <input
                type="number"
                min={0}
                step="any"
                autoFocus
                value={length}
                onChange={(e) => setLength(e.target.value)}
                onKeyDown={onKey}
              />
            </label>
          )}
          <label className="frow">
            <span>Unit</span>
            <Select<EntryUnit> value={unit} ariaLabel="Unit" onChange={setUnit} options={UNIT_OPTIONS} />
          </label>
          <label className="frow">
            <span>Axis</span>
            <Select<Axis>
              value={axis}
              ariaLabel="Axis to calibrate"
              onChange={setAxis}
              options={[
                { value: "both", label: "Both (uniform scale)" },
                { value: "x", label: "Horizontal only" },
                { value: "y", label: "Vertical only" },
              ]}
            />
          </label>
          {anisotropic && (
            <p className="hint">
              Sets the <strong>{axis === "x" ? "horizontal" : "vertical"}</strong> scale only; the
              other axis keeps its current value. Measure a horizontal reference for X and a
              vertical one for Y to build a civil-profile (exaggerated) scale
              {isRegion ? " — the second measurement merges into the same region." : "."}
            </p>
          )}
          {!isRegion && (
            <label className="frow">
              <span>Apply to</span>
              <Select<Scope>
                value={scope}
                ariaLabel="Apply scale to"
                onChange={setScope}
                options={[
                  { value: "page", label: `This page (page ${req.page + 1})` },
                  { value: "set", label: "Whole set (all pages)" },
                ]}
              />
            </label>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={close}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={apply} disabled={!valid}>{tr("dlg.calib.apply")}</button>
        </footer>
      </div>
    </div>
  );
}

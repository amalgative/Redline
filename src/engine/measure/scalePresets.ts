import { calibrationFromReference, type ScaleCalibration } from "./calibration";
import type { RealUnit } from "./units";
import type { CustomScalePreset } from "../settings/schema";

/**
 * Preloaded standard drawing scales (Feature_list "Preset vs Custom"): pick one
 * to set the page/set scale directly, without calibrating — for drawings you
 * trust were plotted to scale. A `ScaleCalibration` maps PDF points → real units
 * (real units per point); these are built from the paper↔real relationship.
 */

const IN = 72; // points per inch
const MM_PER_PT = 25.4 / 72; // millimetres per point

export interface ScalePreset {
  id: string;
  /** Dropdown display (may be verbose, e.g. include "(full size)"). */
  label: string;
  /** Stored on the calibration + shown in the status bar / panel — kept short so
   *  it doesn't overflow the status bar. Defaults to `label`. */
  name: string;
  group: "Architectural" | "Engineering" | "Metric" | "Custom";
  cal: ScaleCalibration;
}

/** Architectural: `paperIn` inches on paper = 1 foot real. */
function arch(label: string, paperIn: number, name = label): ScalePreset {
  return { id: `arch:${label}`, label, name, group: "Architectural", cal: calibrationFromReference(paperIn * IN, 1, "foot", name) };
}
/** Engineering: 1 inch on paper = `feet` real. */
function eng(label: string, feet: number): ScalePreset {
  return { id: `eng:${label}`, label, name: label, group: "Engineering", cal: calibrationFromReference(IN, feet, "foot", label) };
}
/** Metric ratio 1:`n` — 1 unit on paper = n units real (unit-agnostic; stored mm). */
function metric(n: number): ScalePreset {
  const label = `1:${n}`;
  return { id: `metric:${n}`, label, name: label, group: "Metric", cal: calibrationFromReference(1, n * MM_PER_PT, "millimeter", label) };
}

export const SCALE_PRESETS: ScalePreset[] = [
  // Architectural — every preset is available regardless of the document units.
  arch('1/32" = 1\'-0"', 1 / 32),
  arch('1/16" = 1\'-0"', 1 / 16),
  arch('3/32" = 1\'-0"', 3 / 32),
  arch('1/8" = 1\'-0"', 1 / 8),
  arch('3/16" = 1\'-0"', 3 / 16),
  arch('1/4" = 1\'-0"', 1 / 4),
  arch('3/8" = 1\'-0"', 3 / 8),
  arch('1/2" = 1\'-0"', 1 / 2),
  arch('3/4" = 1\'-0"', 3 / 4),
  arch('1" = 1\'-0"', 1),
  arch('1-1/2" = 1\'-0"', 1.5),
  arch('3" = 1\'-0"', 3),
  arch('6" = 1\'-0"', 6),
  arch('1" = 1" (full size)', 12, '1" = 1"'),
  // Engineering — 1 inch on paper = N feet real.
  eng("1\" = 1'", 1),
  eng("1\" = 5'", 5),
  eng("1\" = 10'", 10),
  eng("1\" = 20'", 20),
  eng("1\" = 30'", 30),
  eng("1\" = 40'", 40),
  eng("1\" = 50'", 50),
  eng("1\" = 60'", 60),
  eng("1\" = 80'", 80),
  eng("1\" = 100'", 100),
  eng("1\" = 200'", 200),
  eng("1\" = 500'", 500),
  // Metric — ratio 1:n (1 unit on paper = n units real).
  metric(1),
  metric(2),
  metric(5),
  metric(10),
  metric(15),
  metric(20),
  metric(25),
  metric(30),
  metric(40),
  metric(50),
  metric(75),
  metric(100),
  metric(125),
  metric(150),
  metric(200),
  metric(250),
  metric(500),
  metric(1000),
  metric(1250),
  metric(2500),
];

/** The preset groups in display order (user scales list last, under "My scales"). */
export const SCALE_GROUPS = ["Architectural", "Engineering", "Metric"] as const;

/** Paper-side units the "(A) = (B)" custom entry accepts, with points-per-unit. */
export const PAPER_UNITS: { value: string; label: string; pt: number }[] = [
  { value: "inch", label: "in", pt: IN },
  { value: "millimeter", label: "mm", pt: IN / 25.4 },
  { value: "centimeter", label: "cm", pt: (IN / 25.4) * 10 },
  { value: "point", label: "pt", pt: 1 },
];

/**
 * Build a scale from a "(paper) = (real)" definition — e.g. 1 in = 4 ft, or
 * 1/4 in = 1 ft. `paperUnit` is a PAPER_UNITS value; `realUnit` a RealUnit.
 * Isotropic (same X/Y). Used by the custom-scale entry and saved custom presets.
 */
export function scaleFromDefinition(
  paperValue: number,
  paperUnit: string,
  realValue: number,
  realUnit: RealUnit,
  name?: string,
): ScaleCalibration | null {
  const ppu = PAPER_UNITS.find((u) => u.value === paperUnit)?.pt;
  if (!ppu || !(paperValue > 0) || !(realValue > 0)) return null;
  return calibrationFromReference(paperValue * ppu, realValue, realUnit, name);
}

/** A saved custom scale (settings) as a dropdown-ready preset in the "My scales" group. */
export function customToPreset(c: CustomScalePreset): ScalePreset {
  const cal: ScaleCalibration = {
    name: c.name,
    scaleX: c.scaleX,
    scaleY: c.scaleY,
    isAnisotropic: c.isAnisotropic,
    unit: c.unit as RealUnit,
  };
  return { id: `custom:${c.id}`, label: c.name, name: c.name, group: "Custom", cal };
}

/**
 * The presets to show in the Measurements dropdown: built-ins minus the ones the
 * user hid, plus their saved custom scales. Grouped Architectural → Engineering →
 * Metric → (My scales).
 */
export function visibleScalePresets(hidden: string[], custom: CustomScalePreset[]): ScalePreset[] {
  const hide = new Set(hidden);
  return [...SCALE_PRESETS.filter((p) => !hide.has(p.id)), ...custom.map(customToPreset)];
}

/** The preset whose stored name matches a calibration (for showing the current pick). */
export function presetForCal(cal: ScaleCalibration | null | undefined): ScalePreset | undefined {
  return cal?.name ? SCALE_PRESETS.find((p) => p.name === cal.name) : undefined;
}

import type { Markup } from "../scene/markup";

/**
 * §1061 Rise/Drop, and its exclusion with §1059 Depth.
 *
 * ## ⚠⚠ Why this is a module and not two lines in a properties bar
 *
 * The two fields are **mutually exclusive** — the spec says so twice, once in
 * each direction — and an exclusion enforced at the UI is an exclusion that
 * holds only where somebody remembered it. `markup.modify` is a conductor
 * action on the MCP surface, so an AI client can set `depth` on a markup that
 * already carries a rise, and the properties bar would then show both with the
 * measurement quietly counting one of them. Rule 63: put the decision in a pure
 * module, or it cannot be tested at all.
 */

/** The patch that sets a rise/drop — and clears the depth it excludes. */
export function setRiseDrop(value: number | null): { riseDrop?: number; depth?: number } {
  // ⚠ `undefined` REMOVES the field. A rise of 0 is not a rise, and storing it
  // would make "has a rise/drop" true for a markup that has none.
  if (value == null || value === 0) return { riseDrop: undefined };
  return { riseDrop: value, depth: undefined };
}

/** The patch that sets a depth — and clears the rise/drop it excludes. */
export function setDepth(value: number | null): { depth?: number; riseDrop?: number } {
  if (value == null || value === 0) return { depth: undefined };
  return { depth: value, riseDrop: undefined };
}

/**
 * How much §1061 adds to a length measurement.
 *
 * ⚠⚠ **Only when the measurement is CALIBRATED.** The value is a real-world
 * quantity in the markup's own length unit; an uncalibrated length is in raw
 * canvas points. Adding one to the other would produce a number that is neither
 * — silently, and on a takeoff that reaches a bid. An uncalibrated markup
 * contributes 0 and the field is still stored, so calibrating the sheet later
 * makes it count without the user re-entering anything.
 */
export function riseDropAddend(m: Markup, calibrated: boolean): number {
  if (!calibrated) return 0;
  const v = (m as { riseDrop?: number }).riseDrop;
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

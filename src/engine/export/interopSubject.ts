import type { Markup } from "../scene/markup";

/**
 * Revu's own tool name for each of our markup types — `spec_interop.md` §5.3.
 *
 * Revu's `/Subj` carries the **tool identity** ("Cloud+", "Area Measurement")
 * as well as being the user-editable Subject column. That is compatible with our
 * model, which writes `m.subject` there — **except when the user never set one**,
 * where we exported `/Subj ()` and the markup lost its tool identity in Revu's
 * Markups List. Every markup drawn here and sent out is that case.
 *
 * ⚠⚠ **DO NOT BUILD THIS FROM §3's CENSUS BY FREQUENCY — §5.3 says "the census
 * in §3 is the mapping table" and that is a trap.** The census counts what the
 * fixture CONTAINS, and several distinct Revu tools collapse onto one of our
 * types, so the most frequent `/Subj` for a type is often another tool's name.
 * Measured from the fixture on 2026-07-31:
 *
 * ```
 *   callout   "Cloud+"×4  "Callout"×1        ← frequency says Cloud+. Wrong.
 *   length    "Dimension"×2  "Length Measurement"×1   ← frequency says Dimension. Wrong.
 *   pen       "Highlight"×1  "Pen"×1         ← a tie between two different tools
 *   polygon   "Polygon"×6 "Cloud+"×2 "Radius Measurement"×2 "Revision Callout"×1 …
 *   ellipse   "Ellipse"×3 "Arc"×1 "Diameter Measurement"×1 "Contractor"×1 …
 *   text      "Text Box"×12 "FreeText"×2 "Keynote"×1 …
 * ```
 *
 * The right answer is **what our tool IS in Revu's vocabulary**, which the
 * measurement informs but does not decide. A cloud-framed callout imports as our
 * `callout`; that does not make a new callout a "Cloud+".
 *
 * ⚠ Types with NO representative in the fixture are deliberately absent rather
 * than guessed — §10's rule is that we do not invent Revu's names. They keep
 * today's behaviour (an empty `/Subj`) until a fixture proves the name.
 */
export const INTEROP_SUBJECT: Partial<Record<Markup["type"], string>> = {
  // Unambiguous in the fixture: one tool, one name.
  rectangle: "Rectangle",
  line: "Line",
  arrow: "Arrow",
  polyline: "PolyLine",
  polygon: "Polygon",
  note: "Note",
  flag: "Flag",
  area: "Area Measurement",
  polylength: "Polylength Measurement",
  count: "Count Measurement",
  // ⚠ Dominant AND correct — the other subjects on these types are different
  // Revu tools that degrade into ours on import (Arc, Diameter Measurement and
  // three tool-chest stamps all arrive as `ellipse`).
  ellipse: "Ellipse",
  text: "Text Box",
  // ⚠ NOT the dominant subject. "Cloud+" outnumbers "Callout" 4:1 in the
  // fixture because a cloud-framed callout imports as our `callout` — but a
  // callout drawn here is a Callout.
  callout: "Callout",
  // ⚠ NOT the dominant subject either, and a tie in any case: Revu's Highlight
  // tool imports as our `pen`. A pen drawn here is a Pen.
  pen: "Pen",
  // ⚠ NOT "Dimension", which outnumbers it 2:1 — Revu's Dimension tool imports
  // into our `length` family. A length measurement drawn here is a Length
  // Measurement.
  length: "Length Measurement",
  // ⚠ INFERRED, and the one entry that is: "Dimension" is measured in the
  // fixture as a real Revu tool name, but it arrives as our `length`, so no
  // fixture markup is a `lengthdim`. Our lengthdim IS Revu's Dimension tool;
  // if that proves wrong, this is the line to change.
  lengthdim: "Dimension",
  // ⚠ Also measured as a real Revu tool name, though the fixture's one Arc
  // imports as an `ellipse` (we flatten it) and its one Highlight as a `pen`.
  arc: "Arc",
  highlight: "Highlight",
  // ⚠ ABSENT ON PURPOSE — no representative in the fixture, so no name to copy:
  // `redaction`, `symbol`, `image`. §10: we do not invent Revu's names.
};

/**
 * What to write in `/Subj`: the user's Subject if they set one, else our tool's
 * Revu name, else empty.
 *
 * ⚠ The user's value always wins. `/Subj` is an editable column, and silently
 * replacing what someone typed with a tool name would be a worse bug than the
 * one this fixes.
 */
export function interopSubject(m: Markup): string {
  return m.subject || INTEROP_SUBJECT[m.type] || "";
}

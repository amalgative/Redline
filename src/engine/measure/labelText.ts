import { resolveCalibration, type DocCalibration } from "./calibration";
import { measureAnchor, measurementLabel, segmentLabels } from "./measurement";
import type { Units } from "../settings/schema";
import type { Markup } from "../scene/markup";

/**
 * What a measurement markup's label SAYS — the value, and a Multi-Length's
 * per-segment lengths.
 *
 * ⚠⚠ **Extracted from `Viewport.tsx` so the flatten bake says the same thing the
 * screen does.** Four rules decide the text and every one of them is a product
 * decision rather than a formatting detail: a manual dimension shows the user's
 * own words instead of a computed length; a Multi-Length can suppress its total;
 * segment labels are opt-in; and the scale is resolved at the markup's own
 * anchor through the region → page → document cascade, so a viewport detail
 * drawn at its own scale reads at that scale. A second copy of those four in the
 * exporter is how a flattened sheet ends up carrying a number the author never
 * saw — which is the one failure a takeoff cannot have.
 *
 * ⚠ Nothing here reads a store or the clock. The caller supplies the document's
 * calibration and the display units, exactly as `exportAnnotatedPdf` does for
 * the §141 legend.
 */

export interface MeasureLabelText {
  /** The dimension value, or undefined when this markup shows none. */
  value?: string;
  /** Per-segment lengths for a Multi-Length that opted into showing them. */
  segments?: string[];
}

/**
 * The label text for one markup, or null when it carries no measurement at all.
 *
 * ⚠ Null and `{}` are different answers and callers should keep them apart: null
 * is "this is not a measurement", `{}` is "it is one, and it shows nothing" —
 * a Multi-Length with `showTotalLabel: false` and no segment labels.
 */
export function measureLabelText(
  m: Markup,
  calibration: DocCalibration | null | undefined,
  units: Units,
): MeasureLabelText | null {
  const anchor = measureAnchor(m);
  if (!anchor) return null;
  const cal = resolveCalibration(calibration, m.page, anchor);

  const out: MeasureLabelText = {};
  // Recomputed from the live calibration — never a stored value, so it cannot
  // go stale against a sheet that was recalibrated after the mark was drawn.
  out.value = measurementLabel(m, cal, units) ?? undefined;
  // A manual (annotation) dimension shows the author's text in place of a
  // computed length; an empty one shows nothing rather than falling back to the
  // number they chose to override.
  if (m.type === "lengthdim" && m.manual) out.value = m.manualText || undefined;
  // Per-segment lengths are a multi-segment idea, and stay opt-in.
  if (m.type === "polylength" && m.showSegmentLabels) {
    out.segments = segmentLabels(m, cal, units) ?? undefined;
  }
  /**
   * §952 **Show Caption** — applies to EVERY measurement type, and is LAST so it
   * composes over the manual-dimension rule above: a caption switched off shows
   * nothing, not the author's override text.
   *
   * ⚠⚠ **This used to sit inside the `polylength` branch**, so `showTotalLabel`
   * was honoured on one of the ten measurement types. That was not merely a
   * missing toggle: `/Cap` is Revu's own "show the caption" key, `annotDicts.ts`
   * maps it to this field and `pdfAnnotImport.ts` reads it in the shared
   * `common` block — so a Revu area with the caption turned off imported as
   * `showTotalLabel: false` and then **drew the label anyway**, showing a number
   * the source document deliberately hid. Both exporters were already writing
   * the field back; only the reader of it was type-gated. Fixed 2026-08-06.
   *
   * ⚠ `=== false`, not falsy: absent is the historical default and must keep
   * showing, or every measurement saved before the field existed goes blank.
   *
   * ⚠ Segments deliberately SURVIVE this. `{}` with segments is the documented
   * "a measurement showing no total"; blanking those too would delete the only
   * numbers such a markup displays.
   */
  if (m.showTotalLabel === false) out.value = undefined;
  return out;
}

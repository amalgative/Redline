import type { PlotText } from "./plotHost";
import { Toggle } from "./Toggle";
import { Fieldset } from "./Fieldset";
import { CENTERED, type PlotPlacement } from "./plotCamera";

/**
 * The **Plot offset** group, as other CAD programs name it — PORTABLE (decided
 * 2026-08-12).
 *
 * ⚠⚠ **Draft centred every plot, hard-coded, until this existed**, and
 * `plotPdf.ts` argued for it at length. What it argued was that a CORNER is the
 * one placement that reads as a mistake rather than a decision — which is an
 * argument for centring being the DEFAULT, not for it being the only option. A
 * binding edge and a plotter's unprintable margin are both real, and both need
 * the plot moved.
 *
 * ⚠⚠ **Center and the offsets are EXCLUSIVE, as in other CAD programs.** With
 * Center on, the boxes are disabled and show the offset that centring produces;
 * with it off, they are the offset. Allowing both would put two answers to one
 * question on screen, each looking authoritative.
 *
 * ⚠ **The refusal is RENDERED here and DECIDED in `plotDialogModel`**, the same
 * rule `PlotScaleControls` follows: a component that worked out whether the plot
 * still fits would be a second place that knows.
 */
export function PlotOffsetControls({
  id,
  placement,
  onPlacement,
  centeredOffset,
  unit,
  refusal,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  placement: PlotPlacement;
  onPlacement: (next: PlotPlacement) => void;
  /**
   * The offset centring actually produces, for the disabled boxes to show.
   *
   * ⚠ **Supplied, not computed here.** It is `sheetOriginOnPage`'s answer, and
   * a component deriving its own would be a second copy of the placement rule —
   * the seam that painted a blank page once already. `null` when the host
   * cannot say yet, and the boxes then read empty rather than zero, because
   * zero is a real offset and "unknown" is not.
   */
  centeredOffset: { x: number; y: number } | null;
  /** The sheet's own unit, named — inches and millimetres are both real here. */
  unit: string;
  /** Why this offset cannot be plotted, from `plotOffsetProblem`. */
  refusal: string | null;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  const shown = placement.centered ? centeredOffset : { x: placement.offsetX, y: placement.offsetY };
  const box = (axis: "x" | "y") => (
    <label className="frow" style={{ marginTop: 6 }}>
      <span>{axis === "x" ? text.offsetXLabel : text.offsetYLabel}</span>
      <input
        aria-label={axis === "x" ? text.plotOffsetX : text.plotOffsetY}
        type="number"
        step={0.125}
        disabled={placement.centered}
        title={
          placement.centered
            ? text.centringDecidesOffset
            : axis === "x"
              ? text.fromLeftEdge(unit)
              : text.fromBottomEdge(unit)
        }
        value={shown === null ? "" : round(axis === "x" ? shown.x : shown.y)}
        /**
         * ⚠ **`Number("")` is 0, and 0 is a real offset** — so an empty box
         * while a drafter retypes would snap the plot to the corner and then
         * back. `NaN` is carried through instead and `plotOffsetProblem` says
         * so; `sheetOriginOnPage` treats it as no offset rather than placing
         * the sheet nowhere, which is a blank page with no error anywhere.
         */
        onChange={(e) => {
          const n = e.target.value === "" ? Number.NaN : Number(e.target.value);
          onPlacement({ ...placement, [axis === "x" ? "offsetX" : "offsetY"]: n });
        }}
        style={{ width: 90 }}
      />
      <span className="hint" style={{ marginLeft: 6 }}>
        {unit}
      </span>
    </label>
  );

  return (
    <Fieldset {...(id ? { id } : {})} title={text.plotOffset}>
      {/*
        ⚠ A TOGGLE rather than the usual CAD checkbox, on the project's standing
        rule (a toggle rather than a checkbox wherever one is possible) and by its
        own test: text.centerThePlot is a MODE the placement is in, not an
        item being included in the plot.
      */}
      <Toggle
        label={text.centerThePlot}
        ariaLabel={text.centerThePlot}
        checked={placement.centered}
        title={text.centerThePlotHint}
        onChange={(next) =>
          /**
           * ⚠ **Switching Center OFF keeps the centred numbers**, so the plot
           * does not jump to the corner the moment the toggle is touched. The
           * drafter is then adjusting from where it already was, which is what
           * they can see and what they meant.
           */
          onPlacement(
            next
              ? CENTERED
              : {
                  centered: false,
                  offsetX: centeredOffset?.x ?? 0,
                  offsetY: centeredOffset?.y ?? 0,
                },
          )
        }
      />
      {box("x")}
      {box("y")}
      <p className="hint">
        {placement.centered ? text.centredOnPaper : text.measuredFromCorner(unit)}
      </p>
      {refusal && (
        <p className="hint" style={{ color: "var(--error, #d67a8c)" }}>
          {refusal}
        </p>
      )}
    </Fieldset>
  );
}

/** Offsets read as offsets rather than as floating-point noise. */
const round = (n: number): number | string =>
  Number.isFinite(n) ? Math.round(n * 1000) / 1000 : "";

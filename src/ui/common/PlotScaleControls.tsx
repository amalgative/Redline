import type { PlotText } from "./plotHost";
import { Select } from "./Select";
import { Toggle } from "./Toggle";
import { Fieldset } from "./Fieldset";
import { DEFAULT_SCALE_MODE, type ScaleMode } from "./plotDialogModel";

/**
 * The **Paper size** and **Plot scale** groups of a plot dialog — PORTABLE.
 *
 * ⚠⚠ **The first slice of the plot surface to leave Draft**, and deliberately
 * the slice carrying the safety-critical decision. Nothing here knows what a
 * Drawing, a Layout or a PDF is: the paper sizes arrive as names, the refusal
 * arrives as a sentence, and what the two controls mean is entirely in
 * `plotDialogModel`. `portable.test.ts` keeps that true.
 *
 * ⚠ **The refusal is RENDERED here and DECIDED elsewhere.** A component that
 * worked out whether a sheet fits would be a second place that knows, and the
 * two would disagree the first time either changed.
 *
 * ⚠ **Two groups, in the order and with the names other CAD programs use**
 * (decided 2026-08-12). A drafter coming from another CAD program reaches for
 * "Paper size" and then "Plot scale", in that order, above "Plot area" and
 * below "Printer/plotter".
 */
export function PlotPaperControls({
  id,
  paperNames,
  paperName,
  onPaperName,
  onScaleMode,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  /** The papers the host offers, in the order it offers them. */
  paperNames: readonly string[];
  /** ⚠ `undefined` is "the sheet is the paper", which must stay the default. */
  paperName: string | undefined;
  onPaperName: (name: string | undefined) => void;
  onScaleMode: (mode: ScaleMode) => void;
  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  return (
      <Fieldset {...(id ? { id } : {})} title={text.paperSize}>
        <Select
          ariaLabel={text.paperToPlotOnto}
          value={paperName ?? ""}
          options={[
            { value: "", label: text.sheetItselfActualSize },
            ...paperNames.map((name) => ({ value: name, label: name })),
          ]}
          onChange={(name: string) => {
            onPaperName(name || undefined);
            /**
             * ⚠ **Back to the sheet is back to ACTUAL SIZE.** A "fit" left behind
             * would keep rescaling a sheet onto its own paper — which sounds like
             * a factor of 1 and, with a plot window set, is not one at all.
             */
            if (!name) onScaleMode(DEFAULT_SCALE_MODE);
          }}
        />
      </Fieldset>
  );
}

/**
 * The **Plot scale** group, which sits BELOW Plot area in the usual CAD dialog —
 * hence a component of its own rather than one that renders both.
 */
export function PlotScaleControls({
  id,
  paperName,
  scaleMode,
  onScaleMode,
  refusal,
  scaleLineweights = false,
  onScaleLineweights,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  /** ⚠ Only to know whether there is another paper to fit TO. */
  paperName: string | undefined;
  scaleMode: ScaleMode;
  onScaleMode: (mode: ScaleMode) => void;
  /** Why this cannot be plotted as asked, from `outputScaleProblem`. */
  refusal: string | null;
  /**
   * §13.1's "Scale lineweights" (added 2026-08-12 — other CAD programs have it
   * in this group, which is why it is here and not in Plot options).
   *
   * ⚠ Optional so a host that has not wired it renders exactly what it did.
   */
  scaleLineweights?: boolean;
  onScaleLineweights?: (next: boolean) => void;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  // ⚠ At actual size this multiplies by one, so the control is shown DISABLED
  // with its reason rather than hidden: a drafter who cannot find it wonders
  // whether Draft has it, and one who sees it greyed out learns when it applies.
  const scaling = scaleMode.kind !== "actual";
  return (
      <Fieldset {...(id ? { id } : {})} title={text.plotScale}>
        {/*
          ⚠ **A TOGGLE, not the usual CAD checkbox** — the project's standing
          rule (a toggle rather than a checkbox wherever one is possible), and the
          right one here by its own test: text.fitToPaper is a MODE the plot is
          in, not an item being included in it.

          ⚠ **Always shown, and DISABLED with its reason when the page is the
          sheet.** Hiding it made the group appear and vanish; offering it would
          be offering to fit something to itself. A control that says why it
          cannot be used teaches what it is for.
        */}
        <Toggle
          label={text.fitToPaper}
          ariaLabel={text.fitToPaper}
          checked={scaleMode.kind === "fit"}
          disabled={!paperName}
          title={
            paperName ? text.fitToPaperHint : text.noOtherPaperToFitTo
          }
          {...(paperName ? {} : { note: text.choosePaperFirst })}
          onChange={(next) => onScaleMode(next ? { kind: "fit" } : DEFAULT_SCALE_MODE)}
        />
        {/*
          ⚠⚠ **The words, beside the toggle rather than instead of it.** `1:1`
          in the header is the figure; this is what the figure MEANS, and a
          drafter about to measure off the print needs both.
        */}
        <p className="hint">
          {scaleMode.kind === "fit" ? text.scaledToFillPaper : text.actualSizeRuler}
        </p>
        {onScaleLineweights && (
          <>
            <Toggle
              label={text.scaleLineweights}
              ariaLabel={text.scaleLineweights}
              checked={scaleLineweights}
              disabled={!scaling}
              title={
                scaling ? text.scaleLineweightsHint : text.nothingToScaleHint
              }
              {...(scaling ? {} : { note: text.noEffectAtActualSize })}
              onChange={onScaleLineweights}
            />
            {/*
              ⚠⚠ **The warning is on the ON state, and it is the reason this
              defaults to off.** A lineweight is the one quantity on a drawing
              that means something absolute — 0.25 mm is a property line and
              0.50 mm is a wall — so a set someone reads weights off is a set
              this must not have touched.
            */}
            <p className="hint">
              {scaleLineweights && scaling ? text.lineweightsNotTrue : text.lineweightsTrueWidth}
            </p>
          </>
        )}
        {refusal && (
          <p className="hint" style={{ color: "var(--error, #d67a8c)" }}>
            {refusal}
          </p>
        )}
      </Fieldset>
  );
}

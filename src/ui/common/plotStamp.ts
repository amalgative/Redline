/**
 * §13.1a's PLOT STAMP — what a sheet says about itself once it is off the
 * screen (added 2026-08-14).
 *
 * A stamp answers the question somebody asks holding a print two weeks later:
 * *which drawing is this, which sheet, and when was it run?* The plot stamp
 * other CAD programs offer is the same idea; a check print with no stamp and a
 * check print from a month ago look identical, which is how the wrong one gets
 * built from.
 *
 * ⚠⚠ **IT IS DRAWN ON THE PAGE, AND IT MAY NEVER TOUCH THE PLOT.** The
 * constraint that outranks every feature on this surface is that actual size is
 * dimensionally exact (`PLOT_SESSION_PROMPT.md`): a stamp that shrank the sheet
 * to make room for itself would rescale every print in the office and still
 * look right. So this contributes NOTHING to the composition — no page size, no
 * output scale, no origin, no clip. It is ink laid over paper after the sheet
 * has been placed.
 *
 * ⚠⚠ **WHERE THAT RULE IS ACTUALLY HELD, stated precisely because this file is
 * read in more than one repository.** Draft has `plotStamp.test.ts` and asserts
 * it directly. Redline has no such test: it gets the rule TRANSITIVELY, because
 * `plotDrift` pins these bytes to Draft's and Draft's suite runs against them.
 *
 * ⛔ **That chain has a gap, and naming it is the point.** It holds only while
 * Draft is checked out beside Redline — `plotDrift` SKIPS otherwise, and a skip
 * is not a pass — and only while somebody runs Draft's suite. **In a bare
 * Redline clone nothing enforces this rule at all.** A second copy of the test
 * would not close that either; it would re-prove, in 149 lines, a fact the
 * byte-identity pin already gives. The honest fix is to know the gap is there.
 *
 * ⚠ This sentence used to say the rule was held *"as its own assertion rather
 * than as a hope"*, full stop — which was true in Draft and false in Redline,
 * where it was exactly a hope. **A byte-identity gate makes a comment as shared
 * as the code, and the repo that can SEE the falsehood is the one forbidden to
 * fix it.** Raised by the Redline session, 2026-08-28.
 *
 * ⚠ **Portable, and pure.** No React, no engine types, no `Date`. Both the PDF
 * writer and the preview compose their own primitives from `stampText` and
 * `stampPlacement` — one answer, two sinks, which is this surface's whole
 * pattern and the reason the picture and the file cannot disagree about what a
 * sheet will say.
 */

/** Which corner of the PAGE the stamp sits in. */
export type StampCorner = "bottom-left" | "bottom-right" | "top-left" | "top-right";

/**
 * What a stamp says and where, saved with a page setup.
 *
 * ⚠ **Every field OPTIONAL and every default OFF**, so a `.amdr` written before
 * stamps existed reads as "no stamp" and issues byte-identically. The same rule
 * `placement`, `scaleLineweights` and `window` each follow in `PlotSettings`.
 */
export interface PlotStamp {
  readonly enabled?: boolean;
  readonly drawingName?: boolean;
  readonly layoutName?: boolean;
  readonly date?: boolean;
  readonly login?: boolean;
  readonly paperSize?: boolean;
  readonly plotScale?: boolean;
  readonly corner?: StampCorner;
  /** Text height in PAPER units. Absent takes `DEFAULT_STAMP_HEIGHT`. */
  readonly height?: number;
  /** Clearance from the page edges, in PAPER units. */
  readonly margin?: number;
}

/**
 * ⚠ In PAPER units, so it is a physical size on the print rather than a
 * fraction of a page — 1/8" is legible on ARCH-A and on ARCH-E alike, where an
 * eightieth of the height would be a smudge on one and a headline on the other.
 * The number is inches-flavoured because `pointsPerPaperUnit` is; a millimetre
 * drawing states its own in its own units, exactly as `textHeight` does.
 */
export const DEFAULT_STAMP_HEIGHT = 0.125;
/**
 * Clearance from the page edge.
 *
 * ⚠ **3/8", chosen against the hardware rather than for the look.** Consumer
 * laser and inkjet printers commonly refuse to mark within about a quarter inch
 * of the paper, and a stamp anchored AT that limit puts its baseline on the
 * boundary with its descenders past it — so the date would come out shaved on
 * the machines most likely to be used for a check print. The extra eighth is
 * the whole of the reason.
 *
 * ⚠ **UNVERIFIED against a specific printer**, and stated so rather than
 * asserted: the figure is the usual published margin, not something measured
 * here. `plotActualSize`'s own note applies — this repo has a printed sheet for
 * the scale and none for the margins. It is a setting, so a machine that
 * disagrees can be told.
 */
export const DEFAULT_STAMP_MARGIN = 0.375;

/**
 * The strings the HOST supplies. Every one already formatted.
 *
 * ⚠⚠ **The DATE arrives as text and is never computed here**, which is not
 * squeamishness about locales: a stamp built from `new Date()` inside the
 * composer cannot be tested, and a plot surface whose output changes every time
 * it runs has no fixture. The host formats it and passes it in.
 * ⚠⚠ **This sentence used to close by citing `describeJob` as the precedent for
 * that split, and there is no `describeJob` in Draft, the Editor or Manage** —
 * a REASON resting on an authority that has never existed anywhere. The reason
 * above stands on its own and needs no precedent: the argument is testability,
 * and it is stated in full.
 *
 * ⚠ A field the host cannot answer is an EMPTY STRING and is dropped, not
 * printed as a blank or as `undefined`. A stamp reading `Plotted by:` with
 * nothing after it says less than one that does not mention it.
 */
export interface PlotStampValues {
  readonly drawingName?: string;
  readonly layoutName?: string;
  readonly date?: string;
  readonly login?: string;
  readonly paperSize?: string;
  readonly plotScale?: string;
}

/**
 * What the stamp reads, or "" when it has nothing to say.
 *
 * ⚠ **The ORDER is fixed here and is not the config's**, because a stamp is
 * read at a glance and the eye learns where the sheet name is. Other CAD
 * programs fix it for the same reason.
 */
export function stampText(stamp: PlotStamp, values: PlotStampValues): string {
  if (!stamp.enabled) return "";
  const parts: string[] = [];
  const take = (on: boolean | undefined, v: string | undefined) => {
    if (on && v && v.trim()) parts.push(v.trim());
  };
  take(stamp.drawingName, values.drawingName);
  take(stamp.layoutName, values.layoutName);
  take(stamp.paperSize, values.paperSize);
  take(stamp.plotScale, values.plotScale);
  take(stamp.date, values.date);
  take(stamp.login, values.login);
  // ⚠ An en dash with spaces, so a filename containing a hyphen does not read as
  // two fields — which is most drawing names in an office that numbers sheets.
  return parts.join(" — ");
}

/** Where a stamp's anchor sits, in PAGE coordinates and paper units. */
export interface StampPlacement {
  readonly x: number;
  readonly y: number;
  /** How the text hangs off that anchor. */
  readonly hAlign: "left" | "right";
  readonly vAlign: "top" | "bottom";
  readonly height: number;
}

/**
 * The stamp's anchor for a page of `pageWidth` × `pageHeight` PAPER units.
 *
 * ⚠⚠ **ANCHORED AT THE CORNER IT NAMES, never centred and measured back.** The
 * text's own length is a font question the sinks answer differently — pdf-lib
 * measures a real face and the canvas measures whatever the webview resolved —
 * so a position derived from a WIDTH would put the stamp in two places. Hanging
 * it off the corner means the only shared number is the corner, and each sink's
 * own measurement moves only the end that runs inward.
 *
 * ⚠ The Y convention is the PLOT's, not the screen's: up is positive, as it is
 * everywhere else on paper. `vAlign` is what the sink flips if it needs to.
 */
export function stampPlacement(
  stamp: PlotStamp,
  pageWidth: number,
  pageHeight: number,
): StampPlacement {
  const margin = stamp.margin ?? DEFAULT_STAMP_MARGIN;
  const corner = stamp.corner ?? "bottom-left";
  const right = corner === "bottom-right" || corner === "top-right";
  const top = corner === "top-left" || corner === "top-right";
  return {
    x: right ? pageWidth - margin : margin,
    y: top ? pageHeight - margin : margin,
    hAlign: right ? "right" : "left",
    vAlign: top ? "top" : "bottom",
    height: stamp.height ?? DEFAULT_STAMP_HEIGHT,
  };
}

/**
 * Whether this stamp will put anything on the paper.
 *
 * ⚠ **`enabled` alone is not the question**, and this exists because the two
 * come apart in the one case a drafter will actually hit: switching the stamp on
 * and then unticking every field. That must plot a clean sheet, not an empty
 * anchor — and the dialog needs the same answer to say so before the paper is
 * committed.
 */
export const stampWillPrint = (stamp: PlotStamp, values: PlotStampValues): boolean =>
  stampText(stamp, values).length > 0;

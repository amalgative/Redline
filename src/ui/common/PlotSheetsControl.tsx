import type { PlotText } from "./plotHost";
import { parsePageRange } from "./plotDialogModel";
import { Fieldset } from "./Fieldset";

/**
 * WHICH sheets — one, or a set like `1-3,7,12-`. PORTABLE.
 *
 * ⚠⚠ **The rule is `parsePageRange`'s and not this component's.** An off-by-one
 * here prints the wrong sheet and nobody finds out until it is on paper, in
 * somebody's hand — which is why that rule was written as a pure function with
 * its own tests before any dialog existed. This renders what it decides.
 *
 * ⚠ **Empty means EVERY sheet**, which is what a blank range box means to
 * everyone who has ever used one, and what the model already says.
 */
export function PlotSheetsControl({
  id,
  total,
  range,
  onRange,
  sheetNames,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  /** How many sheets the drawing has, in the order the host lists them. */
  total: number;
  range: string;
  onRange: (text: string) => void;
  /** Names in the same order, so the resolved set can be read back. */
  sheetNames: readonly string[];  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  const parsed = parsePageRange(range, total, text);
  const chosen = "pages" in parsed ? parsed.pages : [];

  return (
    <Fieldset {...(id ? { id } : {})} title={text.sheetsTitle}>
      <label className="frow">
        <span>{text.sheetsToPlotLabel}</span>
        <input
          aria-label={text.sheetsToPlot}
          placeholder={text.all}
          title={text.sheetRangeHint}
          value={range}
          onChange={(e) => onRange(e.target.value)}
          style={{ width: 120 }}
        />
      </label>

      {"error" in parsed ? (
        <p className="hint" style={{ color: "var(--error, #d67a8c)" }}>
          {parsed.error}
        </p>
      ) : (
        /*
          ⚠ **The NAMES, not the count.** "4 sheets" is a number a drafter has
          to trust; "A-101, A-102, A-501" is one they can check against the tabs
          in front of them — and checking is the whole point of a preflight.
        */
        <p className="hint">
          {chosen.length === 1
            ? sheetNames[chosen[0] - 1]
            : text.sheetsChosen(
                chosen.length,
                chosen.map((n) => sheetNames[n - 1] ?? ""),
              )}
        </p>
      )}
    </Fieldset>
  );
}

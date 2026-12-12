import { Select } from "./Select";
import { Fieldset } from "./Fieldset";
import type { PlotArea, PlotText } from "./plotHost";

/**
 * WHAT to plot — the host's named regions, plus the one the dialog owns.
 *
 * ⚠⚠ **The dialog does not know what an extent is.** The usual CAD list reads
 * Display / Extents / Layout / Window, and three of those are a drafting
 * program's vocabulary — Editor and Manage have pages, not layouts. So the
 * regions arrive NAMED, with their sizes already written out as sentences in
 * the host's own units, and this offers them in the order it was given them.
 *
 * ⚠ **Window is the exception, and it is the dialog's.** It is the only region
 * that is picked rather than known, and the picking happens on the picture this
 * folder already owns. Choosing it arms the pick immediately, which is what
 * every plot dialog does and what stops text.window being a mode a drafter has to
 * discover a second control for.
 */

/** ⚠ Exported so a host cannot invent a colliding id for one of its own areas. */
export const PLOT_AREA_WINDOW = "window:picked";

export function PlotAreaControls({
  id,
  areas,
  selectedId,
  onSelect,
  picking,
  onPick,
  onCancelPick,
  windowDetail,
  command,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  /** The regions the host offers, in the order it offers them. */
  areas: readonly PlotArea[];
  selectedId: string;
  /** ⚠ Called with `PLOT_AREA_WINDOW` for the picked rectangle. */
  onSelect: (id: string) => void;
  picking: boolean;
  onPick: () => void;
  onCancelPick: () => void;
  /** The host's sentence for the picked window, when there is one. */
  windowDetail?: string;
  /** The typed command that does the same thing, shown beside the control. */
  command?: string;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  const chosen = areas.find((a) => a.id === selectedId);
  const isWindow = selectedId === PLOT_AREA_WINDOW;

  return (
    /* ⚠ The group name and control label drafters know from other CAD programs. */
    <Fieldset {...(id ? { id } : {})} title={text.plotArea} {...(command ? { command } : {})}>
      <label className="frow">
        <span>{text.whatToPlotLabel}</span>
      </label>
      <Select
        ariaLabel={text.whatToPlot}
        value={selectedId}
        options={[
          ...areas.map((a) => ({ value: a.id, label: a.label })),
          { value: PLOT_AREA_WINDOW, label: text.window },
        ]}
        onChange={(id: string) => {
          onSelect(id);
          // ⚠ Choosing Window arms the pick. Selecting it and then having to
          // find a second button is how a drafter ends up plotting the previous
          // window without noticing it is not the one they meant.
          if (id === PLOT_AREA_WINDOW) onPick();
        }}
      />
      <p className="hint">
        {picking
          ? text.dragARectangle
          : isWindow
            ? (windowDetail ?? text.noWindowPicked)
            : (chosen?.detail ?? "")}
      </p>
      {isWindow && (
        <button className="btn" onClick={picking ? onCancelPick : onPick}>
          {picking ? text.cancelThePick : windowDetail ? text.pickAnotherWindow : text.pickWindow}
        </button>
      )}
    </Fieldset>
  );
}

import type { PlotText } from "./plotHost";
import { Select } from "./Select";
import { Fieldset } from "./Fieldset";
import { Toggle } from "./Toggle";
import { PLOT_INKS, type PlotInk } from "./plotDialogModel";

/**
 * The **Plot style table (pen assignments)** and **Drawing orientation**
 * groups, under the names other CAD programs give them — PORTABLE.
 *
 * ⚠⚠ **The plot style table had NO control at all, and the dialog SAID SO.**
 * The preflight report has always read "No plot style table — the sheet plots as
 * the drawing looks", and there was no way to choose one from this surface:
 * `PLOTSTYLE` had to be typed, and it is not in the menu either. A dialog that
 * names a mechanism it cannot reach is the same shape as an `×` with no button
 * to reopen — it tells a drafter the feature exists and leaves them to find the
 * door.
 *
 * ⚠ **The tables arrive as NAMES.** What a plot style table IS — pens, screening,
 * a colour map — is the host's business entirely; this offers a list and reports
 * a choice.
 */
export function PlotStyleTableControls({
  id,
  tables,
  selected,
  defaultTable,
  onSelected,
  command,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  /** The tables the host holds, in its own order. */
  tables: readonly string[];
  /**
   * ⚠⚠ **THREE answers, and two of them used to be one** (decided 2026-10-06):
   * - a table's NAME — plot through it;
   * - `PEN_TABLE_AS_DRAWN` (the empty name) — NO table, on purpose, even
   *   where the host has a default;
   * - `undefined` — FOLLOW the host's default table, whatever it is.
   * "None" meant both until hosts had a default; now the difference is a sheet
   * plotting monochrome when its drafter chose "None".
   */
  selected?: string;
  /** The table "follow the default" resolves to now, for the hint. Absent: none. */
  defaultTable?: string;
  /** ⚠ Called with the same three values `selected` takes. */
  onSelected: (name: string | undefined) => void;
  command?: string;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  // ⚠ The option VALUES for the two non-tables start with a NUL, which no table
  // name typed at a prompt can hold, so neither can collide with a real table.
  const value =
    selected === undefined ? FOLLOW : selected === PEN_TABLE_AS_DRAWN ? AS_DRAWN : selected;
  return (
    <Fieldset {...(id ? { id } : {})} title={text.plotStyleTableTitle} {...(command ? { command } : {})}>
      <Select
        ariaLabel={text.plotStyleTable}
        value={value}
        options={[
          { value: FOLLOW, label: text.followDefaultTable },
          { value: AS_DRAWN, label: text.plotAsDrawn },
          ...tables.map((name) => ({ value: name, label: name })),
        ]}
        onChange={(v: string) =>
          onSelected(v === FOLLOW ? undefined : v === AS_DRAWN ? PEN_TABLE_AS_DRAWN : v)
        }
      />
      <p className="hint">
        {selected === undefined
          ? defaultTable
            ? text.followsDefaultTable(defaultTable)
            : tables.length
              ? text.followsNoDefault
              : text.noTablesInDrawing
          : selected === PEN_TABLE_AS_DRAWN
            ? text.plotsAsDrawingLooks
            : text.coloursFromTable(selected)}
      </p>
    </Fieldset>
  );
}

/**
 * NO pen table, on purpose — the empty name (decided 2026-10-06). ⚠ Draft's
 * engine spells it `NO_PEN_TABLE`; it is declared again here only because this
 * folder may import nothing outside itself, and `plotPresets.test.ts` pins the
 * two as equal.
 */
export const PEN_TABLE_AS_DRAWN = "";
const FOLLOW = "\u0000follow";
const AS_DRAWN = "\u0000as-drawn";

/**
 * The **Drawing orientation** group, by its usual CAD name.
 *
 * ⚠⚠ **ORIENTATION IS NOT A FIELD**, and this control must not make it look
 * like one. `pageSetupCommand` settled that: a paper size IS a width and a
 * height, so turning a sheet ORDERS the two numbers rather than setting a flag
 * beside them — stored as a flag as well, the two could disagree ("landscape"
 * on a sheet 210 wide by 297 tall) and every consumer would have to pick one to
 * believe. So this reads the sheet's own dimensions and asks the host to turn
 * it, and there is nothing here to get out of step.
 *
 * ⚠ It changes the DRAWING, not the plot — which is why the host routes it
 * through the same undoable path `PAGESETUP` uses, spill warning and all.
 */
export function PlotOrientationControls({
  id,
  landscape,
  onLandscape,
  command,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  /** Derived from the sheet's own width and height — never stored. */
  landscape: boolean;
  onLandscape: (next: boolean) => void;
  command?: string;  /**
   * ⚠ Every word this control shows. PORTABLE — it may import nothing outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  return (
    <Fieldset {...(id ? { id } : {})} title={text.drawingOrientationTitle} {...(command ? { command } : {})}>
      <Select
        ariaLabel={text.drawingOrientation}
        value={landscape ? "landscape" : "portrait"}
        options={[
          { value: "portrait", label: text.portrait },
          { value: "landscape", label: text.landscape },
        ]}
        onChange={(kind: string) => onLandscape(kind === "landscape")}
      />
      {/*
        ⚠ **It re-sizes the SHEET.** Said plainly, because every other control in
        this dialog changes what happens to the paper and this one changes the
        drawing — and the geometry on it does not move with the page.
      */}
      <p className="hint">{text.orientationHint}</p>
    </Fieldset>
  );
}

/**
 * The INK and the LINEWEIGHTS a plot is made with (decided 2026-10-06) —
 * COLOUR / GREY / MONO, and lineweights on or off. PORTABLE.
 *
 * ⚠⚠ **It replaced a monochrome toggle**, which could not say GREY. The ink is
 * one three-way choice rather than two toggles because "grey" and "mono" on
 * together means nothing, and a control that can express a meaningless state
 * invites one.
 *
 * ⚠ Lineweights is a TOGGLE — the project's standing rule (a toggle rather
 * than a checkbox wherever one is possible), and a mode the plot is in.
 * Its note says what OFF does, in the host's words: every line at the hairline.
 */
export function PlotInkModeControls({
  id,
  ink,
  onInk,
  lineweights,
  onLineweights,
  command,
  text,
}: {
  /** Anchor for `PlotSectionRail` to jump to. */
  id?: string;
  ink: PlotInk;
  onInk: (ink: PlotInk) => void;
  lineweights: boolean;
  onLineweights: (on: boolean) => void;
  command?: string;
  /** ⚠ Every word this control shows — see `PlotText` in `plotHost.ts`. */
  text: PlotText;
}) {
  return (
    <Fieldset {...(id ? { id } : {})} title={text.inkTitle} {...(command ? { command } : {})}>
      <Select
        ariaLabel={text.ink}
        value={ink}
        options={PLOT_INKS.map((k) => ({ value: k, label: text.inkName(k) }))}
        onChange={(k: string) => onInk(k as PlotInk)}
      />
      <p className="hint">{text.inkHint(ink)}</p>
      <Toggle
        label={text.plotLineweights}
        ariaLabel={text.plotLineweights}
        checked={lineweights}
        onChange={onLineweights}
        {...(lineweights ? {} : { note: text.lineweightsOffHint })}
      />
    </Fieldset>
  );
}

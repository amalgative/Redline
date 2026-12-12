import type { ReactNode } from "react";

/**
 * A titled group of controls — the shape every CAD plot dialog is built from.
 *
 * ⚠ **Asked for 2026-08-12: a plot dialog laid out the way drafters know.** The
 * usual CAD Plot dialog is a column of labelled boxes — Page setup,
 * Printer/plotter, Paper size, Plot area, Plot scale — and a drafter's hands
 * know where each one is before their eyes do. Draft's controls were a flat
 * run of sections with the labels doing double duty as headings, which reads as
 * a settings list rather than a plot dialog.
 *
 * ⚠⚠ **A BOX became a BAND, 2026-08-13, to look cleaner and be easier to
 * use.** Ten bordered boxes stacked in one column is ten rectangles competing
 * with the controls inside them, and at ten groups the borders are most of the
 * ink on screen. A rule above the heading says "a new group starts here" with
 * one line instead of four, which is what the boxes were for. **The grouping is
 * unchanged and so is the reading order** — this is finish, not structure.
 *
 * ⚠ **A real `<fieldset>` and `<legend>`**, not a styled div: a screen reader
 * announces the group name with every control inside it, which is the whole
 * accessibility benefit of grouping and is free. That survives losing the
 * border — the semantics were never the box.
 *
 * ⚠ Styled inline rather than through a class, because this folder is PORTABLE
 * and a group that looked like a group only in Draft's stylesheet would arrive
 * in the Editor as an unruled box. **That is not a style preference; it is the
 * defect this repo met twice** — a component carries its markup and not its
 * stylesheet, and both times it rendered, badly, with every gate green.
 */
export function Fieldset({
  id,
  title,
  command,
  children,
}: {
  /**
   * An anchor for a table of contents to jump to (`PlotSectionRail`).
   *
   * ⚠ **On the GROUP rather than on a wrapper the host adds**, because the group
   * is what the rail names — a host that wrapped each control in an anchor div
   * would be keeping a second list of what the sections are, and the two would
   * disagree the first time either changed. Optional: a host with no rail passes
   * none and nothing here changes.
   */
  id?: string;
  title: string;
  /** The typed command that does the same thing, as every Draft surface names. */
  command?: string;
  children: ReactNode;
}) {
  return (
    <fieldset
      {...(id ? { id } : {})}
      style={{
        border: 0,
        borderTop: "1px solid var(--border, #2a2d33)",
        margin: "0 0 14px",
        padding: "8px 0 0",
        minWidth: 0,
        // ⚠ The anchor must not land under the panel's top edge when the rail
        // scrolls to it. The group's RULE is where the eye goes, so that is what
        // gets the margin.
        scrollMarginTop: 10,
      }}
    >
      <legend
        style={{
          // ⚠ A legend inside a bordered fieldset sits IN the border and needs
          // side padding to punch a hole in it. With no border there is no hole,
          // and the padding would simply indent the heading past its own group.
          padding: 0,
          fontSize: 11,
          letterSpacing: "0.04em",
          textTransform: "uppercase",
          color: "var(--text-dim, #9aa0a6)",
        }}
      >
        {title}
        {command && (
          <span className="menu-chord" style={{ opacity: 0.55, marginLeft: 6 }}>
            {command}
          </span>
        )}
      </legend>
      {children}
    </fieldset>
  );
}

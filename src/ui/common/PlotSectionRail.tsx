/**
 * The plot dialog's table of contents — PORTABLE.
 *
 * ⚠⚠ **IT JUMPS; IT DOES NOT HIDE.** One question was put with the costs beside
 * each answer (2026-08-13), and the choice was exactly this: the named sections
 * of a settings rail, with nothing taken off the screen to get them. **A plot
 * surface exists so a drafter can check everything BEFORE committing paper**,
 * and a rail that switched panels would turn that into five clicks and a memory
 * test — the settings that make a plot silently wrong, the plot style table and
 * the offset, being precisely the ones nobody would think to click.
 *
 * So every group stays rendered and this only moves the view. That also makes it
 * cheap: no state, no selection, nothing that can disagree with what is on
 * screen.
 *
 * ⚠ **The host owns the scrolling.** This says WHICH section was asked for and
 * nothing about how to get there — the panel that scrolls belongs to the host's
 * layout, and a component that reached for `document.getElementById` would be
 * assuming a DOM it does not own. `onJump` is the whole contract.
 *
 * ⚠ **Styled inline, like `Fieldset` beside it**, because this folder is
 * PORTABLE and a rail that looked like a rail only in Draft's stylesheet would
 * arrive in the Editor as a stack of bare buttons. Twice met, twice expensive.
 */
import type { PlotText } from "./plotHost";
export interface PlotSection {
  /** Matches the `id` given to the group's `Fieldset`. */
  readonly id: string;
  readonly label: string;
}

export function PlotSectionRail({
  sections,
  onJump,
  text,
}: {
  readonly sections: readonly PlotSection[];
  onJump: (id: string) => void;  /**
   * ⚠ Every word this control shows. PORTABLE — this file may not reach outside
   * `ui/common`, so the host hands it words. See `PlotText` in `plotHost.ts`.
   */
  text: PlotText;
}) {
  // ⚠ A rail of one is not a table of contents, it is a label. Nothing to show.
  if (sections.length < 2) return null;
  return (
    <nav
      aria-label={text.sections}
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        flex: "0 0 auto",
        padding: "8px 8px 8px 0",
        borderRight: "1px solid var(--border, #2a2d33)",
        minWidth: 0,
      }}
    >
      {sections.map((s) => (
        <button
          key={s.id}
          type="button"
          /**
           * ⚠ **Not `aria-current`, and not a selected state.** Nothing here is
           * selected: every section is on screen at once, and a rail that lit one
           * row would be claiming the others are not showing. It is a set of
           * jumps, so each is a plain button and says so.
           */
          onClick={() => onJump(s.id)}
          style={{
            background: "none",
            border: 0,
            padding: "3px 10px 3px 12px",
            textAlign: "left",
            font: "inherit",
            fontSize: 12,
            color: "var(--text-dim, #9aa0a6)",
            cursor: "pointer",
            borderRadius: 2,
            whiteSpace: "nowrap",
          }}
        >
          {s.label}
        </button>
      ))}
    </nav>
  );
}

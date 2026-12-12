import type { ReactNode } from "react";

/**
 * A switch-style toggle for options that turn a behaviour on rather than pick a
 * value from a set.
 *
 * Checkboxes and switches read differently: a checkbox says "include this in the
 * thing I'm about to do", a switch says "this mode is on". Search's Pages /
 * Markups / Case / Whole Words are the former and stay checkboxes; Search
 * Markups, rotations, colour filtering and the like are modes, so they're these.
 *
 * `role="switch"` rather than a styled `<input type="checkbox">` so screen
 * readers announce on/off instead of checked/unchecked, and a disabled one still
 * carries its reason in `title`.
 */
export function Toggle({
  label,
  checked,
  onChange,
  disabled,
  title,
  note,
  ariaLabel,
  inline,
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  title?: string;
  /** Trailing hint, e.g. why a disabled toggle is disabled. */
  note?: string;
  /**
   * The accessible name when `label` is empty.
   *
   * The original Toggle always carried a visible label, so the label WAS the
   * name. Both other uses put the name in its own column — Manage's
   * column-visibility list is fifteen such rows, and Draft's Properties palette
   * labels every row from the left — and `label=""` there leaves a screen
   * reader announcing only "switch". Draft's Background mask row found this the
   * same way Manage's list did: by reading the accessibility tree.
   */
  ariaLabel?: string;
  /**
   * Size to content instead of filling its parent.
   *
   * `.ui-toggle` is `width: 100%`, which is right for the stacked settings rows
   * it was written for. In a horizontal toolbar it makes the switch swallow
   * every pixel of free space — it took 641 of 935 and collapsed the flex spacer
   * holding Manage's zoom controls. Toolbars pass `inline`.
   */
  inline?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      title={title}
      className={`ui-toggle${checked ? " on" : ""}${disabled ? " disabled" : ""}`}
      style={inline ? { width: "auto", flex: "0 0 auto" } : undefined}
      onClick={() => !disabled && onChange(!checked)}
    >
      <span className="ui-toggle-track" aria-hidden="true">
        <span className="ui-toggle-thumb" />
      </span>
      <span className="ui-toggle-label">{label}</span>
      {note && <span className="ui-toggle-note">{note}</span>}
    </button>
  );
}

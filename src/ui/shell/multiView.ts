/**
 * MultiView — the split commands (Feature_list.md §497-507).
 *
 * ⚠⚠ **This module is the DECISIONS, not the dockview calls.** Split Vertical,
 * Split Horizontal, Toggle Split, Switch, Balance and Unsplit are six menu
 * items, and menu-command work is where this codebase keeps finding controls
 * that look live and do nothing. The part worth testing is *which of them mean
 * anything right now* and *which way each one splits* — both pure, both
 * mutation-provable. The `api.addPanel` / `removeGroup` calls that act on the
 * answer live in `App.tsx`, where they can only be driven.
 *
 * ## ⚠ "Vertically oriented splits" — the reading, and why it is not in doubt
 *
 * §497 says Split Vertical *"divides the workspace into two **vertically
 * oriented** splits"*. That phrase can be read as *the divider is vertical*
 * (panes side by side) or *each pane is vertically oriented*, i.e. tall and
 * narrow — **and both readings give the same answer**, left and right. It is
 * worth writing down precisely because a §489-shaped argument is NOT needed
 * here: the ambiguity is real and it does not bite.
 */

/** Which way a split places the new pane, in dockview's own vocabulary. */
export type SplitDirection = "right" | "below";

/** The six §497-507 commands. */
export type MultiViewCommand =
  | "splitVertical"
  | "splitHorizontal"
  | "toggleSplit"
  | "switch"
  | "balance"
  | "unsplit";

/** What the shell knows when it builds the menu. */
export interface MultiViewState {
  /** How many viewport panes are open. */
  panes: number;
  /** Whether a document is open at all. */
  hasDocument: boolean;
}

/** §497 / §499 — vertical puts the new pane to the RIGHT, horizontal BELOW. */
export function directionOf(command: "splitVertical" | "splitHorizontal"): SplitDirection {
  return command === "splitVertical" ? "right" : "below";
}

/** §501 Toggle Split — the other orientation, and nothing else. */
export function toggledDirection(current: SplitDirection): SplitDirection {
  return current === "right" ? "below" : "right";
}

/**
 * Whether a command means anything in this state.
 *
 * ⚠⚠ **Four of the six are meaningless with one pane, and they must be
 * DISABLED rather than silently do nothing.** Toggle Split has no split to
 * reorient, Switch has nowhere to move the tab to, Balance has one thing to
 * balance, and Unsplit has no split to eliminate. A menu item that runs and
 * changes nothing is indistinguishable from a broken one — this repo has paid
 * for that shape repeatedly, and a disabled state is also the negative control
 * the probe needs.
 *
 * ⚠ The two SPLIT commands stay enabled at one pane; that is the whole point of
 * them. They need a document, because a split of nothing is nothing.
 */
export function isEnabled(command: MultiViewCommand, state: MultiViewState): boolean {
  if (!state.hasDocument) return false;
  switch (command) {
    case "splitVertical":
    case "splitHorizontal":
      return true;
    case "toggleSplit":
    case "switch":
    case "balance":
    case "unsplit":
      return state.panes >= 2;
  }
}

/**
 * Every command, in menu order, with its label and §.
 *
 * ⚠ Exported as data so the menu and the tests read the SAME list. A second
 * hand-written copy in `MenuBar.tsx` is how an item ends up wired to the wrong
 * §, and this file has fixed 26 mis-citations already.
 */
export const MULTIVIEW_COMMANDS: readonly {
  command: MultiViewCommand;
  label: string;
  section: number;
}[] = [
  { command: "splitVertical", label: "Split Vertical", section: 497 },
  { command: "splitHorizontal", label: "Split Horizontal", section: 499 },
  { command: "toggleSplit", label: "Toggle Split", section: 501 },
  { command: "switch", label: "Switch", section: 503 },
  { command: "balance", label: "Balance", section: 505 },
  { command: "unsplit", label: "Unsplit", section: 507 },
];

/**
 * §505 Balance — *"sets all splits to equal size."*
 *
 * Returns the fraction each of `n` panes should occupy, or null when there is
 * nothing to balance.
 *
 * ⚠ A fraction rather than pixels: the caller knows the container size and this
 * module deliberately knows nothing about a DOM.
 */
export function balancedFraction(panes: number): number | null {
  if (panes < 2) return null;
  return 1 / panes;
}

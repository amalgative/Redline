/**
 * The status bar's Snap button (owner, 2026-10-03: a status-bar button beside zoom that turns object snapping on and off — and, asked how it should work: **one button + a small menu**).
 *
 * ## ⚠⚠ There is NO master switch, and that is the design
 *
 * Snapping is three independent settings — grid, markups, PDF content — read in two places
 * in `Viewport.tsx` and shown ticked in View ▸ Grid & Snap and in Settings. A fourth flag
 * meaning "…but not really" would make every one of those ticks capable of lying: "Snap to
 * Markup ✓" while nothing snaps. So the button's state is DERIVED — on when any kind is on —
 * and turning it off clears the three kinds, having first written down which were on.
 *
 * `snapRemembered` is that note. It is only ever a non-empty set, it is rewritten whenever
 * snapping goes from some to none BY ANY ROUTE ({@link snapPatch} is the one door the status
 * bar, the View menu and Settings all write through), and with no note the button turns on
 * {@link DEFAULT_SNAP_ON}.
 */
export interface SnapKinds {
  grid: boolean;
  markup: boolean;
  content: boolean;
}

/** The slice of `behavior` this module reads. */
export interface SnapBehavior {
  snapToGrid: boolean;
  snapToMarkup: boolean;
  snapToContent: boolean;
  snapRemembered: SnapKinds;
}

export const NO_SNAP: SnapKinds = { grid: false, markup: false, content: false };

/**
 * What the button turns on when nothing was ever remembered: OBJECT snapping — other
 * markups and the drawing's own geometry — which is what the owner asked for by name.
 * ⚠ Not the grid: a grid snap with no grid showing moves things to places nobody can see.
 */
export const DEFAULT_SNAP_ON: SnapKinds = { grid: false, markup: true, content: true };

export const anySnap = (k: SnapKinds): boolean => k.grid || k.markup || k.content;

export const snapKindsOf = (b: Pick<SnapBehavior, "snapToGrid" | "snapToMarkup" | "snapToContent">): SnapKinds => ({
  grid: b.snapToGrid,
  markup: b.snapToMarkup,
  content: b.snapToContent,
});

/**
 * The `behavior` patch that sets the three kinds to `next`.
 * ⚠ Going from SOME to NONE remembers what was on; nothing else touches the note.
 */
export function snapPatch(b: SnapBehavior, next: SnapKinds): SnapBehavior {
  const now = snapKindsOf(b);
  return {
    snapToGrid: next.grid,
    snapToMarkup: next.markup,
    snapToContent: next.content,
    snapRemembered: anySnap(now) && !anySnap(next) ? now : b.snapRemembered,
  };
}

/** The button: off → the remembered kinds (or the default), on → none. */
export function toggleSnap(b: SnapBehavior): SnapBehavior {
  if (anySnap(snapKindsOf(b))) return snapPatch(b, NO_SNAP);
  return snapPatch(b, anySnap(b.snapRemembered) ? b.snapRemembered : DEFAULT_SNAP_ON);
}

/** One kind, from the button's menu, the View menu or Settings. */
export function toggleSnapKind(b: SnapBehavior, kind: keyof SnapKinds): SnapBehavior {
  const now = snapKindsOf(b);
  return snapPatch(b, { ...now, [kind]: !now[kind] });
}

/** The button's tooltip: what is on, in words. */
export function snapSummary(k: SnapKinds): string {
  const on = [k.grid && "grid", k.markup && "markups", k.content && "PDF content"].filter(Boolean) as string[];
  if (!on.length) return "Snapping is off — click to turn it on";
  return `Snapping to ${on.length === 3 ? `${on[0]}, ${on[1]} and ${on[2]}` : on.join(" and ")} — click to turn it off`;
}

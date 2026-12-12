import type { Markup } from "../scene/markup";
import { cutoutProblem, type CutoutProblem } from "./cutouts";

/**
 * Did an edit just STOP a void from being subtracted?
 *
 * ## ⚠⚠ Why this exists
 *
 * `validCutouts` ignores a ring that is not wholly inside its outline, and that
 * is the right call — subtracting a partly-outside void "yields a
 * plausible-looking wrong number", as `cutouts.ts` says. But **ignoring it is
 * silent**, and editing the OUTLINE is what makes it happen: measured
 * 2026-08-27, dragging one corner of a 100×100 area inside its own void took
 * `netArea` from 9100 to 5000 with nothing on screen. Part of that change is a
 * genuine reshape and part is an opening ceasing to exist, and the user cannot
 * tell which.
 *
 * ⚠ `cutoutProblem` and `CUTOUT_PROBLEM_TEXT` already existed and were already
 * wired — but only to `cutout:picked`, which validates a void as it is DRAWN.
 * Nothing watched the other direction.
 *
 * ## ⚠ What it deliberately does NOT do
 *
 * **It does not refuse the edit, and it does not touch the model.** Reshaping
 * an outline is legitimate, the ring stays stored, and editing the outline back
 * makes it count again. This reports; it does not repair. Anything that deleted
 * or clamped the ring would lose work the user can still recover by hand.
 *
 * ⚠ **It reports a TRANSITION, not a state.** A document that has always
 * carried an invalid void must stay quiet — otherwise opening a drawing shouts
 * about something the user did not just do, and the message becomes noise that
 * teaches people to dismiss it.
 */
export interface CutoutDisabled {
  /** The area markup whose void stopped counting. */
  markupId: string;
  /** Which void, by index into `cutouts` — a markup may carry several. */
  index: number;
  problem: CutoutProblem;
}

/** An area with its rings, which is all this needs to know about a markup. */
type AreaLike = Markup & { type: "area"; points: { x: number; y: number }[]; cutouts?: { x: number; y: number }[][] };

const areas = (ms: readonly Markup[]): Map<string, AreaLike> => {
  const out = new Map<string, AreaLike>();
  for (const m of ms) if (m.type === "area") out.set(m.id, m as AreaLike);
  return out;
};

/**
 * The first void that was being subtracted before and is not after, or null.
 *
 * ⚠ Only markups present in BOTH is deliberate: a deleted area has not had a
 * void disabled, it has been removed, and saying otherwise would report a
 * problem about something no longer on the sheet.
 *
 * ⚠ Compared by INDEX rather than by identity because a cutout ring carries no
 * id. An edit that reorders the rings would be read as a change to each — that
 * is acceptable here (it can only over-report a real transition, never miss
 * one) and nothing in the app reorders them today.
 */
export function cutoutDisabledBy(
  before: readonly Markup[],
  after: readonly Markup[],
): CutoutDisabled | null {
  const was = areas(before);
  for (const [id, now] of areas(after)) {
    const then = was.get(id);
    if (!then?.cutouts?.length || !now.cutouts?.length) continue;
    for (let i = 0; i < Math.min(then.cutouts.length, now.cutouts.length); i++) {
      // ⚠ Each ring is judged against the OTHERS, exactly as `validCutouts`
      // does — an overlap is a problem of a pair, and judging a ring alone
      // would call a newly-overlapping one fine.
      const others = (rings: { x: number; y: number }[][]) => rings.filter((_, j) => j !== i);
      const before1 = cutoutProblem(then.points, then.cutouts[i], others(then.cutouts));
      const after1 = cutoutProblem(now.points, now.cutouts[i], others(now.cutouts));
      if (!before1 && after1) return { markupId: id, index: i, problem: after1 };
    }
  }
  return null;
}

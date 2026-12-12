import { markupBounds, type Markup, type RectangleMarkup } from "../scene/markup";
import { DEFAULT_CLOUD_STYLE, cloudForBox, type CloudStyle } from "../compare/compareMarkups";
import type { VisualDiff } from "./repo";

/**
 * §H2.4's visual diff, on the canvas.
 *
 * ⚠ **This is the SAME highlight path as §275 Compare, by requirement.**
 * §H2.4: *"Rendering reuses the existing compare machinery rather than a second
 * highlight path."* So the clouds come from `cloudForBox` in
 * `engine/compare/compareMarkups.ts` — same clamp, same stroke, same
 * `lineStyle: "cloud"`, same green/red/orange — and this module contributes
 * only the boxes and the grouping label.
 *
 * The colours already agree with §H2.4's own wording: added → green,
 * deleted → red, modified → orange. `DEFAULT_CLOUD_STYLE` calls the middle one
 * `removed` and the last `changed`; the mapping is spelled out below rather
 * than left to the reader.
 *
 * ⚠⚠ **The clouds ARE markups, exactly as Compare's are, and that has a
 * consequence worth stating: they become part of the scene, so the NEXT commit
 * would include them.** That is why {@link versionDiffClouds} tags them with
 * their own subject — `VERSION_DIFF_SUBJECT`, not `COMPARE_SUBJECT` — so they
 * group separately in the Markups List and can be found and deleted as a set.
 * A caller that shows a diff should route it through the command bus so one
 * ⌘Z removes it.
 */

/**
 * Grouping label for version-diff clouds.
 *
 * ⚠ Deliberately NOT `COMPARE_SUBJECT`. Subject is the grouping key in the
 * Markups List (HANDOFF: "Subject is the grouping key"), so reusing Compare's
 * strings would pile a version diff and a sheet comparison into one group —
 * two different questions with two different answers, indistinguishable once
 * merged. The *rendering* is shared; the *identity* is not.
 */
export const VERSION_DIFF_SUBJECT = {
  added: "Version — Added",
  removed: "Version — Deleted",
  changed: "Version — Modified",
} as const;

export interface VersionDiffContext {
  /** 0-based page these clouds belong to. */
  page: number;
  widthPts: number;
  heightPts: number;
  layerId: string | null;
  /** ⚠ Required, matching `CloudContext` — a cloud with no author is invisible
   *  to the Markups List's author filter, which is how a reviewer finds the
   *  diff again to delete it. */
  author: string;
  createdAt: number;
}

export interface VersionDiffClouds {
  clouds: RectangleMarkup[];
  /**
   * Changed markups on this page that produced NO cloud because their box
   * clamped away entirely.
   *
   * ⚠ Counted and reported for the same reason `regionsToClouds` counts its
   * own: a silent drop makes a diff that lost half its findings look exactly
   * like one that had few. That was a measured defect once already.
   */
  offPage: number;
  /** Changed markups that live on a DIFFERENT page than `ctx.page`. */
  otherPages: number;
}

/**
 * Clouds for one page of a {@link VisualDiff}.
 *
 * ⚠ A *modified* markup is clouded around the union of its BEFORE and AFTER
 * bounds. Clouding only the "after" hides where it came from, which on a moved
 * markup is the more useful half of the change — the reviewer needs to see
 * what moved, not just where it landed.
 */
export function versionDiffClouds(
  diff: VisualDiff,
  ctx: VersionDiffContext,
  style: CloudStyle = DEFAULT_CLOUD_STYLE,
): VersionDiffClouds {
  const clouds: RectangleMarkup[] = [];
  let offPage = 0;
  let otherPages = 0;

  /** One cloud per changed markup, padded like a compare region. */
  const push = (kind: "added" | "removed" | "changed", boxes: { minX: number; minY: number; maxX: number; maxY: number }[]) => {
    if (!boxes.length) return;
    const box = {
      x0: Math.min(...boxes.map((b) => b.minX)) - style.padding,
      y0: Math.min(...boxes.map((b) => b.minY)) - style.padding,
      x1: Math.max(...boxes.map((b) => b.maxX)) + style.padding,
      y1: Math.max(...boxes.map((b) => b.maxY)) + style.padding,
    };
    const cloud = cloudForBox(kind, box, { ...ctx, subject: VERSION_DIFF_SUBJECT }, style);
    if (cloud) clouds.push(cloud);
    else offPage++;
  };

  const onThisPage = (m: Markup) => m.page === ctx.page;

  for (const m of diff.added) {
    if (!onThisPage(m)) { otherPages++; continue; }
    push("added", [markupBounds(m)]);
  }
  for (const m of diff.deleted) {
    if (!onThisPage(m)) { otherPages++; continue; }
    push("removed", [markupBounds(m)]);
  }
  for (const { before, after } of diff.modified) {
    // ⚠ Either side may have moved to another page. Cloud whichever sides are
    // on THIS page; a markup moved between pages therefore shows on both.
    const sides = [before, after].filter(onThisPage);
    if (!sides.length) { otherPages++; continue; }
    push("changed", sides.map(markupBounds));
  }

  return { clouds, offPage, otherPages };
}

/**
 * Compare Documents — turning diff regions into revision clouds (§275, §172).
 *
 * Pure, and separate from `pixelDiff.ts` on purpose: the diff works in raster
 * pixels of a Y-DOWN image, markups live in canonical points, Y-UP from the
 * CropBox (plan.md §3). That flip is exactly the class of thing this repo has
 * been bitten by, so it happens in one function with a test that would catch it
 * being mirrored — on a symmetric sheet a mirrored result looks entirely
 * plausible.
 *
 * ## Why a rectangle rather than a new markup type
 *
 * A revision cloud here is a `rectangle` with `lineStyle: "cloud"` — the same
 * thing the Rectangle tool produces with the cloud style. So the results select,
 * move, delete, list, filter, export to PDF and round-trip through XFDF with no
 * new code, and a reviewer can treat them as ordinary markups because they ARE
 * ordinary markups.
 */

import { newId, type RectangleMarkup } from "../scene/markup";
import type { DiffRegion } from "./pixelDiff";
import type { Affine } from "./registration";

/**
 * Subjects the clouds are filed under.
 *
 * ⚠ **Three subjects, not one.** The Markups List groups and filters by subject,
 * and "show me only what was deleted" is the question this feature exists to
 * answer — one shared subject would make that a colour-matching exercise. The
 * cost is three groups in the list instead of one; that is the right trade.
 * ⚠ There is no spec for these strings (§275 is one sentence), so they are a
 * judgement call, not a Revu-compatibility claim.
 */
export const COMPARE_SUBJECT = {
  added: "Compare — Added",
  removed: "Compare — Deleted",
  changed: "Compare — Modified",
} as const;

export interface CloudStyle {
  /** Outline colour per change kind. */
  added: string;
  removed: string;
  changed: string;
  strokeWidth: number;
  /** Scallop size multiplier, as on any cloud-styled markup. */
  dashScale?: number;
  /**
   * Outward padding in canonical points.
   *
   * A cloud drawn exactly on the bounding box sits ON the thing it is pointing
   * at, and the scallops bulge INWARD over it. Padding keeps the change legible
   * underneath its own cloud, which is the only reason to draw one.
   */
  padding: number;
}

export const DEFAULT_CLOUD_STYLE: CloudStyle = {
  // Green for new work, red for removed, amber for redrawn — chosen to survive
  // a greyscale print as three distinguishable densities, since a compare set is
  // routinely printed.
  added: "#15803d",
  removed: "#dc2626",
  changed: "#ea580c",
  strokeWidth: 1.5,
  padding: 4,
};

export interface CloudContext {
  /** 0-based page the clouds belong to. */
  page: number;
  /** Page size in canonical points — the flip and the clamp both need it. */
  widthPts: number;
  heightPts: number;
  /** Raster pixels per point that the diff ran at. */
  scale: number;
  layerId: string | null;
  author: string;
  createdAt: number;
  /**
   * The registration the diff applied, in raster pixels.
   *
   * Regions come back in the ORIGINAL raster's frame, but the clouds are drawn
   * on the REVISED sheet — and when auto-registration moved the pages relative
   * to each other, those are not the same place. Without this every cloud on an
   * offset pair sits beside the thing it is pointing at, by exactly the amount
   * the registration was worth.
   */
  offset?: { dx: number; dy: number };
  /**
   * §171 — the registration, in RASTER PIXELS, mapping the ORIGINAL's frame to
   * the REVISED's. Supersedes `offset` when present.
   *
   * ⚠ A translation is not enough once a registration is involved. Regions are
   * found in the original's frame but the clouds are drawn on the REVISED sheet,
   * and when the two differ by a scale or a rotation the region's corners move
   * by different amounts. Adding a single `dx/dy` would put every cloud beside
   * the thing it points at, by an amount that grows with distance from the
   * registration points — which reads as "the compare is drifting" rather than
   * as a bug.
   */
  align?: Affine;
  /** Optional ASI / Addendum / Revision tag stamped onto each cloud markup. */
  revisionTag?: string;
  /** Optional 1-based starting sequence number for `ΔN` delta labels. */
  startIndex?: number;
}

/** What {@link regionsToClouds} produced, and what it could not. */
export interface CloudResult {
  clouds: RectangleMarkup[];
  /**
   * Regions that mapped clean off the revised page and produced NO cloud.
   *
   * ⚠ **This exists because the drop used to be silent, and that was measured
   * as a real defect**: on a real ARCH-D sheet 73 regions produced 17 clouds
   * and nothing said so. `added`/`removed`/`changed` count REGIONS, while the
   * Markups List shows CLOUDS, so a caller comparing the two saw a difference
   * with no explanation for it — in a codebase whose whole philosophy is that a
   * batch which quietly skips two files looks exactly like one that worked.
   *
   * It is common rather than exotic: it happens whenever a region maps outside
   * the revised page, which is what a size mismatch or a §171 registration does
   * to content near an edge.
   */
  offPage: number;
}

/**
 * Diff regions (raster px, Y-down) → cloud markups (canonical pt, Y-up).
 *
 * The clamp to the page is not defensive tidying: a padded region on content
 * that runs to the sheet edge would otherwise produce a markup hanging off the
 * page, which exports as an annotation outside the CropBox and disappears.
 *
 * ⚠ A region that clamps away entirely is DROPPED — there is nowhere on the
 * revised sheet to draw it — but it is **counted and returned** as `offPage`.
 * Dropping it is right; saying nothing was not.
 */
export function regionsToClouds(
  regions: DiffRegion[],
  ctx: CloudContext,
  style: CloudStyle = DEFAULT_CLOUD_STYLE,
): CloudResult {
  const out: RectangleMarkup[] = [];
  let offPage = 0;
  const ox = ctx.offset?.dx ?? 0;
  const oy = ctx.offset?.dy ?? 0;
  let seq = Math.max(1, Math.floor(ctx.startIndex ?? 1));
  const revTag = ctx.revisionTag?.trim() ?? "";
  for (const r of regions) {
    // ⚠ All FOUR corners through the registration, not just the origin: a
    // rotated or scaled alignment moves them by different amounts, and the
    // axis-aligned box that still contains the change is their bounding box.
    // A cloud is axis-aligned by construction, so this is the honest envelope
    // rather than an approximation.
    let rx: number;
    let ry: number;
    let rw: number;
    let rh: number;
    if (ctx.align) {
      const m = ctx.align;
      const xs: number[] = [];
      const ys: number[] = [];
      for (const [cx, cy] of [
        [r.x, r.y],
        [r.x + r.width, r.y],
        [r.x + r.width, r.y + r.height],
        [r.x, r.y + r.height],
      ] as const) {
        xs.push(m.a * cx + m.c * cy + m.e);
        ys.push(m.b * cx + m.d * cy + m.f);
      }
      rx = Math.min(...xs);
      ry = Math.min(...ys);
      rw = Math.max(...xs) - rx;
      rh = Math.max(...ys) - ry;
    } else {
      rx = r.x + ox;
      ry = r.y + oy;
      rw = r.width;
      rh = r.height;
    }
    const x0 = rx / ctx.scale - style.padding;
    const x1 = (rx + rw) / ctx.scale + style.padding;
    // Y-UP: the region's raster BOTTOM edge is the markup's minimum y.
    const y0 = ctx.heightPts - (ry + rh) / ctx.scale - style.padding;
    const y1 = ctx.heightPts - ry / ctx.scale + style.padding;

    const cloud = cloudForBox(r.kind, { x0, y0, x1, y1 }, ctx, style);
    if (!cloud) {
      // ⚠ COUNT IT. This used to be a bare `continue`.
      offPage++;
      continue;
    }
    const deltaId = `Δ${seq++}`;
    const stamped: RectangleMarkup = revTag
      ? {
          ...cloud,
          custom: { ...cloud.custom, Revision: revTag, Delta: deltaId },
          comments: `[${revTag} · ${deltaId}] ${r.kind === "added" ? "Added" : r.kind === "removed" ? "Deleted" : "Modified"} region`,
        }
      : {
          ...cloud,
          custom: { ...cloud.custom, Delta: deltaId },
        };
    out.push(stamped);
  }
  return { clouds: out, offPage };
}

/** A change box in canonical points, before clamping. */
export interface CloudBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * One cloud markup for one already-padded box, clamped to the page — or `null`
 * when the box clamps away entirely.
 *
 * ⚠ **Shared deliberately.** `spec_hard.md` §H2.4 requires the version diff to
 * reuse "the existing compare machinery rather than a second highlight path",
 * and this is that path: the clamp, the cloud construction, the stroke and the
 * `lineStyle: "cloud"` all live here once, so a change to how a difference
 * LOOKS cannot apply to a raster compare and miss a version diff. The two
 * callers differ only in where their boxes come from — a pixel diff for
 * §275, `markupBounds` for §H2.4 — and in the `subject` they group under.
 *
 * ⚠ The clamp is not defensive tidying: a padded box on content that runs to
 * the sheet edge would otherwise produce a markup hanging off the page, which
 * exports as an annotation outside the CropBox and disappears.
 */
export function cloudForBox(
  kind: "added" | "removed" | "changed",
  box: CloudBox,
  ctx: Pick<CloudContext, "page" | "widthPts" | "heightPts" | "layerId" | "author" | "createdAt"> & {
    /** Overrides `COMPARE_SUBJECT[kind]` — see §H2.4's version diff. */
    subject?: Record<"added" | "removed" | "changed", string>;
  },
  style: CloudStyle = DEFAULT_CLOUD_STYLE,
): RectangleMarkup | null {
  const x = Math.max(0, box.x0);
  const y = Math.max(0, box.y0);
  const width = Math.min(ctx.widthPts, box.x1) - x;
  const height = Math.min(ctx.heightPts, box.y1) - y;
  if (width <= 0 || height <= 0) return null;

  return {
    id: newId(),
    type: "rectangle",
    page: ctx.page,
    layerId: ctx.layerId,
    x,
    y,
    width,
    height,
    strokeColor: style[kind],
    strokeWidth: style.strokeWidth,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 0,
    lineStyle: "cloud",
    ...(style.dashScale != null ? { dashScale: style.dashScale } : {}),
    author: ctx.author,
    createdAt: ctx.createdAt,
    subject: (ctx.subject ?? COMPARE_SUBJECT)[kind],
  };
}

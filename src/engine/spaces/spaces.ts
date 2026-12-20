import type { FlagAction } from "../flags/flags";
import { markupBounds, type Markup, type Point } from "../scene/markup";
import type { DocFlags } from "../flags/flags";
import type { DocLinks } from "../links/links";

/**
 * Spaces (Feature_list.md §137, §1630-1634).
 *
 * Thinly specified — there is no "Spaces Panel" section the way there is for
 * Flags or Links. The definition comes from the feature list itself (§137):
 * **"visual rooms/zones for auto-tagging markups"**. That sentence carries the
 * whole design:
 *
 * - a Space is a named REGION on a page (a room, a zone), not a marker;
 * - markups inside it are TAGGED with it — which is what makes takeoff-by-room
 *   possible.
 *
 * ## Tagging is derived, never stored
 *
 * A markup does not carry a `space` field. Which Space contains a markup is
 * computed from geometry on demand, because storing it would go stale the moment
 * either the markup or the Space moved — and a takeoff silently attributed to
 * the wrong room is worse than one with no room at all. Same reasoning as
 * measurements recomputing from live calibration rather than caching a value.
 *
 * ## §1634, and how it differs from Places
 *
 * Deleting a Space **converts** any action that jumped to it into a Snapshot
 * View of the area it occupied — the action degrades to "go look at that part of
 * the sheet" rather than breaking. That is deliberately unlike Places, where
 * renaming BREAKS links (§1725). Two different rules for two different objects;
 * don't unify them.
 */

/** A named region on a page. Polygon from the start: rooms are rarely rectangles,
 *  so the model shouldn't be what limits it — only the drawing tool is. */
export interface Space {
  id: string;
  name: string;
  /** 0-based logical page. */
  page: number;
  /** Canonical boundary, ≥3 points. */
  points: Point[];
  /** Fill used to shade the zone on the sheet. */
  color: string;
  /** Optional link to a 3D BIM room/space element (`IfcSpace` / `.ambd` room). */
  bimRoomId?: string;
  bimRoomName?: string;
  bimStorey?: string;
  bimAreaSqM?: number;
  bimVolumeCuM?: number;
  bimHeightM?: number;
}

export interface DocSpaces {
  spaces: Space[];
}

export const EMPTY_DOC_SPACES: DocSpaces = Object.freeze({ spaces: [] }) as DocSpaces;
export const isEmptyDocSpaces = (s: DocSpaces): boolean => !s.spaces.length;

/** Default zone colours — distinguishable when several rooms sit side by side. */
export const SPACE_COLORS = ["#2e9e4f", "#1e88e5", "#f9a825", "#8e24aa", "#e53935", "#00897b"];

export const nextSpaceColor = (count: number): string => SPACE_COLORS[count % SPACE_COLORS.length];

/** A unique default name ("Space 1", "Space 2", …). */
export function nextSpaceName(spaces: readonly Space[]): string {
  for (let i = 1; ; i++) {
    const name = `Space ${i}`;
    if (!spaces.some((s) => s.name.trim().toLowerCase() === name.toLowerCase())) return name;
  }
}

/** Find a Space by name (case-insensitive) — how an action refers to one. */
export function spaceByName(spaces: readonly Space[], name: string | undefined): Space | undefined {
  if (!name) return undefined;
  const n = name.trim().toLowerCase();
  return spaces.find((s) => s.name.trim().toLowerCase() === n);
}

/**
 * Point-in-polygon by ray casting (even-odd rule). Handles concave rooms, which
 * a bounding-box test would get wrong — an L-shaped room's box covers floor area
 * that isn't in the room, and tagging a markup there would be a silent error.
 */
export function pointInPolygon(pt: Point, poly: readonly Point[]): boolean {
  if (poly.length < 3) return false;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    // Does the edge straddle the ray's Y, and is the crossing to the right?
    const straddles = a.y > pt.y !== b.y > pt.y;
    if (!straddles) continue;
    const x = ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x;
    if (pt.x < x) inside = !inside;
  }
  return inside;
}

/** A markup's anchor for containment: the centre of its bounds. */
export function markupAnchor(m: Markup): Point {
  const b = markupBounds(m);
  return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
}

/**
 * The Space containing a markup, or undefined. Later spaces win where two
 * overlap — the most recently drawn zone is the more specific one, matching how
 * overlapping calibration regions resolve.
 */
export function spaceForMarkup(spaces: readonly Space[], m: Markup): Space | undefined {
  const pt = markupAnchor(m);
  for (let i = spaces.length - 1; i >= 0; i--) {
    const s = spaces[i];
    if (s.page === m.page && pointInPolygon(pt, s.points)) return s;
  }
  return undefined;
}

/** Every markup tagged to a Space — the auto-tagging of §137, computed live. */
export function markupsInSpace(spaces: readonly Space[], markups: readonly Markup[], space: Space): Markup[] {
  return markups.filter((m) => spaceForMarkup(spaces, m)?.id === space.id);
}

/** Canonical bounds of a Space, for jumping to it and for §1634's snapshot. */
export function spaceBounds(s: Space): { minX: number; minY: number; maxX: number; maxY: number } {
  const xs = s.points.map((p) => p.x);
  const ys = s.points.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * §1634 — when a Space is deleted, an action that jumped to it becomes a
 * **Snapshot View** of the area it occupied, rather than breaking.
 *
 * Returns the replacement action, or the original when it didn't reference this
 * Space. Callers apply it to every action they own (flags, hyperlinks).
 */
export function actionAfterSpaceDelete(action: FlagAction, deleted: Space): FlagAction {
  if (action.kind !== "jumpSpace") return action;
  if ((action.space ?? "").trim().toLowerCase() !== deleted.name.trim().toLowerCase()) return action;
  return { kind: "snapshot", page: deleted.page, rect: spaceBounds(deleted) };
}

/** What deleting a Space did to everything that pointed at it. */
export interface SpaceDeleteResult {
  flags: DocFlags;
  links: DocLinks;
  /** Actions converted to a Snapshot View. Report it — see below. */
  converted: number;
}

/**
 * §1634 applied across EVERY owner of an action — flags and hyperlinks both.
 *
 * ⚠ **Extracted from `SpacesPanel.tsx`, where it lived inline.** That made it
 * unreachable from the conductor, and a `space.delete` action that dropped the
 * Space without converting the actions pointing at it would leave every one of
 * them jumping to a room that no longer exists — silently, since a `jumpSpace`
 * whose Space is gone simply does nothing. Registering the delete without this
 * is precisely the shape of the Flag half-build (CLAUDE.md).
 *
 * ⚠ `converted` is returned rather than logged because §1634 is a DEGRADE, not
 * a no-op: the user's action now does something different from what they set
 * up. They have to be told, in the UI and on the conductor alike.
 *
 * Pure: it computes the replacements and returns them. The caller writes them.
 */
export function applySpaceDelete(
  space: Space,
  flags: DocFlags,
  links: DocLinks,
): SpaceDeleteResult {
  let converted = 0;
  const unlinked = flags.unlinked.map((f) => {
    const action = actionAfterSpaceDelete(f.action, space);
    if (action !== f.action) converted++;
    return action === f.action ? f : { ...f, action };
  });
  const hyperlinks = links.hyperlinks.map((h) => {
    const action = actionAfterSpaceDelete(h.action, space);
    if (action !== h.action) converted++;
    return action === h.action ? h : { ...h, action };
  });
  return {
    flags: converted ? { ...flags, unlinked } : flags,
    links: converted ? { ...links, hyperlinks } : links,
    converted,
  };
}

/** Normalize a parsed value into DocSpaces (save-payload reader). */
export function parseDocSpaces(raw: unknown): DocSpaces | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.spaces)) return null;
  return {
    spaces: (o.spaces as Space[]).filter(
      (s) => s && typeof s.name === "string" && Array.isArray(s.points) && s.points.length >= 3,
    ),
  };
}

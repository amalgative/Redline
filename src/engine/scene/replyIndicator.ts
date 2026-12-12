/**
 * §543 *Always Show Reply Indicators* — the on-sheet mark for a markup that
 * carries a comment thread.
 *
 * ⚠⚠ **SCREEN space on purpose, and this is NOT the constant-in-two-places
 * defect** that has bitten this codebase seven times (`HANDOFF.md`). That class
 * is a drawing constant read by BOTH the canvas and the PDF bake, computed
 * differently in each. The indicator has no bake counterpart at all: it lives on
 * the interaction layer beside the hyperlink outlines and the search hits, which
 * are view aids that never reach a file. A badge that shrank with the zoom would
 * be unreadable at 25% and enormous at 800%, which is exactly why those
 * neighbours are screen-space too.
 *
 * ⚠ So `render/zoomInvariance.test.ts` must NOT grow a case for this. If it
 * does, it is asserting that a view aid should behave like baked geometry.
 *
 * ⚠ Nothing here is measured against Revu. Every other reply behaviour in this
 * repo was — the annotation shape, the flags, the nesting — because those decide
 * what lands in a file another tool reads. This one writes nothing, so there is
 * no interop answer to be wrong about, only a legibility one.
 */

import type { Markup } from "./markup";
// ⚠ ONE traversal for the card and the Markups List rows — see `replyPreview`.
import { replyRows } from "../../ui/panels/MarkupsListPanel";

/** Badge geometry, in SCREEN pixels. See the note above on why. */
export const REPLY_BADGE = {
  /** Height of the pill, and the diameter when it holds a single digit. */
  h: 16,
  /** Horizontal padding either side of the count. */
  padX: 5,
  /** Gap below the markup's bottom edge. ⚠ Revu measures 7 px. */
  gap: 7,
  /** Font, in screen px. */
  fontPx: 11,
} as const;

/**
 * Where the badge sits for a markup whose bounds are already in screen space.
 *
 * ⚠⚠ **BOTTOM-RIGHT, right edge flush with the markup's, hanging below it —
 * measured off Revu 20 on 2026-08-20** and adopted from a top-right anchor that
 * was merely a guess. Revu's indicator is 19×19 px with its right edge +1 px
 * from the markup's right edge and its top 7 px below the markup's bottom. ⚠ The
 * placement is free parity: it costs nothing and someone working the same
 * drawing in both tools looks in one corner, not two.
 *
 * ⚠⚠ **Revu's is FIXED at 19×19 at every zoom** — confirmed across two zoom
 * steps, which is the measurement that matters most here: it independently
 * confirms screen space is the right choice for this, not the markup space the
 * rest of the drawing lives in.
 *
 * ⚠ Pushed OUTWARD so it does not cover the markup it belongs to — a badge on
 * top of a dimension's text would hide the number the markup exists to show.
 *
 * ⚠ `width` grows with the digits: a thread of 12 replies must not have its
 * count clipped by a circle sized for one. Growing LEFTWARDS from the flush
 * right edge, so the anchor stays put as a thread grows.
 */
export function replyBadgeRect(
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  count: number,
): { x: number; y: number; w: number; h: number } {
  const digits = replyBadgeLabel(count).length;
  const w = Math.max(REPLY_BADGE.h, digits * (REPLY_BADGE.fontPx * 0.62) + REPLY_BADGE.padX * 2);
  return {
    x: bounds.maxX - w,
    y: bounds.maxY + REPLY_BADGE.gap,
    w,
    h: REPLY_BADGE.h,
  };
}

/**
 * The count as drawn.
 *
 * ⚠ Capped at `99+`: a badge is a signal that a conversation exists, and three
 * digits at 11px beside a markup is noise rather than information. The exact
 * number is one click away in the Markups List.
 */
export function replyBadgeLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** Whether a screen point is inside a badge — the hover and click test. */
export function hitReplyBadge(
  pt: { x: number; y: number },
  rect: { x: number; y: number; w: number; h: number },
): boolean {
  return pt.x >= rect.x && pt.x <= rect.x + rect.w && pt.y >= rect.y && pt.y <= rect.y + rect.h;
}

/**
 * The thread as the hover card shows it — **depth-first, with indent depth**.
 *
 * ⚠⚠ **MEASURED IN REVU 20, 2026-08-20.** Its own on-sheet tooltip nests, and it
 * orders the same way its Markups List does — a reply's children immediately
 * after it, before the next sibling:
 *
 * ```
 *   The owner : Agreed, it is 2400 not 2450
 *     The owner : Nested: replying to the reply
 *   The owner : Fixed on rev C
 * ```
 *
 * ⚠ Ordering is delegated to `replyRows`, deliberately: the card and the Markups
 * List rows must not be able to disagree about who answered whom, and two
 * traversals written separately is precisely how they would. This is the
 * duplication class that has bitten this codebase seven times, in its
 * least-visible shape.
 *
 * ⚠⚠ A review STATE renders as the action it is, not as empty text. States and
 * comments are one list here (owner's call, `docs/REPLIES.md`), so a thread that
 * dropped the states would read as though a markup had been commented on and
 * never accepted — and one that showed them as blank lines would be worse.
 *
 * ⚠ Truncated from the END, keeping the NEWEST: a card is a preview, and on a
 * long thread the recent replies are the ones that decide whether to open it.
 * `more` says how many were dropped so the card cannot silently mislead about
 * the size of the conversation. ⚠ Truncating a depth-first list can orphan an
 * indented reply from the parent above it, which is why `depth` is CLAMPED to
 * what survives — an indent pointing at a row that is not shown is a claim about
 * nothing.
 */
export function replyPreview(
  m: Markup,
  max = 3,
): { lines: { author: string; text: string; depth: number }[]; more: number } {
  const all = replyRows(m).map((r) => ({
    author: r.reply.author || "—",
    text: r.reply.status ? `set status: ${r.reply.status}` : r.reply.text,
    depth: r.depth,
  }));
  if (all.length <= max) return { lines: all, more: 0 };
  const kept = all.slice(all.length - max);
  const base = Math.min(...kept.map((l) => l.depth));
  return { lines: kept.map((l) => ({ ...l, depth: l.depth - base })), more: all.length - max };
}

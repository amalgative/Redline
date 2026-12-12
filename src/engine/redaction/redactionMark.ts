/**
 * What a redaction MARK is, in one place — so a third gesture cannot invent a
 * fourth answer.
 *
 * ## ⚠⚠ THE TWO VALUES THAT CARRY MEANING, AND WHY THEY ARE PINNED
 *
 * A redaction mark is not styled by the user. The **black fill** is what covers
 * the content and the **red stroke** is what says *"this is a mark, not an
 * applied redaction"* — the difference between a box you can still undo and a
 * box that has already destroyed the text under it. Two gestures already build
 * one, and `Viewport.tsx` says so at its own copy:
 *
 *   > the same two values are hard-coded here rather than resolved, so the two
 *   > gestures cannot drift apart on the one property that carries the warning.
 *
 * Search-and-Redact is the THIRD, and a third literal `"#ff3b30"` is how the
 * warning eventually goes missing on one path. So the values live here and
 * `redactionMark.test.ts` asserts every path agrees.
 *
 * ⚠ This does NOT try to unify the whole markup — the drag path resolves tool
 * style and takeoff presets, the text path carries per-run anchors. Only what
 * MUST be identical is shared; pretending the rest is the same would be its own
 * defect.
 */

/** The cover. ⚠ Not a user style — see this file's note. */
export const REDACTION_FILL = "#000000";
/** The "not applied yet" warning. ⚠ Not a user style — see this file's note. */
export const REDACTION_STROKE = "#ff3b30";
/** What the Redaction panel collects on, and what Apply purges. */
export const REDACTION_TYPE = "redaction";
/** Default subject, as both existing gestures use. */
export const REDACTION_SUBJECT = "Redaction";

/** A canonical box, the shape a search hit reports and a markup stores. */
export interface RedactBox {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The fields that make a box a REDACTION, ready to spread over the identity and
 * style fields a caller already builds (`common()`, or the panel's own).
 *
 * ⚠ Returned rather than applied, because the caller owns `id`/`layerId`/
 * `author` — this function must not need the stores, so it stays testable
 * without a running app.
 */
export function redactionFields(box: RedactBox): {
  type: string;
  subject: string;
  fillColor: string;
  strokeColor: string;
  fillOpacity: number;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
} {
  return {
    type: REDACTION_TYPE,
    subject: REDACTION_SUBJECT,
    fillColor: REDACTION_FILL,
    strokeColor: REDACTION_STROKE,
    // ⚠ Fully opaque. A translucent "redaction" would show the text it claims to
    // cover — which is the screenshot in every article about botched redactions.
    fillOpacity: 1,
    page: box.page,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
  };
}

/**
 * A search hit's canonical rect → a redaction box.
 *
 * ⚠⚠ **PADDED, and the padding is not cosmetic.** A hit's rect hugs the glyph
 * run; a mark exactly that size leaves the ascenders and descenders of the
 * covered line poking out from under the black box, so the reader can often
 * still tell what the word was. ⚠ It is a fraction of the box's own HEIGHT, not
 * a fixed number of points, so it holds at any font size.
 *
 * ⚠ Vertical only. Widening a mark horizontally would reach into the words
 * either side — which `covers()` would then treat as covered and Apply would
 * delete. Growing a redaction sideways destroys text nobody asked to redact.
 */
export const HIT_PAD_FRACTION = 0.15;

export function boxFromHitRect(
  page: number,
  rect: { minX: number; minY: number; maxX: number; maxY: number },
): RedactBox | null {
  const width = rect.maxX - rect.minX;
  const height = rect.maxY - rect.minY;
  // ⚠ A degenerate rect is dropped rather than marked: a zero-height "redaction"
  // covers nothing and would make Apply report work it did not do.
  if (!(width > 0) || !(height > 0)) return null;
  const pad = height * HIT_PAD_FRACTION;
  return { page, x: rect.minX, y: rect.minY - pad, width, height: height + pad * 2 };
}

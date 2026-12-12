import type { Markup, TextMarkup } from "../scene/markup";
import type { FormField } from "./forms";

/**
 * §607 **Migrate Typewritten Text** — *"Converts Typewriter text above a form
 * field into form data."*
 *
 * ## ⚠⚠ "ABOVE" MEANS ON TOP OF, NOT HIGHER UP THE PAGE
 *
 * The sentence has two English readings and only one is survivable.
 *
 * Read as **vertically above**, this would match the text sitting over an empty
 * field — which is exactly where a form prints the field's own **LABEL**.
 * "Migrating" would then copy `Drawing Number:` into the Drawing Number box,
 * for every field on the sheet, and report complete success. ⚠ That is not a
 * subtle failure; it is the feature destroying the form it was pointed at.
 *
 * Read as **on top of** — z-order, the sense of "the note above the drawing" —
 * it matches text a person typed *because the field would not take input*,
 * which is the workflow §607 exists for.
 *
 * ⚠⚠ So a markup must **OVERLAP** its field. `typewriterMigrate.test.ts` pins
 * the rejected reading by name: text sitting entirely above a field, touching
 * nothing, migrates NOTHING.
 *
 * ## ⚠ The rules that follow from that
 *
 * - **Majority overlap.** At least half the markup's area must lie inside the
 *   field, so text that merely grazes a neighbour is not claimed by it.
 * - **Largest overlap wins**, and an exact **TIE REFUSES BOTH**. Silently
 *   picking one is how a revision note lands in the wrong box.
 * - **Only EMPTY fields.** A field that already holds a value is left alone and
 *   reported: overwriting is unrecoverable, and the user can see the conflict.
 * - **Same page**, obviously — and asserted, because a canonical rect says
 *   nothing about which sheet it is on.
 */

/** A rectangle in canonical space (Y-up). */
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Area of the intersection of two rectangles; 0 when they do not overlap. */
export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** ⚠ At least half the MARKUP, not half the field: a small note on a large box
 *  is the ordinary case, and requiring half the field would reject it. */
export const OVERLAP_FRACTION = 0.5;

export interface MigrationPair {
  markupId: string;
  fieldName: string;
  text: string;
}

export interface MigrationPlan {
  migrate: MigrationPair[];
  /** Every typewriter markup NOT migrated, with why. ⚠ Reported, never silent:
   *  a migration that skipped half the sheet looks exactly like one that
   *  worked. */
  skipped: { markupId: string; text: string; reason: string }[];
}

/** Is this a Typewriter markup carrying text? */
function typewriter(m: Markup): m is TextMarkup {
  return m.type === "text" && typeof (m as TextMarkup).content === "string";
}

/**
 * What a migration would do, without doing it.
 *
 * ⚠ Pure, and separate from the write, because every decision worth arguing
 * about is here — and none of it needs a PDF to test.
 */
export function planMigration(
  markups: readonly Markup[],
  fields: readonly FormField[],
): MigrationPlan {
  const plan: MigrationPlan = { migrate: [], skipped: [] };
  /** ⚠ One field per NAME: a radio group's widgets would otherwise tie with
   *  each other and refuse every markup over them. */
  const claimed = new Set<string>();

  for (const m of markups) {
    if (!typewriter(m)) continue;
    const text = m.content.trim();
    if (!text) {
      plan.skipped.push({ markupId: m.id, text: "", reason: "the markup is empty" });
      continue;
    }

    const area = Math.max(m.width, 0) * Math.max(m.height, 0);
    const candidates = fields
      .filter((f) => f.page === m.page)
      .map((f) => ({ field: f, over: overlapArea(m, f) }))
      .filter((c) => area > 0 && c.over / area >= OVERLAP_FRACTION);

    if (candidates.length === 0) {
      plan.skipped.push({
        markupId: m.id,
        text,
        reason: "it is not on top of a form field",
      });
      continue;
    }

    candidates.sort((a, b) => b.over - a.over);
    /**
     * ⚠⚠ An exact tie REFUSES. Two fields covering a markup equally is a real
     * layout — stacked boxes of the same size — and guessing puts text in a box
     * the user did not mean.
     */
    if (candidates.length > 1 && candidates[0].over === candidates[1].over) {
      plan.skipped.push({
        markupId: m.id,
        text,
        reason: `it covers ${candidates[0].field.name} and ${candidates[1].field.name} equally`,
      });
      continue;
    }

    const target = candidates[0].field;
    if (target.value.trim()) {
      // ⚠ Never overwrite. The existing value may be the real answer, and this
      // is not undoable.
      plan.skipped.push({
        markupId: m.id,
        text,
        reason: `${target.name} already has a value`,
      });
      continue;
    }
    if (claimed.has(target.name)) {
      // ⚠ Two typewriter notes over ONE field: migrating both would silently
      // keep whichever ran last.
      plan.skipped.push({
        markupId: m.id,
        text,
        reason: `another markup already migrates into ${target.name}`,
      });
      continue;
    }

    claimed.add(target.name);
    plan.migrate.push({ markupId: m.id, fieldName: target.name, text });
  }
  return plan;
}

/** The values `setFieldValues` takes, from a plan. */
export function migrationValues(plan: MigrationPlan): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of plan.migrate) out[p.fieldName] = p.text;
  return out;
}

/**
 * The sentence the confirm shows.
 *
 * ⚠ Here rather than in the panel so the wording is testable — particularly
 * that it says the markups are REMOVED, which is what "converts" means and is
 * the part a user would be surprised by.
 */
export function migrationConfirmMessage(plan: MigrationPlan): string {
  const n = plan.migrate.length;
  const parts = [
    `Move the text of ${n} typewriter markup${n === 1 ? "" : "s"} into the form field${
      n === 1 ? "" : "s"
    } beneath ${n === 1 ? "it" : "them"}?`,
  ];
  if (plan.skipped.length) {
    parts.push(`${plan.skipped.length} other markup(s) will be left alone.`);
  }
  parts.push("The migrated markups are removed, and this cannot be undone.");
  return parts.join(" ");
}

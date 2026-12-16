import type { Markup } from "../scene/markup";
import type { FormField } from "../forms/forms";
import type { SpellTarget } from "./check";

/**
 * Everything §358 checks: *"markups and form fields in the active PDF"*.
 *
 * ## ⚠⚠ This is a WHITELIST, and this repo's standing warning applies
 *
 * *"When a field is added to a markup, grep every whitelist it must cross."*
 * This is one of them, and it is the easy one to forget because nothing breaks
 * when it is wrong — a text field missing from `FIELDS` is simply never
 * checked, and a spell checker that silently skips a whole class of text looks
 * exactly like one finding nothing to report.
 *
 * ⚠ `comments` is the dangerous entry. It lives on **BaseMarkup**, so *every*
 * markup can carry one — a rectangle, a cloud, a count — and a collector that
 * only walked the obviously text-bearing types (`text`, `callout`, `note`)
 * would miss every markup comment in the document while appearing to work.
 */
export const FIELDS = ["content", "label", "comments"] as const;

/** A human name for the thing carrying the text, for the walker's context line. */
function labelFor(m: Markup, field: string): string {
  const subject = (m as { subject?: string }).subject;
  const kind = subject && subject.trim() ? subject : m.type;
  return field === "comments" ? `${kind} — comment` : String(kind);
}

/**
 * Markup text, in document order.
 *
 * ⚠ One target per FIELD, not per markup: a callout with both `content` and a
 * `comments` note carries two independent pieces of text, and merging them
 * would make an offset returned by the checker meaningless against either.
 */
export function markupTargets(markups: readonly Markup[]): SpellTarget[] {
  const out: SpellTarget[] = [];
  for (const m of markups) {
    for (const field of FIELDS) {
      const text = (m as unknown as Record<string, unknown>)[field];
      if (typeof text !== "string" || !text.trim()) continue;
      out.push({ id: `${m.id}:${field}`, label: labelFor(m, field), text });
    }
    /**
     * ⚠⚠ **REPLY TEXT, and it was missed until the whitelist guard found it.**
     * `replies?: Reply[]` is a real thread (§543 ships), each carrying authored
     * `text` — prose a person typed, in the same document, invisible to a
     * collector that only walked the markup's own string fields. It is not in
     * `FIELDS` because it is not a string ON the markup; it is a nested array,
     * which is precisely why a field-name sweep does not see it. *A whitelist
     * over one shape cannot see knowledge stored in another* — rule 7, in the
     * collector rather than in a search.
     *
     * ⚠ A reply carrying only a review `status` has empty `text` and is
     * skipped: an "Accepted" with no words is not something to spell-check.
     */
    for (const r of (m as unknown as { replies?: { id: string; text?: string }[] }).replies ?? []) {
      if (!r.text || !r.text.trim()) continue;
      out.push({ id: `${m.id}:reply:${r.id}`, label: `${labelFor(m, "content")} — reply`, text: r.text });
    }
    for (const ph of m.photos ?? []) {
      if (!ph.caption || !ph.caption.trim()) continue;
      out.push({ id: `${m.id}:photo:${ph.id}`, label: `${labelFor(m, "content")} — photo caption`, text: ph.caption });
    }
    for (const clip of m.audioNotes ?? []) {
      if (!clip.label || !clip.label.trim()) continue;
      out.push({ id: `${m.id}:audio:${clip.id}`, label: `${labelFor(m, "content")} — voice note label`, text: clip.label });
    }
    for (const vid of m.videos ?? []) {
      if (!vid.label || !vid.label.trim()) continue;
      out.push({ id: `${m.id}:video:${vid.id}`, label: `${labelFor(m, "content")} — video clip label`, text: vid.label });
    }
  }
  return out;
}

/**
 * Form-field VALUES — what someone typed, not the field's name.
 *
 * ⚠⚠ The name (`/T`) is deliberately not checked. It is a machine identifier
 * chosen by whoever authored the form (`emp_addr_1`, `DwgNo`), it is not
 * prose, and flagging it would report a "mistake" the user cannot correct
 * without breaking the form's data — an unfixable finding is worse than none.
 *
 * ⚠ Radio groups and checkboxes share one `/T` across several widgets and hold
 * one answer; `readFormFields` already flattens that, so a group contributes
 * its answer once rather than once per widget.
 */
export function formFieldTargets(fields: readonly FormField[]): SpellTarget[] {
  const seen = new Set<string>();
  const out: SpellTarget[] = [];
  for (const f of fields) {
    if (!f.value || !f.value.trim()) continue;
    // ⚠ Keyed by NAME: several widgets of one group would otherwise queue the
    // same answer several times and the walker would ask about it repeatedly.
    if (seen.has(f.name)) continue;
    seen.add(f.name);
    out.push({ id: `field:${f.name}`, label: `Field “${f.name}”`, text: f.value });
  }
  return out;
}

/** Everything to check, markups first — they are what a drafter is looking at. */
export function allTargets(markups: readonly Markup[], fields: readonly FormField[]): SpellTarget[] {
  return [...markupTargets(markups), ...formFieldTargets(fields)];
}

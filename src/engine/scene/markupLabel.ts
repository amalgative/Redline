import type { Markup } from "./markup";

/**
 * A markup's LABEL (owner, 2026-10-03: a way to label markups and group them by label — and, asked how: **a built-in Label column + Group by**).
 *
 * ## ⚠⚠ One label per markup, and it is stored in a place that ALREADY travels
 *
 * - A **symbol** and a **flag** already have a label of their own — the text in the glyph, the
 *   caption beside the tab. That IS their label: the list shows it and editing it in the list
 *   edits what is drawn. A second, list-only label on those two would be two fields with one
 *   name, in the Properties panel side by side.
 * - Every other type keeps its label in `markup.custom["label"]` — the record custom columns
 *   use. That is deliberate: `custom` is already written to the sidecar, exported into the PDF
 *   (`pdfAnnots.ts`) and passed through by the collaboration server, so a label needs no new
 *   field, no schema bump and no second export path to forget.
 *
 * ⚠ Custom column ids are `crypto.randomUUID()`, so a user's own column can never be `label`.
 *
 * ⚠ **A stated gap against `Feature_list.md` §950:** Revu's measurement Label *"appears on the
 * markup itself by default"*. This one is a list value — it is drawn on the sheet only for the
 * two types that always drew theirs.
 */
export const LABEL_KEY = "label";

const ownsLabel = (m: Markup): m is Markup & { label?: string } => m.type === "symbol" || m.type === "flag";

export function markupLabel(m: Markup): string {
  if (ownsLabel(m)) return m.label ?? "";
  return m.custom?.[LABEL_KEY] ?? "";
}

/**
 * The patch that sets `m`'s label. ⚠ An empty label REMOVES the entry rather than storing
 * `""` — and removes `custom` itself when that was its last key — so a markup that was
 * labelled and then cleared is byte-identical to one that never was.
 */
export function labelPatch(m: Markup, text: string): Partial<Markup> {
  const t = text.trim();
  if (ownsLabel(m)) return { label: t || undefined } as Partial<Markup>;
  const rest = { ...(m.custom ?? {}) };
  delete rest[LABEL_KEY];
  if (t) return { custom: { ...rest, [LABEL_KEY]: t } };
  return { custom: Object.keys(rest).length ? rest : undefined };
}

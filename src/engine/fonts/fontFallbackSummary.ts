import type { FontFallback, FontFallbackReason } from "./prepareFace";

/**
 * `spec.md` §62.3 — the export's fallback reports as ONE clause, or null.
 *
 * ⚠ Built on `degradeSummary.ts`'s discipline: null when there is nothing to say,
 * the facts only (the caller owns "Saved"), and one wording for every caller.
 * ⚠ Families are named, and grouped by WHY: "its license forbids embedding" asks
 * the user to pick another font; "not installed on this computer" tells them the
 * file came from someone else. Collapsing the two tells them neither.
 * ⚠ Reports repeat — the annotations path embeds per markup, and "both" mode runs
 * both paths — so families are counted once, case-insensitively.
 */

type WholeFontReason = Exclude<FontFallbackReason, "borrowed" | "no-glyph">;

const WHY: Record<WholeFontReason, string> = {
  restricted: "its license does not allow embedding",
  "not-installed": "not installed on this computer",
  unreadable: "the font file could not be read",
};
const ORDER: WholeFontReason[] = ["restricted", "not-installed", "unreadable"];

const list = (names: string[]) =>
  names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** Each character once, in first-seen order. */
const uniq = (s: string) => [...new Set([...s])].join("");

export function summarizeFontFallbacks(records: readonly FontFallback[]): string | null {
  const groups = new Map<WholeFontReason, Map<string, string>>();
  // §62.3 — characters, per (font, donor): borrowed, or with no donor at all.
  const glyphs = new Map<string, { family: string; from: string | null; chars: string }>();
  for (const r of records) {
    if (r.reason === "borrowed" || r.reason === "no-glyph") {
      const from = r.reason === "borrowed" ? (r.from ?? "") : null;
      const k = `${r.family.trim().toLowerCase()}|${from ?? ""}`;
      const e = glyphs.get(k) ?? { family: r.family.trim(), from, chars: "" };
      e.chars = uniq(e.chars + (r.chars ?? ""));
      glyphs.set(k, e);
      continue;
    }
    const g = groups.get(r.reason) ?? new Map<string, string>();
    const k = r.family.trim().toLowerCase();
    if (!g.has(k)) g.set(k, r.family.trim());
    groups.set(r.reason, g);
  }
  const parts = ORDER.filter((why) => groups.get(why)?.size).map((why) => {
    const names = [...groups.get(why)!.values()];
    const what = names.length === 1 ? `${names[0]} (${WHY[why]})` : `${list(names)} (${WHY[why].replace(/^its /, "their ")})`;
    return what;
  });
  const clauses: string[] = [];
  if (parts.length) clauses.push(`text in ${list(parts)} was saved in a standard PDF font instead`);
  for (const g of glyphs.values()) {
    if (!g.chars) continue;
    clauses.push(
      g.from
        ? `${g.family} has no ${g.chars}, so ${[...g.chars].length === 1 ? "it was" : "they were"} drawn in ${g.from}`
        : // ⚠⚠ About the CHAIN, not the machine: only the fallback families were
          // searched, and on Fedora 110 installed fonts have the → none of them had
          // (Linux session, 2026-09-17). "No installed font has →" would be false there.
          `none of the fonts Redline borrows from has ${g.chars} (used in ${g.family} text), so ${[...g.chars].length === 1 ? "it" : "they"} could not be drawn`,
    );
  }
  return clauses.length ? clauses.join("; ") : null;
}

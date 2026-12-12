/**
 * `spec.md` §62.2 — a saved family name as a CSS `font-family` value, for the canvas
 * (`ctx.font`), text measurement and the text editor overlay alike.
 *
 * ⚠⚠ **Quoted, because unquoted fails SILENTLY.** These three sites wrote
 * `${px}px ${fontFamily}`. That parses for "Arial" and "Times New Roman", but a
 * family with a digit, a period or other punctuation ("Font Awesome 5", "Source
 * Sans 3", "St. Ryde") is not a valid unquoted name, and an invalid `ctx.font`
 * assignment is IGNORED — the canvas keeps whatever font it had last, so the markup
 * draws in some other markup's font with nothing reported. §62 is what made such
 * names choosable.
 *
 * ⚠ A value that is already a STACK (`"Courier New, monospace"`), or already quoted,
 * passes through: documents saved before §62 may hold one, and `standardFontFor`'s
 * header says the canvas must keep honouring it.
 */
export function cssFontFamily(family: string): string {
  const f = (family ?? "").trim();
  if (!f) return "sans-serif";
  if (f.includes(",") || /^["']/.test(f)) return f;
  return `"${f.replace(/["\\]/g, "\\$&")}"`;
}

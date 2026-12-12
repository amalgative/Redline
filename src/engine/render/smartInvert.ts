/** Mirror the raster's `invert(1) hue-rotate(180deg)` for a single CSS hex color.
 *  Used to keep near-black markup ink legible when Dark Sheets is on, while
 *  leaving saturated colors recognizable. Alpha (#rrggbbaa) is preserved. */
export function smartInvertColor(hex: string): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
  if (!m) return hex; // named colors / rgba() strings pass through unchanged
  let h = m[1];
  if (h.length === 3 || h.length === 4) h = h.split("").map((c) => c + c).join("");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const a = h.length === 8 ? h.slice(6, 8) : "";
  // invert
  const ir = 255 - r, ig = 255 - g, ib = 255 - b;
  // hue-rotate(180deg) matrix (cos=-1, sin=0)
  const nr = -0.574 * ir + 1.430 * ig + 0.144 * ib;
  const ng =  0.426 * ir + 0.430 * ig + 0.144 * ib;
  const nb =  0.426 * ir + 1.430 * ig - 0.856 * ib;
  const to = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
    .toString(16).padStart(2, "0");
  return `#${to(nr)}${to(ng)}${to(nb)}${a}`;
}

/**
 * Near-black or near-white, whichever reads better on `hex`.
 *
 * Shared because a caption drawn ON a coloured chip has to pick its colour the
 * same way on the canvas and in the PDF bake — the two disagreeing is how a
 * saved file ends up with white text on a pale tab.
 */
export function contrastText(hex: string): string {
  const h = hex.replace("#", "");
  const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const r = parseInt(n.slice(0, 2), 16) / 255;
  const g = parseInt(n.slice(2, 4), 16) / 255;
  const b = parseInt(n.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return lum > 0.4 ? "#0a0a0a" : "#f5f7fa";
}

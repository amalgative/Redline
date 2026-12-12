/**
 * Page-label numbering schemes for Document ▸ Number Pages (Feature_list "Number
 * Pages": change the labels shown in the thumbnail view). A scheme turns a page's
 * running number into a styled string; a prefix is prepended. Pure functions.
 */

export type LabelStyle = "decimal" | "roman-lower" | "roman-upper" | "alpha-lower" | "alpha-upper" | "none";

export const LABEL_STYLES: { value: LabelStyle; label: string }[] = [
  { value: "decimal", label: "1, 2, 3 (decimal)" },
  { value: "roman-upper", label: "I, II, III (Roman)" },
  { value: "roman-lower", label: "i, ii, iii (roman)" },
  { value: "alpha-upper", label: "A, B, C" },
  { value: "alpha-lower", label: "a, b, c" },
  { value: "none", label: "None (prefix only)" },
];

const ROMAN: [number, string][] = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

function toRoman(n: number): string {
  if (n <= 0) return String(n);
  let out = "";
  let rem = n;
  for (const [v, s] of ROMAN) {
    while (rem >= v) {
      out += s;
      rem -= v;
    }
  }
  return out;
}

/** Spreadsheet-style bijective base-26: 1→A, 26→Z, 27→AA, 28→AB, … */
function toAlpha(n: number): string {
  if (n <= 0) return String(n);
  let out = "";
  let rem = n;
  while (rem > 0) {
    const r = (rem - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    rem = Math.floor((rem - 1) / 26);
  }
  return out;
}

/** Format a running number `n` (≥ 1 for styled schemes) in the given style. */
export function formatLabelNumber(n: number, style: LabelStyle): string {
  switch (style) {
    case "decimal":
      return String(n);
    case "roman-upper":
      return toRoman(n);
    case "roman-lower":
      return toRoman(n).toLowerCase();
    case "alpha-upper":
      return toAlpha(n);
    case "alpha-lower":
      return toAlpha(n).toLowerCase();
    case "none":
      return "";
  }
}

/** Full label for the k-th page of a run (0-based k): prefix + styled(start + k). */
export function buildLabel(prefix: string, style: LabelStyle, start: number, k: number): string {
  return `${prefix}${formatLabelNumber(start + k, style)}`;
}

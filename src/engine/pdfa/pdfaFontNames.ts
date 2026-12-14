import type { FaceFile } from "../fonts/prepareFace";

/** A font name as a PDF writes it, taken apart. */
export interface ParsedFontName {
  /** The name without a subset tag (`ABCDEF+`). */
  postScriptName: string;
  family: string;
  bold: boolean;
  italic: boolean;
}

/** The base-14 names, whose families are not spelled in the name itself. */
const BASE14_FAMILY: Record<string, string> = { Helvetica: "Helvetica", Times: "Times", Courier: "Courier" };

/**
 * `Arial-BoldItalicMT`, `TimesNewRomanPS-BoldMT`, `Helvetica-Oblique`, `Arial,Bold`,
 * `ABCDEF+Calibri-Light` → family and style.
 * ⚠ A heuristic over naming CONVENTIONS, used only to find an installed face and to
 * word a question; the PostScript name is tried first and needs no heuristic.
 */
export function parseFontName(baseFont: string): ParsedFontName {
  const postScriptName = baseFont.replace(/^\/?/, "").replace(/^[A-Z]{6}\+/, "");
  const [rawFamily, rawStyle = ""] = postScriptName.split(/[-,]/, 2);
  const style = rawStyle.toLowerCase();
  const bold = /bold|black|heavy|semibold|demi/.test(style);
  const italic = /italic|oblique/.test(style);
  let family = rawFamily.replace(/(PSMT|PS|MT)$/, "");
  if (family === "Times" || /^Times(-Roman)?$/.test(postScriptName)) family = "Times";
  family = BASE14_FAMILY[family] ?? family.replace(/([a-z])([A-Z])/g, "$1 $2");
  return { postScriptName, family, bold, italic };
}

/** Metric-compatible families, in preference order — §58.1.1's lookalike table. */
export const LOOKALIKES: Record<string, string[]> = {
  helvetica: ["Arial", "Liberation Sans", "Arimo", "Helvetica Neue"],
  arial: ["Liberation Sans", "Arimo", "Helvetica"],
  times: ["Times New Roman", "Liberation Serif", "Tinos"],
  "times new roman": ["Liberation Serif", "Tinos", "Times"],
  courier: ["Courier New", "Liberation Mono", "Cousine"],
  "courier new": ["Liberation Mono", "Cousine", "Courier"],
  calibri: ["Carlito"],
  cambria: ["Caladea"],
};

/** What the converter needs from the computer's fonts. */
export interface PdfaFontSource {
  /** The installed face that IS this font — by PostScript name, else family and style. */
  exact(name: ParsedFontName): Promise<FaceFile | null>;
  /** Installed families that could stand in for it, from `LOOKALIKES`. */
  lookalikes(name: ParsedFontName): string[];
  /** A named family's face at this style. */
  face(family: string, bold: boolean, italic: boolean): Promise<FaceFile | null>;
}

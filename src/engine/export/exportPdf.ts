import { validCutouts } from "../measure/cutouts";
import { hatchCell, hatchCellStream, type HatchId } from "../scene/hatch";
import { customHatchOf, customHatchSegments } from "../palettes/hatchSets";
import { STYLABLE_CLOSED, styledOutline, type StyledLine } from "../palettes/lineStylePath";
import { areaCentroid, centroidMarkArms } from "../measure/centroid";
import {
  BlendMode,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNull,
  PDFNumber,
  PDFRef,
  PDFString,
  StandardFonts,
  concatTransformationMatrix,
  degrees,
  PDFOperator,
  PDFOperatorNames,
  popGraphicsState,
  pushGraphicsState,
  radians,
  rgb,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import {
  arcPoints,
  arrowBranchChain,
  calloutDrawsBorder,
  calloutDrawsLeaders,
  calloutFrameBox,
  calloutFramePoints,
  calloutLeaderChain,
  resolveConnectors,
  FLAG_NOTCH,
  flagLabelInside,
  flagLabelSize,
  lengthDimLabelAnchor,
  lengthDimPoints,
  markupCenter,
  markupRotation,
  measureLabelAnchor,
  polyChain,
  rotatePoint,
  type Markup,
  type Point,
  COUNT_MARKER_RADIUS,
} from "../scene/markup";
import { arrowHeadLength, dimDotRadius, dimSlashHalfLength, dimTickHalfLength, dimWitnessOvershoot } from "../scene/arrowHead";
import { cloudPolyline, cloudRadius } from "../render/cloud";
import { effectiveDash } from "../render/dash";
import { countGlyphSvgPath, countGlyphWidth } from "../render/countGlyph";
import {
  DEFAULT_LABEL_SIZE,
  labelChipWidth,
  labelLines,
  layoutMeasureLabel,
  resolveLabelBg,
  type MeasureLabelStyle,
} from "../render/measureLabel";
import { measureLabelText, type MeasureLabelText } from "../measure/labelText";
import { layoutTextBlock } from "./textLayout";
import type { ResolvedTextStyle, TextSpan } from "../scene/textSpan";
import type { OutlineNode } from "../render/PdfRenderer";
import { hexToComponents } from "../bookmarks/outlineColor";
import { contrastText } from "../render/smartInvert";
import { getSymbol } from "../symbols/symbols";
import type { Layer } from "../scene/layer";
import { resolveCalibration, type DocCalibration, type ScaleCalibration } from "../measure/calibration";
import type { PageOrigin } from "../measure/pageOrigin";
import { SELF_SOURCE, type PageEntry } from "../../state/pageModelStore";
import { EMPTY_DOC_FLAGS, parseDocFlags, type DocFlags } from "../flags/flags";
import { EMPTY_DOC_LINKS, parseDocLinks, type DocLinks } from "../links/links";
import { EMPTY_DOC_SPACES, parseDocSpaces, type DocSpaces } from "../spaces/spaces";
import { EMPTY_STITCH, parseDocStitch, type DocStitch } from "../pages/stitchDoc";
import { buildLegend, type Legend } from "../measure/legend";
import type { Units } from "../settings/schema";
import {
  isEmptyLegend, layoutLegend,
  type LegendBox, type LegendConfig,
} from "../measure/legendPlace";
import {
  isEmptyHeaderFooter, slotPosition, slotsForPage,
  type HeaderCtx, type HeaderFooterConfig,
} from "../headers/headers";
import {
  appliesToPage as watermarkAppliesToPage, isEmptyWatermark, watermarkOrigin,
  type WatermarkConfig,
} from "../watermark/watermark";
import { applyMatrix, canonicalSize, canonicalToUser, isIdentity, normalizeQuarter, type Matrix, type PdfBox } from "./pageTransform";
import { applyModel3DWindows, isModel3DWindow } from "../model3d/window";
import { addHyperlinkAnnotations, addMarkupAnnotations, removeReplacedAnnotations } from "./pdfAnnots";
import fontkit from "@pdf-lib/fontkit";
import { prepareFace, type ExportFonts, type FontFallbackReason } from "../fonts/prepareFace";
import { MeasureDicts } from "./measureDict";
import type { AnnotDegrade } from "./pdfAnnots";
import { isWinAnsiEncodable, winAnsiSafe } from "./winAnsi";
import { readAttachments } from "../attachments/attachments";
import { sweepOrphans, transitiveClosure } from "../documents/objectGraph";
import { pdfText } from "../pdfText";
import { layoutLegendInBox, resolveLegend } from "../measure/legendMarkup";

/** Embedded-file name carrying the editable markup data for round-trip re-edit. */
export const MARKUPS_ATTACHMENT = "amalgative-markups.json";

/**
 * Current embedded-payload schema version. v1 was a bare `Markup[]`; v2 wraps it
 * in an envelope that also carries markup layers + the active layer; v3 adds the
 * panel-only flag state (unlinked flags have no markup to ride on); v4 adds the
 * XFDF passthrough vault. Readers still accept every older form (see
 * parseMarkupsPayload) — a pre-v4 document simply has an empty vault.
 */
export const MARKUPS_FORMAT_VERSION = 4;

const EMPTY_CALIBRATION: DocCalibration = { regions: [], default: null, pages: {} };

/** The scene state that round-trips through a saved PDF. */
export interface MarkupsPayload {
  markups: Markup[];
  layers: Layer[];
  activeLayerId: string | null;
  /** Scale-calibration cascade (set default + per-page). */
  calibration: DocCalibration;
  /** Panel-only flag state: unlinked flags, panel text style, display order.
   *  Linked flags need nothing here — they ARE markups. */
  flags: DocFlags;
  /** Places + hyperlinks (Feature_list §1709-1740). Neither is a markup, so
   *  neither rides in `markups`. */
  links: DocLinks;
  /** Rooms/zones that auto-tag markups (Feature_list §137). Not markups either. */
  spaces: DocSpaces;
  /** Stitching regions, matchlines and pairings (§1742-1760). Not markups (see
   *  `pages/stitchDoc.ts`). ⚠ OPTIONAL, and no MARKUPS_FORMAT_VERSION bump:
   *  every file written before this key existed simply has no stitching, which
   *  `EMPTY_STITCH` already means. Bumping would make older files unreadable to
   *  buy nothing. */
  stitch?: DocStitch;
  /** Headers & Footers (§267-271). Optional — absent means none. */
  headerFooter?: HeaderFooterConfig | null;
  /**
   * The watermark drawn over every page it applies to.
   *
   * ⚠ Optional and no format-version bump, for the reason the sibling above
   * gives: a file written before this key simply has no watermark, which is what
   * its absence already means. Compatible in both directions.
   */
  watermark?: WatermarkConfig | null;
  /**
   * XFDF rule R5's passthrough vault: verbatim XML of annotations imported from
   * another tool that we have no model for.
   *
   * Persisted because the vault is worthless if it only lives for one session —
   * import someone's review XFDF, save, reopen, export, and their annotations
   * would be gone again. Not markups (we can't render or edit them), so a
   * sibling of `markups` like `flags` and `links`, not a field on one.
   */
  xfdfVault: string[];
}

/**
 * §43.1 — one saved origin, or null when it is not one.
 *
 * ⚠ ONE reader for both levels. It exists because there were two readings of the
 * same shape in this file — a validating one for pages and an unchecked cast for
 * regions — and the second is invisible until somebody's file is wrong.
 */
function readOrigin(v: unknown): PageOrigin | null {
  const o = v as { point?: { x?: unknown; y?: unknown }; angleDeg?: unknown } | null | undefined;
  if (!o || typeof o.point?.x !== "number" || typeof o.point?.y !== "number" || typeof o.angleDeg !== "number") {
    return null;
  }
  /* ⚠ NaN and Infinity are `typeof "number"`. A NaN origin does not throw — it
     makes every coordinate measured from it NaN, silently. */
  if (!Number.isFinite(o.point.x) || !Number.isFinite(o.point.y) || !Number.isFinite(o.angleDeg)) return null;
  return { point: { x: o.point.x, y: o.point.y }, angleDeg: o.angleDeg };
}

/** Read a saved calibration, accepting the new object OR the old per-page record. */
function readCalibration(o: Record<string, unknown>): DocCalibration {
  const c = o.calibration;
  if (c && typeof c === "object" && "pages" in (c as object)) {
    const dc = c as { default?: unknown; pages?: unknown; regions?: unknown; origins?: unknown };
    /*
     * §43.1 — page origins, keyed by page like `pages`.
     * ⚠⚠ This reader rebuilds the calibration FIELD BY FIELD, so a field it does not
     * name is DROPPED on every reopen: origins set, saved into the file, and gone the
     * next time it is opened. (Region origins always survived — a region is read
     * whole.) Only entries shaped like an origin are kept; a document that never had
     * any gets no `origins` key at all, as before.
     */
    const origins: Record<number, PageOrigin> = {};
    if (dc.origins && typeof dc.origins === "object") {
      for (const [k, v] of Object.entries(dc.origins as Record<string, unknown>)) {
        const o = readOrigin(v);
        if (o) origins[Number(k)] = o;
      }
    }
    /*
     * ⚠⚠ A REGION's origin goes through the SAME check, and it did not used to.
     * The line below read `dc.regions as DocCalibration["regions"]` — an unchecked
     * cast — so a page origin was validated and a Viewport's was taken on trust,
     * from the same file, one line apart. A region carrying `{point:{x:"0"},…}`
     * (a hand-edited `.amed`, a foreign writer, a truncated save) became NaN at
     * `toOriginCoords`, and NaN does not throw: the readout goes blank and every
     * typed coordinate inside that Viewport lands nowhere, with nothing refused.
     * ⚠ A bad origin drops the ORIGIN, never the region — the region carries a
     * SCALE, and losing that silently reverts real measurements to points, which
     * `hasCalibrationState` already records as the more expensive failure.
     */
    const regions = (Array.isArray(dc.regions) ? (dc.regions as DocCalibration["regions"]) : []).map((r) => {
      if (!("origin" in r)) return r;
      const o = readOrigin((r as { origin?: unknown }).origin);
      if (o) return { ...r, origin: o };
      const { origin: _bad, ...rest } = r;
      return rest as typeof r;
    });
    return {
      regions,
      default: (dc.default as ScaleCalibration | null) ?? null,
      pages: (dc.pages && typeof dc.pages === "object" ? dc.pages : {}) as Record<number, ScaleCalibration>,
      ...(Object.keys(origins).length ? { origins } : {}),
    };
  }
  // Legacy: a bare per-page record under `calibrations`.
  if (o.calibrations && typeof o.calibrations === "object") {
    return { regions: [], default: null, pages: o.calibrations as Record<number, ScaleCalibration> };
  }
  return { regions: [], default: null, pages: {} };
}

/** Normalize either the legacy bare `Markup[]` or a v2 envelope into a payload. */
export function parseMarkupsPayload(raw: unknown): MarkupsPayload | null {
  if (Array.isArray(raw)) {
    // Legacy v1: a bare markup array, no layer/calibration metadata.
    return {
      markups: raw as Markup[],
      layers: [],
      activeLayerId: null,
      calibration: EMPTY_CALIBRATION,
      flags: EMPTY_DOC_FLAGS,
      links: EMPTY_DOC_LINKS,
      spaces: EMPTY_DOC_SPACES,
      stitch: EMPTY_STITCH,
      xfdfVault: [],
    };
  }
  if (raw && typeof raw === "object") {
    const o = raw as Record<string, unknown>;
    if (Array.isArray(o.markups)) {
      return {
        markups: o.markups as Markup[],
        layers: Array.isArray(o.layers) ? (o.layers as Layer[]) : [],
        activeLayerId: typeof o.activeLayerId === "string" ? o.activeLayerId : null,
        calibration: readCalibration(o),
        // Absent before v3 — a pre-v3 document simply has no unlinked flags.
        flags: parseDocFlags(o.flags) ?? EMPTY_DOC_FLAGS,
        // Absent before links existed — an older document simply has none.
        links: parseDocLinks(o.links) ?? EMPTY_DOC_LINKS,
        spaces: parseDocSpaces(o.spaces) ?? EMPTY_DOC_SPACES,
        // ⚠⚠ This line was MISSING, and `App.tsx`'s reopen guards on
        // `payload?.stitch` — so the guard was permanently false, the restore
        // never ran, and the autosave wrote the empty store back over the file.
        // Opening a document destroyed its stitching. See `parseDocStitch`.
        stitch: parseDocStitch(o.stitch) ?? EMPTY_STITCH,
        // ⚠ No MARKUPS_FORMAT_VERSION bump for this key. The version is
        // INFORMATIONAL — nothing above reads it to decide what to parse, every
        // field is read defensively — so an optional new sibling is compatible
        // in both directions: an older build ignores it, and a newer one treats
        // its absence as "no headers". The owner has flagged format-version
        // churn as expensive to walk back, so it is not spent where it buys
        // nothing.
        headerFooter: (o.headerFooter as HeaderFooterConfig | undefined) ?? null,
        watermark: (o.watermark as WatermarkConfig | undefined) ?? null,
        // Absent before v4. Strings only — anything else in that slot is not
        // XML we wrote and must not be echoed back into an export.
        xfdfVault: Array.isArray(o.xfdfVault)
          ? (o.xfdfVault as unknown[]).filter((v): v is string => typeof v === "string")
          : [],
      };
    }
  }
  return null;
}

function hexToRgb(hex: string) {
  const h = hex.replace("#", "");
  const s = h.length === 3 ? h.replace(/./g, (c) => c + c) : h;
  const r = parseInt(s.slice(0, 2), 16) / 255;
  const g = parseInt(s.slice(2, 4), 16) / 255;
  const b = parseInt(s.slice(4, 6), 16) / 255;
  return rgb(Number.isNaN(r) ? 0 : r, Number.isNaN(g) ? 0 : g, Number.isNaN(b) ? 0 : b);
}

/**
 * Dash pattern (canonical points) baked into a PDF stroke.
 *
 * ⚠⚠ **This was a THIRD copy of the five arrays**, and its own comment said so —
 * *"mirrors the canvas `applyLineDash`"*. A duplication acknowledged in a
 * comment is still a duplication: `MarkupRenderer`, `pdfAnnots` and this file
 * each held the same numbers, and the first to move would have been the
 * flag-caption defect again. `render/dash.ts` is the one definition, and it is
 * also where a CARRIED foreign array wins over the named style.
 */
function dashFor(m: Markup): number[] | undefined {
  return effectiveDash(m);
}

// pdf-lib and our canonical space share the same convention: origin bottom-left,
// Y-up. So markup coordinates map straight through — no flip.
/** Decode a data URL into bytes + its MIME type. */
function dataUrlToBytes(url: string): { bytes: Uint8Array; mime: string } {
  const comma = url.indexOf(",");
  const mime = /data:(.*?)[;,]/.exec(url.slice(0, comma))?.[1] ?? "image/png";
  const bin = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime };
}

/** Embed each unique image markup's bitmap into `doc` (PNG/JPEG) → src map. */
async function embedImages(doc: PDFDocument, markups: Markup[]): Promise<Map<string, PDFImage>> {
  const map = new Map<string, PDFImage>();
  for (const m of markups) {
    if (m.type !== "image" || map.has(m.src)) continue;
    try {
      const { bytes, mime } = dataUrlToBytes(m.src);
      map.set(m.src, mime.includes("png") ? await doc.embedPng(bytes) : await doc.embedJpg(bytes));
    } catch {
      // Un-embeddable (corrupt / unsupported) image — skip; the rest still bake.
    }
  }
  return map;
}

/** The text-box fields both the Text and Callout cases carry. Mirrors
 *  `MarkupRenderer`'s `TextBoxFields`, which its own shared helper takes. */
interface BakedTextBox {
  x: number; y: number; width: number; height: number;
  content: string; fontSize: number; lineHeight: number; textColor: string;
  bold: boolean; underline: boolean;
  /** ⚠ `italic` and `fontFamily` were ABSENT from this shape until 2026-07-30,
   *  which is where the bug lived: the baker could not honour what it was never
   *  handed. The canvas has read both all along (`drawTextGlyphs` builds
   *  `${italic}${bold}${px} ${fontFamily}`), so an italic Courier note drew
   *  italic Courier on screen and baked upright Helvetica. Found by the
   *  canvas-vs-bake sweep (`tools/bake-audit`) and confirmed by grep: neither
   *  name occurred anywhere in this file. */
  italic: boolean;
  fontFamily: string;
  align: "left" | "center" | "right";
  vAlign?: "top" | "middle";
  /** ⚠ Same story one field later: `spans` (per-run typography, 2026-09-19) is
   *  here for exactly the reason `italic` and `fontFamily` had to be added — a
   *  baker cannot honour what it is never handed, and the canvas reads it. */
  spans?: TextSpan[];
}

/**
 * The StandardFonts a baked text box can use, by family and style.
 *
 * ⚠ **Three families, not fourteen.** `settings.fontFamily` is a free
 * `z.string()`, so anything can arrive here; the PDF StandardFonts are the only
 * ones available without shipping and subsetting real font files, and §0.4's
 * rule about real drawings cuts the other way for once — a family we cannot
 * embed must degrade to something legible rather than fail the save.
 * {@link pickStandardFont} therefore falls back to Helvetica by design.
 */
const FONT_FAMILIES: Record<string, [StandardFonts, StandardFonts, StandardFonts, StandardFonts]> = {
  // [regular, bold, italic, boldItalic]
  courier: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
  helvetica: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
  times: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
};

/**
 * Map a CSS-ish family name onto one of {@link FONT_FAMILIES}.
 *
 * ⚠ The canvas is handed the family verbatim in a CSS `font` string, so it
 * honours whatever the OS resolves — including a stack like
 * `"Courier New, monospace"`. Matching on a substring rather than equality is
 * what keeps the two ends agreeing about which of the three this is.
 */
export function standardFontFor(family: string, bold: boolean, italic: boolean): StandardFonts {
  const f = (family || "").toLowerCase();
  const key =
    /courier|mono/.test(f) ? "courier"
    : /times|georgia|serif/.test(f) && !/sans-serif/.test(f) ? "times"
    : "helvetica";
  return FONT_FAMILIES[key][(bold ? 1 : 0) + (italic ? 2 : 0)];
}

/** The fonts one export needs: chrome's two, plus a resolver for text boxes. */
export interface TextFonts {
  /** Helvetica — headers, the legend, count/measure chrome. */
  regular: PDFFont;
  bold: PDFFont;
  /** ⚠ Never null: `embedTextFonts` pre-embeds every combination the markups
   *  actually use, and anything unforeseen falls back to `regular` rather than
   *  throwing inside a save.
   *
   *  ⚠⚠ **The `?? regular` fallback is UNREACHABLE today and a mutant deleting
   *  it survives.** Every caller scans the same markups it then draws, so the
   *  cache always holds what `pick` asks for. It is kept because the two are
   *  separated by the whole draw path — `pdfAnnots.ts` builds its own scratch
   *  document and scans a single markup — and a throw here would sink a save
   *  rather than lose a font. Labelled rather than given a test that cannot
   *  fail. */
  pick: (family: string, bold: boolean, italic: boolean) => PDFFont;
  /**
   * `spec.md` §62.3 — a string as RUNS, each in a font that can draw it.
   *
   * ⚠⚠ **A face that lacks a character does not get to draw it as an empty box.**
   * The canvas borrows such a character from another font; the file does the same
   * (owner, 2026-09-17): each character the markup's own font lacks is drawn in the
   * first installed fallback family that has it (`ExportFonts.fallbackFamilies`).
   * Only when none does is it left to the primary font — `?` for a StandardFont,
   * which throws on anything else, and the face's own missing-glyph box for an
   * embedded one — and that is reported too.
   * Control characters are dropped in every font.
   */
  runs: (family: string, bold: boolean, italic: boolean) => (s: string) => TextRun[];
  /** The width of `s` at `size`, measured run by run — what `runs` will draw. */
  measure: (family: string, bold: boolean, italic: boolean) => (s: string, size: number) => number;
}

/** A stretch of one line drawn in one font. */
export interface TextRun {
  text: string;
  font: PDFFont;
}

/** Families that ARE a StandardFont: falling back to it changes nothing visible. */
const STANDARD_FAMILY_NAMES = new Set(["helvetica", "courier", "times", "times roman", "times-roman"]);

/** Drops what no font draws — control characters — and nothing else. */
export const dropControls = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, "");

const faceKey = (family: string, bold: boolean, italic: boolean) => `${family}\x00${bold ? 1 : 0}${italic ? 1 : 0}`;

/**
 * Does an EMBEDDED face carry a glyph for this code point.
 * ⚠ Through pdf-lib's embedder, which is not public API: `PDFFont` keeps the fontkit
 * font it parsed, and asking it is the only way to know without parsing the `cmap`
 * a second time. It THROWS if that path moves, and the throw is caught as an
 * unreadable face — never every character silently reading as missing.
 */
function faceHasGlyph(font: PDFFont): (cp: number) => boolean {
  const fk = (font as unknown as { embedder?: { font?: { hasGlyphForCodePoint?: (cp: number) => boolean } } }).embedder?.font;
  if (typeof fk?.hasGlyphForCodePoint !== "function") throw new Error("pdf-lib's embedder no longer exposes its fontkit font");
  return (cp) => fk.hasGlyphForCodePoint!(cp);
}

const isControl = (cp: number) => cp < 0x20 || (cp >= 0x7f && cp <= 0x9f);

/**
 * Embed Helvetica plus exactly the variants this document's text boxes ask for.
 *
 * ⚠ **Scanned rather than embedding all twelve**, to avoid twelve `embedFont`
 * calls on every export including the ones with no text at all.
 *
 * ⚠⚠ **A mutant that embeds all twelve up front cannot be killed by any test
 * here, and that is recorded rather than papered over.** The obvious check —
 * counting `/BaseFont` in the saved bytes — reports 0 even for a font that IS
 * drawn with, so it measures nothing; see the note at the foot of
 * `textFont.test.ts`. Whether the scan changes the OUTPUT is unmeasured. It is
 * kept for the call count, which is real, not for a file-size claim, which is
 * not established.
 */
export async function embedTextFonts(doc: PDFDocument, markups: Markup[], fonts?: ExportFonts): Promise<TextFonts> {
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const cache = new Map<StandardFonts, PDFFont>([
    [StandardFonts.Helvetica, regular],
    [StandardFonts.HelveticaBold, bold],
  ]);
  /**
   * §62.3 — the markup's OWN face, when the computer has it and its licence allows.
   * ⚠⚠ Everything that goes wrong here FALLS BACK to the StandardFont below and
   * REPORTS it; nothing throws. A font is never a reason for a save to fail, and a
   * fallback nobody is told about is the silent substitution this exists to end.
   */
  const embedded = new Map<string, { font: PDFFont; has: (cp: number) => boolean }>();
  const tried = new Set<string>();
  /* ⚠ Not reported when the family IS the StandardFont it falls back to — a
     "Helvetica" markup drawn in Helvetica looks no different, and a note on every
     save of every document using the old default is a note users learn to skip. */
  const fallBack = (family: string, b: boolean, i: boolean, reason: FontFallbackReason) => {
    if (!STANDARD_FAMILY_NAMES.has(family.trim().toLowerCase())) fonts?.onFallback?.({ family, bold: b, italic: i, reason });
  };
  const embedFace = async (family: string, b: boolean, i: boolean) => {
    try {
      const file = await fonts!.lookup(family, b, i);
      const prepared = file ? prepareFace(file) : { fallback: "not-installed" as const };
      if ("fallback" in prepared) return prepared.fallback;
      doc.registerFontkit(fontkit);
      const font = await doc.embedFont(prepared.bytes, { subset: prepared.subset });
      return { font, has: faceHasGlyph(font) };
    } catch {
      return "unreadable" as const;
    }
  };
  for (const m of markups) {
    if (!("fontFamily" in m) || typeof m.fontFamily !== "string") continue;
    const b = !!m.bold;
    const i = !!m.italic;
    const key = faceKey(m.fontFamily, b, i);
    if (fonts && !tried.has(key)) {
      tried.add(key);
      const got = await embedFace(m.fontFamily, b, i);
      if (typeof got === "string") fallBack(m.fontFamily, b, i, got);
      else embedded.set(key, got);
    }
    if (embedded.has(key)) continue;
    const want = standardFontFor(m.fontFamily, b, i);
    if (!cache.has(want)) cache.set(want, await doc.embedFont(want));
  }

  const primary = (family: string, b: boolean, i: boolean) =>
    embedded.get(faceKey(family, b, i)) ?? { font: cache.get(standardFontFor(family, b, i)) ?? regular, has: isWinAnsiEncodable };

  /**
   * §62.3 — the fallback faces, embedded only for characters a markup's own font
   * lacks, in `fallbackFamilies` order, each tried at most once per document.
   */
  const borrowed: { family: string; font: PDFFont; has: (cp: number) => boolean }[] = [];
  const triedFallbacks = new Set<string>();
  const reported = new Set<string>();
  if (fonts?.fallbackFamilies?.length) {
    for (const m of markups) {
      if (!("fontFamily" in m) || typeof m.fontFamily !== "string") continue;
      const b = !!m.bold;
      const i = !!m.italic;
      const own = primary(m.fontFamily, b, i);
      const missing = new Set<number>();
      for (const ch of String((m as { content?: unknown }).content ?? "")) {
        const cp = ch.codePointAt(0)!;
        if (!isControl(cp) && !/\s/u.test(ch) && !own.has(cp)) missing.add(cp);
      }
      if (!missing.size) continue;
      const lent = new Map<string, string>();
      for (const cp of missing) {
        let donor = borrowed.find((f) => f.has(cp));
        for (const family of fonts.fallbackFamilies) {
          if (donor) break;
          if (triedFallbacks.has(family) || family.trim().toLowerCase() === m.fontFamily.trim().toLowerCase()) continue;
          triedFallbacks.add(family);
          const got = await embedFace(family, false, false);
          if (typeof got === "string") continue;
          const entry = { family, ...got };
          borrowed.push(entry);
          if (got.has(cp)) donor = entry;
        }
        const ch = String.fromCodePoint(cp);
        const k = donor?.family ?? "";
        lent.set(k, (lent.get(k) ?? "") + ch);
      }
      for (const [donor, chars] of lent) {
        const k = `${faceKey(m.fontFamily, b, i)}\x00${donor}\x00${chars}`;
        if (reported.has(k)) continue;
        reported.add(k);
        fonts.onFallback?.(
          donor
            ? { family: m.fontFamily, bold: b, italic: i, reason: "borrowed", chars, from: donor }
            : { family: m.fontFamily, bold: b, italic: i, reason: "no-glyph", chars },
        );
      }
    }
  }

  const runs = (family: string, b: boolean, i: boolean) => {
    const own = primary(family, b, i);
    const standard = !embedded.has(faceKey(family, b, i));
    return (s: string): TextRun[] => {
      const out: TextRun[] = [];
      for (const ch of s) {
        const cp = ch.codePointAt(0)!;
        if (isControl(cp)) continue;
        let font = own.font;
        let text = ch;
        if (!own.has(cp)) {
          const donor = borrowed.find((f) => f.has(cp));
          if (donor) font = donor.font;
          // ⚠ No donor: a StandardFont THROWS on the character, so it gets
          // `winAnsiSafe`'s answer ("?", or nothing for other whitespace); an
          // embedded face draws its own missing-glyph box, which was reported.
          else if (standard) text = winAnsiSafe(ch);
        }
        if (!text) continue;
        const last = out[out.length - 1];
        if (last && last.font === font) last.text += text;
        else out.push({ text, font });
      }
      return out;
    };
  };
  return {
    regular,
    bold,
    pick: (family, b, i) => primary(family, b, i).font,
    runs,
    measure: (family, b, i) => {
      const split = runs(family, b, i);
      return (s, size) => split(s).reduce((w, r) => w + r.font.widthOfTextAtSize(r.text, size), 0);
    },
  };
}

/**
 * Bake wrapped, aligned, optionally underlined glyphs inside a canonical box.
 *
 * ⚠⚠ **ONE baker for Text AND Callout, because there used to be two and both
 * were wrong.** The canvas has had a single shared `drawTextGlyphs` for both
 * cases all along; the bake kept two copies, each drawing every line at
 * `m.x + 2` from the box top and splitting only on `"\n"` — so both ignored
 * WRAPPING, `align`, `vAlign` and `underline`. Fixing the text case alone left
 * the callout copy silently wrong, which is this module's own recurring lesson:
 * *"two separate call sites in one module"* (`winAnsi.test.ts`). Mirroring the
 * canvas's structure is what stops it recurring a third time.
 *
 * ⚠ The wrapper is `MarkupRenderer`'s OWN `wrapText`, handed pdf-lib metrics —
 * it only ever calls `measureText().width`. Sharing it is what keeps the bake
 * and the canvas from drifting apart, the same reason `cloudPolyline` is shared.
 *
 * ⚠⚠ `winAnsiSafe` applies to the MEASUREMENT as well as the draw:
 * `widthOfTextAtSize` reaches the StandardFont exactly like `drawText` does, and
 * a StandardFont THROWS on an unencodable character. It cannot be hoisted to
 * sanitise `content` up front — `winAnsiSafe` drops control characters, `"\n"`
 * included, which would destroy the line breaks `wrapText` splits on.
 */
function bakeTextBlock(
  page: PDFPage,
  m: BakedTextBox,
  fonts: TextFonts,
  /** Rotates a canonical point about the markup centre (identity when unrotated). */
  P: (p: Point) => Point,
  spin: { rotate?: ReturnType<typeof radians> },
): void {
  // ⚠ The family and the italic flag join `bold` here. Before 2026-07-30 this
  // read `m.bold ? fontBold : font` — two Helvetica variants and nothing else,
  // so `italic` and `fontFamily` had no way to reach the page.
  //
  // ⚠⚠ **PER RUN since `scene/textSpan.ts` (§24), and PER FONT WITHIN each run since
  // §62.3 — the two compose, and neither may win.** A §24 run is a STYLE span (its own
  // family, size, colour, bold/italic, underline/strike). A §62.3 run is a GLYPH-COVERAGE
  // piece (the part of a string one font can actually draw, missing glyphs borrowed from
  // an installed fallback family). So each style run is split by coverage IN ITS OWN FONT.
  // ⚠ Merged 2026-09-21 from two branches that had never met. Keeping §24's side alone
  // drops glyph borrowing for every styled box; keeping §62.3's side alone drops per-run
  // styling. BOTH look right on a plain Helvetica box, which is why this is written down.
  // ▶ Width goes through `fonts.measure` — "what `runs` will draw" — so a run's layout
  // width is the sum of the pieces drawn below, and the ink and the /Rect stay together.
  const measure = (s: string, st: ResolvedTextStyle) =>
    fonts.measure(st.fontFamily, st.bold, st.italic)(s, st.fontSize);
  // ⚠ The line placement is `textLayout.ts`'s, not this function's. `pdfAnnots`
  // sizes the annotation's /Rect and /BBox around the SAME lines, and a second
  // copy of this arithmetic is how the box and the ink drift apart — which shows
  // up as text clipped in the file that was visible on screen.
  // ⚠ `dropControls`, not `winAnsiSafe`: with §62.3 a character any installed font
  // covers is drawable, and coverage is decided per font inside `fonts.runs`. Only
  // control characters are dropped up front, in every font.
  for (const line of layoutTextBlock(m, measure, dropControls)) {
    for (const run of line.runs) {
      const st = run.style;
      const col = hexToRgb(st.textColor);
      // §62.3 — THIS style run, split by glyph coverage in THIS run's font, advancing
      // along the UNROTATED baseline so a borrowed glyph sits where the canvas put it.
      const split = fonts.runs(st.fontFamily, st.bold, st.italic);
      let dx = 0;
      for (const piece of split(run.text)) {
        const t = P({ x: run.x + dx, y: line.y });
        page.drawText(piece.text, { x: t.x, y: t.y, ...spin, size: st.fontSize, font: piece.font, color: col });
        dx += piece.font.widthOfTextAtSize(piece.text, st.fontSize);
      }
      // The canvas underlines at the run's baseline, across its drawn width; a strike
      // crosses the middle of the x-height.
      // ⚠ The canvas's thickness floor is `max(1 PX, …)` — a screen-legibility guard
      // with no canonical equivalent — so only the scale-free term carries over.
      for (const dy of [st.underline ? 0 : null, st.strike ? st.fontSize * 0.28 : null]) {
        if (dy === null) continue;
        const a = P({ x: run.x, y: line.y + dy });
        const b = P({ x: run.x + run.width, y: line.y + dy });
        page.drawLine({ start: a, end: b, thickness: st.fontSize * 0.06, color: col });
      }
    }
  }
}

/**
 * Draw one markup onto a pdf-lib page in CANONICAL coordinates (the caller
 * establishes the canonical→user matrix — see {@link drawPageMarkups}).
 *
 * Exported so the annotation appearance builder can reuse it: rule R2 of
 * docs/XFDF_CONFORMANCE.md is explicit that appearance streams must come from
 * the existing draw paths, not a second renderer.
 */
/**
 * Tiling patterns already written into a document, keyed by
 * `pattern:cell:colour`.
 *
 * ⚠⚠ **Per DOCUMENT, and that is not tidiness.** The first version keyed a
 * module-level map by the pattern alone and handed the SAME `PDFRef` to every
 * export — a ref is an object number *inside one document*, so the second file
 * saved would point at whatever happened to live at that number, or at nothing.
 * A `WeakMap` on the document also lets the entries go when it does.
 */
const hatchPatterns = new WeakMap<PDFDocument, Map<string, { name: string; ref: PDFRef }>>();

/** Helvetica per document, for a custom style's repeated text. */
const STYLE_FONT = new WeakMap<PDFDocument, PDFFont>();
const BOLD_FONT = new WeakMap<PDFDocument, PDFFont>();
/** Helvetica (or Helvetica-Bold), embedded once per document. */
function helveticaOf(doc: PDFDocument, bold: boolean): PDFFont {
  const cache = bold ? BOLD_FONT : STYLE_FONT;
  let f = cache.get(doc);
  if (!f) {
    f = doc.embedStandardFont(bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
    cache.set(doc, f);
  }
  return f;
}

/**
 * Bake a custom line style's strokes and marks (§725) through pdf-lib's own drawing calls, so
 * opacity, dash and blend behave exactly as they do for an ordinary outline.
 * ⚠ `drawSvgPath` is y-DOWN from its anchor: the anchor is the page origin and every y is
 * negated, so the path lands in page space unchanged.
 * ⚠ Repeated text is drawn in Helvetica, which is WinAnsi: a character it cannot encode is
 * replaced (`winAnsiSafe`) — in the drawing only; the style's real text is in the snapshot.
 */
function bakeStyledLine(page: PDFPage, g: StyledLine, m: Markup): void {
  const color = hexToRgb(m.strokeColor);
  const blend = m.blend === "multiply" ? { blendMode: BlendMode.Multiply } : {};
  const n = (v: number) => v.toFixed(3);
  for (const s of g.strokes) {
    if (s.points.length < 2) continue;
    const d = s.points.map((p, i) => `${i ? "L" : "M"} ${n(p.x)} ${n(-p.y)}`).join(" ") + (s.closed ? " Z" : "");
    page.drawSvgPath(d, {
      x: 0, y: 0, borderColor: color, borderWidth: s.width, borderOpacity: m.strokeOpacity,
      ...(s.dash.length ? { borderDashArray: s.dash } : {}), ...blend,
    });
  }
  for (const mk of g.marks) {
    if (mk.kind === "vector") {
      if (mk.points.length < 2) continue;
      const d = mk.points.map((p, i) => `${i ? "L" : "M"} ${n(p.x)} ${n(-p.y)}`).join(" ") + (mk.closed ? " Z" : "");
      page.drawSvgPath(d, { x: 0, y: 0, borderColor: color, borderWidth: m.strokeWidth, borderOpacity: m.strokeOpacity, ...blend });
      continue;
    }
    const font = helveticaOf(page.doc, false);
    const text = winAnsiSafe(mk.text);
    if (!text) continue;
    const w = font.widthOfTextAtSize(text, mk.size);
    const c = Math.cos(mk.angle);
    const sn = Math.sin(mk.angle);
    // Centred on the mark: back half the width along the run, and down ~a third of the size across it.
    const h = mk.size * 0.35;
    page.drawText(text, {
      x: mk.x - c * (w / 2) + sn * h,
      y: mk.y - sn * (w / 2) - c * h,
      size: mk.size, font, color, opacity: m.strokeOpacity,
      rotate: radians(mk.angle), ...blend,
    });
  }
}

export function drawMarkup(
  page: PDFPage,
  m: Markup,
  fonts: TextFonts,
  images?: Map<string, PDFImage>,
  /** Resolves an ATTACHED callout leader's target, so a baked leader ends where
   *  the canvas draws it rather than at a stored point. */
  resolveMarkup?: (id: string) => Markup | undefined,
  /**
   * The measurement's dimension label, when the caller wants it baked.
   *
   * ⚠⚠ **Undefined is the ANSWER for an ordinary export, not a missing
   * argument.** Saving a round-trip PDF deliberately leaves the number out: the
   * markup rides in the embedded JSON and stays live, so a stale figure in the
   * page would contradict a mark the reader can still recalibrate. A FLATTEN has
   * no such second copy — the mark is gone afterwards and the ink is the only
   * record — which is why the caller decides and this function does not.
   */
  labels?: MeasureLabelText,
): void {
  /*
   * §725 — a CUSTOM line style, exactly as the canvas does it: the markup with its outline
   * OFF (fill and hatch as ever), then the style from `styledOutline`, the one walk both
   * renderers read. ⚠ `customLine` is removed from the copy, so this recurses once.
   */
  if ((m as { customLine?: unknown }).customLine !== undefined) {
    const styled = styledOutline(m);
    if (styled) {
      if (STYLABLE_CLOSED.has(m.type)) drawMarkup(page, { ...m, noStroke: true, customLine: undefined } as Markup, fonts, images, resolveMarkup, labels);
      bakeStyledLine(page, styled, m);
      return;
    }
  }
  const stroke = hexToRgb(m.strokeColor);
  const sw = m.strokeWidth;
  const so = m.strokeOpacity;
  const fill = m.fillColor ? hexToRgb(m.fillColor) : undefined;
  const fo = m.fillColor ? m.fillOpacity : undefined;

  /**
   * §"Hatch / fill patterns" — overlay a PDF **tiling pattern** on a shape that
   * has already been filled.
   *
   * ## ⚠⚠ HATCH FOLLOWS FILL, and that is the whole rule
   *
   * ▶ the owner, 2026-09-03. Wherever a fill bakes — `rectangle`, `ellipse`,
   * `polygon` — the hatch bakes with it. Where the fill is a **live view
   * overlay** it stays one, which is why `area` is absent from that list: its
   * case says *"the FILL is a live overlay… DELIBERATE and must not be
   * 'fixed'"*, so hatching it here would reverse a decision this function
   * explicitly warns against. **The hatch is part of the fill, so it goes
   * exactly where the fill goes and nowhere else.**
   *
   * ## ⚠⚠ A REAL TILING PATTERN, not stroked lines
   *
   * `PatternType 1`, `PaintType 1` (coloured), registered once per
   * (pattern, cell, colour) and referenced by name. The viewer repeats the
   * cell, so **the file carries ONE copy of it whatever the area** — which is
   * the answer to `CanvasStack`'s note about a dense region costing 4,000 hatch
   * segments.
   *
   * ⚠ Proven before it was written: a spike wrote one of these with `pdf-lib`
   * and **pdf.js both parsed it (`setFillColorN`) and RENDERED it** — 30
   * ink/blank transitions along a scanline through the filled square. A
   * structural check alone could not have told a tiling pattern from a blank
   * one.
   */
  const hatchOver = (outline: Point[]): void => {
    /*
     * §796 — a CUSTOM pattern wins over the built-in name, as on screen. It is not a tiling
     * cell (an arbitrary angle and spacing cannot be one), so its SEGMENTS are drawn,
     * clipped by the same outline the built-in pattern fills.
     * ⚠ The walk is `customHatchSegments`, the canvas painter's own, over this outline's
     * box in page space: one geometry, two renderers. ⚠ All or nothing — a pattern too
     * dense to finish is not drawn at all, which is the same answer the screen gives.
     */
    const custom = customHatchOf(m);
    if (custom) {
      if (outline.length < 3) return;
      const xs = outline.map((q) => q.x);
      const ys = outline.map((q) => q.y);
      const segs = customHatchSegments(
        custom,
        { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) },
        m.hatchScale ?? 1,
      );
      if (!segs || segs.length === 0) return;
      const n = (v: number) => v.toFixed(3);
      const ops: PDFOperator[] = [pushGraphicsState()];
      ops.push(PDFOperator.of(PDFOperatorNames.MoveTo, [n(outline[0].x), n(outline[0].y)]));
      for (const q of outline.slice(1)) ops.push(PDFOperator.of(PDFOperatorNames.LineTo, [n(q.x), n(q.y)]));
      ops.push(PDFOperator.of(PDFOperatorNames.ClosePath));
      ops.push(PDFOperator.of(PDFOperatorNames.ClipNonZero), PDFOperator.of(PDFOperatorNames.EndPath));
      // ⚠ The STROKE colour, as the built-in pattern: a hatch in the fill colour over that fill is invisible.
      ops.push(PDFOperator.of(PDFOperatorNames.StrokingColorRgb, [n(stroke.red), n(stroke.green), n(stroke.blue)]));
      ops.push(PDFOperator.of(PDFOperatorNames.SetLineWidth, ["0.6"]), PDFOperator.of(PDFOperatorNames.SetLineCapStyle, ["1"]));
      for (const [x1, y1, x2, y2] of segs) {
        ops.push(PDFOperator.of(PDFOperatorNames.MoveTo, [n(x1), n(y1)]), PDFOperator.of(PDFOperatorNames.LineTo, [n(x2), n(y2)]));
      }
      ops.push(PDFOperator.of(PDFOperatorNames.StrokePath), popGraphicsState());
      page.pushOperators(...ops);
      return;
    }
    if (!m.hatch || !m.fillColor || outline.length < 3) return;
    const cell = hatchCell(m.hatchScale);
    /*
     * ⚠ The hatch takes the STROKE colour, not the fill's. A pattern drawn in
     * the fill colour over that same fill is invisible — which is a feature
     * that ships and does nothing, the exact shape this session has been
     * pulling out of the register all day.
     */
    const rgb: [number, number, number] = [stroke.red, stroke.green, stroke.blue];
    const key = `${m.hatch}:${cell}:${rgb.map((c) => c.toFixed(3)).join(",")}`;
    const doc = page.doc;
    const ctx = doc.context;
    const store = hatchPatterns.get(doc) ?? new Map<string, { name: string; ref: PDFRef }>();
    hatchPatterns.set(doc, store);
    let entry = store.get(key);
    if (!entry) {
      const name = `AmdrHatch${store.size}`;
      const ref = ctx.register(
        ctx.flateStream(hatchCellStream(m.hatch as HatchId, cell, rgb), {
          Type: "Pattern",
          PatternType: 1,
          PaintType: 1,
          TilingType: 1,
          BBox: [0, 0, cell, cell],
          XStep: cell,
          YStep: cell,
          Resources: ctx.obj({}),
        }),
      );
      entry = { name, ref };
      store.set(key, entry);
    }
    const { name, ref } = entry;
    /*
     * ⚠⚠ The pattern dict is attached to THIS PAGE's Resources, every time.
     * Registering the object is not enough — a name that is not in the page's
     * `/Pattern` dictionary resolves to nothing and the fill silently paints
     * NOTHING, which looks exactly like a hatch the user did not set.
     */
    const res = page.node.Resources();
    if (res) {
      const existing = res.lookup(PDFName.of("Pattern"));
      if (existing instanceof PDFDict) existing.set(PDFName.of(name), ref);
      else res.set(PDFName.of("Pattern"), ctx.obj({ [name]: ref }));
    }
    const path: PDFOperator[] = [
      PDFOperator.of(PDFOperatorNames.MoveTo, [String(outline[0].x), String(outline[0].y)]),
    ];
    for (const q of outline.slice(1)) {
      path.push(PDFOperator.of(PDFOperatorNames.LineTo, [String(q.x), String(q.y)]));
    }
    path.push(PDFOperator.of(PDFOperatorNames.ClosePath));
    page.pushOperators(
      pushGraphicsState(),
      ...path,
      PDFOperator.of(PDFOperatorNames.NonStrokingColorspace, ["/Pattern"]),
      PDFOperator.of(PDFOperatorNames.NonStrokingColorN, [`/${name}`]),
      PDFOperator.of(PDFOperatorNames.FillNonZero),
      popGraphicsState(),
    );
  };
  const dash = dashFor(m);
  /**
   * ⚠⚠ **`pdf-lib` DOES have blend modes** — `BlendMode.Multiply`, on every
   * draw option. The highlight case below said the opposite in a comment
   * (*"pdf-lib has no multiply blend; the low opacity reads as a highlight"*),
   * and that claim shaped the output: our highlights baked as flat alpha while
   * the canvas multiplied, so a highlight at `fillOpacity: 1` **hid the text it
   * marked** in the saved file and showed it through on screen.
   *
   * ⚠ I repeated the claim into the HANDOFF a few hours before checking it. A
   * `grep BlendMode node_modules/pdf-lib` is the whole verification.
   *
   * ⚠ Spread into `lineDash` and `borderProps` rather than added to all 58 draw
   * calls: those two objects already thread through every stroke and every
   * filled shape, so this reaches the same places the dash does.
   */
  const blend = m.blend === "multiply" ? { blendMode: BlendMode.Multiply } : {};
  // Spread onto drawLine calls to apply the line-style dash to open strokes.
  const lineDash = dash ? { dashArray: dash, ...blend } : { ...blend };
  // Border props for filled shapes: omitted entirely when noStroke (fill-only),
  // else the stroke colour/width plus the line-style dash.
  const borderProps = m.noStroke
    ? { ...blend }
    : { borderColor: stroke, borderWidth: sw, borderOpacity: so, ...(dash ? { borderDashArray: dash } : {}), ...blend };

  // ── Display rotation ────────────────────────────────────────────────────────
  // The canvas applies rotation as an outer transform about the markup centre
  // (stored geometry is UNrotated), so export has to do the same or a saved file
  // comes out axis-aligned. `P()` rotates any canonical point into place; for
  // primitives pdf-lib draws as a unit we additionally hand it `rotate`, having
  // pre-rotated the anchor pdf-lib pivots about (bottom-left for rect/image/
  // svg-path, the baseline start for text, the centre for ellipse/circle).
  const rot = markupRotation(m);
  const ctr = rot ? markupCenter(m) : null;
  const P = (p: Point): Point => (ctr ? rotatePoint(p, ctr, rot) : p);
  const spin = rot ? { rotate: radians(rot) } : {};

  /** Stroke a revision-cloud outline through the shared canvas geometry. */
  const strokeCloud = (pts: Point[], closed: boolean): void => {
    // Canonical space is y-UP where the canvas is y-DOWN, so an open cloud needs
    // the mirrored side to bulge the way it did on screen.
    const poly = cloudPolyline(pts.map(P), closed, cloudRadius(m.dashScale), closed ? 1 : -1);
    for (let i = 0; i + 1 < poly.length; i++) {
      page.drawLine({ start: poly[i], end: poly[i + 1], thickness: sw, color: stroke, opacity: so });
    }
  };
  const isCloud = m.lineStyle === "cloud";
  /** The four corners of a box markup, canonical CCW from the min-corner. */
  const boxCorners = (x: number, y: number, w: number, h: number): Point[] => [
    { x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h },
  ];

  // ── The dimension label ─────────────────────────────────────────────────────
  /** Chip text width, measured in the font the chip is drawn with. */
  const measureLabelWidth = (t: string, s: number): number =>
    fonts.bold.widthOfTextAtSize(winAnsiSafe(t), s);

  /** The chip's own styling, read off the markup exactly as the canvas reads it. */
  const labelStyle = (extra?: Partial<MeasureLabelStyle>): MeasureLabelStyle => ({
    bg: resolveLabelBg(m.labelBg),
    size: m.labelSize,
    textColor: m.labelColor,
    bgOpacity: m.labelBgOpacity,
    comment: m.labelComment,
    commentPos: m.labelCommentPos,
    ...extra,
  });

  /**
   * Width of the chip a dimension line breaks around — see `labelGap` below.
   *
   * ⚠ Returns 0 when nothing is being baked, so the gap logic collapses to "no
   * gap" without a second condition at every call site.
   */
  const labelChipW = (value: string | undefined): number =>
    value ? labelChipWidth(labelLines(value, m.labelComment, m.labelCommentPos),
                           m.labelSize ?? DEFAULT_LABEL_SIZE, measureLabelWidth) : 0;

  /**
   * Bake one label chip at an UNROTATED canonical anchor.
   *
   * ⚠⚠ **Three coordinate facts, and getting any of them wrong produces a
   * plausible label in the wrong place:**
   *  1. The layout runs in UNROTATED space and `P()` rotates the result, because
   *     that is the order the canvas works in — its display rotation is an outer
   *     transform applied over geometry the label was already placed against.
   *  2. `yDown: false`. Canonical space is y-UP; "above" is +Y here and -Y on
   *     screen, and `layoutMeasureLabel` needs telling which.
   *  3. `angle` is the chip's own rotation PLUS the markup's, and pdf-lib pivots
   *     a rectangle about its bottom-left and text about its baseline start —
   *     so both anchors are pre-rotated about the chip centre, the same trick
   *     the flag label and the redaction overlay already use.
   *
   * ⚠ The `size` is in POINTS here where the canvas reads it as screen pixels.
   * On screen the chip is deliberately zoom-independent; on paper it has to have
   * a physical size, and 1 px at 100% is 1 pt.
   */
  const bakeLabel = (anchor: Point, value: string, extra?: Partial<MeasureLabelStyle>): void => {
    const style = labelStyle(extra);
    const box = layoutMeasureLabel(anchor, value, style, measureLabelWidth, false);
    const c = P({ x: box.cx, y: box.cy });
    const angle = box.angle + rot;
    const turn = angle ? { rotate: radians(angle) } : {};
    if (style.bg) {
      const bl = rotatePoint({ x: c.x - box.w / 2, y: c.y - box.h / 2 }, c, angle);
      page.drawRectangle({
        x: bl.x, y: bl.y, width: box.w, height: box.h, ...turn,
        color: hexToRgb(style.bg), opacity: style.bgOpacity ?? 1,
      });
    }
    const textColor = hexToRgb(style.textColor ?? (style.bg ? contrastText(style.bg) : "#111111"));
    box.lines.forEach((line, i) => {
      const safe = winAnsiSafe(line);
      if (!safe) return;
      // Centred horizontally, and dropped by the same `size * 0.35` the flag
      // label uses to put a cap-height glyph's middle on the row.
      const t = rotatePoint({
        x: c.x - measureLabelWidth(line, box.size) / 2,
        y: c.y + box.rowOffsets[i] - box.size * 0.35,
      }, c, angle);
      page.drawText(safe, { x: t.x, y: t.y, ...turn, size: box.size, font: fonts.bold, color: textColor });
    });
  };

  switch (m.type) {
    case "rectangle": {
      const bl = P({ x: m.x, y: m.y });
      // A cloud outline is its own stroked path, so the rectangle contributes
      // the fill only and its plain border is suppressed.
      page.drawRectangle({
        x: bl.x, y: bl.y, width: m.width, height: m.height, ...spin,
        color: fill, opacity: fo, ...(isCloud ? {} : borderProps),
      });
      /*
       * ⚠ The four corners through `P`, which is the SAME transform the draw
       * above used: a rigid rotation about the page centre composes exactly
       * with pdf-lib rotating the rect about its own origin, so the hatch path
       * and the filled rect are the same quadrilateral rather than two that
       * happen to agree at zero rotation.
       */
      hatchOver(
        [
          { x: m.x, y: m.y },
          { x: m.x + m.width, y: m.y },
          { x: m.x + m.width, y: m.y + m.height },
          { x: m.x, y: m.y + m.height },
        ].map(P),
      );
      if (isCloud && !m.noStroke) strokeCloud(boxCorners(m.x, m.y, m.width, m.height), true);
      break;
    }
    case "ellipse":
      // pdf-lib pivots an ellipse about its centre — already the pivot our model
      // uses — so the centre passes straight through and only `rotate` is added.
      page.drawEllipse({
        x: m.cx, y: m.cy, xScale: Math.abs(m.rx), yScale: Math.abs(m.ry),
        ...(m.angle ? { rotate: radians(m.angle) } : {}),
        color: fill, opacity: fo, ...borderProps,
      });
      /*
       * ⚠ Sampled as a 48-gon rather than four Béziers. The hatch is CLIPPED by
       * this path, and at 48 segments the chord error on a 200 pt ellipse is
       * under a tenth of a point — below the width of the hatch line itself, so
       * nothing a reader could see. Béziers here would mean re-deriving
       * pdf-lib's own pivot, which is the part that goes quietly wrong.
       */
      {
        const N = 48;
        const pts: Point[] = [];
        for (let i = 0; i < N; i++) {
          const t = (i / N) * Math.PI * 2;
          const ex = Math.abs(m.rx) * Math.cos(t);
          const ey = Math.abs(m.ry) * Math.sin(t);
          const a = m.angle ?? 0;
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          pts.push({ x: m.cx + ex * ca - ey * sa, y: m.cy + ex * sa + ey * ca });
        }
        hatchOver(pts.map(P));
      }
      break;
    case "highlight": {
      /**
       * ⚠⚠ **THIS SAID "pdf-lib has no multiply blend; the low opacity reads as
       * a highlight on export". IT HAS ONE.** `BlendMode.Multiply` is on every
       * draw option, and the false claim was doing real work: the canvas
       * multiplies (that is what `CanvasStack`'s wash layer is FOR) while the
       * bake laid flat alpha, so a highlight at `fillOpacity: 1` showed the text
       * through on screen and **hid it completely in the saved file.** Measured
       * by rendering, 2026-08-20.
       *
       * ⚠ This changes how existing highlights bake. It is a screen/file parity
       * FIX rather than a convention change: the screen is what the drafter drew
       * against, and the file was the one disagreeing with it.
       *
       * ⚠ Only the `highlight` textStyle. The other three are STROKES over the
       * text — an underline multiplied would be no different, but an underline
       * is not a wash and `hasWash` draws that line for the canvas already.
       */
      const bl = P({ x: m.x, y: m.y });
      const isWash = (m.textStyle ?? "highlight") === "highlight";
      page.drawRectangle({
        x: bl.x, y: bl.y, width: m.width, height: m.height, ...spin,
        color: fill ?? hexToRgb("#ffff00"), opacity: m.fillOpacity,
        ...(isWash ? { blendMode: BlendMode.Multiply } : {}),
        // ⚠ The OPTIONAL OUTLINE, dropped until 2026-07-30. The canvas draws
        // one whenever `noStroke` is off — *"honours the line style + width
        // like any box"* — and the bake drew a bare fill, so a highlight given
        // a border lost it on save. Same `borderProps` every other box uses, so
        // colour, width, opacity and dash all come along.
        ...(m.noStroke || isCloud ? {} : borderProps),
      });
      if (isCloud && !m.noStroke) strokeCloud(boxCorners(m.x, m.y, m.width, m.height), true);
      break;
    }
    /*
     * §141 — a PLACED legend, drawn from `layoutLegendInBox` (the canvas reads the same layout)
     * with rows the export resolved LIVE at its entry (`withLiveLegends`). ⚠ Text in Helvetica
     * through `winAnsiSafe` — a subject is text read out of somebody's file.
     */
    case "legend": {
      const legend = (m as { resolvedLegend?: Legend }).resolvedLegend ?? { rows: [], hiddenRows: 0 };
      const doc = page.doc;
      const regular = helveticaOf(doc, false);
      const bold = helveticaOf(doc, true);
      // ⚠ `?? ""`: a legend arriving from a file, a Huddle or paste may lack its own fields.
      const ops = layoutLegendInBox(legend, m.title ?? "", { x: m.x, y: m.y, width: m.width, height: m.height }, (t, size) =>
        regular.widthOfTextAtSize(winAnsiSafe(t), size),
      );
      for (const op of ops) {
        if (op.kind === "frame") {
          page.drawRectangle({
            x: op.x, y: op.y, width: op.width, height: op.height,
            color: rgb(1, 1, 1), opacity: 0.92,
            borderColor: stroke, borderWidth: sw, borderOpacity: so,
          });
        } else if (op.kind === "swatch") {
          page.drawRectangle({ x: op.x, y: op.y, width: op.size, height: op.size, color: hexToRgb(op.color) });
        } else {
          const text = winAnsiSafe(op.text);
          if (text) page.drawText(text, { x: op.x, y: op.y, size: op.size, font: op.bold ? bold : regular, color: op.muted ? rgb(0.45, 0.45, 0.45) : rgb(0.1, 0.1, 0.1) });
        }
      }
      break;
    }
    case "image": {
      const img = images?.get(m.src);
      const bl = P({ x: m.x, y: m.y });
      if (img) page.drawImage(img, { x: bl.x, y: bl.y, width: m.width, height: m.height, opacity: m.strokeOpacity, ...spin });
      break;
    }
    case "redaction": {
      // Bakes as an opaque box: on a saved file the content is COVERED, not
      // removed. True redaction is byte-stream sanitization (§179) and is not
      // built — nothing here or in the UI may imply otherwise.
      // ⚠⚠ **`P()` and `spin`, and here they are not cosmetic.** This case used
      // raw `m.x, m.y`, so a ROTATED redaction covered the right area on screen
      // and the WRONG area in the saved file — while the comment above says the
      // box is the whole mechanism by which the content is covered. Found by
      // the canvas-vs-bake sweep (`tools/bake-audit`) on 2026-07-30, the first
      // time it was run over this type.
      const rbl = P({ x: m.x, y: m.y });
      page.drawRectangle({
        x: rbl.x, y: rbl.y, width: m.width, height: m.height, ...spin,
        color: fill ?? hexToRgb("#000000"),
        opacity: 1,
        borderColor: stroke,
        /**
         * ⚠⚠ THE WARNING BORDER IS FIXED, and it must not follow the user's
         * line style, width or opacity — which is what this did.
         *
         * The canvas has always drawn a HATCHED border here on purpose: a MARK
         * only COVERS content until Apply Redactions purges it (§179, shipped
         * 2026-08-31), so a mark in a SAVED file must never read as a finished,
         * secure redaction — and a saved mark is by definition one that was
         * never applied. The bake honoured `lineStyle`, `strokeWidth` and
         * `strokeOpacity` instead — so a user who set the style solid and the
         * opacity to 0 got a plain black box in the saved file with the warning
         * silently removed, while the screen still showed it.
         *
         * ⚠ Found by `tools/bake-audit`'s reverse direction, which had been
         * hidden for months behind a probe calling a signature that no longer
         * existed. The README's note stands: a canvas-vs-bake audit that only
         * ever "fixes the bake" would have missed the previous one — and this
         * one is the bake, in the direction that matters most.
         */
        borderWidth: Math.max(2, sw),
        borderOpacity: 1,
        borderDashArray: [6, 4],
      });
      if (m.overlayText) {
        const safe = winAnsiSafe(m.overlayText);
        const size = Math.max(7, Math.min(m.height * 0.5, 14));
        if (safe) {
          /**
           * ⚠⚠ **CENTRED, and it used to be `m.x + 3`.** The canvas has drawn
           * this caption centred since the feature existed
           * (`ctx.textAlign = "center"` at the marker's mid-point), so the same
           * redaction read one way on screen and another in the file — the
           * screen/file divergence family, in its position rather than its
           * units. Owner's call 2026-08-19: the bake matches the canvas, because
           * the centred form is what every user has seen.
           *
           * ⚠ The width is measured with the SAME font the text is drawn in.
           * Estimating it (a mean-glyph fraction, as `flagLabelInside` must,
           * having no font) would put the caption off-centre by a few points on
           * every redaction — and here there is no reason to estimate.
           */
          const w = fonts.bold.widthOfTextAtSize(safe, size);
          const rt = P({ x: m.x + (m.width - w) / 2, y: m.y + m.height / 2 - size * 0.35 });
          page.drawText(safe, {
            x: rt.x, y: rt.y, ...spin,
            size, font: fonts.bold, color: hexToRgb("#ffffff"),
          });
        }
      }
      break;
    }
    case "note": {
      // The icon bakes; the BODY TEXT deliberately does not. A sticky note's
      // whole purpose is annotating without covering the drawing, and its text
      // lives in the note bubble on canvas + the Markups List. It still
      // round-trips in full through the embedded markup JSON.
      const fold = Math.min(m.width, m.height) * 0.3;
      const d =
        `M 0 0 L ${m.width - fold} 0 L ${m.width} ${fold} L ${m.width} ${m.height} L 0 ${m.height} Z ` +
        `M ${m.width - fold} 0 L ${m.width - fold} ${fold} L ${m.width} ${fold}`;
      // ⚠ The anchor through `P()` and `...spin` — the last case that dropped
      // rotation. `drawSvgPath` pivots about its anchor, which is the note's
      // TOP-left, so the anchor is pre-rotated exactly as the flag and
      // rectangle cases do it.
      const nbl = P({ x: m.x, y: m.y + m.height });
      page.drawSvgPath(d, {
        x: nbl.x, y: nbl.y, ...spin,
        color: fill ?? hexToRgb("#ffd54a"),
        opacity: m.fillOpacity,
        borderColor: m.noStroke ? undefined : stroke,
        borderWidth: m.noStroke ? undefined : sw,
        borderOpacity: m.noStroke ? undefined : so,
      });
      break;
    }
    case "flag": {
      // Signature tab — a rectangle with a triangular notch cut into its right
      // end. drawSvgPath's coordinates are Y-DOWN from the given anchor, so the
      // anchor is the tab's TOP-left and the path mirrors the canvas outline
      // (engine/render/MarkupRenderer `flag`) exactly.
      const notch = m.width * FLAG_NOTCH;
      const d =
        `M 0 0 L ${m.width} 0 L ${m.width - notch} ${m.height / 2} ` +
        `L ${m.width} ${m.height} L 0 ${m.height} Z`;
      // ⚠ `P()` + `spin` — the last case that dropped rotation. `drawSvgPath`
      // pivots about its anchor, which is the tab's TOP-left, so the anchor is
      // pre-rotated exactly as the note and rectangle cases do it.
      const fbl = P({ x: m.x, y: m.y + m.height });
      page.drawSvgPath(d, {
        x: fbl.x, y: fbl.y, ...spin,
        color: fill ?? stroke,
        opacity: m.fillColor ? fo : so,
        borderColor: m.noStroke ? undefined : stroke,
        borderWidth: m.noStroke ? undefined : sw,
        borderOpacity: m.noStroke ? undefined : so,
      });
      if (m.label) {
        const safe = winAnsiSafe(m.label);
        const size = flagLabelSize(m.height);
        if (safe) {
          // Inside the tab when it fits, beside it otherwise — the SAME rule the
          // canvas uses, so a saved file matches what was on screen.
          const inside = flagLabelInside(m);
          const tabColor = m.fillColor ?? m.strokeColor;
          const w = fonts.bold.widthOfTextAtSize(safe, size);
          const bodyMid = m.x + (m.width - m.width * FLAG_NOTCH) / 2;
          // ⚠ The label rotates WITH the tab. It is a separate op, so a fix
          // that moved only the path would leave the number behind — the same
          // shape as the redaction overlay text.
          const ft = P({
            x: inside ? bodyMid - w / 2 : m.x + m.width + 3,
            y: m.y + m.height / 2 - size * 0.35,
          });
          page.drawText(safe, {
            x: ft.x, y: ft.y, ...spin,
            size, font: fonts.bold,
            color: inside ? hexToRgb(contrastText(tabColor)) : stroke,
            opacity: so,
          });
        }
      }
      break;
    }
    case "symbol": {
      const def = getSymbol(m.symbolId);
      if (!def) break;
      const w = m.width, h = m.height;
      const rad = Math.min(w, h);
      // Normalised op coords are y-DOWN; canonical space is y-UP → flip ny.
      const cx = (nx: number) => m.x + nx * w;
      const cy = (ny: number) => m.y + (1 - ny) * h;
      const fCol = fill ?? stroke;
      for (const op of def.ops) {
        if (op.k === "line") {
          page.drawLine({ start: P({ x: cx(op.x1), y: cy(op.y1) }), end: P({ x: cx(op.x2), y: cy(op.y2) }), thickness: sw, color: stroke, opacity: so });
        } else if (op.k === "poly") {
          // Local y-down path anchored at the box's top-left; pdf-lib flips y.
          const d = op.pts.map(([px, py], i) => `${i ? "L" : "M"} ${px * w} ${py * h}`).join(" ") + (op.close ? " Z" : "");
          const anchor = P({ x: m.x, y: m.y + h });
          page.drawSvgPath(d, {
            x: anchor.x, y: anchor.y, ...spin,
            color: op.fill ? fCol : undefined,
            opacity: op.fill ? fo : undefined,
            borderColor: op.noStroke ? undefined : stroke,
            borderWidth: op.noStroke ? undefined : sw,
            borderOpacity: op.noStroke ? undefined : so,
          });
        } else if (op.k === "circle") {
          // A circle is rotation-invariant; only its centre has to move.
          const c = P({ x: cx(op.cx), y: cy(op.cy) });
          page.drawCircle({
            x: c.x, y: c.y, size: op.r * rad,
            color: op.fill ? fCol : undefined,
            opacity: op.fill ? fo : undefined,
            borderColor: op.noStroke ? undefined : stroke,
            borderWidth: op.noStroke ? undefined : sw,
            borderOpacity: op.noStroke ? undefined : so,
          });
        } else if (op.k === "ellipse") {
          const c = P({ x: cx(op.cx), y: cy(op.cy) });
          page.drawEllipse({
            x: c.x, y: c.y, xScale: op.rx * w, yScale: op.ry * h, ...spin,
            color: op.fill ? fCol : undefined,
            opacity: op.fill ? fo : undefined,
            borderColor: op.noStroke ? undefined : stroke,
            borderWidth: op.noStroke ? undefined : sw,
            borderOpacity: op.noStroke ? undefined : so,
          });
        } else {
          const s = op.k === "label" ? (m.label ?? "") : op.s;
          const safe = winAnsiSafe(s);
          if (!safe) continue;
          const f = op.bold ? fonts.bold : fonts.regular;
          const size = op.size * h;
          const tw = f.widthOfTextAtSize(safe, size);
          // Centre the run on its anchor in UNrotated space, then rotate that
          // baseline start — so the glyphs stay centred as the symbol spins.
          const t = P({ x: cx(op.x) - tw / 2, y: cy(op.y) - size * 0.35 });
          page.drawText(safe, { x: t.x, y: t.y, ...spin, size, font: f, color: stroke, opacity: so });
        }
      }
      break;
    }
    case "line":
    case "length": {
      // ⚠ `P()` — a rotated line baked axis-aligned until 2026-07-30.
      // `setMarkupRotation` writes `rotation` onto ANY markup with no type
      // gating and `markupRotation` reads it back the same way, so a rotated
      // line is a thing the model holds and the canvas honours. Found by the
      // canvas-vs-bake sweep (`tools/bake-audit`).
      const a = { x: m.x1, y: m.y1 };
      const b = { x: m.x2, y: m.y2 };
      // ⚠ The line is BROKEN behind an on-line chip, exactly as the canvas
      // breaks it. Only visible when the chip is translucent or has no
      // background — but that is precisely when a solid rule struck through the
      // number would be unreadable, which is why the option exists at all.
      const gapOn =
        !!m.labelGap && !!labels?.value && (m.labelPos ?? "on") === "on" && !(m.labelDx || m.labelDy);
      const dl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const half = labelChipW(labels?.value) / 2 + 4;
      const g1 = dl / 2 - half;
      const g2 = dl / 2 + half;
      const along = (d: number): Point => ({
        x: a.x + ((b.x - a.x) / dl) * d,
        y: a.y + ((b.y - a.y) / dl) * d,
      });
      const seg = (from: Point, to: Point) =>
        page.drawLine({ start: P(from), end: P(to), thickness: sw, color: stroke, opacity: so, ...lineDash });
      if (gapOn) {
        if (g1 > 0) seg(a, along(g1));
        if (g2 < dl) seg(along(g2), b);
      } else {
        seg(a, b);
      }
      /**
       * ⚠⚠ END TICKS — the bake drew NONE of these, at any setting, until
       * 2026-08-04. `tickStyle` defaults to `"tick"`, so this was not a
       * corner case: every length measurement ever saved lost its end markers,
       * while the canvas drew them the whole time.
       *
       * Reported by `tools/bake-audit` as `length tickStyle`. Sizes come from
       * `scene/arrowHead.ts` in canonical points; the canvas used to hardcode
       * 5 and 3 SCREEN pixels, which is why no constant here could have matched
       * it at more than one zoom.
       */
      /**
       * ⚠⚠ `m.type === "length"` IS LOAD-BEARING — this case is shared with
       * `line`, and the canvas keeps the two SEPARATE: a plain line draws no
       * end markers at all. Without the guard the default `"tick"` gave every
       * line markup two ticks it never had, in the file only. The audit caught
       * it as a new REVERSE-direction row (`line tickStyle`) within a minute of
       * the fix that introduced it, which is the argument for re-running the
       * sweep after touching a shared case rather than only before.
       */
      if (m.type === "length") {
        const tickAng = Math.atan2(b.y - a.y, b.x - a.x);
        const style = m.tickStyle ?? "tick";
        if (style !== "none") {
          const half = dimTickHalfLength(sw);
          const tx = Math.cos(tickAng + Math.PI / 2);
          const ty = Math.sin(tickAng + Math.PI / 2);
          for (const p of [a, b]) {
            if (style === "dot") {
              // ⚠ `drawCircle` takes a CENTRE; the canvas `arc` does too, so
              // there is no half-size conversion lurking here.
              page.drawCircle({
                x: P(p).x, y: P(p).y, size: dimDotRadius(sw),
                color: stroke, opacity: so, borderWidth: 0,
              });
            } else {
              page.drawLine({
                start: P({ x: p.x - tx * half, y: p.y - ty * half }),
                end: P({ x: p.x + tx * half, y: p.y + ty * half }),
                thickness: sw, color: stroke, opacity: so,
              });
            }
          }
        }
      }
      if (labels?.value && !m.measureAs) {
        // Canonical space, so the line's angle is read straight off the stored
        // points — the canvas reads the same angle off SCREEN points, where Y is
        // mirrored, and hands it to a `ctx.rotate` that turns the other way. The
        // two cancel; do not "fix" the sign to match the canvas source.
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        bakeLabel(measureLabelAnchor(m)!, labels.value, {
          pos: m.labelDx || m.labelDy ? "on" : m.labelPos,
          perp: { x: Math.cos(ang + Math.PI / 2), y: Math.sin(ang + Math.PI / 2) },
          rotate: m.labelRotate ? ang : undefined,
        });
      }
      break;
    }
    case "arrow": {
      // ⚠⚠ Three things were wrong here until 2026-07-30, all found by the
      // canvas-vs-bake sweep (`tools/bake-audit`) and each invisible from the
      // other side:
      //   1. `arrowHead` was never read — grep it in this file before the fix
      //      and there are ZERO hits. Every arrow baked the same terminator
      //      whatever the user picked, and the one it baked was the OPEN V, so
      //      even the DEFAULT ("arrow", a filled head) came out wrong.
      //   2. `lineStyle` never reached the shaft: these were bare `drawLine`s
      //      with no `lineDash`, while `polyline`/`pen` two cases down pass it.
      //      A dashed arrow baked solid; a dashed line did not.
      //   3. `P()` was never applied, so a rotated arrow baked axis-aligned.
      // ⚠ The head geometry mirrors `MarkupRenderer.drawArrowShaftHead` — the
      // ±π/6 spread, the `head * 0.8` shaft shortening for the two pointed
      // styles, `0.4` for the dot radius and `0.5` for the bar half-length are
      // all read off it rather than re-chosen, so the two cannot drift.
      // ⚠ The floor differs on purpose: the canvas uses `max(8, …)` because 8
      // is a SCREEN-PIXEL legibility floor, and this is canonical points. Same
      // family as the underline-thickness note in `bakeTextBlock`.
      const head = arrowHeadLength(sw);
      const style = m.arrowHead ?? "arrow";
      // ⚠ Pointed heads sit ON the tip, so the shaft has to stop short or it
      // draws through them and thickens the point. `none`, `dot` and `bar` run
      // the shaft all the way, exactly as the canvas does.
      const shortEnd = style === "arrow" || style === "open";
      const drawChain = (raw: { x: number; y: number }[]) => {
        const chain = raw.map(P);
        if (chain.length < 2) return;
        const tip = chain[chain.length - 1];
        const prev = chain[chain.length - 2];
        const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
        const end = shortEnd
          ? { x: tip.x - Math.cos(ang) * head * 0.8, y: tip.y - Math.sin(ang) * head * 0.8 }
          : tip;
        // ⚠ The SHAFT carries the dash; the head never does. The canvas clears
        // the dash before drawing its terminator, and a dashed arrowhead is
        // three disconnected flecks rather than a point.
        for (let i = 0; i + 1 < chain.length; i++) {
          const last = i + 2 === chain.length;
          page.drawLine({
            start: chain[i], end: last ? end : chain[i + 1],
            thickness: sw, color: stroke, opacity: so, ...lineDash,
          });
        }
        const lx = tip.x - Math.cos(ang - Math.PI / 6) * head;
        const ly = tip.y - Math.sin(ang - Math.PI / 6) * head;
        const rx = tip.x - Math.cos(ang + Math.PI / 6) * head;
        const ry = tip.y - Math.sin(ang + Math.PI / 6) * head;
        if (style === "arrow") {
          // A FILLED triangle, which is what "arrow" means and what the bake
          // never once drew. `drawSvgPath` is y-DOWN about its anchor, so the
          // offsets are negated against canonical y-UP — the `flag` case above
          // anchors the same way.
          const d =
            `M 0 0 L ${lx - tip.x} ${-(ly - tip.y)} L ${rx - tip.x} ${-(ry - tip.y)} Z`;
          page.drawSvgPath(d, { x: tip.x, y: tip.y, color: stroke, opacity: so, borderWidth: 0 });
        } else if (style === "open") {
          page.drawLine({ start: { x: lx, y: ly }, end: tip, thickness: sw, color: stroke, opacity: so });
          page.drawLine({ start: tip, end: { x: rx, y: ry }, thickness: sw, color: stroke, opacity: so });
        } else if (style === "dot") {
          page.drawCircle({ x: tip.x, y: tip.y, size: head * 0.4, color: stroke, opacity: so, borderWidth: 0 });
        } else if (style === "bar") {
          const px = Math.cos(ang + Math.PI / 2) * head * 0.5;
          const py = Math.sin(ang + Math.PI / 2) * head * 0.5;
          page.drawLine({
            start: { x: tip.x - px, y: tip.y - py }, end: { x: tip.x + px, y: tip.y + py },
            thickness: sw, color: stroke, opacity: so,
          });
        }
        // `none` draws no terminator at all — and reaches here having already
        // drawn its shaft to the full tip, which is the whole of its behaviour.
      };
      // Main shaft (tail → bends → head) + any extra branches (each from its origin).
      drawChain([{ x: m.x1, y: m.y1 }, ...(m.waypoints ?? []), { x: m.x2, y: m.y2 }]);
      (m.branches ?? []).forEach((br, bi) => {
        if (br.length) drawChain(arrowBranchChain(m, bi));
      });
      break;
    }
    case "polyline":
    case "pen": {
      if (isCloud) {
        strokeCloud(polyChain(m), false);
        break;
      }
      const pts = polyChain(m).map(P);
      for (let i = 0; i + 1 < pts.length; i++) {
        page.drawLine({ start: pts[i], end: pts[i + 1], thickness: sw, color: stroke, opacity: so, ...lineDash });
      }
      break;
    }
    case "arc": {
      const pts = arcPoints(m).map(P);
      for (let i = 0; i + 1 < pts.length; i++) {
        page.drawLine({ start: pts[i], end: pts[i + 1], thickness: sw, color: stroke, opacity: so, ...lineDash });
      }
      break;
    }
    case "polylength": {
      // ⚠ `.map(P)` — see the `line` case; this one dropped rotation too.
      const raw = m.closed && m.points.length > 2 ? [...m.points, m.points[0]] : m.points;
      const pts = raw.map(P);
      for (let i = 0; i + 1 < pts.length; i++) {
        page.drawLine({ start: pts[i], end: pts[i + 1], thickness: sw, color: stroke, opacity: so, ...lineDash });
      }
      // Per-segment lengths, opt-in — the leg's own length beside the leg, which
      // is the whole point of a Multi-Length on a run of differing spans.
      for (let i = 0; labels?.segments && i + 1 < raw.length; i++) {
        const lbl = labels.segments[i];
        if (!lbl) continue;
        const pa = raw[i];
        const pb = raw[i + 1];
        const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x);
        bakeLabel({ x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 }, lbl, {
          pos: m.labelPos ?? "above",
          perp: { x: Math.cos(ang + Math.PI / 2), y: Math.sin(ang + Math.PI / 2) },
          rotate: m.labelRotate ? ang : undefined,
        });
      }
      // The overall total at the centroid — suppressed upstream by
      // `showTotalLabel`, so an absent value here is a decision, not a gap.
      if (labels?.value && !m.measureAs) bakeLabel(measureLabelAnchor(m)!, labels.value);
      break;
    }
    case "area": {
      // Print the closed boundary (edge outline; the FILL is a live overlay).
      // ⚠⚠ The fill's omission is DELIBERATE and must not be "fixed" — the
      // `polygon` case above points at it by name. What WAS wrong here is only
      // the rotation: `.map(P)`, added 2026-07-30.
      const apts = m.points.map(P);
      /**
       * §"Hatch / fill patterns" — **the area's FILL is baked now**, and this
       * reverses a decision this case used to state as settled.
       *
       * ## ⚠⚠⚠ WHY IT CHANGED, AND THE PRECEDENT IS ITS OWN NEIGHBOUR
       *
       * The old note read *"the FILL is a live overlay… DELIBERATE and must not
       * be 'fixed'"*. `polygonFill.test.ts` recorded the exception that undid
       * it: **the LABEL already left that category** — a flatten bakes the
       * measured value, *"because flattening destroys the live markup and the
       * ink becomes the only record of the quantity"* — and it noted, in as
       * many words, *"the fill did not follow it."*
       *
       * ▶ It follows it now. `drawMarkup` is shared by the flatten path **and**
       * by `buildAppearance`, so before this an area opened in Revu or Acrobat
       * was a bare outline: a takeoff region distinguishable from its neighbours
       * only in our own window. ▶ the owner, 2026-09-04.
       *
       * ⚠⚠ **Holes are punched by REVERSING their winding, not by `f*`.** The
       * canvas uses an even-odd fill for the same job; a nonzero fill over rings
       * wound the opposite way is equivalent for simple rings and keeps this on
       * `drawSvgPath`, which already handles fill opacity. Emitting `f*` by hand
       * would mean building an ExtGState for the alpha — a second mechanism for
       * the same picture.
       * ⚠ Only the VALID cutouts, the same set `netArea` subtracts — a hole in
       * the drawing that the number does not have is worse than either alone.
       *
       * ⚠ The hollow shade is DELIBERATE and mirrors `MarkupRenderer`: an area
       * with no `fillColor` still reads at 0.15 of its stroke colour, because
       * that is what it looks like on screen. Baking only explicit fills would
       * leave the file disagreeing with the window for every default takeoff.
       */
      if (apts.length >= 3) {
        const ring = (pts: Point[]): number =>
          pts.reduce((a, q, i) => {
            const r = pts[(i + 1) % pts.length];
            return a + (q.x * r.y - r.x * q.y);
          }, 0);
        const outerSign = Math.sign(ring(apts)) || 1;
        const holes = (m.cutouts?.length ? validCutouts(m.points, m.cutouts) : []).map((h) => {
          const hp = h.map(P);
          return Math.sign(ring(hp)) === outerSign ? [...hp].reverse() : hp;
        });
        const [a0] = apts;
        const sub = (pts: Point[]): string =>
          `M ${pts[0].x - a0.x} ${-(pts[0].y - a0.y)} ` +
          pts.slice(1).map((q) => `L ${q.x - a0.x} ${-(q.y - a0.y)}`).join(" ") +
          " Z";
        page.drawSvgPath([apts, ...holes].map(sub).join(" "), {
          x: a0.x,
          y: a0.y,
          color: m.fillColor ? fill : stroke,
          opacity: m.fillColor ? m.fillOpacity : 0.15,
          borderWidth: 0,
        });
        hatchOver(apts);
      }
      for (let i = 0; i < apts.length; i++) {
        page.drawLine({ start: apts[i], end: apts[(i + 1) % apts.length], thickness: sw, color: stroke, opacity: so, ...lineDash });
      }
      // §645/§647 voids, drawn the same way — the printed sheet must show the
      // openings the measured value already accounts for. ⚠ Only the VALID ones,
      // the same set `netArea` subtracts, or the drawing would show a hole the
      // number does not have.
      for (const raw of m.cutouts?.length ? validCutouts(m.points, m.cutouts) : []) {
        // ⚠ Validated against the UNROTATED points (that is what `netArea`
        // subtracts), then rotated for drawing — rotating first would ask
        // `validCutouts` a different question from the one the number answers.
        const ring = raw.map(P);
        for (let i = 0; i < ring.length; i++) {
          page.drawLine({ start: ring[i], end: ring[(i + 1) % ring.length], thickness: sw, color: stroke, opacity: so, ...lineDash });
        }
      }
      // ⚠ `>= 3` is the canvas's own gate: two points enclose no area, so the
      // number would be 0 and the chip would sit on a bare line.
      if (labels?.value && !m.measureAs && m.points.length >= 3) {
        bakeLabel(measureLabelAnchor(m)!, labels.value);
      }
      /**
       * §978 Show Centroid. ⚠⚠ **The canvas draws this too, and the pair is the
       * thing to keep honest** — the area branch of `MarkupRenderer`. Both call
       * `areaCentroid` and `centroidMarkArms`, so the geometry has ONE
       * definition in canonical points and neither path can drift from the
       * other. Do not give either a size of its own.
       *
       * ⚠ Naming that branch in the older form — the literal `case` keyword
       * followed by the quoted type — breaks `imageAppearance.test.ts`, which
       * SCRAPES those strings out of this file's source to check that
       * `drawMarkup` and `markupBounds` cover the same types. A mention in a
       * comment counts as a second branch and the guard reports a duplicate.
       * *A scan for a string is a scan for a spelling* — say "the area branch".
       *
       * ⚠ Validated on the UNROTATED points and rotated for drawing, exactly as
       * the cutouts above are — `areaCentroid` must answer the same question
       * `netArea` does, and rotating first would ask a different one.
       */
      if (m.showCentroid) {
        const c = areaCentroid(m.points, m.cutouts ?? []);
        if (c) {
          for (const [a, b] of centroidMarkArms(c)) {
            page.drawLine({ start: P(a), end: P(b), thickness: sw, color: stroke, opacity: so });
          }
        }
      }
      break;
    }
    case "count": {
      // ⚠ A count carries no dimension label on the canvas either — its tally is
      // in the Markups List and the §141 legend, not on the mark. Nothing to bake.
      /**
       * ⚠⚠ **THIS DREW A PLAIN DISC FOR EVERY COUNT AND NEVER READ
       * `countStyle`.** Revu's `/CountStyle` (checkmark · cross · square · star ·
       * triangle) is a STROKED GLYPH with no disc, and the canvas has always
       * drawn it — so a takeoff of checkmarks and one of crosses **flattened to
       * two identical fields of dots.** The shape IS the tally, which makes that
       * a loss of the distinction the marks exist to carry, not a cosmetic one.
       *
       * ⚠ `pdfAnnots` was fine all along — it writes `/CountStyle` on the
       * annotation, so the ANNOTATIONS output path keeps the style and a reader
       * that understands the key draws the glyph. It is FLATTEN, which bakes
       * pixels, that lost it. A gap in one output path and not the other is
       * exactly what `tools/bake-audit` exists to find, and it had not been run
       * over this property.
       *
       * ⚠⚠ The shapes come from `render/countGlyph.ts`, which the canvas also
       * consumes. Copying them here would have been the arrowhead defect for the
       * fifth time. `drawSvgPath`'s coordinates are y-DOWN from the anchor, and
       * so are the canvas's, so the same numbers serve both with no flip.
       */
      if (m.countStyle && m.countStyle !== "dot") {
        page.drawSvgPath(countGlyphSvgPath(m.countStyle, COUNT_MARKER_RADIUS), {
          x: m.x, y: m.y,
          borderColor: stroke,
          borderWidth: countGlyphWidth(m.strokeWidth),
          borderOpacity: so,
          // ⚠ No fill. A styled marker is an outline — filling a triangle or a
          // star would make it a solid blob and hide whatever it marks.
          color: undefined,
        });
        break;
      }
      // The default: a filled marker disc (the ordinal is a live overlay).
      page.drawCircle({ x: m.x, y: m.y, size: COUNT_MARKER_RADIUS, color: stroke, opacity: so });
      break;
    }
    case "lengthdim": {
      // ⚠ Every point through `P()` — this case dropped rotation too.
      // ⚠ The witness lines stay SOLID whatever `lineStyle` says: the canvas
      // calls that "a drafting convention" in as many words, so passing
      // `lineDash` here would be the bake disagreeing with the screen, not
      // agreeing with it.
      const g = lengthDimPoints(m);
      const a = P(g.a), b = P(g.b), ap = P(g.ap), bp = P(g.bp);
      /**
       * ⚠⚠ **The witness line runs PAST the dimension line**, and it used to
       * stop dead on it. Revu's two arrow-terminated dimensions in
       * `BB_test.pdf` both draw a 12.0 pt witness at a 10.0 pt offset — an
       * overshoot of 2.0 pt at `/BS /W 1` — which is the ordinary drafting
       * convention: the extension line tails past so the dimension reads as
       * bounded rather than merely touching. Ours had no tail at all.
       *
       * ⚠ `dimWitnessOvershoot` documents the one assumption in it: only a
       * single stroke width exists in the fixture, so "2 × W" versus "2 pt
       * fixed" is an inference, invisible at W = 1.
       */
      const over = dimWitnessOvershoot(sw);
      const past = (from: Point, to: Point): Point => {
        const d = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        return { x: to.x + ((to.x - from.x) / d) * over, y: to.y + ((to.y - from.y) / d) * over };
      };
      page.drawLine({ start: a, end: past(a, ap), thickness: sw, color: stroke, opacity: so }); // witness
      page.drawLine({ start: b, end: past(b, bp), thickness: sw, color: stroke, opacity: so }); // witness
      // Dimension line, broken behind an on-line chip exactly as the canvas
      // breaks it (see the `length` case for why the gap is worth having).
      const dimGap =
        !!m.labelGap && !!labels?.value && (m.labelPos ?? "on") === "on" && !(m.labelDx || m.labelDy);
      const dl = Math.hypot(bp.x - ap.x, bp.y - ap.y) || 1;
      const halfGap = labelChipW(labels?.value) / 2 + 4;
      const at = (d: number): Point => ({
        x: ap.x + ((bp.x - ap.x) / dl) * d,
        y: ap.y + ((bp.y - ap.y) / dl) * d,
      });
      const dimSeg = (from: Point, to: Point) =>
        page.drawLine({ start: from, end: to, thickness: sw, color: stroke, opacity: so });
      if (dimGap) {
        if (dl / 2 - halfGap > 0) dimSeg(ap, at(dl / 2 - halfGap));
        if (dl / 2 + halfGap < dl) dimSeg(at(dl / 2 + halfGap), bp);
      } else {
        dimSeg(ap, bp); // dim line
      }
      const head = arrowHeadLength(sw);
      const ang = Math.atan2(bp.y - ap.y, bp.x - ap.x);
      const arrow = (tip: { x: number; y: number }, dir: number) => {
        for (const da of [-Math.PI / 7, Math.PI / 7]) {
          page.drawLine({
            start: tip,
            end: { x: tip.x + Math.cos(dir + da) * head, y: tip.y + Math.sin(dir + da) * head },
            thickness: sw, color: stroke, opacity: so,
          });
        }
      };
      /**
       * ⚠⚠ `dimEnd` — the bake called `arrow()` UNCONDITIONALLY until
       * 2026-08-04, so a dimension came out of the file with arrowheads
       * whatever terminator the user picked, `"none"` included. The canvas has
       * always drawn all six. Reported by `tools/bake-audit` as
       * `lengthdim dimEnd`.
       *
       * ⚠ `ap`/`bp` are ALREADY through `P()` above, unlike the `length` case
       * where the tick is built in canonical space and mapped per point. Do not
       * wrap these again — the double map is silent and puts the terminator on
       * a rotated sheet somewhere plausible and wrong.
       */
      const half = dimTickHalfLength(sw);
      const perpTick = (p: { x: number; y: number }) => {
        const tx = Math.cos(ang + Math.PI / 2) * half;
        const ty = Math.sin(ang + Math.PI / 2) * half;
        page.drawLine({
          start: { x: p.x - tx, y: p.y - ty },
          end: { x: p.x + tx, y: p.y + ty },
          thickness: sw, color: stroke, opacity: so,
        });
      };
      /**
       * The 45° architectural tick.
       *
       * ⚠ `dimSlashHalfLength`, not `half` — the slash is the one terminator
       * MEASURED from Revu (`head × tan30° × √2`), and it was 14 % short while
       * it shared the tick's borrowed 0.7.
       */
      const slash = (p: { x: number; y: number }) => {
        const sh = dimSlashHalfLength(sw);
        const sx = Math.cos(ang + Math.PI / 4) * sh;
        const sy = Math.sin(ang + Math.PI / 4) * sh;
        page.drawLine({
          start: { x: p.x - sx, y: p.y - sy },
          end: { x: p.x + sx, y: p.y + sy },
          thickness: sw, color: stroke, opacity: so,
        });
      };
      const dot = (p: { x: number; y: number }) =>
        page.drawCircle({ x: p.x, y: p.y, size: dimDotRadius(sw), color: stroke, opacity: so, borderWidth: 0 });
      const end = m.dimEnd ?? "arrow";
      const term = (p: { x: number; y: number }, dir: number) => {
        if (end === "arrow" || end === "tickarrow") arrow(p, dir);
        if (end === "tick" || end === "tickarrow") perpTick(p);
        if (end === "tickdash") slash(p);
        if (end === "dot") dot(p);
      };
      term(ap, ang);
      term(bp, ang + Math.PI);
      if (labels?.value && !m.measureAs) {
        // ⚠ The UNROTATED angle, not `ang` above. `ang` is read off `ap`/`bp`
        // after `P()` so the arrowheads point the right way in baked space;
        // `bakeLabel` lays out BEFORE `P()` and adds the markup rotation itself,
        // so handing it `ang` would apply the display rotation twice.
        const la = Math.atan2(g.bp.y - g.ap.y, g.bp.x - g.ap.x);
        bakeLabel(lengthDimLabelAnchor(m), labels.value, {
          pos: m.labelDx || m.labelDy ? "on" : m.labelPos,
          perp: { x: Math.cos(la + Math.PI / 2), y: Math.sin(la + Math.PI / 2) },
          rotate: m.labelRotate ? la : undefined,
        });
      }
      break;
    }
    case "polygon": {
      if (isCloud) {
        strokeCloud(polyChain(m), true);
        break;
      }
      const pts = polyChain(m).map(P);
      // ⚠⚠ **A polygon is a CLOSED shape and its fill has to be drawn as one.**
      // This was N separate `drawLine` calls, which cannot fill by construction —
      // so a polygon filled on the canvas exported as a bare outline. The canvas
      // has always built a path and called `ctx.fill()` (MarkupRenderer
      // `polygon`), and only the two agreeing makes the saved file match the
      // screen. Measured with pdf.js's operator list before the fix: `rectangle`
      // and `ellipse` emitted `fillStroke`, `polygon` emitted no fill op at all.
      //
      // ⚠ `area` still strokes only, on purpose — its fill and label are live
      // view overlays, and the case below says so. This is the DRAWING polygon,
      // where the fill is part of the markup.
      if (fill && pts.length >= 3) {
        // drawSvgPath is Y-DOWN from its anchor, so the path is expressed
        // relative to the first point with Y negated — the same convention the
        // note and flag cases use.
        const [p0] = pts;
        const d =
          `M 0 0 ` +
          pts.slice(1).map((q) => `L ${q.x - p0.x} ${-(q.y - p0.y)}`).join(" ") +
          " Z";
        page.drawSvgPath(d, {
          x: p0.x,
          y: p0.y,
          color: fill,
          opacity: m.fillOpacity,
          borderWidth: 0,
        });
        /* ⚠ `pts` is already device space — the same array the fill above was
           built from, so the hatch cannot land on a different polygon. */
        hatchOver(pts);
      }
      // ⚠ `noStroke` is honoured here as it is for `rectangle` and `ellipse`,
      // and it took two goes. The first attempt made
      // `import/revuRoundTrip.test.ts` fail on the real `BB_test.pdf`: a Revu
      // polygon arriving `noStroke` with no fill drew NOTHING, so its
      // appearance came out empty and the Polygon shipped with no `/AP`.
      // ⚠⚠ **The bug was not here — it was that `noStroke` meant two things.**
      // The importer set it for any `/BS /W 0`, so it carried both "the user
      // chose fill-only" and "Revu wrote a zero because the artwork is in the
      // `/AP`". `pdfAnnotImport.ts` now requires an `/IC` before inferring it,
      // which is `drawnByOutline`'s own reasoning generalised, and this loop
      // became safe without changing. See `docs/INVISIBLE_MARKUPS.md`.
      if (!m.noStroke) {
        for (let i = 0; i < pts.length; i++) {
          page.drawLine({ start: pts[i], end: pts[(i + 1) % pts.length], thickness: sw, color: stroke, opacity: so, ...lineDash });
        }
      }
      break;
    }
    case "text": {
      // ⚠⚠ **The BOX, then the glyphs.** Until 2026-07-30 this case drew only
      // the glyphs, so a text markup's FILL and its BORDER were both dropped on
      // save while the canvas drew both. The border one is a live interop path
      // and the canvas comment already names it: *"Revu's Text Box and Keynote
      // tools are FreeText annotations with a real `/BS` width, and drawing
      // only the glyphs dropped the frame the user actually sees"* — which is
      // precisely what the bake was still doing. Found by the canvas-vs-bake
      // sweep (`tools/bake-audit`).
      // ⚠ The conditions are the canvas's, verbatim: the border is opt-in via
      // `boxed`, because existing text markups all carry a `strokeWidth` and
      // have never drawn a frame — reading `strokeWidth > 0` alone would make
      // every text markup in every saved file sprout one.
      const tbl = P({ x: m.x, y: m.y });
      const boxed = m.boxed && !m.noStroke && m.strokeWidth > 0;
      if (m.fillColor || (boxed && !isCloud)) {
        page.drawRectangle({
          x: tbl.x, y: tbl.y, width: m.width, height: m.height, ...spin,
          ...(m.fillColor ? { color: fill, opacity: fo } : { opacity: 0 }),
          ...(boxed && !isCloud ? borderProps : {}),
        });
      }
      if (boxed && isCloud) strokeCloud(boxCorners(m.x, m.y, m.width, m.height), true);
      // Wrapping, `align`, `vAlign` and `underline` all live in the shared
      // baker, which mirrors the canvas's own shared `drawTextGlyphs`.
      bakeTextBlock(page, m, fonts, P, spin);
      break;
    }
    case "callout": {
      // Leaders (origin → bends → arrow tip), coloured independently of the box.
      const head = arrowHeadLength(sw);
      const leaderCol = m.leaderColor ? hexToRgb(m.leaderColor) : stroke;
      // ⚠ Width 0 draws NO leader, as on the canvas. A `drawLine` of thickness
      // 0 is a PDF `0 w` — the THINNEST line the device can make, not no line —
      // so "0" printed as a hairline. `calloutDrawsLeaders` is the shared rule.
      const leaderCount = calloutDrawsLeaders(m) ? m.leaders.length : 0;
      for (let li = 0; li < leaderCount; li++) {
        const chain = calloutLeaderChain(m, li, resolveMarkup);
        if (chain.length < 2) continue;
        for (let i = 0; i + 1 < chain.length; i++) {
          page.drawLine({ start: chain[i], end: chain[i + 1], thickness: sw, color: leaderCol, opacity: so });
        }
        // The tip terminator, matching the canvas. "none" draws nothing, which is
        // how a Revu Cloud+ leader looks — a plain line to the cloud.
        const end = m.leaderEnd ?? "arrow";
        if (end !== "none") {
          const tip = chain[chain.length - 1];
          const prev = chain[chain.length - 2];
          const ang = Math.atan2(tip.y - prev.y, tip.x - prev.x);
          if (end === "dot") {
            page.drawCircle({ x: tip.x, y: tip.y, size: head * 0.4, color: leaderCol, opacity: so });
          } else if (end === "bar") {
            const px = Math.cos(ang + Math.PI / 2) * head * 0.5;
            const py = Math.sin(ang + Math.PI / 2) * head * 0.5;
            page.drawLine({
              start: { x: tip.x - px, y: tip.y - py },
              end: { x: tip.x + px, y: tip.y + py },
              thickness: sw, color: leaderCol, opacity: so,
            });
          } else {
            for (const da of [Math.PI - Math.PI / 6, Math.PI + Math.PI / 6]) {
              page.drawLine({
                start: tip,
                end: { x: tip.x + Math.cos(ang + da) * head, y: tip.y + Math.sin(ang + da) * head },
                thickness: sw, color: leaderCol, opacity: so,
              });
            }
          }
        }
      }
      // Frame (fill + optional border) + text. A cloud border is stroked as its
      // own scalloped path instead of the plain outline.
      const fb = calloutFrameBox(m);
      const frame = calloutFramePoints(m);
      // ⚠ The canvas's own predicate, so the bake cannot outline a frame the
      // screen leaves open. `borderProps` alone keys on `noStroke`, and at width
      // 0 it still carried `borderWidth: 0` — a PDF hairline. The FILL is drawn
      // either way: fill and outline are independent.
      const outlined = calloutDrawsBorder(m);
      const frameBorder = outlined ? borderProps : { ...blend };
      if (frame.length === 4) {
        // The ordinary rectangular callout keeps the primitive it has always
        // used. drawRectangle carries rotation and dash as one unit, and routing
        // it through a path instead would risk both on every callout ever saved,
        // for a result that is the same four corners.
        if (fill) page.drawRectangle({ x: fb.x, y: fb.y, width: fb.width, height: fb.height, color: fill, opacity: fo });
        if (outlined) {
          if (isCloud) strokeCloud(boxCorners(fb.x, fb.y, fb.width, fb.height), true);
          else page.drawRectangle({ x: fb.x, y: fb.y, width: fb.width, height: fb.height, ...frameBorder });
        }
      } else {
        // A shaped frame (Revu's `/Shape`) is a path. Same points the canvas
        // draws, so the two cannot disagree.
        const top = fb.y + fb.height;
        const anchor = P({ x: fb.x, y: top });
        const d =
          frame.map((p, i) => `${i ? "L" : "M"} ${p.x - fb.x} ${top - p.y}`).join(" ") + " Z";
        page.drawSvgPath(d, {
          x: anchor.x, y: anchor.y, ...spin,
          color: fill, opacity: fo,
          ...(isCloud ? {} : frameBorder),
        });
        if (isCloud && outlined) strokeCloud(frame, true);
      }
      // ⚠ The SAME baker the text case uses. This copy had the identical
      // defect — no wrap, no `align`, no `vAlign`, no `underline` — and fixing
      // only the text case would have left it silently wrong.
      bakeTextBlock(page, m, fonts, P, spin);
      break;
    }
  }

  // A Diameter / Radius / Angle is an ordinary shape FLAGGED as a measurement
  // (`Markup.measureAs`), so its label cannot hang off the type switch above —
  // it is drawn here, after the shape, for whichever base geometry it happens
  // to be. ⚠ The canvas does the same and RETURNS, so a `length` or `area`
  // carrying `measureAs` shows only this label; every case above is gated on
  // `!m.measureAs` to keep that true here.
  if (m.measureAs && labels?.value) {
    const la = measureLabelAnchor(m);
    if (la) bakeLabel(la, labels.value);
  }
}

/**
 * Produce a normal PDF with the markups drawn (visible in any viewer) plus the
 * editable markup JSON embedded as an attachment (re-read on open for full
 * editability — the "round-trip PDF" save model).
 *
 * When a `pageModel` is given (page reorder / rotate / insert / combine), the
 * output is FLATTENED to it: pages are emitted in logical order — source pages
 * copied (from `pdfBytes` for the "self" source, or an entry in `sources` for a
 * combined external PDF), blank pages synthesized, per-page rotation baked as the
 * PDF `/Rotate`. Markups draw onto their logical page in unrotated coordinates,
 * so the viewer's `/Rotate` spins them WITH the page content (matching the
 * on-screen "rotate raster + markups together" model). A reopened export starts
 * as identity (physical order == logical order). Without a model, the original
 * page order is preserved (back-compat).
 */
export interface ExportOptions {
  layers?: Layer[];
  activeLayerId?: string | null;
  calibration?: DocCalibration;
  pageModel?: PageEntry[];
  sources?: Record<string, ArrayBuffer>;
  pageLabels?: (string | null)[];
  flags?: DocFlags;
  markupOutput?: MarkupOutput;
  links?: DocLinks;
  spaces?: DocSpaces;
  /**
   * Stitching regions, matchlines and pairings (§1742-1760).
   *
   * ⚠⚠ **This option did not exist, so a save-to-PDF DROPPED stitching** — the
   * other half of the defect whose sidecar half was `parseMarkupsPayload` never
   * reading the key. The gap was three deep and every layer compiled:
   * `MarkupsPayload.stitch` is optional (a file written before the key existed
   * has none), there was nothing here to pass, and `attachPayload`'s two call
   * sites did not name it. ✅ Measured on real exported bytes read back with
   * pdf.js — the region did not survive.
   */
  stitch?: DocStitch;
  /** XFDF passthrough vault (R5) — carried through a save so an imported third
   *  party's annotations survive reopening, not just the current session. */
  xfdfVault?: string[];
  /** The bookmark tree to bake as `/Outlines` (§1438-1462). `undefined` leaves
   *  the source document's own outline untouched; `[]` clears it. */
  bookmarks?: OutlineNode[] | null;
  /** Headers & Footers drawn onto every page this applies to (§267-271). */
  headerFooter?: HeaderFooterConfig | null;
  /**
   * The watermark drawn OVER every page it applies to.
   *
   * ⚠⚠ The `behind` path and its traps are in `docs/CONTENTS_PREPEND.md` — two
   * approaches that do not work, four traps, and why the oracle is RUN ORDER
   * rather than presence. The register no longer points anyone there.
   * ⚠ Over, never under — see `watermark/watermark.ts`. `pushOperators` appends,
   * so this cannot produce a background, and there is deliberately no flag
   * pretending it could.
   */
  watermark?: WatermarkConfig | null;
  /** Per-page token values; the engine never reads a store or the clock. */
  headerCtx?: (page: number) => HeaderCtx;
  /** §141 — the placed Dynamic Legend, or null. Rows are computed here from
   *  `markups`, so the export cannot disagree with the on-screen aid. */
  legend?: LegendConfig | null;
  /** Scale + units the legend's totals are formatted in. */
  legendCtx?: { calibration?: ScaleCalibration; units: Units };
  /**
   * Display units for measurement labels baked into page CONTENT — the FLATTEN
   * answer to "does the number go in the paper?", and the switch that turns it
   * on.
   *
   * ⚠⚠ **Absent means no labels, and that is the safe answer rather than a
   * missing feature.** A round-trip save deliberately leaves the value out: the
   * markup also rides in the embedded JSON and stays live, so ink saying `42'-6"`
   * beside a mark the reader can recalibrate is a second, silently stale copy.
   * A flatten has no such second copy — the markup leaves the scene and the ink
   * is the only record left of what was measured — so `flattenDocument` passes
   * this and an ordinary export does not.
   *
   * ⚠ Guessing a default would be worse than drawing nothing, for the reason
   * `drawLegendOn` already states about the legend: a sheet reading "40 SF"
   * where it means square metres is not recoverable by looking at it.
   *
   * ⚠ Read only on the CONTENT path. `markupOutput: "annotations"` never
   * reaches the baker, so setting this on an ordinary save changes nothing.
   */
  units?: Units;
  /**
   * Called once per markup the draw path could not bake into page CONTENT.
   *
   * ⚠ A sink rather than a richer return type, deliberately: changing
   * `Promise<Uint8Array>` would churn every caller to report a condition that is
   * latent. Callers that can tell the user opt in; the rest are untouched.
   * ⚠ **CONTENT only.** The ANNOTATIONS path degrades separately and reports
   * through `onAnnotationDegrade` below — see the note there for why the two are
   * not one callback.
   */
  onUndrawable?: (m: Markup) => void;
  /**
   * Called once per markup that did not survive the ANNOTATIONS path intact —
   * either dropped entirely (`unmeasurable`) or written without an `/AP`
   * (`no-appearance`). See `AnnotDegrade`.
   *
   * ⚠ Separate from `onUndrawable`, not merged with it: in `"both"` mode a
   * markup travels both paths, so one sink would report it twice for two
   * different reasons. ⚠ Fires only when annotations are actually written —
   * `markupOutput: "content"` never reaches this path.
   */
  onAnnotationDegrade?: (m: Markup, reason: AnnotDegrade) => void;
  /**
   * `spec.md` §62.3 — embed each text markup's OWN font from this computer, and
   * report every one that fell back to a StandardFont. Absent: StandardFonts only,
   * as before §62 (tests, and any caller with no font source).
   */
  fonts?: ExportFonts;
}

/** Each placed legend, copied with its rows resolved live against the whole list. */
function withLiveLegends(markups: Markup[], calibration: DocCalibration, units: Units | null): Markup[] {
  if (!markups.some((m) => m.type === "legend")) return markups;
  return markups.map((m) =>
    m.type === "legend" ? ({ ...m, resolvedLegend: resolveLegend(m, markups, (p) => resolveCalibration(calibration, p), units) } as Markup) : m,
  );
}

export async function exportAnnotatedPdf(
  pdfBytes: ArrayBuffer,
  markups: Markup[],
  opts: ExportOptions = {},
): Promise<Uint8Array> {
  // ⚠ Destructured with the SAME names and the SAME defaults the nineteen
  // positional parameters carried, so the body below is untouched by the move
  // to an options object — which is what made the change reviewable.
  const {
    layers = [],
    activeLayerId = null,
    calibration = EMPTY_CALIBRATION,
    pageModel,
    sources = {},
    pageLabels,
    flags = EMPTY_DOC_FLAGS,
    markupOutput = "annotations",
    links = EMPTY_DOC_LINKS,
    spaces = EMPTY_DOC_SPACES,
    stitch = EMPTY_STITCH,
    xfdfVault = [],
    bookmarks,
    headerFooter,
    watermark,
    headerCtx,
    legend,
    legendCtx,
    units,
    onUndrawable,
    onAnnotationDegrade,
    fonts: exportFonts,
  } = opts;
  /**
   * §62.3 — the computer's fonts go into the PAGE only when markups are drawn onto
   * it. ⚠⚠ In "annotations" mode the page path draws no markup text, and embedding
   * there anyway left an UNUSED font file in every export — which also let a test
   * pass when the appearances never received the font (mutation, 2026-09-17).
   * The annotations path embeds per appearance (`pdfAnnots`).
   */
  const pageFonts = markupOutput !== "annotations" ? exportFonts : undefined;
  /**
   * The label each measurement bakes, or an empty map when nothing should.
   *
   * ⚠ Built ONCE for the whole export rather than per page: `measureLabelText`
   * resolves the region → page → document calibration cascade per markup, and
   * doing that inside the draw loop would repeat it on every page of a set.
   */
  /**
   * ⚠⚠⚠ **3D MODEL WINDOWS COME OUT OF `markups` HERE, BEFORE ANYTHING READS
   * IT — AND LEAVING THEM IN DESTROYS THE FILE.**
   *
   * A `model3d` markup's `id` IS the source annotation's `/NM` (R4). So if one
   * reaches `addMarkupAnnotations`, `keptAfterReplacing` drops the real
   * `/RichMedia` or `/3D` annotation from `/Annots` on the grounds that a markup
   * now represents it — and the writer, which has no arm for `model3d`, writes
   * nothing back. The window, its asset name tree and its model stream are gone
   * on an ordinary Save, with every gate green.
   *
   * ⚠ The same reassignment also keeps them out of `attachPayload`, which is
   * required rather than incidental: a window is DERIVED from the annotation's
   * `/Rect` and re-read on every open (`engine/model3d/window.ts`). Persisting a
   * second copy would create two opinions about where a window is and nothing
   * able to reconcile them.
   *
   * ⚠⚠ **A REASSIGNMENT RATHER THAN A RENAMED LOCAL, DELIBERATELY.** `markups`
   * is read by `byPage`, `embedImages`, `embedTextFonts`, `drawPageMarkups`,
   * `measureLabels`, `drawLegendOn` and `attachPayload` on two separate branches.
   * Filtering into a new name would leave every one of those to be found by
   * hand, and the one that was missed would be the one that deletes the model.
   * `window.export.test.ts` mutation-proves this line by removing it.
   */
  const model3dWindows = markups.filter(isModel3DWindow);
  if (model3dWindows.length) markups = markups.filter((m) => !isModel3DWindow(m));
  /*
   * §141 — placed legends get their rows HERE, live, on a working copy each draw path reads
   * (the flattened page, the annotation appearance). ⚠⚠ The PROJECT PAYLOAD is written from
   * `payloadMarkups`: a legend's rows are never stored (`measure/legendMarkup.ts`), and a
   * payload carrying `resolvedLegend` would freeze them.
   * ⚠⚠ Captured AFTER the model-window filter above, not at the top of the function: the
   * first version took it first and put 3D windows BACK into the payload, which
   * `window.export.test.ts` caught ("the /Rect is the only truth").
   */
  const payloadMarkups = markups;
  markups = withLiveLegends(markups, calibration, legendCtx?.units ?? null);

  const measureLabels = new Map<string, MeasureLabelText>();
  if (units && markupOutput !== "annotations") {
    for (const m of markups) {
      const t = measureLabelText(m, calibration, units);
      if (t) measureLabels.set(m.id, t);
    }
  }
  const selfDoc = await PDFDocument.load(pdfBytes);
  // ⚠ ONE per export, so 21 measurements on a sheet share one /Measure object
  // exactly as Revu does (§5.1) rather than writing 21 copies of the same scale.
  const selfMeasure = new MeasureDicts(selfDoc);

  // Markups grouped by their logical page index (drawn onto that output page).
  const byPage = new Map<number, Markup[]>();
  for (const m of markups) {
    const list = byPage.get(m.page);
    if (list) list.push(m);
    else byPage.set(m.page, [m]);
  }

  // A trivial identity model (self pages, in order, no rotation, no blanks) means
  // no page-management edits — keep the ORIGINAL document and draw in place, so
  // single-PDF saves preserve every document-level feature (OCGs, outlines, form
  // fields, named dests) that a copyPages rebuild would drop.
  const isTrivial =
    !pageModel ||
    (pageModel.length === selfDoc.getPageCount() &&
      pageModel.every(
        (e, i) => !e.blank && e.source === SELF_SOURCE && e.sourceIndex === i && e.rotate === 0,
      ));

  if (isTrivial) {
    const fonts = await embedTextFonts(selfDoc, markups, pageFonts);
    const font = fonts.regular;
    const images = await embedImages(selfDoc, markups);
    const pages = selfDoc.getPages();
    // Crops first, and over the whole model rather than `byPage`: a cropped
    // sheet with no markups on it still has to export cropped, and every crop
    // must be set before that page's markups draw (see bakeCrop).
    if (pageModel) {
      for (let i = 0; i < pageModel.length; i++) {
        const crop = pageModel[i]?.crop;
        const page = pages[i];
        if (crop && page) bakeCrop(page, crop, page.getRotation().angle);
      }
    }
    // ⚠ Headers walk EVERY page, not `byPage` — a header belongs on pages that
    // carry no markups just as much as on ones that do. Drawing it inside the
    // markup loop would put it only where someone happened to annotate.
    if (headerFooter && !isEmptyHeaderFooter(headerFooter) && headerCtx) {
      pages.forEach((page, i) => drawHeaderFooter(page, headerFooter, headerCtx(i), font));
    }
    // ⚠ AFTER the header, and after nothing else matters — `pushOperators`
    // appends, so whatever is drawn last sits on top. A watermark that landed
    // under the page's own content would be a BACKGROUND, which this is not and
    // cannot be; see `watermark/watermark.ts`.
    if (!isEmptyWatermark(watermark)) {
      if (watermark!.behind) await stampWatermarkBehind(selfDoc, pages, watermark!);
      else pages.forEach((page, i) => drawWatermark(page, watermark!, i, font));
    }
    if (!isEmptyLegend(legend)) {
      pages.forEach((page, i) => drawLegendOn(page, i, legend!, markups, legendCtx, font));
    }
    // Grouped per page so each page's canonical→user matrix is emitted once,
    // around only that page's markups.
    for (const [index, pageMarkups] of byPage) {
      const page = pages[index];
      if (!page) continue;
      // In-place path: nothing rotates the page, so what it carries IS intrinsic.
      const rot = page.getRotation().angle;
      if (markupOutput !== "annotations")
        drawPageMarkups(page, pageMarkups, fonts, images, rot, onUndrawable, measureLabels);
      if (markupOutput !== "content")
        await addMarkupAnnotations(selfDoc, page, pageMarkups,
          { matrix: matrixForPage(page, rot), onDegrade: onAnnotationDegrade, fonts: exportFonts,
            measure: { dicts: selfMeasure, calibration } });
      // ⚠⚠ FLATTEN. `addMarkupAnnotations` is what prunes a source annotation
      // the markup replaced, and it does not run here — so a markup imported
      // from this file's own annotation was baked into the content while the
      // annotation stayed, and the sheet drew it twice. Pruning is still needed
      // even though nothing is written.
      else removeReplacedAnnotations(selfDoc, page, pageMarkups);
    }
    await writeLinks(selfDoc, selfDoc.getPages(), links, spaces);
    bakePageLabels(selfDoc, pageLabels);
    bakeOutlines(selfDoc, bookmarks);
    await attachPayload(selfDoc, { markups: payloadMarkups, layers, activeLayerId, calibration, flags, links, spaces, stitch, xfdfVault, headerFooter, watermark });
    // The window rects, written onto the annotations the file already owns.
    applyModel3DWindows(selfDoc, model3dWindows);
    return await selfDoc.save();
  }

  const model = pageModel!;
  const out = await PDFDocument.create();
  // ⚠ A PDFRef belongs to ONE document, so the rebuild path needs its own
  // cache — sharing `selfMeasure` here would write a reference into a document
  // that has no such object.
  const outMeasure = new MeasureDicts(out);
  const fonts = await embedTextFonts(out, markups, pageFonts);
  const font = fonts.regular;
  const images = await embedImages(out, markups);

  // Lazily load + cache each external source doc (combine); "self" is preloaded.
  const loaded = new Map<string, PDFDocument>([[SELF_SOURCE, selfDoc]]);
  const sourceDoc = async (id: string): Promise<PDFDocument | null> => {
    if (loaded.has(id)) return loaded.get(id)!;
    const bytes = sources[id];
    if (!bytes) return null;
    const d = await PDFDocument.load(bytes);
    loaded.set(id, d);
    return d;
  };

  // NOTE: `hidden` (markup or layer) is a live canvas view toggle only — a
  // saved/exported PDF includes ALL markups (hidden ones drawn too). Honoring
  // hidden/printable is a print-time concern for the future print subsystem.
  for (let i = 0; i < model.length; i++) {
    const entry = model[i];
    let page: PDFPage;
    // The source page's own /Rotate, captured BEFORE the model's rotation is
    // baked on — markups are authored in the intrinsic frame (see drawPageMarkups).
    let intrinsicRotation = 0;
    if (entry.blank) {
      page = out.addPage([entry.blank.width, entry.blank.height]);
    } else {
      const srcDoc = await sourceDoc(entry.source);
      if (!srcDoc || entry.sourceIndex < 0 || entry.sourceIndex >= srcDoc.getPageCount()) {
        // Missing source (should not happen) — fall back to a blank so page
        // indices (and markup attachment) stay aligned.
        page = out.addPage();
      } else {
        const [copied] = await out.copyPages(srcDoc, [entry.sourceIndex]);
        out.addPage(copied);
        page = copied;
        intrinsicRotation = page.getRotation().angle;
        if (entry.rotate) page.setRotation(degrees((intrinsicRotation + entry.rotate) % 360));
        if (entry.crop) bakeCrop(page, entry.crop, intrinsicRotation);
      }
    }
    // Every page, markups or not — see the note on the in-place path.
    if (headerFooter && !isEmptyHeaderFooter(headerFooter) && headerCtx)
      drawHeaderFooter(page, headerFooter, headerCtx(i), font);
    // ⚠ The `behind` pass runs once over every page AFTER this loop — a
    // per-page embed would rebuild an identical form for each sheet.
    if (!isEmptyWatermark(watermark) && !watermark!.behind) drawWatermark(page, watermark!, i, font);
    if (!isEmptyLegend(legend)) drawLegendOn(page, i, legend!, markups, legendCtx, font);
    const pageMarkups = byPage.get(i);
    if (pageMarkups) {
      if (markupOutput !== "annotations")
        drawPageMarkups(page, pageMarkups, fonts, images, intrinsicRotation, onUndrawable, measureLabels);
      if (markupOutput !== "content")
        await addMarkupAnnotations(out, page, pageMarkups, {
          matrix: matrixForPage(page, intrinsicRotation),
          onDegrade: onAnnotationDegrade,
          fonts: exportFonts,
          measure: { dicts: outMeasure, calibration },
        });
      // ⚠⚠ FLATTEN — see the in-place path above. Both branches need it, and
      // only one of them having it would make the bug depend on whether the
      // export happened to take the rebuild path.
      else removeReplacedAnnotations(out, page, pageMarkups);
    }
  }

  /*
   * ⚠ The `behind` pass runs ONCE, over the finished page list, rather than
   * inside the loop above: the embedded form is cached by page size, and a
   * per-page embed would do a full save-and-load per sheet to build 86 identical
   * forms on the bid set. It runs here, after every page exists and after any
   * crop or rotation, so the canonical frame it measures is the final one.
   */
  if (!isEmptyWatermark(watermark) && watermark!.behind)
    await stampWatermarkBehind(out, out.getPages(), watermark!);

  await writeLinks(out, out.getPages(), links, spaces);
  bakePageLabels(out, pageLabels);
  bakeOutlines(out, bookmarks);
  reattachAcroForm(out);
  await attachPayload(out, { markups: payloadMarkups, layers, activeLayerId, calibration, flags, links, spaces, stitch, xfdfVault, headerFooter, watermark });
  // ⚠ AFTER `copyPages`: a ref captured before the copy is stale, which is why
  // `applyModel3DWindows` matches on `/NM` and not on a reference.
  applyModel3DWindows(out, model3dWindows);
  return await out.save();
}

/**
 * Read the editable payload back out of PDF bytes — the inverse of
 * `attachPayload`, for callers that have a FILE and no store.
 *
 * ⚠⚠ Defect 31's Split half needs this and Extract does not: Extract runs inside
 * the app, where the six stores hold the live document, while a batch Split runs
 * on bytes that were never opened. Without a reader, "carry the page-indexed data
 * onto each part" has nothing to carry.
 *
 * ⚠ Goes through `readAttachments`, not a second name-tree walk. `attachments.ts`
 * already handles the two places a file spec can hide (page annotations and the
 * document name tree) and the escaped-NUL dedupe key; a private copy here is how
 * two readers come to disagree about the same file.
 *
 * Returns `null` for a file with no payload — the ordinary case for any PDF this
 * app did not write, and not an error.
 */
export async function readMarkupsPayload(bytes: Uint8Array): Promise<MarkupsPayload | null> {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const found = (await readAttachments(buf)).find((a) => a.name === MARKUPS_ATTACHMENT);
  if (!found) return null;
  try {
    return parseMarkupsPayload(JSON.parse(new TextDecoder().decode(found.bytes)));
  } catch {
    // ⚠ A payload we cannot parse is answered as "none", the same as absent.
    // Throwing here would fail a whole batch over one file's damaged attachment.
    return null;
  }
}

/**
 * Finish a PAGE SUBSET — re-apply the links, page labels and embedded payload
 * that building one throws away (defect 31).
 *
 * ⚠⚠ **`PDFDocument.create()` + `copyPages` carries page CONTENT and nothing
 * else.** No embedded `.amed` payload, no `/Link` annotations, no page labels, no
 * outline. So Extract Pages and Split Document produced files that were ink and
 * paper — every Flag, Place, hyperlink, Space and stitching region gone, silently
 * — and passing the data to the exporter *before* the subset was taken would not
 * have helped, because the subset is what drops it.
 *
 * ⚠ The caller must have run `remapToPageSubset` first: the page indices in `p`
 * are the SUBSET's, and writing a payload whose pages point past the end of the
 * file is the same defect with more steps.
 *
 * ⚠ Bakes no ink. The markups are already in the copied page content; this adds
 * the live copies and the annotations, which is exactly the state a plain Save
 * leaves a file in, so an extracted file reopens like a saved one.
 */
export async function finishPageSubset(
  bytes: Uint8Array,
  p: MarkupsPayload,
  pageLabels?: (string | null)[],
): Promise<Uint8Array> {
  const out = await PDFDocument.load(bytes);
  await writeLinks(out, out.getPages(), p.links, p.spaces);
  bakePageLabels(out, pageLabels);
  await attachPayload(out, p);
  return await out.save();
}

/**
 * Draw a page's markups in CANONICAL coordinates.
 *
 * Canonical space is anchored to the page as pdf.js renders it — the **CropBox**,
 * at the page's total rotation — while pdf-lib writes into raw user space. Where
 * those differ, every markup would bake out displaced (and, on a rotated page,
 * turned). So the page's canonical→user matrix is concatenated onto its content
 * stream once, and the markups are then drawn exactly as authored.
 *
 * The matrix is rigid (|det| = 1), so stroke widths and text sizes are unaffected;
 * `drawMarkup` needs no knowledge of any of this. When the matrix is the identity
 * — an origin CropBox with no rotation, i.e. every file we had before — nothing is
 * emitted at all, so those outputs are unchanged.
 *
 * `intrinsicRotation` is the SOURCE page's own `/Rotate`, deliberately NOT
 * including any rotation the page model adds. The viewport treats a model
 * rotation as a pure screen-space affine and hands markups back in the page's
 * intrinsic frame (`pageOrient` in Viewport.tsx un-swaps it), and the baked
 * `/Rotate` then turns markup and content together — so folding the delta in here
 * would rotate the markups twice.
 *
 * See `pageTransform.ts` for the mapping and how it was verified against pdf.js.
 */
/**
 * Write a document's hyperlinks as real PDF `/Link` annotations, so they work in
 * Acrobat and Revu rather than only here. Resolves Place and Space names to
 * destinations at write time — a link stored by name (§1725) has to become a
 * concrete page + point in the file.
 */
async function writeLinks(
  doc: PDFDocument,
  pages: PDFPage[],
  links: DocLinks,
  spaces: DocSpaces,
): Promise<void> {
  if (!links.hyperlinks.length) return;
  const byPage = new Map<number, typeof links.hyperlinks>();
  for (const h of links.hyperlinks) {
    const list = byPage.get(h.page);
    if (list) list.push(h);
    else byPage.set(h.page, [h]);
  }
  const pageRefFor = (i: number) => pages[i]?.ref;
  const resolvePlace = (name: string) => {
    const p = links.places.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    return p ? { page: p.page, x: p.x, y: p.y } : undefined;
  };
  const resolveSpace = (name: string) => {
    const sp = spaces.spaces.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (!sp) return undefined;
    const xs = sp.points.map((p) => p.x);
    const ys = sp.points.map((p) => p.y);
    return {
      page: sp.page,
      rect: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) },
    };
  };
  for (const [index, list] of byPage) {
    const page = pages[index];
    if (!page) continue;
    await addHyperlinkAnnotations(doc, page, list, {
      matrix: matrixForPage(page, page.getRotation().angle),
      pageRefFor,
      resolvePlace,
      resolveSpace,
    });
  }
}

/** How markups are written into a saved PDF (settings.pdfMarkupOutput).
 *  Defaults to `annotations`: Revu and Acrobat are annotation-native, and
 *  writing content as well leaves an un-deletable flattened copy under every
 *  markup. See the setting's doc comment. */
export type MarkupOutput = "both" | "annotations" | "content";

/** The canonical→user matrix for a page at a given intrinsic rotation. */
/**
 * Crop Pages (§261) — bake a crop as the page's `/CropBox`.
 *
 * ⚠ **Must run BEFORE any markup is drawn on that page.** `matrixForPage`
 * derives the canonical→user transform FROM the CropBox, and markups on a
 * cropped page are authored relative to the crop's origin. Set it afterwards and
 * every markup on the sheet exports displaced by exactly the crop offset — while
 * still looking correct on our own canvas and still round-tripping through our
 * own reader, which is what makes it hard to notice.
 *
 * The crop is in the page's display space (Y-up); a `/CropBox` is user space, so
 * it converts through the same matrix the markups use.
 */
function bakeCrop(page: PDFPage, crop: { x0: number; y0: number; x1: number; y1: number }, intrinsicRotation: number): void {
  const cb = page.getCropBox();
  const m = canonicalToUser(
    { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height },
    normalizeQuarter(intrinsicRotation),
  );
  const a = applyMatrix(m, crop.x0, crop.y0);
  const b = applyMatrix(m, crop.x1, crop.y1);
  page.setCropBox(
    Math.min(a.x, b.x),
    Math.min(a.y, b.y),
    Math.abs(b.x - a.x),
    Math.abs(b.y - a.y),
  );
}

/**
 * The page as the READER sees it: the canonical box at the origin, its size
 * after rotation, and the matrix that writes canonical coordinates into user
 * space.
 *
 * ⚠⚠ **Everything drawn at export rather than authored — headers, footers, the
 * Dynamic Legend — has to go through here.** Markups already did, via
 * `drawPageMarkups`; the features added afterwards each read `page.getCropBox()`
 * straight and positioned against it, which is right only when `/Rotate` is 0.
 * On a quarter turn the CropBox's width IS the sheet's height, so a footer
 * placed at "bottom left" landed on a side edge with its glyphs lying sideways —
 * measured on `2016.01.14 charles drive architectural set.pdf`, which is
 * `/Rotate 270` on all 21 sheets, and on 19 of the 86 in the FHES bid set.
 *
 * ⚠ The rotation is the page's CURRENT one, not the intrinsic one markups use.
 * A markup was authored in the frame the page had when it was drawn on; a header
 * is generated here and belongs on the sheet as it will finally be read, after
 * any rotation the page model bakes on.
 */
function canonicalFrame(page: PDFPage): {
  size: { x: number; y: number; width: number; height: number };
  matrix: Matrix;
} {
  const rot = normalizeQuarter(page.getRotation().angle);
  const cb = page.getCropBox();
  const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
  const { width, height } = canonicalSize(box, rot);
  return { size: { x: 0, y: 0, width, height }, matrix: canonicalToUser(box, rot) };
}

/** Run `draw` with canonical coordinates written straight through. */
function inCanonicalSpace(page: PDFPage, matrix: Matrix, draw: () => void): void {
  // The identity case is left untouched so an origin-CropBox, unrotated page —
  // every fixture in `fixtures/` bar one — produces the bytes it always did.
  if (isIdentity(matrix)) {
    draw();
    return;
  }
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
  draw();
  page.pushOperators(popGraphicsState());
}

function matrixForPage(page: PDFPage, intrinsicRotation: number): Matrix | null {
  const cb = page.getCropBox();
  const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
  const m = canonicalToUser(box, normalizeQuarter(intrinsicRotation));
  return isIdentity(m) ? null : m;
}

function drawPageMarkups(
  page: PDFPage,
  pageMarkups: Markup[],
  fonts: TextFonts,
  images: Map<string, PDFImage>,
  intrinsicRotation: number,
  /** Called for each markup the draw path could not bake — see `draw` below. */
  onUndrawable?: (m: Markup) => void,
  /** Dimension labels to bake, by markup id. Empty for an ordinary export —
   *  see `ExportOptions.units` for why that is the default. */
  measureLabels?: Map<string, MeasureLabelText>,
): void {
  // Attached leaders resolve against the page's own markups, so a baked leader
  // ends on the cloud exactly as the canvas draws it. Connector LINES resolve
  // the same way, up front, so the rest of this function sees drawn geometry.
  pageMarkups = resolveConnectors(pageMarkups);
  const byId = new Map(pageMarkups.map((k) => [k.id, k]));
  const resolveMarkup = (id: string) => byId.get(id);
  if (!pageMarkups.length) return;
  const cb = page.getCropBox();
  const box: PdfBox = { x0: cb.x, y0: cb.y, x1: cb.x + cb.width, y1: cb.y + cb.height };
  const matrix = canonicalToUser(box, normalizeQuarter(intrinsicRotation));

  /**
   * ⚠⚠ **One markup the draw path cannot handle must not sink the whole save.**
   * The ANNOTATIONS path has said so for a while — `pdfAnnots.ts`'s
   * `buildAppearance` wraps its draw and degrades to "no appearance" — but this,
   * the CONTENT (flatten) path, had no guard at all, so a single throw escaped
   * `exportAnnotatedPdf` and the document could not be saved in any form.
   * Measured: a `lengthdim` whose `offset` is missing makes `lengthDimPoints`
   * return NaN and `drawLine` throw, taking the export with it.
   *
   * ⚠ Latent rather than live: every one of the 21 types in the model bakes ink
   * from a well-formed stub, so nothing reachable through the UI is known to
   * throw here. It is closed for the same reason the per-page import walk was —
   * this codebase has already paid for this exact shape, and `buildAppearance`'s
   * own comment is the statement of the rule this violated.
   *
   * ⚠ **It degrades SILENTLY, and that is a known gap, not a decision to
   * imitate.** The import path names what it dropped (`perPage.ts` returns
   * `failedPages`, and the caller lists them); this cannot, because
   * `drawPageMarkups` returns void several layers below the caller that owns the
   * user-facing message. Plumbing a report out is the follow-up.
   */
  const draw = (m: Markup): void => {
    try {
      drawMarkup(page, m, fonts, images, resolveMarkup, measureLabels?.get(m.id));
    } catch {
      // This markup is missing from the flattened output; the rest still bake.
      // ⚠ REPORTED, not swallowed: a silent omission reads as success on an
      // operation nobody can check by looking — the same reason the annotation
      // import names the pages it could not read.
      onUndrawable?.(m);
    }
  };
  if (isIdentity(matrix)) {
    for (const m of pageMarkups) draw(m);
    return;
  }
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...matrix));
  for (const m of pageMarkups) draw(m);
  page.pushOperators(popGraphicsState());
}

/**
 * Draw the placed Dynamic Legend onto one page (§141).
 *
 * ⚠ **The rows come in already computed**, from the same `buildLegend` the
 * on-screen aid uses. Recomputing them here would let the exported legend
 * disagree with the one the user was looking at when they pressed Save — the
 * single failure a "dynamic" legend cannot have.
 *
 * ⚠ Geometry is canonical (Y-UP) and pdf-lib's page space is too, but text is
 * drawn from its BASELINE while the box is measured from its top. The row
 * baseline therefore steps DOWN from the box's top edge, not up from `y`.
 */
/**
 * Build and draw the legend for one page.
 *
 * ⚠ **Scope decides which markups count**, and it is the whole difference
 * between a legend on a drawing sheet and one on a summary sheet: `"page"`
 * totals only what is on that sheet, `"document"` prints the same set totals on
 * every page. Getting it backwards produces a number that is right for a
 * different sheet — plausible, and wrong.
 */
function drawLegendOn(
  page: PDFPage,
  index: number,
  cfg: LegendConfig,
  markups: Markup[],
  ctx: { calibration?: ScaleCalibration; units: Units } | undefined,
  font: PDFFont,
): void {
  // ⚠ No units, no legend. `buildLegend` formats every total through them, so a
  // guessed default would print numbers in the wrong system — confidently, and
  // in ink, on a drawing someone builds from. Drawing nothing is recoverable;
  // a sheet reading "40 SF" where it means square metres is not.
  if (!ctx) return;
  const scoped = cfg.scope === "page" ? markups.filter((m) => m.page === index) : markups;
  const built = buildLegend(scoped, ctx.calibration, ctx.units, {
    measurementsOnly: cfg.measurementsOnly,
    maxRows: cfg.maxRows,
  });
  // ⚠ The CANONICAL size, not the CropBox's — see `canonicalFrame`. Laying the
  // box out against the unrotated dimensions anchors it to a corner of a sheet
  // the reader is not looking at.
  const { size, matrix } = canonicalFrame(page);
  // ⚠ The MEASURE has to sanitize too, not just the draw: `widthOfTextAtSize`
  // throws on an unencodable character exactly as `drawText` does, and the
  // layout runs first — so sanitizing only the draw moves the crash, it does
  // not fix it.
  const box = layoutLegend(built, cfg, { width: size.width, height: size.height }, (t, s) =>
    font.widthOfTextAtSize(winAnsiSafe(t), s),
  );
  if (box) inCanonicalSpace(page, matrix, () => drawLegendBox(page, box, cfg, font));
}

/** Draws in CANONICAL coordinates — the caller supplies the transform. */
function drawLegendBox(page: PDFPage, box: LegendBox, cfg: LegendConfig, font: PDFFont): void {
  const x = box.x;
  const y = box.y;

  page.drawRectangle({
    x, y, width: box.width, height: box.height,
    color: rgb(1, 1, 1),
    opacity: 0.9,
    borderColor: rgb(0.4, 0.4, 0.4),
    borderWidth: 0.5,
  });

  const fs = cfg.fontSize;
  // Top edge, stepping down one row at a time.
  let line = y + box.height - box.padding - fs;
  if (cfg.title) {
    page.drawText(winAnsiSafe(cfg.title), { x: x + box.padding, y: line, size: fs, font, color: rgb(0.1, 0.1, 0.1) });
    line -= box.rowHeight;
  }
  for (const r of box.rows) {
    page.drawRectangle({
      x: x + box.padding,
      y: line,
      width: box.swatch,
      height: box.swatch,
      color: hexToRgb(r.color),
    });
    // ⚠ `r.subject` is a markup subject, i.e. text READ OUT OF the source PDF.
    // The user has no field to go and fix if it kills the save.
    const label = winAnsiSafe(`${r.subject}  ${r.count}${r.total ? `   ${r.total}` : ""}`);
    page.drawText(label, {
      x: x + box.padding * 2 + box.swatch,
      y: line,
      size: fs,
      font,
      color: rgb(0.1, 0.1, 0.1),
    });
    line -= box.rowHeight;
  }
  if (box.hiddenRows > 0) {
    // ⚠ Announced, never silently dropped — the export must not imply the sheet
    // holds only what fitted in the box.
    page.drawText(`+${box.hiddenRows} more`, {
      x: x + box.padding * 2 + box.swatch,
      y: line,
      size: fs,
      font,
      color: rgb(0.45, 0.45, 0.45),
    });
  }
}

/**
 * Draw the configured header and footer onto one page.
 *
 * ⚠ Positioned against the **CropBox**, not the MediaBox. A consultant's drawing
 * is routinely cropped, and measuring from the media edge puts the header off
 * the visible sheet — where it is both wrong and invisible, which is the worst
 * combination for noticing.
 *
 * ⚠⚠ And against the CANONICAL frame, not the CropBox read straight: see
 * `canonicalFrame`. A quarter turn swaps the axes, so "footer, left" computed
 * from the raw CropBox lands on a side edge, sideways.
 *
 * Drawn at export rather than stored as content, so Edit and Remove stay cheap:
 * see `engine/headers/headers.ts` for why baking would be a trap.
 */

/**
 * Stamp the watermark UNDER a page's own content.
 *
 * ## ⚠⚠⚠ WHY THIS IS NOT `drawWatermark` WITH A FLAG
 *
 * `page.pushOperators` — everything else in this file — **APPENDS**, and pdf-lib
 * offers no prepend, because in a content stream drawing order IS z-order. So
 * "under" is not a parameter to the same operation; it is a different one.
 *
 * ▶ Measured 2026-09-07 before any of this was written:
 * · two `drawText` calls land in **ONE** content stream (`/Contents` array of
 *   length 1), so the mark cannot be separated from the page by re-ordering.
 * · a stream registered separately and **prepended to the `/Contents` ARRAY**
 *   survives a save-and-reload as a 2-entry array. §7.8.2 concatenates them in
 *   order, so entry 0 is drawn first — underneath.
 *
 * So: draw the mark on a SCRATCH page, embed that as a form XObject, and prepend
 * a two-operator stream that paints it.
 *
 * ⚠ **The scratch page reuses `drawWatermark` itself.** Hand-rolling `BT/Tm/Tj`
 * here would be a second copy of the placement arithmetic, free to drift from
 * the one `watermarkOrigin` is tested against — and the rotation-about-the-origin
 * correction is exactly the sort of thing that would drift silently and only at
 * angles nobody tests.
 *
 * ⚠ Embedding is CACHED BY PAGE SIZE. `embedPdf` is a full save-and-load; a
 * naive per-page embed on the 86-page bid set would do it 86 times to produce 86
 * identical forms.
 */
async function stampWatermarkBehind(
  out: PDFDocument,
  pages: PDFPage[],
  cfg: WatermarkConfig,
): Promise<void> {
  /*
   * ⚠ No `font` parameter, and that is not an oversight: the scratch document
   * must embed its OWN font. A `PDFFont` belongs to the document that embedded
   * it, so passing the output's font in here would write a reference to an
   * object that does not exist in `scratch` — and the failure would surface as a
   * blank or broken form rather than as an error.
   */
  const cache = new Map<string, PDFRef>();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i]!;
    if (!watermarkAppliesToPage(cfg, i)) continue;
    const { size } = canonicalFrame(page);
    const key = `${size.width}x${size.height}`;
    let ref = cache.get(key);
    if (!ref) {
      const scratch = await PDFDocument.create();
      const sp = scratch.addPage([size.width, size.height]);
      const sfont = await scratch.embedFont(StandardFonts.Helvetica);
      /* The SAME function the over-page path uses — one placement, not two. */
      drawWatermark(sp, { ...cfg, pages: undefined }, 0, sfont);
      const [embedded] = await out.embedPdf(await scratch.save());
      ref = embedded!.ref;
      cache.set(key, ref);
    }
    const name = `AmedWmkBg${cache.size}`;
    page.node.setXObject(PDFName.of(name), ref);
    /*
     * ⚠ `q … Q` around the paint. An unbalanced state here would leak into the
     * page's own content, which is drawn immediately after this stream and would
     * inherit whatever was left set.
     */
    const paint = out.context.register(out.context.stream(`q 1 0 0 1 0 0 cm /${name} Do Q`));
    const C = PDFName.of("Contents");
    const prev = page.node.get(C);
    const list = prev instanceof PDFArray ? prev.asArray() : prev ? [prev] : [];
    page.node.set(C, out.context.obj([paint, ...list]));
  }
}

/**
 * Stamp the watermark across one page.
 *
 * ⚠⚠ **The geometry lives in `watermark/watermark.ts` and the METRICS come from
 * the real font here.** `watermarkOrigin` takes the measured width and height
 * rather than estimating them, so there is one set of numbers rather than two
 * that can disagree — the same split `drawHeaderFooter` uses below.
 *
 * ⚠ `inCanonicalSpace` for the same reason the header uses it: a rotated page or
 * a CropBox with a non-zero origin otherwise puts the mark somewhere else
 * entirely, and every fixture here bar one is the identity case that hides it.
 */
function drawWatermark(
  page: PDFPage,
  cfg: WatermarkConfig,
  pageIndex: number,
  font: PDFFont,
): void {
  if (!watermarkAppliesToPage(cfg, pageIndex)) return;
  const text = winAnsiSafe(cfg.text);
  if (!text.trim()) return;
  const { size, matrix } = canonicalFrame(page);
  const width = font.widthOfTextAtSize(text, cfg.fontSize);
  const height = font.heightAtSize(cfg.fontSize);
  const at = watermarkOrigin(cfg, size, width, height);
  inCanonicalSpace(page, matrix, () => {
    page.drawText(text, {
      x: at.x,
      y: at.y,
      size: cfg.fontSize,
      font,
      color: hexToRgb(cfg.color),
      rotate: degrees(at.rotation),
      opacity: cfg.opacity,
    });
  });
}

function drawHeaderFooter(
  page: PDFPage,
  cfg: HeaderFooterConfig,
  ctx: HeaderCtx,
  font: PDFFont,
): void {
  const slots = slotsForPage(cfg, ctx);
  if (!slots.length) return;
  const { size, matrix } = canonicalFrame(page);
  // hexToRgb already returns pdf-lib's RGB, NaN-guarded.
  const color = hexToRgb(cfg.color);
  inCanonicalSpace(page, matrix, () => {
    for (const s of slots) {
      const text = winAnsiSafe(s.text);
      const width = font.widthOfTextAtSize(text, cfg.fontSize);
      const at = slotPosition(cfg, s, size, width);
      page.drawText(text, {
        x: at.x,
        y: at.y,
        size: cfg.fontSize,
        font,
        color,
      });
    }
  });
}

/**
 * Put `/AcroForm` back after a `copyPages` rebuild.
 *
 * ⚠⚠ **Without this, ANY page operation silently destroyed every form field.**
 * Rotate or reorder one page and the save takes the rebuild path, whose own
 * comment already admitted it drops "OCGs, outlines, form fields, named dests" —
 * outlines and labels are re-baked afterwards and form fields were not. Fill a
 * form, rotate a page, save, and the fields were gone with no message.
 *
 * ⚠⚠ **And it looked FINE from inside this app.** `copyPages` carries the
 * `/Widget` annotations across with their `/AP` and `/V`, so the fields still
 * DREW, and pdf.js — which the Forms panel reads through — still reported their
 * names, types and values off the page. Only the catalog entry was missing, so
 * our panel showed an intact form that no other viewer could see. That
 * asymmetry is why it survived: every check inside the app agreed.
 *
 * The widgets are already here; this only rebuilds the index the catalog needs.
 * A widget merged with its field dictionary IS the field (pdf-lib writes them
 * that way for a single-widget field); one with a `/Parent` contributes its
 * parent instead, so a radio group's several widgets yield one field.
 *
 * ⚠ **Duplicate field names across COMBINED sources are left as they are, and
 * that is a decision, not an oversight.** Two sources each carrying
 * `contractor.name` produce two same-named fields. Measured: both keep their own
 * value and pdf.js reads both back correctly. ⚠ But PDF 32000-1 §12.7.3.2 says
 * fields sharing a fully-qualified name ARE one field, so a stricter viewer may
 * well propagate an edit of one to the other — **unverified, no Acrobat here.**
 * Renaming them would break any extraction keyed on the name, and dropping them
 * is what this function exists to stop. Losing every field in every case was
 * worse than a duplicate name in a rare one.
 */
export function reattachAcroForm(doc: PDFDocument): void {
  const fields: PDFRef[] = [];
  const seen = new Set<PDFRef>();
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"));
    if (!(annots instanceof PDFArray)) continue;
    for (let i = 0; i < annots.size(); i++) {
      const widget = annots.lookup(i);
      if (!(widget instanceof PDFDict)) continue;
      if (String(widget.lookup(PDFName.of("Subtype"))) !== "/Widget") continue;
      const parent = widget.lookup(PDFName.of("Parent"));
      const own = widget.has(PDFName.of("FT"));
      const inherited = parent instanceof PDFDict && parent.has(PDFName.of("FT"));
      // ⚠ A /Widget with no /FT anywhere is not a form field — leaving it out
      // keeps a stray annotation from becoming a phantom field in the panel.
      // ⚠ SHIPS UNTESTED, deliberately: no mutant kills this line, because such
      // a widget has no `/Parent` either, so `ref` comes back undefined and the
      // `PDFRef` check below already drops it. Kept as the statement of intent
      // (and as cover for a stray widget that DOES carry a non-field parent),
      // labelled rather than covered by a test that cannot fail.
      if (!own && !inherited) continue;
      const ref = own ? annots.get(i) : widget.get(PDFName.of("Parent"));
      if (ref instanceof PDFRef && !seen.has(ref)) {
        seen.add(ref);
        fields.push(ref);
      }
    }
  }
  // ⚠ Nothing to index is NOT the same as an empty form: writing an /AcroForm
  // with no /Fields onto a document that never had one is the shape that made
  // `signedFields` blind on the FHES set. Leave the catalog alone.
  if (!fields.length) return;
  const acro = doc.context.obj({});
  acro.set(PDFName.of("Fields"), doc.context.obj(fields));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(acro));
}

/**
 * Bake a bookmark tree into the catalog as `/Outlines` (PDF 32000-1 §12.3.3).
 *
 * ⚠ **Nothing wrote outlines before this.** The panel read them and navigated,
 * so bookmark EDITING built on top would have looked like it worked and lost
 * every change the moment the file was saved.
 *
 * `undefined` leaves the source document's own `/Outlines` alone — that is the
 * common path, and rewriting an untouched outline would be a lossy no-op (we
 * model title, destination page, colour and the bold/italic flags; a real outline can
 * carry colours, actions and open/closed state we would drop). An explicit `[]`
 * CLEARS it, which is what deleting the last bookmark has to mean.
 */
export function bakeOutlines(doc: PDFDocument, tree?: OutlineNode[] | null): void {
  if (tree === undefined) return;
  const ctx = doc.context;
  /**
   * ⚠⚠⚠ **THE OLD OUTLINE IS SWEPT, BECAUSE DROPPING `/Outlines` DOES NOT
   * DELETE IT.** pdf-lib's `save()` writes every indirect object in the context,
   * referenced or not (measured 2026-09-02), so deleting the last bookmark left
   * every `/Title` in the file — bookmark titles on a drawing set are sheet
   * names, revision numbers and client names, and the user had just removed
   * them. The same is true when the outline is REPLACED: the old items are
   * detached exactly as completely.
   * ⚠ Only the outline this call detached is a candidate, and the sweep keeps
   * anything the finished document can still reach — a destination array shared
   * with a link, a page named by `/Dest`.
   */
  const oldOutline = doc.catalog.get(PDFName.of("Outlines"));
  if (!tree || tree.length === 0) {
    doc.catalog.delete(PDFName.of("Outlines"));
    if (oldOutline) sweepOrphans(doc, transitiveClosure(doc, [oldOutline]));
    return;
  }
  const pages = doc.getPages();

  /** Build one level; returns [firstRef, lastRef, visibleDescendantCount]. */
  const build = (nodes: OutlineNode[], parent: PDFRef): [PDFRef, PDFRef, number] => {
    const refs = nodes.map(() => ctx.nextRef());
    let total = 0;
    nodes.forEach((node, i) => {
      const dict = PDFDict.withContext(ctx);
      dict.set(PDFName.of("Title"), pdfText(node.title));
      dict.set(PDFName.of("Parent"), parent);
      if (i > 0) dict.set(PDFName.of("Prev"), refs[i - 1]);
      if (i < refs.length - 1) dict.set(PDFName.of("Next"), refs[i + 1]);

      // A destination page that no longer exists is dropped rather than written
      // as a dangling ref — a bookmark that goes nowhere beats one that crashes
      // a reader, and a header bookmark legitimately has none.
      const page = node.pageIndex != null ? pages[node.pageIndex] : undefined;
      if (page) {
        const dest = PDFArray.withContext(ctx);
        dest.push(page.ref);
        // /XYZ with nulls means "this page, keep the current position and zoom" —
        // the least surprising jump, and what most producers write.
        dest.push(PDFName.of("XYZ"));
        dest.push(PDFNull);
        dest.push(PDFNull);
        dest.push(PDFNull);
        dict.set(PDFName.of("Dest"), dest);
      }

      // /F bit 1 is italic, bit 2 is bold (Table 153).
      const flags = (node.italic ? 1 : 0) | (node.bold ? 2 : 0);
      if (flags) dict.set(PDFName.of("F"), PDFNumber.of(flags));

      /**
       * /C — the title colour, three 0..1 components (Table 153). Written only
       * when we have one.
       *
       * ⚠ An absent `/C` means "the viewer's default", which is not the same as
       * black: writing `[0 0 0]` onto every bookmark would repaint the entire
       * outline of any document that never had colours, and it would do it on
       * an ordinary Save.
       */
      const rgb = hexToComponents(node.color);
      if (rgb) {
        const c = PDFArray.withContext(ctx);
        for (const v of rgb) c.push(PDFNumber.of(v));
        dict.set(PDFName.of("C"), c);
      }

      let sub = 0;
      if (node.children.length) {
        const [first, last, count] = build(node.children, refs[i]);
        dict.set(PDFName.of("First"), first);
        dict.set(PDFName.of("Last"), last);
        /**
         * §1453 Save Collapse State — the SIGN of `/Count` is the state
         * (§12.3.3). Positive = open and showing this many descendants;
         * negative = CLOSED, the magnitude being how many *would* show.
         *
         * ⚠⚠ A closed node contributes only ITSELF to its parent's count,
         * because the parent's `/Count` is the number of rows the pane
         * actually shows. Adding `count` here regardless would overstate every
         * ancestor of a collapsed node — a number no reader recomputes and
         * every reader trusts.
         */
        dict.set(PDFName.of("Count"), PDFNumber.of(node.collapsed ? -count : count));
        sub = node.collapsed ? 0 : count;
      }
      ctx.assign(refs[i], dict);
      total += 1 + sub;
    });
    return [refs[0], refs[refs.length - 1], total];
  };

  const rootRef = ctx.nextRef();
  const [first, last, count] = build(tree, rootRef);
  const root = PDFDict.withContext(ctx);
  root.set(PDFName.of("Type"), PDFName.of("Outlines"));
  root.set(PDFName.of("First"), first);
  root.set(PDFName.of("Last"), last);
  root.set(PDFName.of("Count"), PDFNumber.of(count));
  ctx.assign(rootRef, root);
  doc.catalog.set(PDFName.of("Outlines"), rootRef);
  if (oldOutline) sweepOrphans(doc, transitiveClosure(doc, [oldOutline]));
}

/**
 * Bake a /PageLabels number tree into the catalog from a per-logical-page label
 * array (Number Pages / Create Page Labels). Each page gets an explicit label
 * entry (`<< /P (label) >>`, no /S so the /P is used verbatim), so a page whose
 * override differs from a numeric scheme survives. Skipped when no labels are
 * given — the original document's /PageLabels (if any) then rides untouched on
 * the in-place path. An empty entry falls back to the 1-based page number.
 */
function bakePageLabels(doc: PDFDocument, labels?: (string | null)[]): void {
  if (!labels || labels.length === 0) return;
  const ctx = doc.context;
  const nums = PDFArray.withContext(ctx);
  labels.forEach((lab, i) => {
    nums.push(PDFNumber.of(i));
    const entry = PDFDict.withContext(ctx);
    entry.set(PDFName.of("P"), pdfText(lab && lab.length ? lab : String(i + 1)));
    nums.push(entry);
  });
  const tree = PDFDict.withContext(ctx);
  tree.set(PDFName.of("Nums"), nums);
  doc.catalog.set(PDFName.of("PageLabels"), tree);
}

/** Embed the editable markup payload (v2 envelope) as a PDF attachment. */
/**
 * Unlink every `/EmbeddedFiles` entry with this name, returning what was
 * detached so the caller can sweep it.
 *
 * ⚠ Only the flat `/Names` array pdf-lib itself writes is walked. A file whose
 * name tree has intermediate `/Kids` nodes is left alone rather than half-
 * rewritten — the entry then survives and the duplicate returns, which is a
 * visible bug rather than a corrupted tree. `attachments.ts`'s `deleteAttachment`
 * has the full recursive walk for the case where that matters.
 */
function detachPayloadEntries(doc: PDFDocument): unknown[] {
  const detached: unknown[] = [];
  const names = doc.context.lookup(doc.catalog.get(PDFName.of("Names")));
  if (!(names instanceof PDFDict)) return detached;
  const ef = doc.context.lookup(names.get(PDFName.of("EmbeddedFiles")));
  if (!(ef instanceof PDFDict)) return detached;
  const arr = doc.context.lookup(ef.get(PDFName.of("Names")));
  if (!(arr instanceof PDFArray)) return detached;

  const keep: unknown[] = [];
  for (let i = 0; i + 1 < arr.size(); i += 2) {
    const key = arr.get(i);
    const spec = arr.get(i + 1);
    // ⚠ The key is a PDF string and is usually HEX (`<FEFF…>`) — comparing its
    // `toString()` never matches the plain name, which reads as "no duplicate
    // found" and leaves the bug in place.
    const text =
      key instanceof PDFHexString || key instanceof PDFString ? key.decodeText() : String(key);
    if (text === MARKUPS_ATTACHMENT) detached.push(spec);
    else keep.push(key, spec);
  }
  if (!detached.length) return detached;
  if (keep.length) ef.set(PDFName.of("Names"), doc.context.obj(keep as never));
  else names.delete(PDFName.of("EmbeddedFiles"));

  /**
   * ⚠⚠ **AND OUT OF `/AF`, OR THE SWEEP CANNOT COLLECT IT.** A filespec an
   * associated-files array still names is REACHABLE, so `sweepOrphans` correctly
   * refuses to remove it and the superseded payload stays in the file — with
   * `/AF` then growing by one per save, which is the same accumulation moved one
   * dictionary along. `attachments.ts`'s `deleteAttachment` records this exact
   * trap; measured here as `catalog /AF entries=2` after a single re-save while
   * the name tree correctly held one.
   */
  const ours = new Set(detached.map((d) => String(d)));
  for (const holder of [doc.catalog, ...doc.getPages().map((pg) => pg.node)]) {
    const afRaw = holder.get(PDFName.of("AF"));
    const af = afRaw ? doc.context.lookup(afRaw) : undefined;
    if (!(af instanceof PDFArray)) continue;
    const kept = af.asArray().filter((sp) => !ours.has(String(sp)));
    if (kept.length === af.size()) continue;
    // An empty `/AF` claims the document has associated files when it has none.
    if (kept.length) holder.set(PDFName.of("AF"), doc.context.obj(kept as never));
    else holder.delete(PDFName.of("AF"));
  }
  return detached;
}

/**
 * Write the editable-markup payload, REPLACING any copy already in the file.
 *
 * ⚠⚠⚠ **THIS USED TO APPEND, AND ON EVERY EXPORT.** `doc.attach()` pushes a new
 * entry; nothing removed the old one. Re-exporting a file this app had already
 * produced left **two `/EmbeddedFiles` entries with the identical key** — three
 * after the next save, one more each time. Measured 2026-09-07: 1 re-export → 2
 * raw entries, 2 re-exports → 3.
 *
 * ⚠⚠ **Two entries with the same key in a name tree is MALFORMED**, so which one
 * a reader returns is undefined by the spec. Ours returned the OLDEST — so a
 * re-export carrying a NEW watermark config wrote it into an entry nobody reads:
 * *the mark was drawn into the page and not recorded, which is a watermark the
 * app can no longer remove.* That contradicts this feature's own rule that a
 * stamp is CONFIGURATION and not baked content.
 *
 * ⚠ It hid behind a convenient result: reading the payload back after a
 * re-export returned the original markups, which looks like preservation. It was
 * the old entry winning, and the reader in `attachments.ts` DEDUPES by name, so
 * the instrument most likely to be reached for reports one attachment either
 * way. `wordlistCompleteness`-style, the guard for this counts RAW entries.
 *
 * ⚠ Existing files keep their accumulated duplicates until their next write,
 * which cleans them naturally. There is no migration and that is deliberate:
 * rewriting every file this app has produced is a separate decision.
 */
async function attachPayload(doc: PDFDocument, p: MarkupsPayload): Promise<void> {
  const detached = detachPayloadEntries(doc);
  const payload: MarkupsPayload & { version: number } = { version: MARKUPS_FORMAT_VERSION, ...p };
  await doc.attach(new TextEncoder().encode(JSON.stringify(payload)), MARKUPS_ATTACHMENT, {
    mimeType: "application/json",
    description: "Amalgative editable markups",
  });
  /**
   * ⚠ Unlinking is not removing — pdf-lib's `save()` writes every indirect
   * object in the context, referenced or not, so the superseded filespec and its
   * stream would stay in the file and the byte cost would accumulate exactly as
   * the duplicate entries did. Swept the same way the outline rewrite above
   * sweeps its old tree.
   * ⚠ AFTER the attach, so the new entry is reachable and cannot be collected.
   */
  if (detached.length) sweepOrphans(doc, transitiveClosure(doc, detached));
}

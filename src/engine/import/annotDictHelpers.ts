import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { closedSubpathBounds, type Bounds } from "./apPath.ts";
import { recoverPdfImage, type PdfImageInfo } from "./pdfImage.ts";
import { normalAppearance } from "./apRaster.ts";
import { parseSlope } from "../measure/slope";
import { normalizePattern, type CustomHatchPattern } from "../palettes/hatchSets";
import { normalizeStyle, type CustomLineStyle } from "../palettes/lineStyleSets";
import type { ReplyInfo } from "./annotDicts";

/** The narrow shape needed from a pdf-lib dictionary. */
export interface LookupDict {
  lookup(k: PDFName): unknown;
}

/** Narrow shape for raw direct-entry lookup via `.get`. */
export interface RawLookupDict {
  get?(k: PDFName): unknown;
}

/** The fraction denominators our formatter and the Units UI both support. */
const FRACTION_DENOMINATORS = new Set([2, 4, 8, 16, 32, 64]);

/** Pull the page scale out of a `/Measure` or `/BBMeasure` dictionary. */
export function readMeasureScale(
  dict: LookupDict,
): { perPoint: number; unit: string; fractionalPrecision?: number } | undefined {
  for (const key of ["Measure", "BBMeasure"]) {
    const m = dict.lookup(PDFName.of(key));
    if (!m || typeof (m as LookupDict).lookup !== "function") continue;
    const x = (m as LookupDict).lookup(PDFName.of("X"));
    const first =
      x && typeof (x as { lookup?: unknown }).lookup === "function"
        ? (x as { lookup(i: number): unknown }).lookup(0)
        : undefined;
    if (!first || typeof (first as LookupDict).lookup !== "function") continue;
    const c = (first as LookupDict).lookup(PDFName.of("C"));
    const u = (first as LookupDict).lookup(PDFName.of("U"));
    const perPoint =
      c && typeof (c as { asNumber?: unknown }).asNumber === "function"
        ? (c as { asNumber(): number }).asNumber()
        : NaN;
    if (!Number.isFinite(perPoint) || perPoint <= 0) continue;
    const unit =
      u && typeof (u as { decodeText?: unknown }).decodeText === "function"
        ? (u as { decodeText(): string }).decodeText()
        : "";
    const f = (first as LookupDict).lookup(PDFName.of("F"));
    const d = (first as LookupDict).lookup(PDFName.of("D"));
    const isFraction = f instanceof PDFName && f.asString() === "/F";
    const den =
      d && typeof (d as { asNumber?: unknown }).asNumber === "function"
        ? (d as { asNumber(): number }).asNumber()
        : NaN;
    const usable = isFraction && FRACTION_DENOMINATORS.has(den);
    return { perPoint, unit, ...(usable ? { fractionalPrecision: den } : {}) };
  }
  return undefined;
}

/**
 * The bounds of the frame an annotation's appearance stream draws.
 * Decoding failures degrade to `undefined` so import never fails on a corrupt stream.
 */
export function readFrameBounds(annot: PDFDict): Bounds | undefined {
  try {
    const as = annot.lookup(PDFName.of("AS"));
    const form = normalAppearance(annot, as instanceof PDFName ? as : undefined);
    if (!(form instanceof PDFRawStream)) return undefined;
    return closedSubpathBounds(decodePDFRawStream(form).decode()) ?? undefined;
  } catch {
    return undefined;
  }
}

/** Read a finite-number array entry from a PDF dictionary (e.g. `/IC`, `/CL`, `/L`, `/RD`). */
export function readNumberArray(raw: RawLookupDict, key: string): number[] | undefined {
  const arr = raw.get?.(PDFName.of(key));
  if (!arr || typeof (arr as { asArray?: unknown }).asArray !== "function") return undefined;
  return (arr as { asArray(): unknown[] })
    .asArray()
    .map((v) =>
      v && typeof (v as { asNumber?: unknown }).asNumber === "function"
        ? (v as { asNumber(): number }).asNumber()
        : NaN,
    )
    .filter((n) => Number.isFinite(n));
}

/** Read `/BS /W` directly so pdf.js's width clamping never truncates thick strokes. */
export function readBorderWidth(raw: RawLookupDict): number | undefined {
  const bsRaw = raw.get?.(PDFName.of("BS"));
  if (!bsRaw || typeof (bsRaw as RawLookupDict).get !== "function") return undefined;
  const wRaw = (bsRaw as RawLookupDict).get!(PDFName.of("W"));
  const w =
    wRaw && typeof (wRaw as { asNumber?: unknown }).asNumber === "function"
      ? (wRaw as { asNumber(): number }).asNumber()
      : NaN;
  return Number.isFinite(w) && w >= 0 ? w : undefined;
}

/** Recover a Revu `/Image` XObject (plus optional `/SMask`) as a PNG data URL. */
export async function readAnnotImageSrc(doc: PDFDocument, dict: RawLookupDict): Promise<string | undefined> {
  const ref = dict.get?.(PDFName.of("Image")) as unknown;
  const raw = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
  if (!(raw instanceof PDFRawStream)) return undefined;

  const infoOf = (st: PDFRawStream): PdfImageInfo | null => {
    const d = st.dict;
    const n = (k: string, from: PDFDict = d) => {
      const v = from.lookup(PDFName.of(k));
      return v && typeof (v as { asNumber?: unknown }).asNumber === "function"
        ? (v as unknown as { asNumber(): number }).asNumber()
        : undefined;
    };
    const nm = (k: string) => {
      const v = d.lookup(PDFName.of(k));
      return v instanceof PDFName ? v.asString().replace(/^\//, "") : undefined;
    };
    const parms = d.lookup(PDFName.of("DecodeParms"));
    const pn = (k: string) => (parms instanceof PDFDict ? n(k, parms) : undefined);
    const w = n("Width");
    const h = n("Height");
    if (w === undefined || h === undefined) return null;
    const dec = d.lookup(PDFName.of("Decode"));
    const first = dec instanceof PDFArray ? dec.lookup(0) : undefined;
    const firstNum =
      first && typeof (first as { asNumber?: unknown }).asNumber === "function"
        ? (first as unknown as { asNumber(): number }).asNumber()
        : undefined;
    return {
      width: w,
      height: h,
      bitsPerComponent: n("BitsPerComponent"),
      colorSpace: nm("ColorSpace"),
      filter: nm("Filter"),
      predictor: pn("Predictor"),
      colors: pn("Colors"),
      columns: pn("Columns"),
      decodeInverted: firstNum === 1,
      matte: d.lookup(PDFName.of("Matte")) !== undefined,
    };
  };

  const info = infoOf(raw);
  if (!info) return undefined;

  const smRef = raw.dict.get(PDFName.of("SMask")) as unknown;
  const sm = smRef instanceof PDFRef ? doc.context.lookup(smRef) : smRef;
  const smInfo = sm instanceof PDFRawStream ? infoOf(sm) : null;

  const rec = await recoverPdfImage(
    info,
    raw.getContents(),
    sm instanceof PDFRawStream && smInfo ? { info: smInfo, bytes: sm.getContents() } : undefined,
  );
  return rec?.dataUrl;
}

/** Decode composite `/Amed*` JSON strings and validated slope fields, dropping malformed entries safely. */
export function decodeAmedComposites(amed: Record<string, unknown>, labelBgRaw: string | undefined): void {
  if (typeof amed.customHatch === "string") {
    let decoded: CustomHatchPattern | null = null;
    try {
      decoded = normalizePattern(JSON.parse(amed.customHatch));
    } catch { /* malformed — field dropped, markup preserved */ }
    if (decoded) amed.customHatch = decoded;
    else delete amed.customHatch;
  }
  if (typeof amed.customLine === "string") {
    let decoded: CustomLineStyle | null = null;
    try {
      decoded = normalizeStyle(JSON.parse(amed.customLine));
    } catch { /* malformed — field dropped, markup preserved */ }
    if (decoded) amed.customLine = decoded;
    else delete amed.customLine;
  }
  if (typeof amed.custom === "string") {
    let decoded: Record<string, string> | undefined;
    try {
      const v: unknown = JSON.parse(amed.custom);
      if (v && typeof v === "object" && !Array.isArray(v)) {
        const out: Record<string, string> = {};
        for (const [k, val] of Object.entries(v)) if (typeof val === "string") out[k] = val;
        if (Object.keys(out).length) decoded = out;
      }
    } catch { /* malformed */ }
    if (decoded) amed.custom = decoded;
    else delete amed.custom;
  }
  if (typeof amed.endAttach === "string") {
    let decoded: (string | null)[] | undefined;
    try {
      const v: unknown = JSON.parse(amed.endAttach);
      if (Array.isArray(v) && v.every((x) => typeof x === "string" || x === null)) {
        decoded = v as (string | null)[];
      }
    } catch { /* malformed */ }
    if (decoded) amed.endAttach = decoded;
    else delete amed.endAttach;
  }
  const parsedSlope = parseSlope({ unit: amed.slopeUnit, value: amed.slopeValue });
  if (parsedSlope) amed.slope = parsedSlope;
  delete amed.slopeUnit;
  delete amed.slopeValue;

  if (labelBgRaw === "none") amed.labelBg = null;
  else if (labelBgRaw) amed.labelBg = labelBgRaw;
}

export interface RawReplyEntry {
  parent: string;
  author: string;
  text: string;
  createdAt?: string;
  modifiedAt?: string;
  state?: string;
}

/** Resolve every `/IRT` reply chain up to its owning markup ref (loop-guarded). */
export function resolveReplyThreads(
  replyOf: Map<string, RawReplyEntry>,
  nmOf: Map<string, string | undefined>,
): Map<string, ReplyInfo[]> {
  const ownerOf = (start: string): string | undefined => {
    let at = replyOf.get(start)?.parent;
    const seen = new Set<string>([start]);
    while (at && replyOf.has(at)) {
      if (seen.has(at)) return undefined;
      seen.add(at);
      at = replyOf.get(at)!.parent;
    }
    return at;
  };
  const threads = new Map<string, ReplyInfo[]>();
  for (const [key, r] of replyOf) {
    const owner = ownerOf(key);
    if (!owner) continue;
    const list = threads.get(owner) ?? [];
    list.push({
      id: nmOf.get(key) || key,
      author: r.author,
      text: r.text,
      createdAt: r.createdAt,
      ...(r.modifiedAt ? { modifiedAt: r.modifiedAt } : {}),
      ...(replyOf.has(r.parent) ? { inReplyTo: nmOf.get(r.parent) || r.parent } : {}),
      ...(r.state ? { status: r.state } : {}),
    });
    threads.set(owner, list);
  }
  return threads;
}

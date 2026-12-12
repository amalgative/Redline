import { PDFDocument } from "pdf-lib";
import type { Bitmap } from "../ocr/deskew";

/**
 * `spec_hard.md` §H5 Phase 1 — CAPTURED PIXELS INTO PDF PAGES.
 *
 * The module §H5.3's `ScanTarget` needs and this repo did not have. Measured
 * 2026-09-10 while starting the dialog: `import/pdfImage.ts` runs the OTHER way
 * (PDF→image), `page.insertExternal` takes a PDF rather than an image, and
 * `NewPdfDialog` makes BLANK pages. pdf-lib's `embedPng` is used in
 * `export/pdfAnnots.ts` and `export/exportPdf.ts`, so the ingredients were here
 * and the assembly was not.
 *
 * ## ⚠⚠⚠ THE PAGE'S SIZE IS THE WHOLE POINT, AND GETTING IT WRONG IS SILENT
 *
 * A captured page can be given any size at all and it will LOOK right — the
 * image fills the page either way. **But this is a takeoff product.** Set Scale
 * calibrates against page geometry, so a photograph of an ARCH-D sheet dropped
 * onto a 3840 pt page (53 inches, which is what "one pixel = one point" gives)
 * makes **every measurement taken on it wrong**, by a factor nobody can see.
 *
 * ▶ So the page is sized from the capture's REAL resolution —
 * `widthPt = pixels / dpi × 72` — which puts an ARCH-D photograph on a 36-inch
 * page. `camera.ts`'s `captureDpi` is where that number comes from, and it is
 * the same number the dialog shows the user before the shutter.
 *
 * ⚠⚠ **A page whose DPI is unknown is marked `"assumed"`, not guessed at
 * silently.** {@link ScanToPdfResult} reports which pages were measured and
 * which were fitted to a default, so a caller can say so rather than letting a
 * calibration be trusted that nothing supports.
 *
 * ## ⚠ PNG, ENCODED HERE, WITH NO PLATFORM
 *
 * The encoder below is ~60 lines of PNG rather than a canvas call, and that buys
 * the same property every other module in `engine/scan/` has: it runs unchanged
 * in a worker, in the app and under `node --test`. `CompressionStream("deflate")`
 * is a platform built-in in Node 18+ and every current browser — and it emits
 * **zlib-wrapped** deflate, which is exactly what a PNG `IDAT` requires.
 * `import/pdfImage.ts` already depends on it for the same reason.
 *
 * ⚠⚠ **LOSSLESS, AND THAT COSTS SIZE.** A 4K photograph is a few megabytes as
 * JPEG and can be 20+ as PNG. That is the right default for a *document* — a
 * lossy re-encode of a drawing puts ringing on every line, and §H4b's OCR is
 * measurably worse on it — but it is a real cost on a multi-shot capture, and
 * {@link ScanEncoder} exists so the app can hand in a JPEG encoder when the user
 * asks for one. ▶ Not built here: choosing lossy compression for a drawing is a
 * decision with a visible consequence, and it belongs in front of the user.
 */

/* ── PNG, from scratch ────────────────────────────────────────────────────── */

/** CRC-32, the one PNG chunks carry. Table built once. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** One PNG chunk: length, type, data, CRC — the CRC covering TYPE AND DATA. */
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  /* ⚠ The CRC is over type + data, NOT over the length. A CRC that included the
     length passes a self-written decoder and is rejected by every real one. */
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** zlib in, via the platform. ⚠ `"deflate"`, not `"deflate-raw"` — PNG's IDAT
 *  is zlib-wrapped (RFC 1950) and a raw stream is refused by every decoder. */
async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const s = new CompressionStream("deflate");
  const w = s.writable.getWriter();
  void w.write(bytes);
  void w.close();
  return new Uint8Array(await new Response(s.readable).arrayBuffer());
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Encode an RGBA bitmap as a PNG.
 *
 * ⚠ Colour type 6 (RGBA), 8 bits — the bitmap's own layout, so no conversion and
 * no decision about what to do with the alpha channel. A capture is opaque, and
 * dropping alpha to save a quarter of the bytes would be a lossy step taken for
 * a saving PNG's own filtering mostly recovers.
 *
 * ⚠⚠ Filter type 0 (None) on every row. PNG's adaptive filters would compress a
 * photograph better, and choosing per row is a heuristic with a real cost in
 * code; **this is the smallest correct encoder, not the best one.** If capture
 * sizes become a problem the answer is the JPEG path, not a filter heuristic.
 */
export async function encodePng(img: Bitmap): Promise<Uint8Array> {
  const { width: w, height: h, data } = img;
  if (w < 1 || h < 1) throw new Error(`encodePng: a ${w}×${h} bitmap is not an image`);
  if (data.length < w * h * 4) {
    throw new Error(`encodePng: ${data.length} bytes for a ${w}×${h} RGBA bitmap — ${w * h * 4} needed`);
  }

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  const stride = w * 4;
  const raw = new Uint8Array((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    raw.set(data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }

  const idat = await deflate(raw);
  const parts = [PNG_SIGNATURE, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/* ── pages ────────────────────────────────────────────────────────────────── */

/**
 * An alternative encoder, for a caller that has a canvas and wants JPEG.
 *
 * ⚠ `mime` decides which pdf-lib embedder is used, so a lie here is a corrupt
 * page rather than a wrong-looking one.
 */
export type ScanEncoder = (img: Bitmap) => Promise<{ bytes: Uint8Array; mime: "image/png" | "image/jpeg" }>;

export interface ScanPage {
  image: Bitmap;
  /**
   * Dots per inch of the ORIGINAL SHEET — what decides the page's real size.
   *
   * ⚠⚠ `null` means nobody measured it, and it is NOT the same as a default.
   * See the header: a wrongly-sized page makes every measurement taken on it
   * wrong, silently, so an unmeasured page is marked rather than guessed at.
   */
  dpi: number | null;
}

/** Where an unmeasured page lands. US Letter, in points. */
export const ASSUMED_PAGE = { widthPt: 612, heightPt: 792 } as const;

/**
 * The largest page side any PDF reader is required to handle, in points.
 *
 * ⚠ 200 inches. A capture whose DPI is implausibly low would otherwise produce a
 * page no reader will open — a failure that arrives long after the capture, in
 * somebody else's software.
 */
export const MAX_PAGE_PT = 14400;

export interface PageSizing {
  widthPt: number;
  heightPt: number;
  /** `"measured"` from a real DPI, `"assumed"` when none was given. */
  sized: "measured" | "assumed";
  /** Set when the page had to be clamped to {@link MAX_PAGE_PT}. */
  clamped?: boolean;
}

/**
 * How big this page really is.
 *
 * ⚠ `pixels / dpi × 72`. An 3840 px capture of a 36-inch sheet is 2592 pt — a
 * real ARCH-D page — where "one pixel, one point" would have given 3840 pt and
 * a 53-inch sheet.
 */
export function sizePage(img: Bitmap, dpi: number | null): PageSizing {
  if (dpi === null || !(dpi > 0) || !Number.isFinite(dpi)) {
    /* ⚠ Fitted to Letter, preserving the capture's aspect — a page whose shape
       disagreed with its image would letterbox somebody's drawing. */
    const scale = Math.min(ASSUMED_PAGE.widthPt / img.width, ASSUMED_PAGE.heightPt / img.height);
    return { widthPt: img.width * scale, heightPt: img.height * scale, sized: "assumed" };
  }
  const w = (img.width / dpi) * 72;
  const h = (img.height / dpi) * 72;
  if (w > MAX_PAGE_PT || h > MAX_PAGE_PT) {
    const k = MAX_PAGE_PT / Math.max(w, h);
    return { widthPt: w * k, heightPt: h * k, sized: "measured", clamped: true };
  }
  return { widthPt: w, heightPt: h, sized: "measured" };
}

export interface ScanToPdfResult {
  bytes: Uint8Array;
  /** One entry per page, in order. ⚠ Reported so a caller can say which pages
   *  carry a size nothing measured. */
  pages: PageSizing[];
}

/**
 * Build a PDF whose pages are these captures.
 *
 * ⚠ The image fills the page exactly — no margin. A scanned page IS the sheet;
 * insetting it would make the paper a picture of paper, and it would move every
 * calibration by the margin.
 *
 * @throws if `pages` is empty. ⚠ A zero-page PDF is not a document, and
 * returning one would push the failure to whoever tried to open it.
 */
export async function scanToPdf(
  pages: readonly ScanPage[],
  encode: ScanEncoder = async (img) => ({ bytes: await encodePng(img), mime: "image/png" }),
): Promise<ScanToPdfResult> {
  if (pages.length === 0) throw new Error("scanToPdf: no pages to write");
  const doc = await PDFDocument.create();
  const sizings: PageSizing[] = [];

  for (const p of pages) {
    const { bytes, mime } = await encode(p.image);
    const embedded = mime === "image/png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const s = sizePage(p.image, p.dpi);
    const page = doc.addPage([s.widthPt, s.heightPt]);
    page.drawImage(embedded, { x: 0, y: 0, width: s.widthPt, height: s.heightPt });
    sizings.push(s);
  }

  return { bytes: await doc.save(), pages: sizings };
}

/*
 * ⚠⚠ **THERE WAS AN `insertScanPages` HERE AND IT WAS DELETED THE HOUR IT WAS
 * WRITTEN — while wiring the dialog, which found a better path.**
 *
 * It loaded a document, embedded the captures and re-saved. The app instead
 * makes a PDF with {@link scanToPdf} and hands it to `registerAuxSource` +
 * the conductor's `page.insertExternal` — the path this app already has for
 * inserting a PDF's pages. That arrives **undoable, in the page model, with the
 * aux source registered**, none of which the bespoke version had, and each of
 * which somebody would otherwise have had to remember.
 *
 * ▶ Deleted rather than kept "in case": two ways to insert scanned pages is two
 * things to keep in step, and `CLAUDE.md`'s A1-A3 class is exactly the failure
 * of two surfaces that were supposed to agree. ⚠ Its off-by-one lessons did not
 * evaporate — `App.tsx`'s `insertScans` passes `target.after + 1`, and page
 * ORDER is now `page.insertExternal`'s problem rather than a loop's.
 */

/**
 * What the caller should tell the user about the sizes.
 *
 * ⚠⚠ **An "assumed" page is worth a sentence, because the consequence is
 * invisible.** The page looks perfectly normal; what is wrong is that Set Scale
 * on it would calibrate against a size nothing measured.
 */
export function describeSizing(pages: readonly PageSizing[]): string {
  const assumed = pages.filter((p) => p.sized === "assumed").length;
  const clamped = pages.filter((p) => p.clamped).length;
  const parts: string[] = [];
  const n = pages.length;
  parts.push(n === 1 ? "1 page added." : `${n} pages added.`);
  if (assumed > 0) {
    parts.push(
      assumed === n
        ? "⚠ Page size is a default — nothing measured the real sheet, so do not calibrate a scale from it."
        : `⚠ ${assumed} of them use a default page size — do not calibrate a scale from those.`,
    );
  }
  if (clamped > 0) parts.push(`⚠ ${clamped} were larger than a PDF page may be and have been scaled down.`);
  return parts.join(" ");
}

import { PDFArray, PDFDocument, PDFName, StandardFonts, rgb } from "pdf-lib";
import { pagesToPrint, scaleFor, type MediaSize, type PrintBanner, type PrintJob } from "./job";
import { TILE_MARGIN_PT, cutMarks, tileLabel, tilePage } from "./tile";
import { planBookletSignatures } from "./booklet";
import { planNupGrid } from "./impositionPresets";
import { winAnsiSafe } from "../export/winAnsi";

/**
 * `PrintJob` → print-ready PDF bytes — `spec_hard.md` §H3.1's *"printing is an
 * export followed by a spool"*.
 *
 * ⚠⚠ **WHAT THIS DOES NOT DO IS AS DELIBERATE AS WHAT IT DOES.** Four fields of
 * a `PrintJob` are **spooler options, not composition**, and implementing them
 * here would be actively wrong:
 *
 * | Field | Why it belongs to the spooler |
 * |---|---|
 * | `copies` / `collate` | `lp -n 3 -o collate=true`. Duplicating pages in the PDF triples the spool size, defeats the printer's own collator, and turns "3 copies" into a 270-page document on a 90-sheet set. |
 * | `duplex` | The printer's duplexer. Nothing about the bytes can express it. |
 * | `grayscale` | `-o ColorModel=Gray`. Converting colour in the content stream means rewriting every colour operator or rasterising the page — either one degrades a vector drawing to do badly what the driver does correctly. |
 *
 * ⚠⚠ **And one that is easy to miss: `mode: "actual"` needs the SPOOLER told
 * not to scale.** CUPS scales to the media by default, so handing it a faithful
 * 36×24 PDF on a letter printer produces a shrunk sheet and silently breaks the
 * 1:1 promise §H3.3's ruler gate rests on. Composing perfectly is only half of
 * it — see `spool.ts`.
 *
 * ⚠ Pure bytes-to-bytes, on `batch.ts`'s discipline: no store, no filesystem, no
 * UI. That is what lets the geometry be tested without a printer.
 */

export interface ComposeContext {
  /** For the `"current"` and `"selected"` page selections. */
  current: number;
  selected: readonly number[];
}

export interface ComposeInput {
  /**
   * The document's bytes, **already baked** by `exportAnnotatedPdf` — markups
   * drawn or omitted per `content.markups`, page order and rotation flattened.
   *
   * ⚠ Baked by the CALLER, not here, for the reason `pageOps.ts` states: a
   * physical page index in baked bytes equals the logical page index in the live
   * document, so everything below can index pages without consulting a page
   * model it would otherwise have to be handed.
   */
  bytes: Uint8Array;
  job: PrintJob;
  ctx: ComposeContext;
  /** Sheet names for the tile index, by page index. */
  sheetNames?: readonly (string | null)[];
  /** Appended when `content.comments` is `"summary-appendix"`. */
  appendix?: Uint8Array;
}

export interface ComposeResult {
  bytes: Uint8Array;
  /** Physical sheets the job will produce, before `copies`. */
  sheets: number;
  /** Source pages selected — differs from `sheets` whenever tiling. */
  sourcePages: number;
  tiled: boolean;
}

/** Raised when a job selects no page. Carries a message a dialog can show. */
export class EmptySelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmptySelectionError";
  }
}

/**
 * The sheet a page lands on, honouring `orientation`.
 *
 * ⚠ `"auto"` matches the sheet to the DRAWING, not the other way round: a
 * landscape drawing onto portrait media wastes most of the paper and shrinks the
 * drawing to roughly half the scale it could have had.
 */
function orientMedia(
  media: MediaSize,
  page: { widthPt: number; heightPt: number },
  orientation: PrintJob["orientation"],
): MediaSize {
  const landscapeWanted =
    orientation === "landscape" ? true
    : orientation === "portrait" ? false
    : page.widthPt > page.heightPt;
  const isLandscape = media.widthPt > media.heightPt;
  if (landscapeWanted === isLandscape) return media;
  return { name: media.name, widthPt: media.heightPt, heightPt: media.widthPt };
}

/**
 * pdf-lib throws `MissingPageContentsEmbeddingError` on a page with no
 * `/Contents`, which fails the WHOLE document rather than the page.
 *
 * ⚠ Not hypothetical — that is exactly what `BB_test.pdf` (real Bluebeam
 * output) is on all four pages, so an annotation-only sheet set could not be
 * printed at all. `batch.ts`'s slip-sheeter already carries this fix; giving
 * those pages an empty content array embeds them as the blank sheets they are.
 */
async function embeddableBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes);
  let patched = 0;
  for (const p of src.getPages()) {
    if (!p.node.get(PDFName.of("Contents"))) {
      p.node.set(PDFName.of("Contents"), PDFArray.withContext(src.context));
      patched++;
    }
  }
  return patched ? await src.save() : bytes;
}

/** Draw the banner in a corner of the sheet (§H3.2). */
function drawBanner(
  page: { getWidth(): number; getHeight(): number; drawText(t: string, o: Record<string, unknown>): void },
  banner: PrintBanner,
  font: unknown,
): void {
  const text = winAnsiSafe(banner.text);
  if (!text) return;
  const size = banner.fontSize;
  const pad = TILE_MARGIN_PT / 2;
  const w = (font as { widthOfTextAtSize(s: string, n: number): number }).widthOfTextAtSize(text, size);
  const right = banner.position.endsWith("right");
  const top = banner.position.startsWith("top");
  page.drawText(text, {
    x: right ? page.getWidth() - pad - w : pad,
    // A baseline one em below the top edge, or one pad above the bottom.
    y: top ? page.getHeight() - pad - size : pad,
    size, font, color: rgb(0, 0, 0),
  });
}

/**
 * Compose the exact bytes that will be spooled.
 *
 * ⚠ **Preview renders THIS result**, which is §H3.1's whole point: the preview
 * is the literal bytes, not an approximation of them, so it cannot lie about
 * scale, range or what a tile carries.
 */
export async function composePrint(input: ComposeInput): Promise<ComposeResult> {
  const { job, ctx } = input;
  const srcBytes = await embeddableBytes(input.bytes);
  const src = await PDFDocument.load(srcBytes);
  const pageCount = src.getPageCount();

  const indices = pagesToPrint(job.pages, pageCount, ctx);
  // ⚠⚠ A REFUSAL, never an empty job. A range naming no existing page must
  // reach the user as "that selects nothing"; spooling zero pages and reporting
  // success is the failure this guards, and it is the same rule the batch
  // runner follows about never skipping silently.
  if (!indices.length) {
    throw new EmptySelectionError(
      `That page selection matches no page in a ${pageCount}-page document.`,
    );
  }

  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  const embedded = await out.embedPdf(srcBytes, indices);

  let sheets = 0;
  const tiled = job.scaling.mode === "tile";

  if (job.scaling.mode === "booklet") {
    const rawMedia = job.scaling.media;
    // Saddle-stitch spreads always orient landscape (wider than tall).
    const spreadW = Math.max(rawMedia.widthPt, rawMedia.heightPt);
    const spreadH = Math.min(rawMedia.widthPt, rawMedia.heightPt);
    const halfW = spreadW / 2;
    const pairs = planBookletSignatures(indices.length, job.scaling.binding ?? "left");
    for (const pair of pairs) {
      const sheetPage = out.addPage([spreadW, spreadH]);
      const drawHalf = (slotIdx: number | null, offsetX: number) => {
        if (slotIdx === null) return;
        const ep = embedded[slotIdx];
        if (!ep) return;
        const s = Math.min(halfW / ep.width, spreadH / ep.height);
        const w = ep.width * s;
        const h = ep.height * s;
        sheetPage.drawPage(ep, {
          x: offsetX + (halfW - w) / 2,
          y: (spreadH - h) / 2,
          width: w,
          height: h,
        });
      };
      drawHalf(pair.leftPage, 0);
      drawHalf(pair.rightPage, halfW);
      if (job.scaling.foldMarks !== false) {
        sheetPage.drawLine({
          start: { x: halfW, y: 0 },
          end: { x: halfW, y: 12 },
          thickness: 0.5,
          color: rgb(0.35, 0.35, 0.35),
        });
        sheetPage.drawLine({
          start: { x: halfW, y: spreadH - 12 },
          end: { x: halfW, y: spreadH },
          thickness: 0.5,
          color: rgb(0.35, 0.35, 0.35),
        });
      }
      if (job.banner) drawBanner(sheetPage, job.banner, font);
      sheets++;
    }
    if (input.appendix?.length) {
      const app = await PDFDocument.load(await embeddableBytes(input.appendix));
      const copied = await out.copyPages(app, app.getPageIndices());
      for (const p of copied) {
        out.addPage(p);
        sheets++;
      }
    }
    return { bytes: await out.save(), sheets, sourcePages: indices.length, tiled: false };
  }

  if (job.scaling.mode === "nup") {
    const rawMedia = job.scaling.media;
    const cols = Math.max(1, Math.floor(job.scaling.cols));
    const rows = Math.max(1, Math.floor(job.scaling.rows));
    const sheetW = rawMedia.widthPt;
    const sheetH = rawMedia.heightPt;
    const cellW = sheetW / cols;
    const cellH = sheetH / rows;
    const nupSheets = planNupGrid(indices.length, cols, rows);
    for (const ns of nupSheets) {
      const sheetPage = out.addPage([sheetW, sheetH]);
      for (const cell of ns.cells) {
        const ep = embedded[cell.pageIndex];
        if (!ep) continue;
        const s = Math.min(cellW / ep.width, cellH / ep.height);
        const w = ep.width * s;
        const h = ep.height * s;
        const x = cell.col * cellW + (cellW - w) / 2;
        const y = sheetH - (cell.row + 1) * cellH + (cellH - h) / 2;
        sheetPage.drawPage(ep, { x, y, width: w, height: h });
      }
      if (job.banner) drawBanner(sheetPage, job.banner, font);
      sheets++;
    }
    if (input.appendix?.length) {
      const app = await PDFDocument.load(await embeddableBytes(input.appendix));
      const copied = await out.copyPages(app, app.getPageIndices());
      for (const p of copied) {
        out.addPage(p);
        sheets++;
      }
    }
    return { bytes: await out.save(), sheets, sourcePages: indices.length, tiled: false };
  }

  for (let i = 0; i < indices.length; i++) {
    const ep = embedded[i];
    const source = { widthPt: ep.width, heightPt: ep.height };
    const { scale, media } = scaleFor(job.scaling, source);

    if (job.scaling.mode === "tile") {
      const sheet = orientMedia(job.scaling.media, source, job.orientation);
      const scaledSource = { widthPt: source.widthPt * scale, heightPt: source.heightPt * scale };
      const layout = tilePage(scaledSource, sheet, job.scaling.overlapPt);
      const name = input.sheetNames?.[indices[i]] ?? undefined;
      for (const t of layout.tiles) {
        const page = out.addPage([sheet.widthPt, sheet.heightPt]);
        // Translate so the tile's own rectangle lands in the printable cell.
        // ⚠ The page is drawn WHOLE and positioned; pdf-lib has no source-clip,
        // so the sheet's own edges do the cropping. Anything outside the cell
        // simply falls off the paper, which is what a tile is.
        page.drawPage(ep, {
          x: TILE_MARGIN_PT - t.x,
          y: TILE_MARGIN_PT - t.y,
          width: scaledSource.widthPt,
          height: scaledSource.heightPt,
        });
        if (job.scaling.marks) {
          for (const m of cutMarks(sheet)) {
            page.drawLine({ start: { x: m.x1, y: m.y1 }, end: { x: m.x2, y: m.y2 }, thickness: 0.5 });
          }
        }
        const label = winAnsiSafe(tileLabel(t, layout.tiles.length, name));
        if (label) {
          page.drawText(label, { x: TILE_MARGIN_PT, y: TILE_MARGIN_PT / 3, size: 7, font, color: rgb(0, 0, 0) });
        }
        if (job.banner) drawBanner(page, job.banner, font);
        sheets++;
      }
      continue;
    }

    // ⚠ No media for `actual`/`custom`: the sheet IS the source page, scaled.
    // Forcing them onto a named medium would letterbox a drawing nobody asked
    // to reformat — and at `actual` the composed PDF should BE the source.
    const sheet = media
      ? orientMedia(media, source, job.orientation)
      : { name: "source", widthPt: source.widthPt * scale, heightPt: source.heightPt * scale };
    const page = out.addPage([sheet.widthPt, sheet.heightPt]);
    const w = source.widthPt * scale;
    const h = source.heightPt * scale;
    const x = job.centerOnSheet ? (sheet.widthPt - w) / 2 : 0;
    // ⚠ Not centred means TOP-left, not bottom-left: a title block lives at the
    // bottom of a sheet and an un-centred drawing that drops off the bottom
    // loses it. Canonical Y grows up, so the top is `height - h`.
    const y = job.centerOnSheet ? (sheet.heightPt - h) / 2 : sheet.heightPt - h;
    page.drawPage(ep, { x, y, width: w, height: h });
    if (job.banner) drawBanner(page, job.banner, font);
    sheets++;
  }

  // §H3.2's `comments: "summary-appendix"` — the markup summary, appended.
  // ⚠ Built by the caller through the EXISTING `renderSummaryPdf`, not
  // re-implemented here: a second summary renderer would drift from the one the
  // Summary panel shows, and the two are meant to be the same report.
  if (input.appendix?.length) {
    const app = await PDFDocument.load(await embeddableBytes(input.appendix));
    const copied = await out.copyPages(app, app.getPageIndices());
    for (const p of copied) {
      out.addPage(p);
      sheets++;
    }
  }

  return { bytes: await out.save(), sheets, sourcePages: indices.length, tiled };
}

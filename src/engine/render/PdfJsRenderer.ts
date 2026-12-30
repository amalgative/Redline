import * as pdfjs from "pdfjs-dist";
import { readDestinations, readEmbeddedFiles } from "../documents/nameTree.ts";
import type { PDFDocumentProxy } from "pdfjs-dist";
// Vite resolves this to a URL for the worker module (see plan.md risk note).
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type {
  OptionalContentGroup,
  OutlineNode,
  PdfDestination,
  PdfRenderer,
  RegionRaster,
  RenderedPage,
  TextLayerHandle,
  TextRun,
} from "./PdfRenderer";
import { componentsToHex } from "../bookmarks/outlineColor";
import { MARKUPS_ATTACHMENT, parseMarkupsPayload, type MarkupsPayload } from "../export/pdf/payloadData";
import { markupsAttachmentContent, type PdfJsAttachments } from "../documents/markupsAttachment";
import { ALL_ALLOWED, permissionsFromPdfJs, type Permissions } from "../security/permissions";
import { isEncryptedPdf } from "../documents/encryption";
import {
  pointsFromOperatorList,
  segmentsFromSubpaths,
  subpathsFromOperatorList,
  subpathsToCanonical,
  type ContentPoints,
  type ContentSubpaths,
} from "../geometry/contentPoints";
import { readNamedDestinations, type DestDocument } from "./namedDests";
import { installReadableStreamAsyncIterator } from "./readableStreamAsyncIterator";
import { clampRenderSurface, createRenderSurface, recordTileRender } from "./tileRenderer";
import { cropRegion, croppedSize, type PageCrop } from "../pages/crop";
import type { RawAnnot } from "../import/pdfAnnotImport";

/**
 * Cap on a page raster's longer side, in device pixels.
 *
 * ⚠ A big sheet at high DPI is enormous: an ARCH-E sheet is 3024 pt long, so a
 * 2× raster wants 6048 px and 100 MB of RGBA. Deep zoom does NOT come from
 * raising this — `renderPageRegion` re-renders just the visible region sharply,
 * which is why the base raster can stay modest.
 */
export const DEFAULT_MAX_RASTER_DIM = 4096;

/**
 * The cap for STITCH sheet rasters, raised by the owner's decision (item #8).
 *
 * ⚠⚠ **What the default cost, measured before changing it.** At
 * `STITCH_RASTER_SCALE = 2` the 4096 cap gave `FHES_Bid_Set_Drawings.pdf`
 * (3024 pt sheets) `4096/(3024×2)` = **68%** of the requested scale, and the
 * 21-sheet `charles drive` set 79%. Letter-size pages were never capped at all.
 *
 * ⚠ **6144 is the exact point where the cap stops binding**, not a round number:
 * above it `STITCH_RASTER_SCALE` becomes the limit, so 8192 and 12288 buy
 * literally nothing. Measured cost of the change on a 6-sheet stitch:
 * **274 MB → 598 MB** (FHES), 256 MB → 410 MB (charles drive).
 *
 * ⚠ **Scoped to the stitch path on purpose.** Ordinary page rendering keeps
 * {@link DEFAULT_MAX_RASTER_DIM}: it has `renderPageRegion` for sharpness and no
 * reason to pay this.
 *
 * ⚠ **Recorded so nobody re-derives it: at the time of the change this bought
 * no visible detail.** `rasterizeSheets` had exactly one caller — the Stitching
 * panel's fit-to-panel preview, which has no zoom — so the composed image was
 * already oversupplied by 4×–28× and the extra pixels were downscaled away. It
 * pays off when a stitch EXPORT or preview zoom exists; the owner chose to have
 * the fidelity waiting rather than discover the cap then.
 */
export const STITCH_MAX_RASTER_DIM = 6144;

/**
 * The scale a raster is ACTUALLY rendered at, once the cap is applied.
 *
 * Pure and exported so the arithmetic can be tested without a DOM — the clamp
 * used to be four inline lines inside `renderPage`, which needs a canvas and so
 * could not be exercised at all. The figure it produces is the whole of
 * decided-item #8.
 */
export function clampRasterScale(requested: number, longSidePt: number, maxDim: number): number {
  const scale = Math.max(0.1, requested);
  const longSide = longSidePt * scale;
  return longSide > maxDim ? scale * (maxDim / longSide) : scale;
}
import {
  applyMatrix,
  canonicalToUser,
  isIdentity,
  mapRect,
  normalizeQuarter,
  userToCanonical,
  type AxisRect,
  type PdfBox,
  type Quarter,
} from "../export/pageTransform";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * ⚠⚠ BEFORE ANY pdf.js CALL, AND THAT IS THE WHOLE REQUIREMENT. `getTextContent()`
 * iterates a ReadableStream with `for await`, which shipping WebKit cannot do —
 * so on the desktop build it rejects and the text layer renders zero spans. See
 * `readableStreamAsyncIterator.ts` for the measurement; it is a no-op on Chromium.
 */
installReadableStreamAsyncIterator();

/** Snap an arbitrary rotation to pdf.js's supported quarter turns (0/90/180/270). */
const norm90 = (deg: number): number => (((Math.round(deg / 90) * 90) % 360) + 360) % 360;

/** Our extra rotation as a quarter turn — `cropRegion` needs the union type. */
const quarter = (deg: number): 0 | 90 | 180 | 270 => norm90(deg) as 0 | 90 | 180 | 270;

/** Absolute pdf.js viewport rotation = the page's intrinsic /Rotate + our delta.
 *  pdf.js's `getViewport({ rotation })` is ABSOLUTE (it defaults to `page.rotate`),
 *  so a page that already ships rotated must have its intrinsic rotation added in,
 *  else our delta would OVERRIDE it. */
const totalRotation = (page: { rotate?: number }, delta: number): number =>
  norm90((page.rotate ?? 0) + delta);

/** pdf.js's OptionalContentConfig (not exported as a named type by pdfjs-dist). */
type OcgConfig = Awaited<ReturnType<PDFDocumentProxy["getOptionalContentConfig"]>>;

/** How many times a password may be asked for before the load gives up. */
const PASSWORD_ATTEMPTS = 3;

export interface LoadOptions {
  /** Tried first, before `requestPassword` is called. */
  password?: string;
  /**
   * Asked when the file needs a password, and again when one was wrong.
   * Resolve to `null` to give up; the load then rejects with
   * {@link PasswordRequiredError}.
   */
  requestPassword?: (req: {
    reason: "needed" | "incorrect";
    /** 1-based; a caller can word the second prompt differently. */
    attempt: number;
  }) => Promise<string | null>;
}

/** The file is encrypted and no usable password was supplied. */
export class PasswordRequiredError extends Error {
  readonly code = "PASSWORD_REQUIRED";
  constructor(readonly attempts: number) {
    super(
      attempts > 0
        ? `This PDF is password-protected and the password was not accepted (${attempts} attempt${attempts === 1 ? "" : "s"}).`
        : "This PDF is password-protected.",
    );
    this.name = "PasswordRequiredError";
  }
}

/** pdf.js signals both "needs one" and "that was wrong" as a PasswordException. */
function isPasswordError(e: unknown): boolean {
  const name = (e as { name?: string })?.name;
  return name === "PasswordException";
}

export class PdfJsRenderer implements PdfRenderer {
  private doc: PDFDocumentProxy | null = null;
  /** Annotations that must NOT be baked into the raster — see `hideAnnotations`. */
  private hidden = new Set<string>();
  /** Extracted vector anchor points per page index (bounded LRU so 500-page sets stay lean). */
  private vectorPoints = new Map<number, ContentPoints>();
  /** Positioned text runs per page (bounded LRU). */
  private textRuns = new Map<number, TextRun[]>();
  private static readonly MAX_EXTRACTED_PAGES = 64;
  /** Prefer OffscreenCanvas for deep-zoom region/tile rendering when available. */
  preferOffscreen = true;
  /** ONE shared OCG config so visibility toggles persist across page renders. */
  private ocgConfig: Promise<OcgConfig> | null = null;

  /**
   * True when the document needed a password to open (§H7 Phase 1).
   *
   * ⚠ **A document opened with a password is DECRYPTED in memory.** Anything
   * that saves or exports it writes an UNENCRYPTED file, and §H7.2 requires
   * that never happen silently. This flag is how a caller knows to say so.
   */
  passwordProtected = false;

  /**
   * True when the loaded BYTES carry `/Encrypt`, whether or not a password was
   * ever demanded.
   *
   * ## ⚠⚠⚠ TWO DIFFERENT QUESTIONS, AND THEY WERE ONE FLAG
   *
   * The next reader will see two booleans that look redundant and want to merge
   * them. They are not redundant, and merging them re-opens a hole that was
   * measured on 2026-09-07:
   *
   * · `passwordProtected` — *"pdf.js demanded a password."* It is assigned in
   *   exactly one place, inside `onPassword`, and pdf.js fires that ONLY when a
   *   password is required.
   * · `encrypted` — *"this file is encrypted."* Read from the bytes.
   *
   * ⚠⚠ **A permissions-only file makes them disagree, and it is the common
   * case.** Owner password set, user password EMPTY: the file is genuinely
   * encrypted and its `/P` is enforceable, and it opens with NO prompt — so
   * `onPassword` never runs and `passwordProtected` stays **false**. Measured:
   * `/Encrypt` present, `restrictions` `["print"]`, `passwordProtected` false.
   *
   * ▶ That shape is what "restrict printing without an open password" produces,
   * which `engine/security/encryptPdf.ts` calls the common real-world case. A
   * rule about *"this document is protected"* keyed to `passwordProtected` would
   * therefore stay silent for most protected files — **a warning that cannot
   * fire, which is worse than none, because it makes the rule look covered.**
   *
   * ⚠ So: use `passwordProtected` for password UI ("were you asked?"), and
   * `encrypted` for anything about the document's protection.
   */
  encrypted = false;

  /** The bytes as loaded, for the name-tree reads pdf.js 6 cannot do. */
  private raw: ArrayBuffer | null = null;
  /** Transient open password kept in memory only so encrypted markup streams can decrypt on read. */
  private openPassword: string | null = null;
  /** Concurrent render count per 0-based page so cleanup() only runs when idle. */
  private activePageRenders = new Map<number, number>();

  private beginPageRender(index: number): void {
    this.activePageRenders.set(index, (this.activePageRenders.get(index) ?? 0) + 1);
  }

  private endPageRender(index: number, page: { cleanup(): void }, allowCleanup: boolean): void {
    const next = Math.max(0, (this.activePageRenders.get(index) ?? 1) - 1);
    if (next === 0) {
      this.activePageRenders.delete(index);
      if (allowCleanup) page.cleanup();
    } else {
      this.activePageRenders.set(index, next);
    }
  }

  async load(data: ArrayBuffer, opts: LoadOptions = {}): Promise<void> {
    this.destroy();
    this.passwordProtected = false;
    this.encrypted = false;
    this.openPassword = null;
    /*
     * ⚠ Kept because pdf.js 6 cannot enumerate a name tree — see
     * `documents/nameTree.ts`. This is a REFERENCE, not a copy: the caller
     * already holds this buffer and `data.slice(0)` below is the copy pdf.js
     * gets, so retaining it costs no additional memory. That matters — the
     * fixtures here run to 79 MB and a second copy of each would be real.
     */
    this.raw = data;
    /*
     * ⚠ Read from the bytes BEFORE pdf.js touches them, and from a COPY —
     * `isEncryptedPdf` hands the buffer to pdf-lib, which may detach it, and the
     * caller still owns `data`. The cost is one parse of a document we are about
     * to parse anyway; the alternative is inferring encryption from whether a
     * prompt happened, which is the confusion this property exists to end.
     */
    this.encrypted = await isEncryptedPdf(data.slice(0));
    // pdf.js may detach the buffer; hand it a copy so callers keep theirs.
    const task = pdfjs.getDocument({ data: new Uint8Array(data.slice(0)) });

    // ⚠ §H7 Phase 1 — pdf.js already implements the standard security handler
    // and decrypts given a password; it surfaces this through `onPassword`,
    // which was unwired. Without it an encrypted file simply fails to open,
    // and a batch reports it as a corrupt input.
    let attempts = 0;
    let lastPassword: string | null = null;
    // ⚠⚠ **The ONLY way out of pdf.js's password loop is to hand
    // `updatePassword` an Error.** It rejects on an Error and retries on
    // anything else — so answering with a "cancel" sentinel string just gets
    // tried as a password, fails, and triggers `onPassword` again. That is an
    // infinite loop with no error and no UI: a user who dismissed the prompt
    // would hang the app for ever. The first version of this did exactly that
    // and the test suite ran for ten minutes before timing out.
    const giveUp = (updatePassword: (v: unknown) => void) =>
      updatePassword(new PasswordRequiredError(attempts));

    task.onPassword = (updatePassword: (pw: unknown) => void, reason: number) => {
      this.passwordProtected = true;
      attempts++;
      // A cap, because `onPassword` fires again on every wrong answer and a
      // prompt wired to a constant would never stop being asked.
      if (attempts > PASSWORD_ATTEMPTS) return giveUp(updatePassword);
      const first = reason === pdfjs.PasswordResponses.NEED_PASSWORD;
      // The password supplied up front counts as the first attempt.
      if (first && opts.password != null) {
        lastPassword = opts.password;
        return updatePassword(opts.password);
      }
      if (!opts.requestPassword) return giveUp(updatePassword);
      void opts
        .requestPassword({ reason: first ? "needed" : "incorrect", attempt: attempts })
        .then((pw) => {
          if (pw == null) return giveUp(updatePassword);
          lastPassword = pw;
          return updatePassword(pw);
        })
        .catch(() => giveUp(updatePassword));
    };

    try {
      this.doc = await task.promise;
      this.openPassword = lastPassword;
      if (this.hidden.size > 0 && this.doc.annotationStorage) {
        for (const id of this.hidden) this.doc.annotationStorage.setValue(id, { noView: true });
      }
    } catch (e) {
      // ⚠ A typed error, so a caller can tell "needs a password" from "this
      // file is corrupt" — a batch must report those differently.
      // Either pdf.js rejected with its own PasswordException, or we handed it
      // our PasswordRequiredError to break the loop.
      if (e instanceof PasswordRequiredError) throw e;
      if (isPasswordError(e)) throw new PasswordRequiredError(attempts);
      throw e;
    }
  }

  pageCount(): number {
    return this.doc?.numPages ?? 0;
  }

  /** Lazily fetch + cache the single OCG config every render shares. */
  /**
   * Hide specific annotations from the rendered page.
   *
   * pdf.js draws annotation appearance streams INTO the page canvas, so an
   * annotation we imported as an editable markup would be painted twice: once
   * from its `/AP` by the renderer, once by the markup layer. On a Revu file
   * that is glaring — the FreeText inside a callout shows in its own black `/AP`
   * AND in our red markup, at slightly different metrics.
   *
   * Annotations NOT listed keep rendering, which is the whole point: a Stamp we
   * can't model yet is only visible because pdf.js draws it.
   *
   * Implemented with pdf.js's annotation storage (`noView`), which is honoured by
   * `Annotation.mustBeViewed` — hence `ENABLE_STORAGE` on every render.
   */
  hideAnnotations(ids: Iterable<string>): void {
    this.hidden = new Set(ids);
    const storage = this.doc?.annotationStorage;
    if (!storage) return;
    for (const id of this.hidden) storage.setValue(id, { noView: true });
  }

  /** Render options shared by every raster path. */
  private renderExtras(): { annotationMode: number } {
    // ENABLE_STORAGE so `noView` above is consulted. With nothing hidden this is
    // identical to the default ENABLE.
    return { annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE };
  }

  private getOcgConfig(): Promise<OcgConfig> | null {
    if (!this.doc) return null;
    if (!this.ocgConfig) this.ocgConfig = this.doc.getOptionalContentConfig();
    return this.ocgConfig;
  }


  async renderPage(
    index: number,
    renderScale = 1,
    rotate = 0,
    opts: { cleanup?: boolean; crop?: PageCrop | null; maxDim?: number; signal?: AbortSignal } = {},
  ): Promise<RenderedPage> {
    if (!this.doc) throw new Error("PdfJsRenderer: no document loaded");
    if (opts.signal?.aborted) throw new DOMException("Render aborted", "AbortError");
    this.beginPageRender(index);
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    const rotation = totalRotation(page, rotate);
    const base = page.getViewport({ scale: 1, rotation }); // 1 unit = 1 PDF point (display dims)

    let region = { x: 0, y: 0, w: base.width, h: base.height };
    if (opts.crop) {
      const intrinsic = page.getViewport({ scale: 1, rotation: totalRotation(page, 0) });
      region = cropRegion(opts.crop, intrinsic.width, intrinsic.height, quarter(rotate));
    }

    const scale = clampRasterScale(
      renderScale,
      Math.max(region.w, region.h),
      opts.maxDim ?? DEFAULT_MAX_RASTER_DIM,
    );
    const viewport = page.getViewport({ scale, rotation });

    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.ceil(region.w * scale));
    canvas.height = Math.max(1, Math.ceil(region.h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      this.endPageRender(index, page, opts.cleanup !== false);
      throw new Error("PdfJsRenderer: 2D context unavailable");
    }

    const optionalContentConfigPromise = this.getOcgConfig() ?? undefined;
    const transform =
      region.x || region.y ? [1, 0, 0, 1, -region.x * scale, -region.y * scale] : undefined;
    const renderTask = page.render({ canvas: ctx.canvas, canvasContext: ctx, viewport, transform, optionalContentConfigPromise, ...this.renderExtras() });
    const onAbort = () => renderTask.cancel();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      await renderTask.promise;
    } finally {
      opts.signal?.removeEventListener("abort", onAbort);
      this.endPageRender(index, page, opts.cleanup !== false);
    }

    return { bitmap: canvas, width: region.w, height: region.h, renderScale: scale };
  }

  async renderPageRegion(
    index: number,
    renderScale: number,
    region: { x: number; y: number; w: number; h: number },
    rotate = 0,
    crop?: PageCrop | null,
    signal?: AbortSignal,
  ): Promise<RegionRaster> {
    if (!this.doc) throw new Error("PdfJsRenderer: no document loaded");
    if (signal?.aborted) throw new DOMException("Render aborted", "AbortError");
    this.beginPageRender(index);
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    const rawRs = Math.max(0.1, renderScale);
    let origin = { x: 0, y: 0 };
    if (crop) {
      const intrinsic = page.getViewport({ scale: 1, rotation: totalRotation(page, 0) });
      const cr = cropRegion(crop, intrinsic.width, intrinsic.height, quarter(rotate));
      origin = { x: cr.x, y: cr.y };
    }
    region = { ...region, x: region.x + origin.x, y: region.y + origin.y };
    const clampedFit = clampRenderSurface(region.w * rawRs, region.h * rawRs);
    const rs = rawRs * clampedFit.scale;
    const viewport = page.getViewport({ scale: rs, rotation: totalRotation(page, rotate) });

    const surfaceW = clampedFit.width;
    const surfaceH = clampedFit.height;
    const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
    const surface = createRenderSurface(surfaceW, surfaceH, this.preferOffscreen);
    let usedBackend: "offscreen-2d" | "canvas-2d" = surface.backend;
    let fellBack = false;
    let canvas: HTMLCanvasElement | OffscreenCanvas = surface.canvas;
    let ctx = surface.ctx as CanvasRenderingContext2D | null;
    if (!ctx) {
      this.endPageRender(index, page, true);
      throw new Error("PdfJsRenderer: 2D context unavailable");
    }

    const optionalContentConfigPromise = this.getOcgConfig() ?? undefined;
    const transform = [1, 0, 0, 1, -region.x * rs, -region.y * rs];
    const renderTask = page.render({
      canvas: ctx.canvas as HTMLCanvasElement,
      canvasContext: ctx,
      viewport,
      transform,
      optionalContentConfigPromise,
      ...this.renderExtras(),
    });
    let activeTask = renderTask;
    const onAbort = () => activeTask.cancel();
    signal?.addEventListener("abort", onAbort, { once: true });
    let wasAborted = false;
    try {
      try {
        await renderTask.promise;
      } catch (err) {
        if (signal?.aborted) {
          wasAborted = true;
          throw err;
        }
        if (surface.backend !== "offscreen-2d") throw err;
        // Fallback seamlessly to HTMLCanvasElement if a WebKit/browser build rejects OffscreenCanvas.
        const fallback = createRenderSurface(surfaceW, surfaceH, false);
        if (!fallback.ctx) throw err;
        fellBack = true;
        usedBackend = "canvas-2d";
        canvas = fallback.canvas;
        ctx = fallback.ctx as CanvasRenderingContext2D;
        const retry = page.render({
          canvas: ctx.canvas as HTMLCanvasElement,
          canvasContext: ctx,
          viewport,
          transform,
          optionalContentConfigPromise,
          ...this.renderExtras(),
        });
        activeTask = retry;
        try {
          await retry.promise;
        } catch (retryErr) {
          if (signal?.aborted) wasAborted = true;
          throw retryErr;
        }
      }
    } finally {
      const dt = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
      recordTileRender({
        backend: usedBackend,
        durationMs: dt,
        width: surfaceW,
        height: surfaceH,
        fallback: fellBack,
        aborted: wasAborted,
        clamped: clampedFit.clamped || surface.clamped,
      });
      signal?.removeEventListener("abort", onAbort);
      this.endPageRender(index, page, true);
    }

    return { bitmap: canvas as CanvasImageSource, x: region.x, y: region.y, w: region.w, h: region.h, renderScale: rs };
  }

  async renderThumbnail(
    index: number,
    targetWidthPx: number,
    rotate = 0,
    crop?: PageCrop | null,
  ): Promise<Blob> {
    if (!this.doc) throw new Error("PdfJsRenderer: no document loaded");
    this.beginPageRender(index);
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    try {
      const rotation = totalRotation(page, rotate);
      const base = page.getViewport({ scale: 1, rotation });
      // A thumbnail of a cropped sheet must show the crop — otherwise the Pages
      // panel shows content the page no longer has.
      let region = { x: 0, y: 0, w: base.width, h: base.height };
      if (crop) {
        const intrinsic = page.getViewport({ scale: 1, rotation: totalRotation(page, 0) });
        region = cropRegion(crop, intrinsic.width, intrinsic.height, quarter(rotate));
      }
      const scale = region.w > 0 ? targetWidthPx / region.w : 1;
      const viewport = page.getViewport({ scale, rotation });

      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(region.w * scale));
      canvas.height = Math.max(1, Math.ceil(region.h * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("PdfJsRenderer: 2D context unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // A thumbnail shows the sheet as it will look, so it hides the same
      // annotations the page does.
      const transform =
        region.x || region.y ? [1, 0, 0, 1, -region.x * scale, -region.y * scale] : undefined;
      await page.render({ canvas: ctx.canvas, canvasContext: ctx, viewport, transform, ...this.renderExtras() }).promise;

      return await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("thumbnail toBlob failed"))),
          "image/png",
        ),
      );
    } finally {
      this.endPageRender(index, page, true);
    }
  }

  async pageSize(
    index: number,
    rotate = 0,
    crop?: PageCrop | null,
  ): Promise<{ width: number; height: number }> {
    if (!this.doc) throw new Error("PdfJsRenderer: no document loaded");
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    const viewport = page.getViewport({ scale: 1, rotation: totalRotation(page, rotate) }); // display dims
    page.cleanup();
    // A cropped page's size is the crop's, or the Pages panel lays out sheets at
    // a size the raster doesn't have.
    if (crop) return croppedSize(crop, quarter(rotate));
    return { width: viewport.width, height: viewport.height };
  }

  async pageLabels(): Promise<string[] | null> {
    if (!this.doc) return null;
    const labels = await this.doc.getPageLabels();
    // pdf.js returns [] or all-empty when the doc has no PageLabels dict.
    if (!labels || labels.every((l) => !l)) return null;
    return labels;
  }

  /**
   * The document's `/P` permissions (§H7 Phase 2).
   *
   * ⚠ **This reports what the AUTHOR allowed, not what this session may do.**
   * pdf.js returns the same flags whether the file was opened with the user or
   * the OWNER password — measured against the R2 fixture, opening it with each
   * in turn and getting identical output — so we cannot grant the extra
   * latitude Acrobat gives an owner. Honouring `/P` as written is the
   * conservative direction and is what §H7.2 asks for.
   *
   * ⚠ An unencrypted document has no security handler and pdf.js returns
   * `null`, which means **everything allowed**, not nothing. See
   * `permissionsFromPdfJs`.
   */
  async getPermissions(): Promise<Permissions> {
    const doc = this.doc;
    if (!doc) return { ...ALL_ALLOWED };
    /* ⚠ pdf.js 6 returns a `Set<number>` here; 4 returned an array. Converted at
       the call site rather than widening `permissionsFromPdfJs`, which 13 tests
       exercise against arrays. */
    const flags = await doc.getPermissions();
    return permissionsFromPdfJs(flags ? [...flags] : null);
  }

  /**
   * Resolve a PDF destination (named string or explicit array) to a 0-based
   * page index, or `null` when it does not point at a page in this document.
   *
   * ⚠ Extracted from `getOutline`'s private `resolvePage` so link import can
   * use the SAME resolution — a bookmark and a keynote link that point at the
   * same destination must land on the same page, and two implementations of
   * "resolve a dest" would be two chances to disagree.
   *
   * ⚠ `null` covers a real case, not just an error: measured on
   * `FHES_Bid_Set_Drawings.pdf`, **29 of its 515 `/Link` destinations do not
   * point at a `/Page` dictionary** — they are broken cross-references in the
   * file itself. Callers must report that rather than treat it as "no link".
   */
  async resolveDestination(dest: string | unknown[] | null): Promise<number | null> {
    const doc = this.doc;
    if (!doc || !dest) return null;
    try {
      const explicit = typeof dest === "string" ? await doc.getDestination(dest) : dest;
      if (!Array.isArray(explicit) || explicit.length === 0) return null;
      const ref = explicit[0];
      if (!ref || typeof ref !== "object") return null;
      return await doc.getPageIndex(ref as { num: number; gen: number });
    } catch {
      return null;
    }
  }

  async getOutline(): Promise<OutlineNode[] | null> {
    const doc = this.doc;
    if (!doc) return null;
    const raw = await doc.getOutline();
    if (!raw || raw.length === 0) return null;

    // Resolve a bookmark destination (named string or explicit array) to a
    // 0-based page index. External URLs / actions / unresolvable dests → null.
    // ⚠ Delegates, so a bookmark and a link resolve a destination identically.
    const resolvePage = (dest: string | unknown[] | null): Promise<number | null> =>
      this.resolveDestination(dest);

    type RawItem = {
      title?: string;
      dest?: string | unknown[] | null;
      bold?: boolean;
      italic?: boolean;
      /** `/Count` verbatim. ⚠ Its SIGN is the collapse state (§12.3.3): a
       *  negative count means the node is CLOSED. pdf.js surfaces the raw
       *  number and leaves the interpretation to us. */
      count?: number;
      /** `/C` as pdf.js hands it over: a `Uint8ClampedArray` of three 0..255
       *  components, ABSENT when the item has no colour of its own. */
      color?: Uint8ClampedArray | number[];
      items?: RawItem[];
    };
    const map = async (items: RawItem[]): Promise<OutlineNode[]> =>
      Promise.all(
        items.map(async (it) => ({
          title: typeof it.title === "string" ? it.title : "",
          pageIndex: await resolvePage(it.dest ?? null),
          bold: !!it.bold,
          italic: !!it.italic,
          // §1453 — only when CLOSED. Writing `collapsed: false` on every open
          // node would churn every tree this app has ever read for no gain.
          ...(typeof it.count === "number" && it.count < 0 ? { collapsed: true } : {}),
          // ⚠ Spread, not `color: toHex(...)`: writing `color: undefined` onto
          // every node would put the key in every serialized tree.
          ...(componentsToHex(it.color) ? { color: componentsToHex(it.color) } : {}),
          children: it.items && it.items.length ? await map(it.items) : [],
        })),
      );
    return map(raw as RawItem[]);
  }

  async getNamedDestinations(): Promise<PdfDestination[] | null> {
    const doc = this.doc;
    if (!doc) return null;
    /*
     * ⚠⚠ `getDestinations()` is overridden with our own name-tree read; the
     * other two methods stay pdf.js's. pdf.js 6 enumerates NOTHING (measured on
     * four different document forms), but `getPageIndex` and `getPage` are
     * unaffected — and `readDestinations` returns pdf.js's exact value shape,
     * `[{num,gen}, {name:"XYZ"}, …]`, so `readNamedDestinations` and every one
     * of its tests are untouched by this.
     */
    const raw = this.raw;
    const adapted = {
      /**
       * ⚠ Class B under the owner's 2026-09-08 ruling: the `null` fallback is right —
       * a document whose `/Dests` cannot be read simply shows no Named
       * Destinations as Places — but the failure vanished, so a user reporting
       * "my Places are missing" left no trace at all.
       */
      getDestinations: async () =>
        raw
          ? await readDestinations(new Uint8Array(raw)).catch((e) => {
              console.warn(
                `render: this document's named destinations could not be read (${String(e)}). ` +
                  `They will not appear as Places; the document is otherwise unaffected.`,
              );
              return null;
            })
          : null,
      getPageIndex: (ref: { num: number; gen: number }) => doc.getPageIndex(ref),
      getPage: (n: number) => doc.getPage(n) as unknown as Promise<{ view: readonly number[]; rotate?: number }>,
    };
    return readNamedDestinations(adapted as unknown as DestDocument);
  }

  /** Editable markups embedded in the PDF (round-trip), or null if none. */
  async getEmbeddedMarkups(): Promise<MarkupsPayload | null> {
    if (!this.doc) return null;
    /*
     * ⚠⚠⚠ **NOT `getAttachments()` — pdf.js 6 returns `{}` for every document.**
     * That is our own scene, so on 6 a re-opened export loses every markup with
     * no error at all. Measured 2026-09-06; the account is in
     * `documents/nameTree.ts`.
     *
     * ⚠ The pdf.js call remains as the ENCRYPTED-document path only: pdf-lib
     * cannot decrypt, so it returns null there rather than hand back ciphertext
     * that would parse as *something*. On an encrypted file this is no worse
     * than before — and on 4.x it is exactly what it always did.
     *
     * ⚠⚠ **THAT SENTENCE USED TO BE FALSE, AND THE `.catch` BELOW IT IS WHY.**
     * `readEmbeddedFiles(…).catch(() => null)` turned a PARSE FAILURE into the
     * same null an encrypted document returns, so a malformed file took the
     * encrypted route and this document opened with ZERO markups and no message
     * at all. The routing — and the rethrow that keeps the two states apart —
     * is in `documents/markupsAttachment.ts`, with the measurement.
     *
     * ⚠ **A REJECTION FROM HERE REACHES `App.tsx`'s open path**, which reports
     * it and opens the document anyway. Checked at the caller, not assumed.
     */
    let content = await markupsAttachmentContent(
      this.raw ? new Uint8Array(this.raw) : null,
      readEmbeddedFiles,
      async () => (await this.doc!.getAttachments()) as PdfJsAttachments,
    );
    if (!content && this.raw && this.encrypted) {
      try {
        const { decryptPdfBytes } = await import("../security/decryptPdf");
        const dec = await decryptPdfBytes(this.raw, this.openPassword ?? "");
        const files = await readEmbeddedFiles(dec.bytes);
        content = files?.get(MARKUPS_ATTACHMENT);
      } catch {
        // Leave content undefined when password/encryption handler cannot decrypt the embedded payload.
      }
    }
    if (!content) return null;
    try {
      const parsed = JSON.parse(new TextDecoder().decode(content));
      // Accepts both the legacy bare Markup[] and the v2 envelope.
      return parseMarkupsPayload(parsed);
    } catch {
      return null;
    }
  }

  async getOptionalContentGroups(): Promise<OptionalContentGroup[] | null> {
    const cfg = await this.getOcgConfig();
    if (!cfg) return null;
    /**
     * ⚠⚠ pdf.js 6 REMOVED `getGroups()`. Ids come from `getOrder()`, each group
     * from `getGroup(id)` — measured on an overlay we generate: `getOrder()` →
     * `["12R","13R"]`, `getGroup("12R")` → `{ name: "A", visible: true }`.
     * ⚠ `getOrder()` can also carry nested `{ name, order }` entries for grouped
     * layers; only string ids are taken, which is the same flat set the old
     * `Object.keys(getGroups())` gave.
     */
    const order = (cfg.getOrder() ?? []) as unknown[];
    const ids = order.filter((o): o is string => typeof o === "string");
    const groups = Object.fromEntries(
      ids.map((id) => [id, cfg.getGroup(id) as { name?: unknown }]),
    ) as Record<string, { name?: unknown }>;
    if (ids.length === 0) return null;
    return ids.map((id) => ({
      id,
      name: typeof groups[id]?.name === "string" ? (groups[id].name as string) : id,
      visible: cfg.isVisible(id) !== false,
    }));
  }

  async setOptionalContentVisibility(id: string, visible: boolean): Promise<void> {
    const cfg = await this.getOcgConfig();
    cfg?.setVisibility(id, visible);
  }

  async renderTextLayer(index: number, container: HTMLElement, rotate = 0): Promise<TextLayerHandle> {
    if (!this.doc) return { cancel() {} };
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    const viewport = page.getViewport({ scale: 1, rotation: totalRotation(page, rotate) }); // display space
    const textContentSource = await page.getTextContent();
    // pdf.js positions spans using the container's --scale-factor; we lay out at
    // scale 1 and let the caller CSS-scale the container to the viewport.
    const textLayer = new pdfjs.TextLayer({ textContentSource, container, viewport });
    textLayer.render().catch(() => {
      /* cancelled (page changed) or empty — nothing to surface */
    });
    return { cancel: () => textLayer.cancel() };
  }

  /**
   * The page's vector anchor points in canonical PDF space, for snap-to-content.
   *
   * Cached per page: extraction walks the whole content stream, which is far too
   * slow to redo on every pointer move. The cache is dropped by destroy() along
   * with the document.
   */
  async getPageVectorPoints(index: number): Promise<ContentPoints> {
    if (!this.doc) return { points: [], truncated: false };
    const hit = this.vectorPoints.get(index);
    if (hit) {
      this.vectorPoints.delete(index);
      this.vectorPoints.set(index, hit);
      return hit;
    }
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    try {
      const opList = await page.getOperatorList();
      const opPayload = { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] };
      const ops = pdfjs.OPS as unknown as Record<string, number>;
      const raw = pointsFromOperatorList(opPayload, ops);
      const rawSubpaths = subpathsFromOperatorList(opPayload, ops);
      const rawSegments = segmentsFromSubpaths(rawSubpaths.subpaths);
      // The replay starts from the identity matrix, so those vertices are in PDF
      // USER space — while the caller compares them against markups in CANONICAL
      // space. On a page with a non-origin CropBox (or its own /Rotate) the two
      // differ, and snapping would latch onto positions the content isn't at.
      // Same mapping the exporter uses, run backwards (engine/export/pageTransform).
      const view = page.view as [number, number, number, number];
      const box: PdfBox = { x0: view[0], y0: view[1], x1: view[2], y1: view[3] };
      const m = userToCanonical(box, normalizeQuarter(page.rotate ?? 0));
      const res: ContentPoints = isIdentity(m)
        ? { ...raw, segments: rawSegments }
        : {
            points: raw.points.map((p) => applyMatrix(m, p.x, p.y)),
            segments: rawSegments.map((s) => ({ a: applyMatrix(m, s.a.x, s.a.y), b: applyMatrix(m, s.b.x, s.b.y) })),
            truncated: raw.truncated,
          };
      this.vectorPoints.set(index, res);
      while (this.vectorPoints.size > PdfJsRenderer.MAX_EXTRACTED_PAGES) {
        const oldest = this.vectorPoints.keys().next().value;
        if (oldest === undefined) break;
        this.vectorPoints.delete(oldest);
      }
      return res;
    } catch (e) {
      /**
       * ⚠⚠⚠ **A FAILED PARSE IS NOT A PAGE WITH NO CONTENT, AND THIS USED TO
       * CACHE IT AS ONE.** The comment here said *"a malformed or unsupported
       * content stream must not break snapping — the page simply offers no
       * content points"*, and the first half is right: snapping must degrade,
       * not throw. **The second half wrote that degradation into
       * `this.vectorPoints`**, so one transient failure meant the page offered
       * no snap points for the rest of the session, and nothing ever retried.
       *
       * ▶ Same disease as `documents/registry.ts`'s `pageLabels` and
       * `bookmarks/outlineState.ts`'s `outline`, both fixed for it — found here
       * by sweeping for a `.catch` body that WRITES, which is the shape
       * `docs/CATCH_SITE_AUDIT.md`'s grep cannot see (`tools/catch-writes.mjs`).
       *
       * ⚠ It REJECTS rather than returning empty. The one caller
       * (`Viewport.tsx`'s `contentPointsNear`) already has a `.catch` and now
       * declines to cache there too, so the next call retries. Returning empty
       * without caching would have looked identical to the caller and left it
       * caching the empty answer itself — two caches, one lie.
       */
      console.warn(
        `render: the content stream of page ${index + 1} could not be parsed ` +
          `(${String(e)}). Snapping has one fewer source on that page; it will be retried.`,
      );
      throw e instanceof Error ? e : new Error(String(e));
    } finally {
      page.cleanup();
    }
  }

  /**
   * §1394 — the page's drawn objects as SUBPATHS, in canonical space, with
   * vertices kept for the ones that meet `selection`.
   *
   * Mirrors {@link getPageVectorPoints}, including its user→canonical
   * correction, but answers a question about OBJECTS rather than points: which
   * drawn things leave the box the user dragged. A point cloud cannot say.
   *
   * ⚠ **Deliberately NOT cached**, unlike `getPageVectorPoints`. That cache is
   * keyed on the page alone and snapping asks for the same page on every pointer
   * move; this runs once per search and its result depends on `selection`, so a
   * page-keyed cache would hand the second search the first one's vertices —
   * kept for the wrong rectangle, and wrong in a way nothing would report.
   *
   * ⚠ Returns no subpaths for a SCANNED page: there is no vector content to
   * find, which is exactly why §1394 says "On a vector PDF". Callers must say
   * so rather than silently searching an un-erased template.
   */
  async getPageSubpaths(index: number, selection?: AxisRect): Promise<ContentSubpaths> {
    if (!this.doc) return { subpaths: [], truncated: false };
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    try {
      const opList = await page.getOperatorList();
      const view = page.view as [number, number, number, number];
      const box: PdfBox = { x0: view[0], y0: view[1], x1: view[2], y1: view[3] };
      const rotate = normalizeQuarter(page.rotate ?? 0);
      const toCanonical = userToCanonical(box, rotate);
      // ⚠ The extractor works in USER space, so the CANONICAL selection has to
      // come the other way first. Passing the canonical rect straight in keeps
      // vertices for whatever happens to sit at those user-space coordinates —
      // on an offset CropBox, a different part of the drawing entirely.
      const keepVerticesIn = selection
        ? mapRect(canonicalToUser(box, rotate), selection)
        : undefined;
      const raw = subpathsFromOperatorList(
        { fnArray: Array.from(opList.fnArray), argsArray: opList.argsArray as unknown[] },
        pdfjs.OPS as unknown as Record<string, number>,
        { keepVerticesIn },
      );
      return isIdentity(toCanonical)
        ? raw
        : { subpaths: subpathsToCanonical(raw.subpaths, toCanonical), truncated: raw.truncated };
    } catch {
      // A malformed or unsupported content stream must not break the search —
      // the page simply offers no objects to limit by.
      return { subpaths: [], truncated: false };
    } finally {
      page.cleanup();
    }
  }

  async pageGeometry(index: number): Promise<{ box: PdfBox; rotate: Quarter }> {
    if (!this.doc) return { box: { x0: 0, y0: 0, x1: 0, y1: 0 }, rotate: 0 };
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    const v = page.view as [number, number, number, number];
    const geo = {
      box: { x0: v[0], y0: v[1], x1: v[2], y1: v[3] },
      rotate: normalizeQuarter(page.rotate ?? 0),
    };
    page.cleanup();
    return geo;
  }

  async getPageAnnotations(index: number): Promise<RawAnnot[]> {
    if (!this.doc) return [];
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    try {
      // "display" intent gives the annotations a viewer would show, with their
      // geometry already parsed out of the dictionaries.
      return (await page.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
    } catch {
      return []; // a malformed annots array must not stop the document opening
    } finally {
      page.cleanup();
    }
  }

  async getPageText(index: number): Promise<string> {
    if (!this.doc) return "";
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    const content = await page.getTextContent();
    const text = content.items
      .map((it) => ("str" in it ? it.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    page.cleanup();
    return text;
  }

  async getPageTextRuns(index: number): Promise<TextRun[]> {
    if (!this.doc) return [];
    const cached = this.textRuns.get(index);
    if (cached) {
      this.textRuns.delete(index);
      this.textRuns.set(index, cached);
      return cached;
    }
    const page = await this.doc.getPage(index + 1); // pdf.js is 1-based
    const content = await page.getTextContent();
    const view = page.view as [number, number, number, number];
    const box: PdfBox = { x0: view[0], y0: view[1], x1: view[2], y1: view[3] };
    const toCanonical = userToCanonical(box, normalizeQuarter(page.rotate ?? 0));
    const identity = isIdentity(toCanonical);
    const runs: TextRun[] = [];
    for (const it of content.items) {
      if (!("str" in it) || !it.str) continue;
      const tx = it.transform;
      if (identity) {
        const h = it.height || Math.abs(tx[3]) || 10;
        runs.push({ str: it.str, x: tx[4], y: tx[5], width: it.width ?? 0, height: h });
      } else {
        // Transform the 4 glyph-box corners from PDF user space into canonical
        // display space so rotated (/Rotate 90/180/270) and offset-CropBox CAD
        // sheets align with markups, Spaces, and vector paths.
        const w = it.width ?? 0;
        const h = it.height || Math.hypot(tx[2], tx[3]) || 10;
        const advLen = Math.hypot(tx[0], tx[1]) || 1;
        const ascLen = Math.hypot(tx[2], tx[3]) || 1;
        const ux = tx[0] / advLen;
        const uy = tx[1] / advLen;
        const vx = tx[2] / ascLen;
        const vy = tx[3] / ascLen;
        const p0 = applyMatrix(toCanonical, tx[4], tx[5]);
        const p1 = applyMatrix(toCanonical, tx[4] + ux * w, tx[5] + uy * w);
        const p2 = applyMatrix(toCanonical, tx[4] + vx * h, tx[5] + vy * h);
        const p3 = applyMatrix(toCanonical, tx[4] + ux * w + vx * h, tx[5] + uy * w + vy * h);
        const minX = Math.min(p0.x, p1.x, p2.x, p3.x);
        const maxX = Math.max(p0.x, p1.x, p2.x, p3.x);
        const minY = Math.min(p0.y, p1.y, p2.y, p3.y);
        const maxY = Math.max(p0.y, p1.y, p2.y, p3.y);
        runs.push({
          str: it.str,
          x: minX,
          y: minY,
          width: Math.max(0, maxX - minX),
          height: Math.max(1, maxY - minY),
        });
      }
    }
    page.cleanup();
    this.textRuns.set(index, runs);
    while (this.textRuns.size > PdfJsRenderer.MAX_EXTRACTED_PAGES) {
      const oldest = this.textRuns.keys().next().value;
      if (oldest === undefined) break;
      this.textRuns.delete(oldest);
    }
    return runs;
  }

  async getPageTextInRegion(
    index: number,
    rect: { x: number; y: number; width: number; height: number },
  ): Promise<string> {
    if (!this.doc) return "";
    const runs = await this.getPageTextRuns(index);
    const x0 = rect.x;
    const y0 = rect.y;
    const x1 = rect.x + rect.width;
    const y1 = rect.y + rect.height;
    const hits: { str: string; x: number; y: number }[] = [];
    for (const r of runs) {
      const cx = r.x + r.width / 2;
      const cy = r.y + r.height / 2;
      if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) hits.push({ str: r.str, x: r.x, y: r.y });
    }
    // Reading order: rows top→bottom (Y descends), then left→right within a row.
    hits.sort((a, b) => (Math.abs(a.y - b.y) > 2 ? b.y - a.y : a.x - b.x));
    return hits
      .map((h) => h.str)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  destroy(): void {
    void this.doc?.loadingTask.destroy();
    this.doc = null;
    this.raw = null;
    this.openPassword = null;
    this.ocgConfig = null;
    this.vectorPoints.clear();
    this.textRuns.clear();
    this.activePageRenders.clear();
  }
}

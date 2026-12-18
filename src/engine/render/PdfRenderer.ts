import type { PageCrop } from "../pages/crop";

/**
 * Renderer abstraction. Phase 0 ships a pdf.js implementation; Phase 3 swaps in
 * a native pdfium renderer behind this same interface (plan.md A6).
 */
export interface RenderedPage {
  /** Offscreen bitmap of the page, drawable via ctx.drawImage. */
  bitmap: CanvasImageSource;
  /** Page size in PDF points. The bitmap is `width × renderScale` px wide, but
   *  {@link width}/{@link height} stay in points so all canonical coordinate math
   *  is independent of the raster resolution. */
  width: number;
  height: number;
  /** Device pixels per PDF point the bitmap was rasterized at (1 = 72 DPI).
   *  Higher = sharper when zoomed/on HiDPI. Absent ⇒ 1. */
  renderScale?: number;
}

/**
 * A sub-rectangle of a page rasterized at an arbitrary density — the mechanism
 * behind sharp deep-zoom (rendering the whole page at 30× is impossible for a
 * large sheet, but the *visible* slice stays bounded to ~viewport size). The
 * rect is in PDF points measured TOP-DOWN from the page's top-left (raster
 * space — NOT the canonical Y-up coordinate system that markups use).
 */
export interface RegionRaster {
  bitmap: CanvasImageSource;
  /** Region origin/size in PDF points, top-down from the page's top-left. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Device pixels per point the region bitmap was rasterized at. */
  renderScale: number;
}

import type { PdfBox, Quarter } from "../export/pageTransform";
import type { RawAnnot } from "../import/pdfAnnotImport";

/**
 * One positioned run of page text — a pdf.js text item with its geometry kept.
 * `x`/`y` are the run's baseline-left corner in canonical PDF space (points,
 * Y-up from the page's bottom-left); `width`/`height` are its extent there. A
 * run is a contiguous string the PDF drew as one unit, so a search term may
 * straddle several of them.
 */
export interface TextRun {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * One of the PDF's own **Named Destinations** (§1719) — a named anchor authored
 * outside this app, which the Links panel shows as a read-only Place.
 *
 * Resolved by the renderer, like {@link OutlineNode}, so chrome never touches
 * pdf.js: the page ref becomes an index and the destination's point arrives in
 * CANONICAL space, ready to compare with markups and Places.
 */
export interface PdfDestination {
  /** The `/Dests` key. This is the Place's name, and §1725's join key. */
  name: string;
  /** 0-based page index. */
  page: number;
  /** Canonical point the view jumps to. */
  x: number;
  y: number;
}

/**
 * One entry of a PDF's bookmark outline, with its destination already resolved
 * to a page index by the renderer (so chrome never touches pdf.js). Serializable.
 */
export interface OutlineNode {
  /** Display label. */
  title: string;
  /** 0-based destination page, or null if it couldn't be resolved (a
   *  header-only bookmark, or an external/action destination). */
  pageIndex: number | null;
  bold: boolean;
  italic: boolean;
  /**
   * §1453 Save Collapse State — this node is CLOSED in the outline pane.
   *
   * ⚠ PDF 32000-1 §12.3.3 carries this in the SIGN of `/Count`: negative means
   * closed, and the magnitude is how many descendants would show if it were
   * opened. It is not a separate key, which is why reading it means looking at
   * a number the reader otherwise only uses for arithmetic.
   *
   * ⚠ Absent = open, so every bookmark tree read or written before this field
   * existed keeps behaving exactly as it did.
   */
  collapsed?: boolean;
  /**
   * Title colour as `#rrggbb` — PDF 32000-1 §12.3.3's outline-item `/C`, an
   * array of three 0..1 components. Set by §1516's Leaf Color when a Bookmark
   * Structure creates the bookmark.
   *
   * ⚠ Optional, and absent means "the viewer's default" rather than black. A
   * bookmark written before this field existed has no `/C` at all, and giving
   * it an explicit black would be a change of meaning, not a default.
   */
  color?: string;
  children: OutlineNode[];
}

/**
 * A PDF Optional Content Group (OCG) — a layer baked into the source PDF (e.g.
 * "Structural", "HVAC"). Distinct from our own markup layers; the Layers panel
 * lists these read-mostly (toggle visibility only). `id` is the renderer's
 * internal group id, opaque to chrome.
 */
export interface OptionalContentGroup {
  id: string;
  name: string;
  visible: boolean;
}

/** Handle to an in-flight/complete text-layer render, so the caller can cancel
 *  a stale one (e.g. when the page changes mid-render). */
export interface TextLayerHandle {
  cancel(): void;
}

export interface PdfRenderer {
  /** Load a document from raw bytes. */
  load(data: ArrayBuffer): Promise<void>;
  /** Total page count (0 if nothing loaded). */
  pageCount(): number;
  /** Render a single page (0-based) to an offscreen bitmap. `renderScale` is the
   *  device-pixels-per-point resolution (default 1 = 72 DPI); raise it for a
   *  sharp raster when zoomed in or on a HiDPI display. `rotate` (clockwise
   *  degrees, on top of the page's own /Rotate) rotates the raster; the returned
   *  width/height are the ROTATED (display) dimensions. */
  /**
   * `opts.cleanup: false` skips pdf.js's `page.cleanup()`. Pass it whenever the
   * page may ALSO be rendering somewhere else — pdf.js documents cleanup() as
   * unsafe while a render is pending, and calling it wedges that page's whole
   * pipeline (every later render on it hangs, with no error). The viewport keeps
   * the default because it owns the page it draws.
   */
  /**
   * Hide these annotations from every raster this renderer produces.
   *
   * pdf.js bakes annotation appearances into the page canvas. Anything imported
   * as an editable markup MUST be listed here or it is drawn twice — once from
   * its `/AP`, once by the markup layer. Anything not listed keeps rendering,
   * which is how an un-modellable annotation stays visible at all.
   */
  hideAnnotations?(ids: Iterable<string>): void;
  renderPage(
    index: number,
    renderScale?: number,
    rotate?: number,
    /** `crop` renders only that sub-rectangle and reports ITS size as the page's
     *  — a crop replaces the page, it is not a clip over it (engine/pages/crop). */
    opts?: { cleanup?: boolean; crop?: PageCrop | null; maxDim?: number; signal?: AbortSignal },
  ): Promise<RenderedPage>;
  /** Rasterize just a sub-rectangle of a page (top-down points) at `renderScale`
   *  device-px/point. Used for sharp deep-zoom without rendering the whole (huge)
   *  page: the visible slice's pixel size stays bounded by the viewport. The
   *  region is in the page's ROTATED (display) top-down point space. */
  renderPageRegion(
    index: number,
    renderScale: number,
    region: { x: number; y: number; w: number; h: number },
    rotate?: number,
    /** ⚠ When the page is cropped, `region` is relative to the CROPPED sheet;
     *  pass the crop so it can be shifted into the full page's space. */
    crop?: PageCrop | null,
    signal?: AbortSignal,
  ): Promise<RegionRaster>;
  /** A page's size in PDF points (cheap — no rasterization), in the page's
   *  ROTATED (display) orientation. For thumbnail layout of mixed-size sets. */
  pageSize(
    index: number,
    rotate?: number,
    crop?: PageCrop | null,
  ): Promise<{ width: number; height: number }>;
  /** The document's page labels (e.g. "A-1", "i") if it defines any, else null
   *  (callers fall back to 1-based numbers). */
  pageLabels(): Promise<string[] | null>;
  /** The document's bookmark outline as a tree with destinations resolved to
   *  page indices, or null if the PDF defines none. */
  getOutline(): Promise<OutlineNode[] | null>;
  /** The PDF's own **Named Destinations** (§1719), resolved to a page index and
   *  a CANONICAL point, or null if it defines none. These become read-only
   *  Places in the Links panel. */
  getNamedDestinations(): Promise<PdfDestination[] | null>;
  /**
   * Render a low-res thumbnail of a page (0-based) at roughly `targetWidthPx`
   * wide (aspect preserved) as a PNG Blob — for the Pages panel.
   */
  renderThumbnail(
    index: number,
    targetWidthPx: number,
    rotate?: number,
    crop?: PageCrop | null,
  ): Promise<Blob>;
  /** The PDF's Optional Content Groups (baked-in layers), or null if it has
   *  none. Visibility reflects the shared config subsequent renders honor. */
  getOptionalContentGroups(): Promise<OptionalContentGroup[] | null>;
  /** Toggle a baked-in OCG's visibility. Affects every SUBSEQUENT renderPage;
   *  the caller re-renders visible pages to reflect the change. */
  setOptionalContentVisibility(id: string, visible: boolean): Promise<void>;
  /**
   * Render the page's selectable text as positioned DOM spans inside
   * `container`, laid out at scale 1 (1 CSS px = 1 PDF point). The caller
   * CSS-transforms the container to match the viewport, and toggles
   * pointer-events / user-select to enable selection. Returns a handle to cancel
   * a stale render. A scanned/text-free page simply yields no spans.
   */
  renderTextLayer(index: number, container: HTMLElement, rotate?: number): Promise<TextLayerHandle>;
  /** The page's text content as a plain string (for search / AI read actions).
   *  Empty for a scanned/text-free page. */
  getPageText(index: number): Promise<string>;
  /** The page's text as POSITIONED runs in canonical PDF space (Y-up, origin
   *  bottom-left), in the PDF's own content order. Text search builds its index
   *  from these so a hit can be highlighted where it sits on the sheet; plain
   *  {@link getPageText} throws the geometry away. Empty for a scanned page. */
  getPageTextRuns(index: number): Promise<TextRun[]>;
  /** The page's VECTOR anchor points (path vertices / rectangle corners) in
   *  canonical PDF space, for snap-to-content. Empty for a scanned page with no
   *  vector content. `truncated` reports that the per-page cap was hit. */
  getPageVectorPoints?(index: number): Promise<{ points: { x: number; y: number }[]; truncated: boolean }>;
  /** §1394 — the page's drawn objects as SUBPATHS in canonical PDF space, with
   *  vertices kept for those meeting `selection` (a canonical rect). Limit by
   *  Selection needs objects, not points: "extends out of the selection" is a
   *  question a point cloud cannot answer. ⚠ EMPTY for a scanned page with no
   *  vector content — that is the "On a vector PDF" case in §1394, and callers
   *  must report it rather than search an un-erased template. */
  getPageSubpaths?(
    index: number,
    selection?: { minX: number; minY: number; maxX: number; maxY: number },
  ): Promise<{
    subpaths: {
      minX: number;
      minY: number;
      maxX: number;
      maxY: number;
      points?: { x: number; y: number }[];
    }[];
    truncated: boolean;
  }>;
  /** Text whose glyphs fall inside `rect` (canonical PDF points, Y-up, origin
   *  bottom-left), reading order top-to-bottom / left-to-right. Empty when no
   *  text is inside. Used by Create Page Labels ▸ From Region. */
  getPageTextInRegion(index: number, rect: { x: number; y: number; width: number; height: number }): Promise<string>;
  /**
   * A page's CropBox + intrinsic `/Rotate` — everything needed to map between
   * canonical and PDF user space (engine/export/pageTransform.ts). Sidecar
   * formats whose coordinates are user space (XFDF) need this; the raster path
   * does not, because pdf.js already applies it.
   */
  pageGeometry?(index: number): Promise<{ box: PdfBox; rotate: Quarter }>;
  /**
   * A page's own PDF annotations — what a sheet marked up in Revu or Acrobat
   * carries. Geometry is in PDF user space; the importer maps it to canonical
   * (engine/import/pdfAnnotImport.ts). Empty for a page with no annotations.
   */
  getPageAnnotations?(index: number): Promise<RawAnnot[]>;
  /** Release resources. */
  destroy(): void;
}

import { createContext, useContext } from "react";
import type { SplitDirection } from "./multiView";
import type { LayoutPreset } from "./layouts";
import type { MarkupsExportFormat } from "../../engine/export/markupsExport";
import type { BatchKind } from "../BatchDialog";

export interface ComparePrefill {
  originalId?: string;
  revisedId?: string;
  originalPage?: number;
  revisedPage?: number;
  scope?: "current" | "all";
}

/**
 * Ids of the dockable dockview panels the shell can add/remove. The Markups List
 * is NOT here — it's the dedicated bottom sheet, controlled via `layoutStore`.
 */
export type PanelId =
  | "pages"
  | "bookmarks"
  | "layers"
  | "files"
  | "ai"
  | "measurements"
  | "properties"
  | "toolbox"
  | "stamp-collection"
  | "flags"
  | "search"
  | "sets"
  | "redaction"
  | "links"
  | "forms"
  | "spaces"
  | "stitching"
  | "audit-log"
  | "version-control"
  | "signatures"
  | "collaboration"
  | "3d-model"
  | "color-palettes"
  | "attachments"
  | "print-production"
  | "field-media"
  | "compare";

/**
 * Imperative app actions shared with dockview panel components. Panels read
 * document state from the Zustand stores directly (they are module singletons);
 * this context only carries the few *actions* that live on the App (open/save,
 * settings, panel toggles) plus viewport-handle registration.
 *
 * dockview renders panel components inside the DockviewReact React subtree, so
 * this context propagates to them normally.
 */
export interface ShellApi {
  /** File ▸ New PDF: open the blank-PDF dialog (template/size/orientation/count). */
  newPdf: () => void;
  /** File ▸ Close Current Document: guarded close of the active document's tab(s). */
  closeActiveDoc: () => Promise<void>;
  /** File ▸ Close All Documents: guarded close of every open document tab. */
  closeAllDocs: () => Promise<void>;
  /** Open a built-in calibrated 2-sheet sample architectural/MEP drawing. */
  openSampleDrawing: () => void;
  /** File ▸ Create PDF from Files: convert images, Markdown, text, HTML, or CSV into a PDF. */
  createFromFiles: () => void;
  /** Document ▸ Extract Pages: open the extract dialog (page range + move/copy). */
  /** Crop Pages (§261) — arms the region picker; the drag does the cropping. */
  cropPage: () => void;
  /** Restore the current page to its full extent, markups shifting back with it. */
  removeCrop: () => void;
  /**
   * Erase Content (`Feature_list.md:340`) — arms the region picker; the drag
   * removes the text, vectors and images under it from the document.
   *
   * ⚠ Arming costs nothing: nothing happens until a region is dragged, so this
   * is safe to call from a menu the way Crop Pages is.
   */
  eraseContent: () => void;
  /** Put back what the last erase on this document took (`eraseRun.ts`). */
  undoEraseContent: () => void;
  /** §45.1 — arm the Edit Text tool; and put back the last text edit. */
  editText: () => void;
  undoEditText: () => void;
  /** §45.2 — arm the Edit Paragraph tool. */
  editParagraph: () => void;
  /** Edit, move, resize, replace, or delete embedded PDF images. */
  editImages: () => void;
  /** Prompt user to embed a new image into the current page content stream. */
  insertPdfImage: () => void;
  insertTextBlock: () => void;
  /** Put back the last embedded-image content edit on this document. */
  undoEditImage: () => void;
  /** Select, move, recolor, or delete existing PDF vector paths on the page. */
  editVectors: () => void;
  /** Put back the last PDF vector content edit on this document. */
  undoEditVectors: () => void;
  extractPages: () => void;
  /** §1873 Page Setup — size + rotation over a page range. */
  pageSetup: () => void;
  /** §356/§358 Check Spelling — walks misspellings in markup text and replies. */
  checkSpelling: () => void;
  /** File ▸ New from Template: open a PDF as a new UNTITLED document, markups and
   *  all, detached from the source so Save can't overwrite the template. */
  newFromTemplate: () => void;
  /** Document ▸ Replace Pages: open the dialog (swap page content, keep markups). */
  replacePages: () => void;
  /** Document ▸ Split Document: open the split dialog (by page count / file size). */
  splitDocument: () => void;
  /** Automate ▸ a batch operation over MANY FILES (§364-390). Desktop only. */
  /**
   * Open a batch dialog.
   *
   * ⚠ This union is a SECOND copy of `BatchKind` and has to be kept in step with
   * it by hand — a kind added to the dialog but not here compiles everywhere
   * except the menu entry that opens it.
   */
  batch: (kind: BatchKind) => void;
  /**
   * Automate ▸ Script… — replay a recorded macro over MANY FILES
   * (`Feature_list.md` §394 / §203, spec §39.0).
   *
   * ⚠ NOT a `BatchKind`. Every kind above is one operation with parameters; a
   * macro is a LIST of operations authored elsewhere, and it gets its own dialog
   * so the user can READ it before running it over a folder.
   */
  macroRunner: () => void;
  /** Automate ▸ Script Manager… — record, organize, edit steps, and replay saved macros. */
  scriptManager: () => void;
  /** Automate ▸ Hot Folders… — configure and start/stop desktop watch-folder daemons. */
  hotFolders: () => void;
  /** Document ▸ Flatten Markups (§295) — open the scope/recovery dialog. */
  flattenMarkups: () => void;
  /** File ▸ Combine… — the stapler for LOOSE files (Feature_list:438, :758).
   *  ⚠ Not `set.combine`, which writes an open SET; this takes arbitrary PDFs. */
  combineDocuments: () => void;
  /** File ▸ Print (§H3). Opens the Print dialog. */
  printDocument: () => void;
  /** §1905 Print Pages — the Print dialog, scoped to the Pages panel's selection. */
  printPages: () => void;
  /** F13 — File ▸ Export ▸ Image / Text, opened on the named format. */
  exportAs: (format: "png" | "jpg" | "txt" | "html" | "docx" | "pptx" | "xlsx", range?: string) => void;
  /** File ▸ Export / Document ▸ Extract Schedule / Table: parse plan schedules to CSV/XLSX/Sequence. */
  extractSchedules: () => void;
  /** Sets ▸ Print Set (§1194). Opens the Print dialog over the active Set. */
  printSet: () => void;
  /** Document ▸ Headers & Footers (§267-271) — open the add/edit dialog. */
  headersFooters: () => void;
  /** Document ▸ Watermark — Add and Edit are one dialog, as Headers is. */
  watermark: () => void;
  /** Automate ▸ Security… — encrypt a copy and set what it permits. */
  security: () => void;
  /** Document ▸ Document Properties (§237) — reveal the Properties panel. */
  documentProperties: () => void;
  /** Document ▸ Reduce File Size (§289) / Repair PDF (§291) — open the dialog.
   *  Both produce a NEW file; neither touches the open document. */
  optimizeDocument: (mode: "reduce" | "repair") => void;
  /** Document ▸ Sanitize Document… — remove metadata and hidden information into a new copy. */
  sanitizeDocument: () => void;
  /** Document ▸ Preflight (§H9.3) — open the conformance REPORT dialog.
   *  ⚠ It never writes bytes: §H9.3 asks for a report, not a conversion. */
  preflightDocument: () => void;
  /** §34 — Document ▸ Accessibility… */
  accessibilityDocument: () => void;
  /** §34.6 — Document ▸ Save a Tagged Copy… ⚠ Writes a NEW file; the open document is untouched. */
  saveTaggedCopy: () => void;
  /**
   * §H4a — measure how skewed the scanned sheets are, and REPORT without changing bytes.
   */
  checkScanSkew: () => void;
  /**
   * §H4a — straighten (and optionally despeckle) scanned image pages in place.
   * Refuses signed documents and skips pages containing vector geometry or
   * visible text so CAD drawings are never flattened to pixels.
   */
  straightenScans: () => void;
  /**
   * §H4d Document ▸ Recognise Text (OCR) — append an invisible, searchable text
   * layer to the scanned pages.
   *
   * ⚠ It CHANGES the document, unlike `checkScanSkew` beside it, and it skips a
   * page that already has selectable text with a reason rather than running
   * twice (§H4's gate).
   */
  recogniseText: () => void;
  /**
   * §H5 Phase 1 — Document ▸ Insert ▸ From Scanner/Camera…
   *
   * ⚠ **CAMERA only.** §H5.2's Phase 1 is `getUserMedia` and needs no native
   * code; the scanner is Phase 2 (SANE, Linux) and Phase 3 (hand off to the OS
   * scan app). The row said `soon(…)` until the camera half shipped.
   */
  fromScannerCamera: () => void;
  /** Document ▸ Compare Documents (§275) — open the compare dialog (pixel diff
   *  → revision clouds on the revised document). */
  compareDocuments: (prefill?: ComparePrefill) => void;
  /** §277 — open the Overlay Pages dialog (a layered PDF of two documents). */
  overlayPages: () => void;
  /** §141 — configure the legend drawn onto the page at export. */
  legendOnExport: () => void;
  /** File ▸ Markup List ▸ Markups Summary (§402) — open the report dialog. */
  markupSummary: () => void;
  /** Document ▸ Unflatten Markups (§297) — restore the last recoverable flatten. */
  unflattenMarkups: () => void;
  /** Document ▸ Number Pages: open the numbering dialog (style/prefix/start/range). */
  numberPages: () => void;
  /** Document ▸ Create Page Labels: open the dialog (from bookmarks / region). */
  createPageLabels: () => void;
  /** Edit ▸ Multiply: open the grid-of-copies dialog (columns × rows + spacing). */
  multiply: () => void;
  openDocument: () => void;
  /** Document ▸ Insert ▸ Layered Pages… — overlay another PDF onto the open doc in a new OCG layer. */
  insertLayeredPages: () => void;
  /** Open a document from a known path (File ▸ Open Recent, Folder panel, Search hits), optionally jumping to page/rect. */
  openRecent: (
    path: string,
    page?: number,
    bounds?: { minX: number; minY: number; maxX: number; maxY: number },
  ) => Promise<string | null> | void;
  /** File ▸ Reopen Files from Last Session (§1662) — reopen the previous
   *  launch's documents, each on the page it was showing. */
  reopenLastSession: () => void;
  /** How many files the previous session had (0 disables the menu entry). */
  lastSessionCount: () => number;
  saveDocument: () => void;
  /** Save a round-trip PDF to a freshly-picked path (never the source). */
  saveDocumentAs: () => void;
  /** §58.1 — File ▸ Save a Copy as PDF/A…; opens the dialog. */
  saveCopyPdfA: () => void;
  /** Export the active doc's markups to a file (JSON round-trips; CSV/MD/XML/XLSX are
   *  report views). */
  exportMarkups: (format: MarkupsExportFormat | "xlsx") => void;
  /** File ▸ Markup List ▸ Quantity Link (.xlsx)… — sync takeoff totals into spreadsheet cells. */
  openQuantityLink: () => void;
  /** Automate ▸ Collect Form Data… — aggregate form field responses across PDFs. */
  collectFormData: () => void;
  /** Import markups from a JSON envelope into the active doc (undoable). */
  importMarkups: () => void;
  openSettings: (section?: { group: string; sub?: string }) => void;
  /** Toggle a dockable panel's visibility. */
  togglePanel: (id: PanelId) => void;
  /** Whether a panel is currently present in the layout. */
  isPanelOpen: (id: PanelId) => boolean;
  /** Show/hide the drawing tool chest (Window ▸ Toolbar). */
  toggleTools: () => void;
  /** Whether the drawing tool chest is currently present. */
  isToolsOpen: () => boolean;
  /** Show/hide the activity bar (Window ▸ Activity Bar). */
  toggleActivityBar: () => void;
  /** Whether the activity bar is currently present. */
  isActivityBarOpen: () => boolean;
  /** Tile the open viewport panes into a preset grid. */
  applyLayout: (preset: LayoutPreset) => void;
  /** Open another viewport pane of the active document (shared markups). */
  newView: () => void;
  /** Number of open viewport panes (for enabling layout controls). */
  paneCount: () => number;
  /**
   * §497 / §499 MultiView — another pane of the active document, to the right
   * (vertical split) or below (horizontal).
   *
   * ⚠ `newView` is this with `"right"`; it kept its own name because Window ▸
   * New View is a different menu entry with a different meaning to a reader.
   */
  splitView: (direction: SplitDirection) => void;
  /** §501 — flip the current split between vertical and horizontal. */
  toggleSplit: () => void;
  /** §503 — move the active pane into the other split as a tab. */
  switchView: () => void;
  /** §505 — set all splits to equal size. */
  balanceSplits: () => void;
  /** §507 — eliminate the current split. ⚠ Panes are MOVED, never closed. */
  unsplit: () => void;
  /** True inside a detached document pop-out window (`popout-*`). */
  isPopoutWindow: boolean;
  /** Detach a document tab into its own OS window (desktop only). */
  popOutTab: (docId?: string) => void;
  /** Move a document tab from a pop-out window back into the main window. */
  reattachTab: (docId?: string) => void;
  /** Bring the main application window to the foreground. */
  focusMainWindow: () => void;
}

export const ShellContext = createContext<ShellApi | null>(null);

export function useShell(): ShellApi {
  const ctx = useContext(ShellContext);
  if (!ctx) throw new Error("useShell must be used within <ShellContext.Provider>");
  return ctx;
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { Select } from "./common/Select";
import { Toggle } from "./common/Toggle";
import { PdfJsRenderer } from "../engine/render/PdfJsRenderer";
import { MEDIA, LETTER, defaultPrintJob, type MediaSize, type PrintJob } from "../engine/print/job";
import type { BookletBinding } from "../engine/print/booklet";
import {
  BUILTIN_IMPOSITION_PRESETS,
  loadUserImpositionPresets,
  saveUserImpositionPresets,
  type ImpositionPreset,
} from "../engine/print/impositionPresets";
import { printHost, unsupportedSpoolOptions, type PrinterInfo } from "../engine/print/spool";
import { composeDocumentForPrint, describeExcluded, type PrintComposeResult } from "../engine/print/printRun";
import { useModalEscape } from "./useModalEscape";

/**
 * File ▸ Print (`Feature_list.md:62`, §H3).
 *
 * ⚠⚠ **THE PREVIEW RENDERS THE COMPOSED BYTES, NOT AN APPROXIMATION OF THEM.**
 * That is §H3.1's whole reason for composing a PDF and then spooling it: the
 * preview cannot lie about scale, page range, tiling or what a markup layer
 * contributed, because it is looking at the literal artifact that will be sent.
 * Rebuilding a "preview renderer" that draws the settings instead would give
 * back exactly the class of bug this architecture was chosen to remove.
 *
 * ⚠⚠ **A missing printer list is a DEGRADE, not a dead end.** §H3.1: *"If
 * enumeration fails, the dialog offers 'Save print-ready PDF…' rather than an
 * empty printer list — the composed artifact is useful on its own, and a dialog
 * that can only fail is worse than one that degrades."* So the Save button is
 * always there and the printer row explains itself when it is empty.
 *
 * ⚠ Scaling defaults to **Actual size**, not Fit. See `job.ts` — on a scaled
 * construction drawing, fitting silently makes every printed dimension wrong.
 */

interface Props {
  open: boolean;
  docId: string | null;
  /** Heading — "Print" for a document, "Print Set" for a Set. */
  title?: string;
  /**
   * Compose from something OTHER than the active document.
   *
   * ⚠⚠ **This is what stops Print Set being a second dialog.** A Set prints
   * through the same preview, the same printer picker, the same degrade and the
   * same 1:1 default; only the bytes come from somewhere else. A copy of this
   * dialog for Sets would be a second place for `actual` to become `fit`, and a
   * second preview to fall out of step with what actually spools.
   */
  compose?: (job: PrintJob) => Promise<PrintComposeResult>;
  /** An extra line under the preview — a Set says what it left out. */
  note?: string;
  /** 0-based, for the "Current page" option's label. */
  currentPage: number;
  /**
   * The Pages panel's selection, as logical indices — offered as a Pages mode
   * when it holds anything.
   *
   * ⚠ Passed in rather than read from the store here, so this dialog stays a
   * pure view of a job and Print Set (which supplies its own `compose`) is not
   * silently scoped by a selection that belongs to a different document.
   */
  selectedPages?: readonly number[];
  /**
   * Which Pages mode to open on — `"selected"` for §1905's **Print Pages**,
   * `"all"` for File ▸ Print.
   *
   * ⚠⚠ **Without this, Print Pages was File ▸ Print with a different label.**
   * Opening the panel's command on "All" while three sheets are highlighted is
   * `docs/TODO.md`'s F11 defect exactly — a control doing something other than
   * what its name says — and the probe caught it composing 16 sheets for a
   * 3-sheet selection. ⚠ File ▸ Print keeps "All" deliberately: it is
   * document-scoped by name, and silently narrowing it to a selection the user
   * made in another panel is the same error pointing the other way.
   */
  initialPagesMode?: PagesMode;
  pageCount: number;
  /** Disabled with this reason while the document is saving (§450). */
  busyReason?: string | null;
  onClose: () => void;
  onPrint: (job: PrintJob) => void;
  onSavePdf: (job: PrintJob) => void;
}

type ScaleMode = PrintJob["scaling"]["mode"];
/**
 * ⚠ `"selected"` mirrors `PageSelection` in `engine/print/job.ts`, whose
 * `pagesToPrint` has always had a branch for it — nothing had ever offered it
 * here, and `App.tsx` passed `selected: []` to boot.
 */
type PagesMode = "all" | "current" | "ranges" | "selected";

export function PrintDialog({
  open, docId, title, compose, note, currentPage, pageCount, selectedPages, initialPagesMode, busyReason, onClose, onPrint, onSavePdf,
}: Props) {
  const tr = useT();
  const [pagesMode, setPagesMode] = useState<PagesMode>("all");
  const selCount = selectedPages?.length ?? 0;
  /**
   * ⚠⚠ A mode that stops being available must not stay CHOSEN. The selection can
   * empty while this dialog is open — Clear page selection, or deleting the
   * selected sheets — and a job left on `"selected"` then resolves to no pages
   * and is refused, with the Pages control showing a value it no longer offers.
   */
  const effectiveMode: PagesMode = pagesMode === "selected" && !selCount ? "all" : pagesMode;

  /**
   * Adopt the caller's mode each time the dialog OPENS.
   *
   * ⚠ Keyed on `open` alone: changing it mid-session would yank the control out
   * from under someone who had just chosen a range. ⚠ And it refuses
   * `"selected"` when nothing is selected, so an entry point that asks for it
   * against an empty selection lands on All rather than on a mode that can only
   * refuse.
   */
  useEffect(() => {
    if (!open) return;
    const want = initialPagesMode ?? "all";
    setPagesMode(want === "selected" && !(selectedPages?.length ?? 0) ? "all" : want);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const [ranges, setRanges] = useState("");
  const [copies, setCopies] = useState(1);
  const [collate, setCollate] = useState(true);
  const [duplex, setDuplex] = useState<PrintJob["duplex"]>("none");
  const [scaleMode, setScaleMode] = useState<ScaleMode>("actual");
  const [media, setMedia] = useState<MediaSize>(LETTER);
  const [percent, setPercent] = useState(100);
  const [overlapPt, setOverlapPt] = useState(18);
  const [tileScalePct, setTileScalePct] = useState(100);
  const [marks, setMarks] = useState(true);
  const [bookletBinding, setBookletBinding] = useState<BookletBinding>("left");
  const [bookletFoldMarks, setBookletFoldMarks] = useState(true);
  const [nupCols, setNupCols] = useState(2);
  const [nupRows, setNupRows] = useState(2);
  const [userPresets, setUserPresets] = useState<ImpositionPreset[]>(() => loadUserImpositionPresets());
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [presetName, setPresetName] = useState("");
  const [orientation, setOrientation] = useState<PrintJob["orientation"]>("auto");
  const [centerOnSheet, setCenterOnSheet] = useState(true);
  const [markups, setMarkups] = useState(true);
  const [formFields, setFormFields] = useState(true);
  const [appendix, setAppendix] = useState(false);
  const [grayscale, setGrayscale] = useState(false);
  const [bannerText, setBannerText] = useState("");

  const [printers, setPrinters] = useState<PrinterInfo[]>([]);
  const [printerError, setPrinterError] = useState<string | null>(null);
  const [printer, setPrinter] = useState("");

  /**
   * The chosen queue's input trays, and which one is chosen.
   *
   * ⚠ `tray === ""` means **the queue's own default**, which is a real choice
   * and the one most jobs want. It is not "unset" — see `PrintTarget`.
   */
  const [trays, setTrays] = useState<string[]>([]);
  const [tray, setTray] = useState("");

  const [preview, setPreview] = useState<PrintComposeResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewPage, setPreviewPage] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const job: PrintJob = useMemo(() => {
    const base = defaultPrintJob(docId ?? "");
    return {
      ...base,
      pages: effectiveMode === "ranges" ? { ranges } : effectiveMode,
      copies, collate, duplex, orientation, centerOnSheet, grayscale,
      scaling:
        scaleMode === "fit" ? { mode: "fit", media }
        : scaleMode === "custom" ? { mode: "custom", percent }
        : scaleMode === "tile" ? { mode: "tile", media, overlapPt, marks, tileScalePct }
        : scaleMode === "booklet" ? { mode: "booklet", media, binding: bookletBinding, foldMarks: bookletFoldMarks }
        : scaleMode === "nup" ? { mode: "nup", media, cols: nupCols, rows: nupRows }
        : { mode: "actual" },
      content: {
        markups,
        hiddenLayers: false,
        formFields,
        comments: appendix ? "summary-appendix" : "none",
      },
      ...(bannerText.trim()
        ? { banner: { text: bannerText.trim(), position: "bottom-right" as const, fontSize: 8 } }
        : {}),
      /**
       * ⚠ The tray rides on the target because it belongs to the QUEUE — a
       * `savePdf` job has no tray to be wrong about. Omitted rather than sent
       * empty: `""` would reach CUPS as an option name it does not recognise,
       * and CUPS ignores those SILENTLY.
       */
      target: printer ? { printer, ...(tray ? { inputSlot: tray } : {}) } : { savePdf: "" },
    };
  }, [docId, effectiveMode, ranges, copies, collate, duplex, orientation, centerOnSheet,
      grayscale, scaleMode, media, percent, overlapPt, tileScalePct, marks, bookletBinding, bookletFoldMarks, nupCols, nupRows, markups, formFields,
      appendix, bannerText, printer, tray]);

  // Printer enumeration, once per opening. ⚠ Never throws — see `listPrinters`.
  useEffect(() => {
    if (!open) return;
    let live = true;
    void printHost.listPrinters().then((r) => {
      if (!live) return;
      setPrinters(r.printers);
      setPrinterError(r.error ?? null);
      setPrinter(r.printers.find((p) => p.isDefault)?.id ?? r.printers[0]?.id ?? "");
    });
    return () => { live = false; };
  }, [open]);

  /**
   * The chosen queue's trays, re-read whenever the queue CHANGES.
   *
   * ⚠⚠ **THE RESET IS THE LOAD-BEARING PART, NOT THE FETCH.** Tray names are
   * per-queue and there is no shared vocabulary — a plotter's "Roll 2" and an
   * office queue's "Tray2" are unrelated strings. Leaving a tray chosen while
   * the printer moves under it sends the OLD queue's name to the NEW one, and
   * CUPS ignores an option name it does not recognise **without an error**: the
   * job prints from the default tray and every surface in this app, including
   * this dialog, still says the drafter's choice was honoured.
   *
   * ⚠ So `setTrays([])`/`setTray("")` run FIRST, unconditionally, before the
   * await — not in the `.then`. A slow queue must never leave the previous
   * queue's list on screen and selectable.
   *
   * ⚠ `live` guards a stale response overwriting a newer one, as the compose
   * effect does; two quick printer changes are not ordered.
   *
   * ⚠ Pre-selecting the default is deliberate and `print/mod.rs` records what
   * omitting it cost the sibling that shipped first: the picker listed every
   * slot and pre-selected none, so *"absent means the queue's default"* was
   * true and invisible, and a drafter had to choose a tray they did not need in
   * order to find out what would otherwise happen.
   */
  useEffect(() => {
    setTrays([]);
    setTray("");
    if (!open || !printer) return;
    let live = true;
    void Promise.all([printHost.listInputSlots(printer), printHost.defaultInputSlot(printer)])
      .then(([slots, fallback]) => {
        if (!live) return;
        setTrays(slots);
        // ⚠ Only a default the queue actually OFFERS. A `*`-marked name absent
        // from the list would select a value the Select cannot render.
        setTray(fallback && slots.includes(fallback) ? fallback : "");
      });
    return () => { live = false; };
  }, [open, printer]);

  /**
   * Compose, debounced.
   *
   * ⚠ Debounced because composing a 90-sheet set is real work and the settings
   * change on every keystroke in the range box. ⚠ `live` guards a stale
   * response overwriting a newer one — the composes are not ordered.
   */
  useEffect(() => {
    if (!open || (!docId && !compose)) return;
    let live = true;
    setPreviewing(true);
    const t = setTimeout(() => {
      (compose ? compose(job) : composeDocumentForPrint(docId!, job, { current: currentPage, selected: selectedPages ?? [] }))
        .then((r) => {
          if (!live) return;
          setPreview(r);
          setPreviewError(null);
          setPreviewPage((p) => Math.min(p, Math.max(0, r.sheets - 1)));
        })
        .catch((e: unknown) => {
          if (!live) return;
          setPreview(null);
          // ⚠ The message, verbatim. An empty selection says exactly which
          // range matched nothing; "preview failed" would send the user
          // hunting.
          setPreviewError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => { if (live) setPreviewing(false); });
    }, 250);
    return () => { live = false; clearTimeout(t); };
    // ⚠ `selectedPages` is a dependency: the preview must re-compose when the
    // selection changes, or a job on "Selected pages" would SHOW the old sheets
    // while spooling the new ones — and this dialog's contract is that the
    // preview is the literal bytes and cannot lie about range.
  }, [open, docId, job, currentPage, compose, selectedPages]);

  // Raster the composed bytes onto the preview canvas.
  useEffect(() => {
    if (!open || !preview) return;
    let live = true;
    const renderer = new PdfJsRenderer();
    void (async () => {
      try {
        const buf = preview.bytes.buffer.slice(
          preview.bytes.byteOffset, preview.bytes.byteOffset + preview.bytes.byteLength,
        ) as ArrayBuffer;
        await renderer.load(buf);
        if (!live) return;
        const page = await renderer.renderPage(Math.min(previewPage, renderer.pageCount() - 1), 1, 0, { maxDim: 900 });
        const cv = canvasRef.current;
        if (!live || !cv) return;
        const ctx = cv.getContext("2d");
        if (!ctx) return;
        // ⚠ `renderScale` is device pixels per point and is ABSENT for 1 — the
        // bitmap is `width × renderScale` px, not `width` px.
        const px = page.renderScale ?? 1;
        const w = page.width * px;
        const h = page.height * px;
        cv.width = w;
        cv.height = h;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(page.bitmap, 0, 0, w, h);
      } catch {
        // A preview that cannot raster is not a print that cannot run — the
        // bytes are still composed and still spoolable.
      }
    })();
    return () => { live = false; };
  }, [open, preview, previewPage]);

  const submitPrint = useCallback(() => {
    if (!printer || busyReason) return;
    onPrint(job);
    onClose();
  }, [printer, busyReason, job, onPrint, onClose]);

  useModalEscape(open, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  if (!open) return null;

  const ignored = unsupportedSpoolOptions(job);
  const excludedNote = preview ? describeExcluded(preview.excluded) : undefined;
  const sheetLabel = preview
    ? `${preview.sheets} sheet${preview.sheets === 1 ? "" : "s"}` +
      (preview.tiled ? ` from ${preview.sourcePages} page${preview.sourcePages === 1 ? "" : "s"}` : "")
    : "—";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal modal-wide"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={title ?? tr("dlg.print.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{title ?? tr("dlg.print.title")}</strong>
        </header>
        <div className="modal-body print-body">
          <div className="print-settings">
            <label className="frow">
              <span>Printer</span>
              <Select<string>
                value={printer}
                ariaLabel="Printer"
                onChange={setPrinter}
                options={
                  printers.length
                    ? printers.map((p) => ({ value: p.id, label: p.isDefault ? `${p.name} (default)` : p.name }))
                    : [{ value: "", label: "No printer available" }]
                }
              />
            </label>
            {printerError && (
              // ⚠ The degrade, said plainly. Not an error state — the composed
              // PDF is useful on its own and Save is right there.
              <p className="hint">{printerError} You can still save a print-ready PDF.</p>
            )}

            {/*
              ⚠⚠ **RENDERED ONLY WHEN THE QUEUE OFFERS A CHOICE, and that is the
              degrade rather than a shortcut.** `printer_input_slots` answers an
              empty list for no CUPS, an unreadable queue, a queue with a single
              tray, and for Windows (whose `print` verb takes no options at
              all). Every one of those still PRINTS, from the queue's default —
              so the row is absent, not disabled-with-an-excuse, and never
              blocks the job. `print/mod.rs`: *"A tray picker that could take
              the whole plot surface down would be a worse feature than no tray
              picker."*
            */}
            {trays.length > 0 && (
              <label className="frow">
                <span>Paper source</span>
                <Select<string>
                  value={tray}
                  ariaLabel="Paper source"
                  onChange={setTray}
                  options={[
                    // ⚠ First, and it is the one that sends NOTHING. Absent is
                    // a choice — the queue's own default — and a picker that
                    // cannot express it forces a drafter to name a tray in
                    // order to get the behaviour they already had.
                    { value: "", label: "Printer default" },
                    ...trays.map((t) => ({ value: t, label: t })),
                  ]}
                />
              </label>
            )}

            {/* ⚠ Hidden for a pre-collated source. A Set has already chosen its
                sheets; a page range on top would index into the collated stack
                rather than into any sheet the user can name. */}
            {!compose && (
            <label className="frow">
              <span>Pages</span>
              <Select<PagesMode>
                value={effectiveMode}
                ariaLabel="Pages to print"
                onChange={setPagesMode}
                options={[
                  { value: "all", label: `All (${pageCount})` },
                  { value: "current", label: `Current page (${currentPage + 1})` },
                  // ⚠ Offered ONLY when something is selected. An always-present
                  // "Selected pages (0)" is a mode that refuses every time it is
                  // chosen, and `pagesToPrint` correctly returns nothing for it —
                  // which would read as printing being broken.
                  ...(selCount
                    ? [{ value: "selected" as const, label: `Selected pages (${selCount})` }]
                    : []),
                  { value: "ranges", label: "Range…" },
                ]}
              />
            </label>
            )}
            {!compose && effectiveMode === "ranges" && (
              <label className="frow">
                <span>Range</span>
                <input
                  type="text"
                  value={ranges}
                  placeholder="1-3, 7, 12-"
                  aria-label="Page range"
                  onChange={(e) => setRanges(e.target.value)}
                />
              </label>
            )}

            <div className="frow" data-testid="print-imposition-preset">
              <span>Preset</span>
              <div className="dlg-row-inline--wrap">
                <Select<string>
                  value={selectedPresetId}
                  ariaLabel="Imposition preset"
                  onChange={(id) => {
                    setSelectedPresetId(id);
                    const found = [...BUILTIN_IMPOSITION_PRESETS, ...userPresets].find((p) => p.id === id);
                    if (!found) return;
                    setScaleMode(found.mode);
                    if (found.cols) setNupCols(found.cols);
                    if (found.rows) setNupRows(found.rows);
                    if (found.binding) setBookletBinding(found.binding);
                    if (found.mediaName) {
                      const m = MEDIA.find((x) => x.name === found.mediaName);
                      if (m) setMedia(m);
                    }
                  }}
                  options={[
                    { value: "", label: "(None — manual)" },
                    ...BUILTIN_IMPOSITION_PRESETS.map((p) => ({ value: p.id, label: p.name })),
                    ...userPresets.map((p) => ({ value: p.id, label: `${p.name} (saved)` })),
                  ]}
                />
                <input
                  type="text"
                  className="pnl-inp"
                  placeholder="Preset name…"
                  aria-label="New imposition preset name"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                />
                <button
                  type="button"
                  className="tool"
                  disabled={!presetName.trim()}
                  onClick={() => {
                    const next: ImpositionPreset = {
                      id: `usr-${Date.now().toString(36)}`,
                      name: presetName.trim(),
                      mode: scaleMode === "custom" ? "fit" : scaleMode,
                      cols: nupCols,
                      rows: nupRows,
                      binding: bookletBinding,
                      mediaName: media.name,
                    };
                    const updated = [...userPresets, next];
                    setUserPresets(updated);
                    saveUserImpositionPresets(updated);
                    setSelectedPresetId(next.id);
                    setPresetName("");
                  }}
                >
                  Save
                </button>
                {userPresets.some((p) => p.id === selectedPresetId) && (
                  <button
                    type="button"
                    className="tool"
                    onClick={() => {
                      const updated = userPresets.filter((p) => p.id !== selectedPresetId);
                      setUserPresets(updated);
                      saveUserImpositionPresets(updated);
                      setSelectedPresetId("");
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            </div>

            <label className="frow">
              <span>Scaling</span>
              <Select<ScaleMode>
                value={scaleMode}
                ariaLabel="Scaling"
                onChange={setScaleMode}
                options={[
                  { value: "actual", label: "Actual size (1:1)" },
                  { value: "fit", label: "Fit to sheet" },
                  { value: "custom", label: "Custom %" },
                  { value: "tile", label: "Tile large sheet" },
                  { value: "booklet", label: "Booklet (2-up Saddle Stitch)" },
                  { value: "nup", label: "N-up Grid" },
                ]}
              />
            </label>
            {scaleMode === "actual" && (
              // ⚠ Said out loud, because it is the reason this is the default
              // and the reason a user should think before changing it.
              <p className="hint">Prints at true scale — a scale bar or dimension measures correctly.</p>
            )}
            {(scaleMode === "fit" || scaleMode === "tile" || scaleMode === "booklet" || scaleMode === "nup") && (
              <label className="frow">
                <span>Sheet</span>
                <Select<string>
                  value={media.name}
                  ariaLabel="Sheet size"
                  onChange={(name) => setMedia(MEDIA.find((m) => m.name === name) ?? LETTER)}
                  options={MEDIA.map((m) => ({ value: m.name, label: m.name }))}
                />
              </label>
            )}
            {scaleMode === "custom" && (
              <label className="frow">
                <span>Percent</span>
                <input
                  type="number" min={1} max={1000} value={percent}
                  aria-label="Scale percent"
                  onChange={(e) => setPercent(Number(e.target.value) || 100)}
                />
              </label>
            )}
            {scaleMode === "tile" && (
              <>
                <label className="frow">
                  <span>Tile scale (%)</span>
                  <input
                    type="number" min={25} max={400} value={tileScalePct}
                    aria-label="Tile scale percent"
                    data-testid="print-tile-scale"
                    onChange={(e) => setTileScalePct(Math.max(25, Math.min(400, Number(e.target.value) || 100)))}
                  />
                </label>
                <label className="frow">
                  <span>Overlap (pt)</span>
                  <input
                    type="number" min={0} max={144} value={overlapPt}
                    aria-label="Tile overlap in points"
                    onChange={(e) => setOverlapPt(Math.max(0, Number(e.target.value) || 0))}
                  />
                </label>
                <Toggle label="Cut marks" checked={marks} onChange={setMarks} />
                <p className="hint">Tiles default to 100% (1:1) and overlap so seams can be trimmed and taped.</p>
              </>
            )}
            {scaleMode === "booklet" && (
              <>
                <label className="frow">
                  <span>Binding</span>
                  <Select<BookletBinding>
                    value={bookletBinding}
                    ariaLabel="Booklet binding edge"
                    onChange={setBookletBinding}
                    options={[
                      { value: "left", label: "Left edge (LTR)" },
                      { value: "right", label: "Right edge (RTL)" },
                    ]}
                  />
                </label>
                <Toggle label="Fold marks" checked={bookletFoldMarks} onChange={setBookletFoldMarks} />
                <p className="hint">Imposes pages as 2-up landscape saddle-stitch spreads padded to a multiple of 4.</p>
              </>
            )}
            {scaleMode === "nup" && (
              <>
                <label className="frow">
                  <span>Columns</span>
                  <input
                    type="number"
                    min={1}
                    max={4}
                    aria-label="N-up columns"
                    value={nupCols}
                    onChange={(e) => setNupCols(Math.max(1, Math.min(4, Number(e.target.value) || 2)))}
                  />
                </label>
                <label className="frow">
                  <span>Rows</span>
                  <input
                    type="number"
                    min={1}
                    max={4}
                    aria-label="N-up rows"
                    value={nupRows}
                    onChange={(e) => setNupRows(Math.max(1, Math.min(4, Number(e.target.value) || 2)))}
                  />
                </label>
                <p className="hint">Arranges {nupCols * nupRows} pages per sheet in a {nupCols}×{nupRows} grid.</p>
              </>
            )}

            <label className="frow">
              <span>Orientation</span>
              <Select<PrintJob["orientation"]>
                value={orientation}
                ariaLabel="Orientation"
                onChange={setOrientation}
                options={[
                  { value: "auto", label: "Auto" },
                  { value: "portrait", label: "Portrait" },
                  { value: "landscape", label: "Landscape" },
                ]}
              />
            </label>

            <label className="frow">
              <span>Copies</span>
              <input
                type="number" min={1} max={999} value={copies}
                aria-label="Copies"
                onChange={(e) => setCopies(Math.max(1, Number(e.target.value) || 1))}
              />
            </label>
            {copies > 1 && <Toggle label="Collate" checked={collate} onChange={setCollate} />}

            <label className="frow">
              <span>Double-sided</span>
              <Select<PrintJob["duplex"]>
                value={duplex}
                ariaLabel="Double-sided"
                onChange={setDuplex}
                options={[
                  { value: "none", label: "Off" },
                  { value: "long", label: "Flip on long edge" },
                  { value: "short", label: "Flip on short edge" },
                ]}
              />
            </label>

            {/* ⚠ Switches throughout, not raw checkboxes. `Toggle` draws a
                distinction between "include this" and "this mode is on", but a
                dialog that mixes native checkboxes with switches reads as
                unfinished — and a native checkbox in this theme is a bare
                square beside a drawn switch. One control type, one look. */}
            <Toggle label="Print markups" checked={markups} onChange={setMarkups} />
            <Toggle label="Print form fields" checked={formFields} onChange={setFormFields} />
            <Toggle label="Append markup summary" checked={appendix} onChange={setAppendix} />
            <Toggle label="Center on sheet" checked={centerOnSheet} onChange={setCenterOnSheet} />
            <Toggle label="Grayscale" checked={grayscale} onChange={setGrayscale} />

            <label className="frow">
              <span>Banner</span>
              <input
                type="text" value={bannerText} placeholder="e.g. NOT FOR CONSTRUCTION"
                aria-label="Banner text"
                onChange={(e) => setBannerText(e.target.value)}
              />
            </label>

            {ignored.length > 0 && (
              // ⚠⚠ Said BEFORE the job is sent. A user who believes they printed
              // three collated double-sided copies and did not has been misled,
              // not merely limited.
              <p className="hint warn">
                This platform ignores: {ignored.join(", ")}.
              </p>
            )}
            {excludedNote && <p className="hint warn">{excludedNote}</p>}
            {note && <p className="hint">{note}</p>}
          </div>

          <div className="print-preview">
            <div className="print-preview-head">
              <span>{previewing ? "Composing…" : sheetLabel}</span>
              {preview && preview.sheets > 1 && (
                <span className="print-preview-nav">
                  <button
                    className="tool" aria-label="Previous sheet" disabled={previewPage === 0}
                    onClick={() => setPreviewPage((p) => Math.max(0, p - 1))}
                  >‹</button>
                  <span>{previewPage + 1} / {preview.sheets}</span>
                  <button
                    className="tool" aria-label="Next sheet" disabled={previewPage >= preview.sheets - 1}
                    onClick={() => setPreviewPage((p) => Math.min(preview.sheets - 1, p + 1))}
                  >›</button>
                </span>
              )}
            </div>
            {previewError
              ? <p className="hint warn">{previewError}</p>
              : <canvas ref={canvasRef} className="print-preview-canvas" aria-label="Print preview" />}
          </div>
        </div>
        <footer className="modal-foot">
          {busyReason && <span className="hint">{busyReason}</span>}
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button
            className="tool"
            onClick={() => { onSavePdf(job); onClose(); }}
            disabled={!!previewError || !preview}
          >
            Save print-ready PDF…
          </button>
          <button
            className="btn"
            onClick={submitPrint}
            disabled={!printer || !!busyReason || !!previewError || !preview}
            title={busyReason ?? (printer ? undefined : "No printer available")}
          >
            Print
          </button>
        </footer>
      </div>
    </div>
  );
}

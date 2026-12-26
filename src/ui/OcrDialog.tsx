import { useEffect, useMemo, useState } from "react";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";
import { estimateOcr } from "../engine/ocr/pipeline";
import {
  DEFAULT_OCR_DPI,
  OCR_DPI_CHOICES,
  defaultOcrLanguage,
  ocrBlockedReason,
  ocrConfirmation,
  ocrPages,
  pickPreviewPage,
  worstEffectiveDpi,
  type OcrPreviewResult,
  type SheetSize,
} from "./ocrDialogModel";

/**
 * §H4d — Document ▸ Recognise Text (OCR)…
 *
 * ## ⚠⚠ WHAT SHIPPED WITHOUT THIS, AND WHY IT WAS THE GAP
 *
 * On 2026-09-09 the menu item reached `pipeline.ts` directly: it OCR'd the
 * WHOLE document, in English, at one fixed resolution, with no confirmation.
 * On an 86-sheet bid set that is a long run which **changes the file**, started
 * by a single click, with nothing on screen saying how big it was. §H4d
 * specifies five controls; none existed, and `ROADMAP.md` said OCR shipped.
 *
 * ▶ The owner's ordering, taken at that close: **page range and a confirmation
 * naming the page count first**, then language, DPI, deskew-first, and single-page
 * non-destructive preview.
 *
 * ## ⚠⚠⚠ THE DIALOG OPENS EVEN WHEN OCR CANNOT RUN, AND THAT IS THE DESIGN
 *
 * `commands.ts` says of `ocrEngine()`: *"Never throws for 'unavailable':
 * absence is an answer a dialog has to render."* `mod.rs` distinguishes three
 * unavailable states, and the earlier door threw all three away into one
 * `setError` before any dialog existed. So the engine's own sentence is
 * rendered here with the button disabled, rather than the door refusing to
 * open. ⚠ It is also the only reason this component is reachable in the browser
 * preview at all, which is what makes `probe-ocrdialog.mjs` possible — rule 81.
 *
 * ## ⚠ Every number on it is derived in `ocrDialogModel.ts`
 *
 * Not for tidiness: the unit suite does not render and a probe cannot check
 * arithmetic. Anything computed inside this JSX would be checkable by neither.
 */

export interface OcrDialogProps {
  open: boolean;
  pageCount: number;
  /** The selected pages' sizes in points, for the resolution figure. */
  sheets: readonly SheetSize[];
  /** `OcrEngineReport.available`. */
  engineAvailable: boolean;
  /** `OcrEngineReport.reason` — rendered verbatim when unavailable. */
  engineReason: string | null;
  /** `OcrEngineReport.languages`. */
  languages: readonly string[];
  /** `OcrEngineReport.version`, shown so a bug report can name it. */
  engineVersion: string | null;
  /**
   * §H4d's `ocr.estimate` input: trimmed extractable characters per page.
   *
   * ⚠⚠ **A page that is ABSENT from this map is one whose text could not be
   * read, and it must not be read as zero.** Zero means "scanned, and OCR would
   * recognise it" — the opposite of "we could not tell". The confirmation says
   * so rather than promising a run over pages nobody measured.
   */
  textChars: ReadonlyMap<number, number>;
  onClose: () => void;
  onRun: (o: { pages: number[]; lang: string; dpi: number; deskew: boolean; exportPdfA?: boolean }) => void;
  onPreview?: (o: { page: number; lang: string; dpi: number; deskew: boolean }) => Promise<OcrPreviewResult>;
}

export function OcrDialog({
  open,
  pageCount,
  sheets,
  engineAvailable,
  engineReason,
  languages,
  engineVersion,
  textChars,
  onClose,
  onRun,
  onPreview,
}: OcrDialogProps) {
  const tr = useT();
  const [range, setRange] = useState("");
  const [lang, setLang] = useState("");
  const [dpi, setDpi] = useState<number>(DEFAULT_OCR_DPI);
  const [deskew, setDeskew] = useState(true);
  const [exportPdfA, setExportPdfA] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewResult, setPreviewResult] = useState<OcrPreviewResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  /**
   * ⚠⚠ **RESET ON OPEN, and the reason is `SecurityDialog`'s.** That dialog
   * clears its fields in an effect keyed on `open` because document B was once
   * protected with document A's password. The same shape applies: a range typed
   * against a 12-page scan, left in state, and re-used on an 86-sheet set names
   * entirely different sheets — and the confirmation would say "12 pages" about
   * pages nobody chose.
   *
   * ⚠ The language default depends on the engine report, which arrives with the
   * open, so it is seeded here rather than in `useState`.
   */
  useEffect(() => {
    if (!open) return;
    setRange("");
    setDpi(DEFAULT_OCR_DPI);
    setDeskew(true);
    setExportPdfA(false);
    setLang(defaultOcrLanguage(languages));
    // ⚠ `languages` is a fresh array each render; keyed on its CONTENT so a
    // re-render does not wipe a language the user just chose.
  }, [open, languages.join(",")]);

  const pages = useMemo(() => ocrPages(range, pageCount), [range, pageCount]);
  const selectedSheets = useMemo(() => {
    const wanted = new Set(pages);
    return sheets.filter((s) => wanted.has(s.page));
  }, [pages, sheets]);
  const worst = useMemo(() => worstEffectiveDpi(dpi, selectedSheets), [dpi, selectedSheets]);
  /**
   * §H4d's estimate, over the SELECTED pages only, recomputed as the range is
   * typed. ⚠ The measuring already happened at the door; this is arithmetic over
   * counts, so it costs nothing per keystroke.
   */
  const estimate = useMemo(() => {
    const counts = pages
      .filter((p) => textChars.has(p))
      .map((p) => ({ page: p, chars: textChars.get(p) as number }));
    return estimateOcr(counts);
  }, [pages, textChars]);
  const blocked = ocrBlockedReason({ pageCount, pages, engineAvailable, engineReason, languages, estimate });
  const previewPage = useMemo(() => pickPreviewPage(pages, estimate), [pages, estimate]);

  useEffect(() => {
    setPreviewResult(null);
    setPreviewError(null);
    setPreviewBusy(false);
  }, [open, range, lang, dpi, deskew]);

  if (!open) return null;

  const submit = () => {
    if (blocked) return;
    onRun({ pages, lang, dpi, deskew, exportPdfA });
    onClose();
  };

  const runPreview = async () => {
    if (!onPreview || previewPage === null || previewBusy || !engineAvailable || languages.length === 0) return;
    setPreviewBusy(true);
    setPreviewError(null);
    setPreviewResult(null);
    try {
      const res = await onPreview({ page: previewPage, lang, dpi, deskew });
      setPreviewResult(res);
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : String(e));
    } finally {
      setPreviewBusy(false);
    }
  };

  useModalEscape(open, onClose);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") submit();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={tr("dlg.ocr.title")} onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <header className="modal-head">
          <strong>{tr("dlg.ocr.title")}</strong>
        </header>
        <div className="modal-body">
          {/* ⚠⚠ SCOPE FIRST. The owner's ordering — the count is what decides
              whether to press the button, so nothing precedes it. */}
          <label className="frow">
            <span>Pages</span>
            <input
              type="text"
              autoFocus
              data-testid="ocr-range"
              placeholder={`e.g. 1-3, 5 (blank: all ${pageCount})`}
              value={range}
              onChange={(e) => setRange(e.target.value)}
            />
          </label>
          <p className="hint" data-testid="ocr-confirm">
            {ocrConfirmation(pages, pageCount, estimate)}
          </p>

          <label className="frow">
            <span>Language</span>
            <select
              data-testid="ocr-lang"
              value={lang}
              disabled={languages.length === 0}
              onChange={(e) => setLang(e.target.value)}
            >
              {languages.length === 0 ? (
                <option value="">Unavailable</option>
              ) : (
                languages.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))
              )}
            </select>
          </label>

          <label className="frow">
            <span>Resolution</span>
            <select data-testid="ocr-dpi" value={dpi} onChange={(e) => setDpi(Number(e.target.value))}>
              {OCR_DPI_CHOICES.map((d) => (
                <option key={d} value={d}>
                  {d} DPI
                </option>
              ))}
            </select>
          </label>
          {/*
            ⚠⚠⚠ THE DISCLOSURE THIS DIALOG EXISTS TO MAKE. The raster is capped
            on PIXELS, so a big sheet cannot reach the chosen figure however it
            is set — measured, an ARCH-E sheet lands on 146 DPI for every option
            offered above. Without this line the control looks like it works and
            silently does nothing on exactly the drawings OCR is for.
          */}
          <p className="hint" data-testid="ocr-dpi-note">
            {worst === null
              ? "The pages' sizes are not known yet, so the resolution cannot be predicted."
              : worst.clamped
                ? `The largest selected sheet (page ${worst.page + 1}) will be recognized at about ` +
                  `${worst.dpi} DPI — a page raster is capped in pixels, so a big sheet cannot reach ${dpi}.`
                : `Every selected page will be recognized at ${worst.dpi} DPI.`}
          </p>

          <label className="frow">
            <span>Straighten scanned pages first</span>
            <input
              type="checkbox"
              data-testid="ocr-deskew"
              checked={deskew}
              onChange={(e) => setDeskew(e.target.checked)}
            />
          </label>
          <label className="frow">
            <span>Also save PDF/A-2b archival copy</span>
            <input
              type="checkbox"
              data-testid="ocr-export-pdfa"
              checked={exportPdfA}
              onChange={(e) => setExportPdfA(e.target.checked)}
            />
          </label>
          {/* ⚠ Says what it does NOT do. §H4a's report writes nothing on
              purpose; straightening a page would replace it with a raster and
              flatten a vector sheet. This rotates only the image handed to the
              engine. */}
          <p className="hint">
            Straightening is applied to the image sent to the engine, not to the page — the document’s
            drawing is not rotated or rasterized.
          </p>

          {blocked && (
            <p className="hint warn" data-testid="ocr-blocked">
              {blocked}
            </p>
          )}
          {engineAvailable && engineVersion && (
            <p className="hint" data-testid="ocr-engine">
              Engine: {engineVersion}
            </p>
          )}
          {previewError && (
            <p className="hint warn" data-testid="ocr-preview-result">
              Preview failed: {previewError}
            </p>
          )}
          {previewResult && (
            <div className="hint" data-testid="ocr-preview-result">
              {previewResult.skippedReason ? (
                <p className="warn" style={{ margin: 0 }}>
                  {previewResult.skippedReason}
                </p>
              ) : (
                <>
                  <strong>
                    Preview — Page {previewResult.page + 1} ({previewResult.effectiveDpi} DPI, {previewResult.words}{" "}
                    word{previewResult.words === 1 ? "" : "s"} recognized, document unchanged):
                  </strong>
                  <pre
                    style={{
                      margin: "6px 0 0",
                      padding: "6px 8px",
                      maxHeight: 120,
                      overflowY: "auto",
                      whiteSpace: "pre-wrap",
                      background: "var(--bg-elev)",
                      borderRadius: 4,
                      fontSize: "12px",
                    }}
                  >
                    {previewResult.sampleText || "(No legible words were recognized at this resolution.)"}
                  </pre>
                </>
              )}
            </div>
          )}
        </div>
        <footer className="modal-foot">
          {onPreview && (
            <button
              type="button"
              className="tool"
              data-testid="ocr-preview-btn"
              disabled={!engineAvailable || languages.length === 0 || previewPage === null || previewBusy}
              title={
                !engineAvailable
                  ? (engineReason ?? "OCR is not available in this build.")
                  : previewPage === null
                    ? "Select a page range first"
                    : "Run non-destructive OCR on one representative page"
              }
              onClick={() => void runPreview()}
            >
              {previewBusy
                ? "Previewing…"
                : previewPage !== null
                  ? `Preview page ${previewPage + 1}`
                  : "Preview"}
            </button>
          )}
          <span className="spacer" />
          <button className="tool" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" data-testid="ocr-run" onClick={submit} disabled={!!blocked} title={blocked ?? undefined}>
            Recognize
          </button>
        </footer>
      </div>
    </div>
  );
}

/**
 * §H4d controls shipped: page range with live candidate estimate, language,
 * effective-DPI disclosure, raster-only deskew-first, and non-destructive
 * single-page preview (`onPreview`).
 */

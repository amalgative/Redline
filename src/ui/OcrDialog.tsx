import { useEffect, useMemo, useState } from "react";
import { estimateOcr } from "../engine/ocr/pipeline";
import {
  DEFAULT_OCR_DPI,
  OCR_DPI_CHOICES,
  defaultOcrLanguage,
  ocrBlockedReason,
  ocrConfirmation,
  ocrPages,
  worstEffectiveDpi,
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
 * naming the page count first**, then language, then DPI and deskew-first.
 * Preview is the one deliberately not built — see the note at the foot.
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
  onRun: (o: { pages: number[]; lang: string; dpi: number; deskew: boolean }) => void;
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
}: OcrDialogProps) {
  const [range, setRange] = useState("");
  const [lang, setLang] = useState("");
  const [dpi, setDpi] = useState<number>(DEFAULT_OCR_DPI);
  const [deskew, setDeskew] = useState(true);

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

  if (!open) return null;

  const submit = () => {
    if (blocked) return;
    onRun({ pages, lang, dpi, deskew });
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") submit();
    else if (e.key === "Escape") onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <header className="modal-head">
          <strong>Recognise Text (OCR)</strong>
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
              {languages.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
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
                ? `The largest selected sheet (page ${worst.page + 1}) will be recognised at about ` +
                  `${worst.dpi} DPI — a page raster is capped in pixels, so a big sheet cannot reach ${dpi}.`
                : `Every selected page will be recognised at ${worst.dpi} DPI.`}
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
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>
            Cancel
          </button>
          <button className="btn" data-testid="ocr-run" onClick={submit} disabled={!!blocked}>
            Recognise
          </button>
        </footer>
      </div>
    </div>
  );
}

/**
 * ## ⚠ §H4d's fifth control is NOT here, and that is stated rather than hidden
 *
 * **Preview.** §H4d lists `language, DPI, page range, deskew-first, preview`.
 * The first four ship; a preview does not. It is not a layout problem: a useful
 * one would have to raster a sheet at the chosen resolution, straighten it and
 * recognise it — the whole per-page pipeline — to show anything a person could
 * judge, and doing that for one page inside a modal is the run, not a preview
 * of it.
 *
 * ✅ **`ocr.estimate` SHIPPED 2026-09-10** — §H4d's read action, *"pages lacking
 * text"* — and the confirmation now leads with the number of pages anything
 * actually happens to. It was the cheaper of the two gaps and the one that
 * informed the decision: 50 sheets of which 40 are refused used to read
 * "50 pages will be recognised", which was true of nothing.
 *
 * ⚠ The remaining gap is recorded in `ROADMAP.md` and `spec_hard.md` §H4d-ii
 * rather than left for a reader to notice, because the last time this feature
 * was written up as complete the missing half was the whole dialog.
 */

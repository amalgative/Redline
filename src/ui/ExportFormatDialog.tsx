import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { parsePageRange } from "../engine/export/pageOps";
import { Select } from "./common/Select";
import { Toggle } from "./common/Toggle";
import { RASTER_FORMATS } from "../engine/export/rasterEncode";
import { describeRasterExport, exportPagesAsImages } from "../engine/export/exportRaster";
import { describeTextExport, exportPagesAsText } from "../engine/export/exportText";
import { pickSaveAnyFile, pickSaveDirectory, writeFileBytes, writeTextFile } from "../ipc/commands";
import { useCalibrationStore } from "../state/calibrationStore";
import { EMPTY_SCENE, useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import { useSpacesStore } from "../state/spacesStore";
import { joinPath } from "./common/fileDialogModel";
import { useModalEscape } from "./useModalEscape";

/**
 * File ▸ Export ▸ Image / Text (Feature_list.md F13).
 *
 * ⚠ **One dialog, opened preset by format** — the pattern Print Pages
 * established: two menu items that differ only in what they start on, rather
 * than two dialogs that start identical and drift. `PrintDialog`'s own note
 * says a copy is a second place for a default to go wrong.
 *
 * ⚠⚠ **Images write one file per SHEET; text writes one file.** That is not a
 * detail — it decides which picker to open, and a user who chose a filename and
 * got twelve of them would rightly call it broken. The dialog says which before
 * the picker appears.
 *
 * ⚠ PDF/A is deliberately NOT here. It is a conformance format (colour
 * profiles, full font embedding, a validator to prove it) and shares nothing
 * with these two but a menu; it stays `soon()`.
 */

interface Props {
  open: boolean;
  docId: string | null;
  docName: string;
  pageCount: number;
  /** Which format to open on — the menu item decides. */
  initialFormat?: ExportFormat;
  /**
   * Page range to open with, e.g. `"2-4"`. Empty ⇒ every page.
   *
   * ⚠ §1901's **Export Pages** opens the same dialog scoped to the Pages
   * panel's selection — one dialog, two entry points, the way Print Pages does
   * it. File ▸ Export stays document-wide by name.
   */
  initialRange?: string;
  onClose: () => void;
  onDone: (message: string) => void;
  onError: (message: string) => void;
}

export type ExportFormat = "png" | "jpg" | "txt" | "html" | "docx" | "pptx" | "xlsx";

const isImage = (f: ExportFormat) => f === "png" || f === "jpg";
const isRendered = (f: ExportFormat, includeDocxImages = false) =>
  isImage(f) || f === "pptx" || (f === "docx" && includeDocxImages);

export function ExportFormatDialog({
  open, docId, docName, pageCount, initialFormat, initialRange, onClose, onDone, onError,
}: Props) {
  const tr = useT();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [format, setFormat] = useState<ExportFormat>(initialFormat ?? "png");
  const [range, setRange] = useState("");
  const [includeMarkups, setIncludeMarkups] = useState(true);
  const [includeDocxImages, setIncludeDocxImages] = useState(false);
  const [includeDocxTables, setIncludeDocxTables] = useState(true);
  const [includeDocxMarkups, setIncludeDocxMarkups] = useState(true);
  const [includePptxCover, setIncludePptxCover] = useState(true);
  const [includePptxNotes, setIncludePptxNotes] = useState(true);
  const [includePptxSummary, setIncludePptxSummary] = useState(true);
  const [pptxAspect, setPptxAspect] = useState<"16:9" | "4:3">("16:9");
  const [includeXlsxSchedules, setIncludeXlsxSchedules] = useState(false);
  const [scale, setScale] = useState(2);
  const [quality, setQuality] = useState(0.9);
  const [busy, setBusy] = useState(false);

  useModalEscape(open && !busy, onClose, { capture: true });

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => dialogRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  /**
   * Adopt the caller's format each time the dialog OPENS.
   *
   * ⚠⚠ **`useState(initialFormat)` reads it only on FIRST MOUNT**, and this
   * dialog stays mounted with `open` toggling — so File ▸ Export ▸ Text opened
   * on whatever the previous export had used. Measured: the probe asked for
   * Text and got `multipage-5.png`. The Print dialog has the same shape and the
   * same fix; I did not carry it across, and the bytes-oracle is what caught it.
   *
   * ⚠ Keyed on `open` alone — changing it mid-session would yank the control
   * out from under someone who had just chosen a different format.
   */
  useEffect(() => {
    if (!open) return;
    if (initialFormat) setFormat(initialFormat);
    // ⚠ Set unconditionally, including to "" — Export Pages with nothing
    // selected means the whole document, and carrying the LAST export's range
    // over would silently narrow it.
    setRange(initialRange ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Blank range = every page. ⚠ Export defaults to ALL, unlike Print, which
  // defaults to the current page: exporting is an archival act on a document,
  // printing is usually the sheet in front of you.
  const indices = useMemo(() => {
    const text = range.trim();
    if (!text) return Array.from({ length: pageCount }, (_, i) => i);
    return parsePageRange(text, pageCount);
  }, [range, pageCount]);

  if (!open) return null;

  const img = isImage(format);
  const rendered = isRendered(format, includeDocxImages);
  const valid = (format === "xlsx" || indices.length > 0) && !!docId;

  const run = async () => {
    if (!valid || !docId || busy) return;
    setBusy(true);
    try {
      const stem = docName.replace(/\.[a-z0-9]+$/i, "") || "document";
      if (img) {
        const mime = format === "jpg" ? "image/jpeg" : "image/png";
        const r = await exportPagesAsImages(docId, indices, {
          mime, scale, quality, includeMarkups, baseName: docName,
        });
        if (!r.files.length) {
          /*
           * ⚠ A refusal, never a silent success — the rule `batch/cropNote` and
           * `page.setup` both follow.
           *
           * ⚠⚠ **NOT REACHABLE FROM THE UI, AND THAT IS RECORDED RATHER THAN
           * TREATED AS A GAP.** Flagged 2026-09-01 by the coverage report as an
           * undriven failure path; `exportRaster` returns no files in exactly
           * two cases — no page was asked for, which `valid` above already
           * blocks, and EVERY page failing to render or encode, which nothing a
           * probe can do induces. So it stays as a guard against a future
           * caller, and a probe for it would have to fake a renderer.
           * ⚠ It is deliberately NOT deleted: `describeRasterExport`'s own
           * docstring notes "0 files is true when no page was asked for and
           * true when every page failed", so the engine already distinguishes
           * a case this dialog would otherwise report as success.
           */
          onError(`Nothing was exported — ${describeRasterExport(r)}.`);
          return;
        }
        const dir = await pickSaveDirectory();
        if (dir == null) return; // cancelled
        for (const f of r.files) await writeFileBytes(joinPath(dir, f.name), f.bytes, mime);
        onDone(`Exported ${describeRasterExport(r)} to ${dir || "your downloads"}.`);
      } else if (format === "docx") {
        const { exportPagesAsDocx } = await import("../engine/export/exportOffice");
        const r = await exportPagesAsDocx(docId, indices, {
          title: docName,
          includeImages: includeDocxImages,
          includeTables: includeDocxTables,
          includeMarkupsAppendix: includeDocxMarkups,
          scale,
          includeMarkups,
        });
        const target = await pickSaveAnyFile(`${stem}.docx`);
        if (!target) return;
        await writeFileBytes(
          target,
          r.bytes,
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        );
        onDone(`Saved ${target} — ${r.pagesWithText} of ${r.pageCount} page${r.pageCount === 1 ? "" : "s"} carried selectable text.`);
      } else if (format === "pptx") {
        const { exportPagesAsPptx } = await import("../engine/export/exportOffice");
        const r = await exportPagesAsPptx(docId, indices, {
          scale,
          quality,
          includeMarkups,
          baseName: docName,
          title: docName,
          includeCoverSlide: includePptxCover,
          includeNotes: includePptxNotes,
          includeMarkupNotes: includePptxNotes,
          includeSummarySlide: includePptxSummary,
          aspectRatio: pptxAspect,
        });
        if (!r.slideCount) {
          onError("Nothing was exported — no sheets could be rendered.");
          return;
        }
        const target = await pickSaveAnyFile(`${stem}.pptx`);
        if (!target) return;
        await writeFileBytes(
          target,
          r.bytes,
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        );
        onDone(`Saved ${target} — ${r.slideCount} slide${r.slideCount === 1 ? "" : "s"}${r.skippedCount ? `, ${r.skippedCount} skipped` : ""}.`);
      } else if (format === "xlsx") {
        const [{ buildMarkupsXlsx }, { resolveAssemblies, rollupAssemblies }] = await Promise.all([
          import("../engine/export/exportXlsx"),
          import("../engine/measure/assemblies"),
        ]);
        const scene = useSceneStore.getState().scenes[docId] ?? EMPTY_SCENE;
        const calibration = useCalibrationStore.getState().ofDoc(docId);
        const settings = useSettingsStore.getState().settings;
        const assemblyRollup = rollupAssemblies(scene.markups, resolveAssemblies(settings.takeoffAssemblies), calibration);
        let extraScheduleSheets: { name: string; headers: string[]; rows: string[][] }[] | undefined;
        if (includeXlsxSchedules) {
          const [{ docRegistry, sourceRendererFor }, { resolvePageEntry, resolvePageLabel }, { extractSchedulesFromPage }] =
            await Promise.all([
              import("../engine/documents/registry"),
              import("../state/pageModelStore"),
              import("../engine/schedule/extractSchedules"),
            ]);
          const rt = docRegistry.get(docId);
          if (rt) {
            const sheets: { name: string; headers: string[]; rows: string[][] }[] = [];
            for (const p of indices) {
              const entry = resolvePageEntry(docId, p);
              if (entry?.blank) continue;
              const renderer = sourceRendererFor(rt, entry ?? { source: "self", sourceIndex: p, rotate: 0, id: "" });
              if (!renderer) continue;
              const srcPage = entry?.sourceIndex ?? p;
              const [runs, subRes] = await Promise.all([
                renderer.getPageTextRuns(srcPage).catch(() => []),
                renderer.getPageSubpaths ? renderer.getPageSubpaths(srcPage).catch(() => ({ subpaths: [], truncated: false })) : Promise.resolve({ subpaths: [], truncated: false }),
              ]);
              const label = resolvePageLabel(docId, p, rt.pageLabels);
              for (const tbl of extractSchedulesFromPage(runs, subRes.subpaths, p, { pageLabel: label })) {
                sheets.push({ name: tbl.title || `Sheet ${label}`, headers: tbl.headers, rows: tbl.rows });
              }
            }
            if (sheets.length > 0) extraScheduleSheets = sheets;
          }
        }
        const bytes = buildMarkupsXlsx({
          markups: scene.markups,
          calibration,
          spaces: useSpacesStore.getState().ofDoc(docId).spaces,
          customColumns: settings.markupCustomColumns,
          assemblyRollup,
          extraScheduleSheets,
          title: docName,
        });
        const target = await pickSaveAnyFile(`${stem}-takeoff.xlsx`);
        if (!target) return;
        await writeFileBytes(
          target,
          bytes,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
        onDone(`Saved ${target} — ${scene.markups.length} markup${scene.markups.length === 1 ? "" : "s"} + Takeoff Summary.`);
      } else {
        const r = await exportPagesAsText(docId, indices, { format: format as "txt" | "html", title: docName });
        const target = await pickSaveAnyFile(`${stem}.${format}`);
        if (!target) return; // cancelled
        await writeTextFile(target, r.text, format === "html" ? "text/html" : "text/plain");
        /**
         * ⚠⚠ The note says when the result is EMPTY. A scanned drawing set has
         * no text layer, so "12 pages exported" is true and useless — the user
         * has to be told rather than opening the file and wondering.
         */
        /**
         * ⚠ `describeTextExport` is a CLAUSE ("2 of 3 pages carry text"), not a
         * noun phrase — embedding it after "Exported" produced *"Exported 1 of 1
         * page carry text to x.txt"*. The destination leads, the finding
         * follows.
         */
        onDone(`Saved ${target} — ${describeTextExport(r)}.`);
      }
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") void run();
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        ref={dialogRef}
        className="modal modal--export"
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.export.title")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKey}
      >
        <header className="modal-head"><strong>{tr("dlg.export.title")}</strong></header>
        <div className="modal-body">
          <label className="frow">
            <span>Format</span>
            <Select<ExportFormat>
              value={format}
              ariaLabel="Export format"
              onChange={setFormat}
              options={[
                ...RASTER_FORMATS.map((f) => ({ value: (f.ext === "jpg" ? "jpg" : "png") as ExportFormat, label: f.label })),
                { value: "pptx", label: "Presentation (.pptx) — rendered sheets" },
                { value: "docx", label: "Document (.docx) — the content layer" },
                { value: "xlsx", label: "Spreadsheet (.xlsx) — markups & takeoff" },
                { value: "txt", label: "Text (.txt) — the content layer" },
                { value: "html", label: "HTML (.html) — the content layer" },
              ]}
            />
          </label>

          {format !== "xlsx" && (
            <label className="frow">
              <span>Pages</span>
              <input
                type="text"
                autoFocus
                placeholder={`e.g. 1-3, 5 (default: all ${pageCount})`}
                value={range}
                onChange={(e) => setRange(e.target.value)}
              />
            </label>
          )}

          {rendered && (
            <>
              <label className="frow">
                <span>Resolution</span>
                <Select<string>
                  value={String(scale)}
                  ariaLabel="Resolution"
                  onChange={(v) => setScale(Number(v))}
                  options={[
                    { value: "1", label: "72 dpi — screen" },
                    { value: "2", label: "144 dpi — default" },
                    { value: "4", label: "288 dpi — print" },
                  ]}
                />
              </label>
              {(format === "jpg" || format === "pptx") && (
                <label className="frow">
                  <span>JPEG quality</span>
                  <input type="number" min={0.1} max={1} step={0.05} value={quality}
                    aria-label="JPEG quality"
                    onChange={(e) => setQuality(Math.max(0.1, Math.min(1, Number(e.target.value) || 0.9)))} />
                </label>
              )}
              <Toggle
                label="Include markups"
                checked={includeMarkups}
                onChange={setIncludeMarkups}
                ariaLabel="Include markups"
              />
            </>
          )}

          {format === "pptx" && (
            <>
              <label className="frow">
                <span>Aspect ratio</span>
                <div data-testid="export-pptx-aspect">
                  <Select<"16:9" | "4:3">
                    value={pptxAspect}
                    ariaLabel="Aspect ratio"
                    onChange={setPptxAspect}
                    options={[
                      { value: "16:9", label: "16:9 — widescreen" },
                      { value: "4:3", label: "4:3 — standard" },
                    ]}
                  />
                </div>
              </label>
              <div data-testid="export-pptx-cover">
                <Toggle
                  label="Include cover slide"
                  checked={includePptxCover}
                  onChange={setIncludePptxCover}
                  ariaLabel="Include cover slide"
                />
              </div>
              <div data-testid="export-pptx-notes">
                <Toggle
                  label="Include speaker notes & markup comments"
                  checked={includePptxNotes}
                  onChange={setIncludePptxNotes}
                  ariaLabel="Include speaker notes & markup comments"
                />
              </div>
              <div data-testid="export-pptx-summary">
                <Toggle
                  label="Include markup summary slide"
                  checked={includePptxSummary}
                  onChange={setIncludePptxSummary}
                  ariaLabel="Include markup summary slide"
                />
              </div>
            </>
          )}

          {format === "docx" && (
            <>
              <div data-testid="export-docx-images">
                <Toggle
                  label="Embed sheet images"
                  checked={includeDocxImages}
                  onChange={setIncludeDocxImages}
                  ariaLabel="Embed sheet images"
                />
              </div>
              <div data-testid="export-docx-tables">
                <Toggle
                  label="Include extracted tables"
                  checked={includeDocxTables}
                  onChange={setIncludeDocxTables}
                  ariaLabel="Include extracted tables"
                />
              </div>
              <div data-testid="export-docx-markups">
                <Toggle
                  label="Include markups & comments table"
                  checked={includeDocxMarkups}
                  onChange={setIncludeDocxMarkups}
                  ariaLabel="Include markups & comments table"
                />
              </div>
            </>
          )}

          {format === "xlsx" && (
            <div data-testid="export-xlsx-schedules">
              <Toggle
                label="Include detected PDF schedules"
                checked={includeXlsxSchedules}
                onChange={setIncludeXlsxSchedules}
                ariaLabel="Include detected PDF schedules"
              />
            </div>
          )}

          {/* ⚠⚠ Said BEFORE the picker opens. Choosing a filename and getting
              twelve files is the surprise this sentence exists to prevent. */}
          <p className="hint">
            {!valid
              ? "Enter a valid page range."
              : format === "xlsx"
                ? "Writes one .xlsx workbook with Markups, Takeoff Summary, and optional schedule sheets."
                : format === "pptx"
                  ? `${indices.length} ${indices.length === 1 ? "page" : "pages"} → one ${pptxAspect} .pptx presentation.`
                  : img
                    ? `${indices.length} ${indices.length === 1 ? "page" : "pages"} → ${indices.length} ${
                        indices.length === 1 ? "file" : "separate files"
                      }, named by sheet. You will be asked for a FOLDER.`
                    : `${indices.length} ${indices.length === 1 ? "page" : "pages"} → one ${format.toUpperCase()} file. ⚠ Only text that is in the document's content layer — a scanned sheet has none.`}
          </p>
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose}>{tr("submittal.cancel")}</button>
          <button className="btn" onClick={() => void run()} disabled={!valid || busy}>
            {busy ? tr("dlg.export.running") : tr("dlg.export.title")}
          </button>
        </footer>
      </div>
    </div>
  );
}

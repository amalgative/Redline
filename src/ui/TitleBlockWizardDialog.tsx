import { useEffect, useState } from "react";
import {
  DEFAULT_TITLEBLOCK_FORMAT,
  buildDisciplineBookmarkTree,
  defaultTitleBlockZones,
  extractTitleBlockRows,
  type TitleBlockFieldKind,
  type TitleBlockRect,
  type TitleBlockRow,
  type TitleBlockZone,
} from "../engine/pages/titleBlockWizard";
import { editOutline } from "../engine/bookmarks/outlineState";
import { pageSnapshotDataUrl } from "../engine/pages/pageSnapshot";
import { base64Of } from "../engine/ocr/pipeline";
import { docRegistry, sourceRendererFor } from "../engine/documents/registry";
import { resolvePageEntry } from "../state/pageModelStore";
import { useSceneStore } from "../state/sceneStore";
import { conductor } from "../engine/conductor/conductor";
import { ocrEngine, ocrPage } from "../ipc/commands";
import { bus } from "../ipc/bus";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

interface Props {
  open: boolean;
  docId: string | null;
  pageCount: number;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
  onClose: () => void;
}

const DEFAULT_BOX_SIZE = { width: 792, height: 612 };

function cropDataUrlRect(
  dataUrl: string,
  pageW: number,
  pageH: number,
  rect: TitleBlockRect,
): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const sx = Math.max(0, Math.floor((rect.minX / Math.max(1, pageW)) * img.width));
      const ex = Math.min(img.width, Math.ceil((rect.maxX / Math.max(1, pageW)) * img.width));
      const sy = Math.max(0, Math.floor(((pageH - rect.maxY) / Math.max(1, pageH)) * img.height));
      const ey = Math.min(img.height, Math.ceil(((pageH - rect.minY) / Math.max(1, pageH)) * img.height));
      const w = Math.max(4, ex - sx);
      const h = Math.max(4, ey - sy);
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      if (!ctx) {
        resolve(null);
        return;
      }
      ctx.drawImage(img, sx, sy, w, h, 0, 0, w, h);
      resolve(c.toDataURL("image/png"));
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

export function TitleBlockWizardDialog({ open, docId, pageCount, onDone, onError, onClose }: Props) {
  const tr = useT();
  const [format, setFormat] = useState(DEFAULT_TITLEBLOCK_FORMAT);
  const [zones, setZones] = useState<TitleBlockZone[]>(() => defaultTitleBlockZones(792, 612));
  const [ocrAvailable, setOcrAvailable] = useState(false);
  const [useOcrFallback, setUseOcrFallback] = useState(true);
  const [alsoBookmarks, setAlsoBookmarks] = useState(true);
  const [groupByDiscipline, setGroupByDiscipline] = useState(true);
  const [pickingKind, setPickingKind] = useState<TitleBlockFieldKind | null>(null);
  const [rows, setRows] = useState<TitleBlockRow[]>([]);
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);

  useModalEscape(open && !scanning && !applying, onClose);

  useEffect(() => {
    if (!open || !docId) return;
    const rt = docRegistry.get(docId);
    const sz = rt?.pageSizes.get(0) ?? DEFAULT_BOX_SIZE;
    setZones(defaultTitleBlockZones(sz.width, sz.height));
    setRows([]);
    setPickingKind(null);
    void ocrEngine()
      .then((rep) => setOcrAvailable(rep.available))
      .catch(() => setOcrAvailable(false));
  }, [open, docId]);

  useEffect(() => {
    if (!open || !pickingKind) return;
    return bus.on("pageLabels:regionPicked", (ev) => {
      if (docId && ev.docId !== docId) return;
      setZones((prev) => {
        const rest = prev.filter((z) => z.kind !== pickingKind);
        return [...rest, { kind: pickingKind, rect: ev.rect }];
      });
      setPickingKind(null);
    });
  }, [open, docId, pickingKind]);

  if (!open || !docId) return null;

  const startPick = (kind: TitleBlockFieldKind) => {
    setPickingKind(kind);
    useSceneStore.getState().setActiveTool("labelregion");
  };

  const scanSheets = async () => {
    if (!docId || scanning) return;
    const rt = docRegistry.get(docId);
    if (!rt) return;
    setScanning(true);
    try {
      const snapshotCache = new Map<number, string | null>();
      const pages = Array.from({ length: pageCount }, (_, i) => i);
      const scanned = await extractTitleBlockRows({
        pages,
        zones,
        format,
        readVectorText: async (page, rect) => {
          const entry = resolvePageEntry(docId, page);
          if (entry?.blank) return "";
          const renderer = (entry && sourceRendererFor(rt, entry)) || rt.renderer;
          return await renderer.getPageTextInRegion(entry?.sourceIndex ?? page, {
            x: rect.minX,
            y: rect.minY,
            width: Math.max(1, rect.maxX - rect.minX),
            height: Math.max(1, rect.maxY - rect.minY),
          });
        },
        readOcrText:
          ocrAvailable && useOcrFallback
            ? async (page, rect) => {
                let dataUrl = snapshotCache.get(page);
                if (dataUrl === undefined) {
                  dataUrl = await pageSnapshotDataUrl(docId, page, { includeMarkups: false, scale: 2 });
                  snapshotCache.set(page, dataUrl);
                }
                if (!dataUrl) return "";
                const sz = rt.pageSizes.get(page) ?? rt.pageSizes.get(0) ?? DEFAULT_BOX_SIZE;
                const croppedUrl = await cropDataUrlRect(dataUrl, sz.width, sz.height, rect);
                if (!croppedUrl) return "";
                const b64 = base64Of(croppedUrl);
                if (!b64) return "";
                const res = await ocrPage({ imageBase64: b64, lang: "eng", dpi: 144, pageRotation: 0 });
                return res.lines.map((l) => l.words.map((w) => w.text).join(" ")).join(" ");
              }
            : undefined,
      });
      setRows(scanned);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  const applyLabels = async () => {
    if (!docId || rows.length === 0 || applying) return;
    setApplying(true);
    try {
      const labels: Record<number, string> = {};
      for (const r of rows) {
        const val = r.computedLabel.trim();
        if (!val) continue;
        labels[r.page] = val;
      }
      const res = await conductor.dispatch("page.setLabels", { docId, labels });
      if (!res.ok) {
        onError(res.error);
        return;
      }
      if (alsoBookmarks) {
        const tree = buildDisciplineBookmarkTree(rows, { groupByDiscipline });
        if (tree.length > 0) {
          await editOutline(docId, () => tree);
        }
      }
      const count = Object.keys(labels).length;
      onDone(`Named ${count} sheet${count === 1 ? "" : "s"} from title block${alsoBookmarks ? " and updated Bookmarks" : ""}.`);
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !scanning && !applying && onClose()}>
      <div
        className="modal modal-wide modal-wide--auto"
        data-testid="titleblock-wizard-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("tbw.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("tbw.title")}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <label className="frow">
            <span>Label Format</span>
            <input
              type="text"
              data-testid="tbw-format-input"
              value={format}
              onChange={(e) => setFormat(e.target.value)}
            />
          </label>
          <p className="hint">
            Tokens: <code>{"{sheetNumber}"}</code>, <code>{"{sheetTitle}"}</code>,{" "}
            <code>{"{discipline}"}</code>, <code>{"{revision}"}</code>, <code>{"{issueDate}"}</code>
          </p>

          <div className="pnl-btnrow">
            <button
              type="button"
              className="tool"
              onClick={() => {
                const sz = (docId ? docRegistry.get(docId)?.pageSizes.get(0) : null) ?? DEFAULT_BOX_SIZE;
                setZones(defaultTitleBlockZones(sz.width, sz.height));
              }}
            >
              {tr("tbw.resetZones")}
            </button>
            <button
              type="button"
              className={pickingKind === "sheetNumber" ? "btn" : "tool"}
              onClick={() => startPick("sheetNumber")}
            >
              {tr("tbw.pickSheetNumber")}
            </button>
            <button
              type="button"
              className={pickingKind === "sheetTitle" ? "btn" : "tool"}
              onClick={() => startPick("sheetTitle")}
            >
              {tr("tbw.pickSheetTitle")}
            </button>
          </div>
          {pickingKind && (
            <p className="hint">
              Drag a rectangle on the active drawing to set the <strong>{pickingKind}</strong> title-block zone.
            </p>
          )}

          <div className="dlg-section">
            <div className="dlg-check-grid">
              <label className="dlg-check">
                <input
                  type="checkbox"
                  data-testid="tbw-ocr-toggle"
                  checked={useOcrFallback}
                  onChange={(e) => setUseOcrFallback(e.target.checked)}
                />
                <span>OCR fallback when zone has no vector text ({ocrAvailable ? "OCR ready" : "Desktop OCR required for scans"})</span>
              </label>
              <label className="dlg-check">
                <input
                  type="checkbox"
                  checked={alsoBookmarks}
                  onChange={(e) => setAlsoBookmarks(e.target.checked)}
                />
                <span>Also generate PDF Bookmarks</span>
              </label>
              <label className="dlg-check">
                <input
                  type="checkbox"
                  data-testid="tbw-group-discipline"
                  checked={groupByDiscipline}
                  disabled={!alsoBookmarks}
                  onChange={(e) => setGroupByDiscipline(e.target.checked)}
                />
                <span>Group bookmarks by discipline</span>
              </label>
            </div>
          </div>

          <div className="dlg-scroll">
            <div className="dlg-card">
              <div className="sigreq-row">
                <strong>Detected Sheet Names ({rows.length})</strong>
                <button
                  type="button"
                  className="tool"
                  data-testid="tbw-scan-btn"
                  disabled={scanning || pageCount === 0}
                  onClick={() => void scanSheets()}
                >
                  {scanning ? tr("tbw.scanning") : tr("tbw.scan")}
                </button>
              </div>
            {rows.length === 0 ? (
              <p className="hint">Click &ldquo;Scan All Sheets&rdquo; to extract sheet numbers, titles, and disciplines.</p>
            ) : (
              rows.map((row, idx) => (
                <div className="sigreq-row" key={row.page} data-testid={`tbw-row-${row.page}`}>
                  <span className="hint">p.{row.page + 1} ({row.source})</span>
                  <input
                    type="text"
                    value={row.computedLabel}
                    aria-label={`Sheet ${row.page + 1} label`}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRows((prev) => prev.map((x, i) => (i === idx ? { ...x, computedLabel: val } : x)));
                    }}
                  />
                  <span className="hint">{row.discipline || "—"}</span>
                </div>
              ))
            )}
            </div>
          </div>
        </div>
        <footer className="modal-foot">
          <span className="dlg-foot-meta">{pageCount} sheet(s) in document</span>
          <span className="spacer" />
          <button type="button" className="tool" disabled={scanning || applying} onClick={onClose}>
            {tr("submittal.cancel")}
          </button>
          <button
            type="button"
            className="btn"
            data-testid="tbw-apply-btn"
            disabled={rows.length === 0 || applying || scanning}
            onClick={() => void applyLabels()}
          >
            {applying ? tr("tbw.applying") : tr("tbw.apply")}
          </button>
        </footer>
      </div>
    </div>
  );
}

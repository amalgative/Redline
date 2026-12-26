import { useEffect, useState } from "react";
import { useT } from "./useT";
import { PDFDocument } from "pdf-lib";
import {
  applyCoverSheetAndBookmarks,
  classifyDropOrInputFile,
  classifyExternalBridgeFile,
  createPdfFromInputs,
  type CreateFromFilesBookmarkEntry,
} from "../engine/export/createFromFiles";
import { PAGE_TEMPLATES } from "../engine/export/newPdf";
import {
  convertFileToPdf,
  converterProbe,
  extractDraftDocument,
  extractSequenceDocument,
  hasTauri,
  pickConvertibleFiles,
  readFileBytes,
  type ConverterAvailability,
} from "../ipc/commands";
import { Select } from "./common/Select";
import { fileNameOf } from "./shell/appDocumentHelpers";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated: (name: string, bytes: ArrayBuffer) => Promise<void>;
  onError: (msg: string) => void;
}

interface QueuedFile {
  id: string;
  path: string;
  name: string;
}

async function decodeWebpToPng(bytes: Uint8Array, mime: string): Promise<Uint8Array> {
  const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
    type: mime || "image/webp",
  });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    bitmap.close();
    throw new Error("Could not initialize image canvas.");
  }
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const pngBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!pngBlob) throw new Error("Failed to transcode WebP image to PNG.");
  return new Uint8Array(await pngBlob.arrayBuffer());
}

const SIZE_OPTIONS: { value: string; label: string }[] = [
  { value: "fit-image", label: "Fit to image size (Letter for text)" },
  ...PAGE_TEMPLATES.map((t) => ({ value: t.id, label: t.label })),
];

export function CreateFromFilesDialog({ open, onClose, onCreated, onError }: Props) {
  const tr = useT();
  const [files, setFiles] = useState<QueuedFile[]>([]);
  const [pageSize, setPageSize] = useState<string>("fit-image");
  const [orientation, setOrientation] = useState<"auto" | "portrait" | "landscape">("auto");
  const [includeCoverSheet, setIncludeCoverSheet] = useState(false);
  const [coverTitle, setCoverTitle] = useState("Combined Document Package");
  const [addBookmarks, setAddBookmarks] = useState(true);
  const [busy, setBusy] = useState(false);
  const [bridge, setBridge] = useState<ConverterAvailability | null>(null);

  useEffect(() => {
    if (!open) return;
    setFiles([]);
    setPageSize("fit-image");
    setOrientation("auto");
    setIncludeCoverSheet(false);
    setCoverTitle("Combined Document Package");
    setAddBookmarks(true);
    setBusy(false);
    let cancelled = false;
    void converterProbe().then((res) => {
      if (!cancelled) setBridge(res);
    });
    return () => { cancelled = true; };
  }, [open]);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const addFiles = async () => {
    try {
      const picked = await pickConvertibleFiles();
      if (!picked.length) return;
      setFiles((prev) => [
        ...prev,
        ...picked.map((p, i) => ({
          id: `${Date.now()}-${prev.length + i}-${Math.random().toString(36).slice(2, 6)}`,
          path: p,
          name: fileNameOf(p),
        })),
      ]);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  const move = (idx: number, delta: -1 | 1) => {
    setFiles((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(idx, 1);
      copy.splice(target, 0, item!);
      return copy;
    });
  };

  const remove = (id: string) => {
    setFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const run = async () => {
    if (!files.length || busy) return;
    setBusy(true);
    try {
      const merged = await PDFDocument.create();
      const desktop = hasTauri();
      const entries: CreateFromFilesBookmarkEntry[] = [];
      for (const f of files) {
        const startPage = merged.getPageCount();
        const dropKind = classifyDropOrInputFile(f.name);
        const extKind = classifyExternalBridgeFile(f.name);
        const preferNative =
          dropKind === "docx" ||
          dropKind === "xlsx" ||
          dropKind === "pptx" ||
          dropKind === "tiff" ||
          extKind === null;
        if (!preferNative && extKind !== null) {
          const pdfAb = await convertFileToPdf(f.path);
          const src = await PDFDocument.load(pdfAb);
          const pages = await merged.copyPages(src, src.getPageIndices());
          for (const p of pages) merged.addPage(p);
          if (pages.length > 0) {
            entries.push({
              title: f.name.replace(/\.[^.]+$/, "") || f.name,
              pageIndex: startPage,
              pageCount: pages.length,
            });
          }
          continue;
        }
        const ab = await readFileBytes(f.path);
        const bytes = new Uint8Array(ab);
        let preExtractedJson: string | undefined;
        if (desktop && dropKind === "draft") {
          preExtractedJson = await extractDraftDocument(f.path);
        } else if (desktop && f.name.toLowerCase().endsWith(".amsq")) {
          preExtractedJson = await extractSequenceDocument(f.path);
        }
        let pdfBytes: Uint8Array;
        try {
          const chunk = await createPdfFromInputs([{ name: f.name, bytes, preExtractedJson }], {
            pageSize,
            orientation,
            transcodeImageToPng: typeof createImageBitmap === "function" ? decodeWebpToPng : undefined,
          });
          pdfBytes = chunk.bytes;
        } catch (err) {
          if (desktop && (dropKind === "dxf" || extKind === "office")) {
            pdfBytes = new Uint8Array(await convertFileToPdf(f.path));
          } else {
            throw err;
          }
        }
        const src = await PDFDocument.load(pdfBytes);
        const pages = await merged.copyPages(src, src.getPageIndices());
        for (const p of pages) merged.addPage(p);
        if (pages.length > 0) {
          entries.push({
            title: f.name.replace(/\.[^.]+$/, "") || f.name,
            pageIndex: startPage,
            pageCount: pages.length,
          });
        }
      }
      await applyCoverSheetAndBookmarks(merged, entries, {
        includeCoverSheet,
        coverTitle,
        addBookmarks,
        pageSize,
        orientation,
      });
      const saved = await merged.save();
      const baseName = files.length === 1 ? `${files[0]!.name.replace(/\.[^.]+$/, "")}.pdf` : "Combined-Files.pdf";
      const outBuf = saved.buffer.slice(saved.byteOffset, saved.byteOffset + saved.byteLength) as ArrayBuffer;
      await onCreated(baseName, outBuf);
      onClose();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.fromFiles.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.fromFiles.title")}</strong>
          <span className="hint">Images, Text, Draft (.amdr/.dxf/.svg/3D), Sequence (.amsq/.xer/.xml/.ics), Office</span>
        </header>
        <div className="modal-body">
          <p className="hint" data-testid="cff-bridge-status">
            {!hasTauri()
              ? "Built-in conversion supports PNG, JPEG, WebP, multi-page TIFF, DOCX, XLSX, PPTX, Markdown, Text, HTML, CSV, ASCII DXF/SVG/AI/3D, and JSON .amsys/.amsq/.xer/.xml/.ics. Binary SQLite containers & legacy Office/DWG bridges require the desktop app."
              : bridge === null
                ? "Checking local Office & CAD CLI bridges…"
                : `Built-in: TIFF, DOCX, XLSX, PPTX, Draft (.amdr/.amdt/.amsys/.dxf/.svg/3D) & Sequence (.amsq/.xer/.xml/.ics) · Bridges — Office: ${bridge.officeAvailable ? (bridge.officeTool ?? "ready") : "install LibreOffice"}, CAD: ${bridge.cadAvailable ? (bridge.cadTool ?? "ready") : "install dwg2pdf"}`}
          </p>
          <div className="frow">
            <button type="button" className="tool" disabled={busy} onClick={() => void addFiles()}>
              + Add Files…
            </button>
            <span className="hint">
              {files.length === 0 ? "Select one or more files (or drag & drop them onto the window)." : `${files.length} file${files.length === 1 ? "" : "s"} queued`}
            </span>
          </div>

          {files.length > 0 && (
            <div className="opt-list">
              {files.map((f, idx) => (
                <div className="opt-row" key={f.id}>
                  <span className="opt-text">
                    <span className="opt-label">{f.name}</span>
                  </span>
                  <button type="button" className="tool" disabled={busy || idx === 0} onClick={() => move(idx, -1)} title="Move up">
                    ↑
                  </button>
                  <button
                    type="button"
                    className="tool"
                    disabled={busy || idx === files.length - 1}
                    onClick={() => move(idx, 1)}
                    title="Move down"
                  >
                    ↓
                  </button>
                  <button type="button" className="tool danger" disabled={busy} onClick={() => remove(f.id)} title="Remove">
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <label className="frow">
            <span>Page size</span>
            <Select<string>
              value={pageSize}
              ariaLabel="Page size"
              disabled={busy}
              onChange={setPageSize}
              options={SIZE_OPTIONS}
            />
          </label>

          <label className="frow">
            <span>Orientation</span>
            <Select<"auto" | "portrait" | "landscape">
              value={orientation}
              ariaLabel="Orientation"
              disabled={busy}
              onChange={setOrientation}
              options={[
                { value: "auto", label: "Automatic (match image / wide table)" },
                { value: "portrait", label: "Portrait" },
                { value: "landscape", label: "Landscape" },
              ]}
            />
          </label>

          <label className="frow">
            <span>
              <input
                type="checkbox"
                data-testid="cff-bookmarks-toggle"
                checked={addBookmarks}
                disabled={busy}
                onChange={(e) => setAddBookmarks(e.target.checked)}
              />{" "}
              Add PDF bookmarks (one per file)
            </span>
          </label>

          <label className="frow">
            <span>
              <input
                type="checkbox"
                data-testid="cff-cover-toggle"
                checked={includeCoverSheet}
                disabled={busy}
                onChange={(e) => setIncludeCoverSheet(e.target.checked)}
              />{" "}
              Include cover sheet (table of contents)
            </span>
          </label>

          {includeCoverSheet && (
            <label className="frow">
              <span>Cover title</span>
              <input
                type="text"
                data-testid="cff-cover-title"
                value={coverTitle}
                disabled={busy}
                onChange={(e) => setCoverTitle(e.target.value)}
                placeholder="Combined Document Package"
              />
            </label>
          )}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={busy || files.length === 0} onClick={() => void run()}>
            {busy ? "Creating…" : "Create PDF"}
          </button>
        </footer>
      </div>
    </div>
  );
}

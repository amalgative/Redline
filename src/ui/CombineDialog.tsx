import { useEffect, useRef, useState } from "react";
import { useT } from "./useT";
import { moveInList, stepRotation, type CombineOptions, type CombineRotation } from "../engine/documents/combine";
import { PdfJsRenderer } from "../engine/render/PdfJsRenderer";
import { readPdfBytes } from "../ipc/commands";
import { useModalEscape } from "./useModalEscape";

/**
 * File ▸ Combine PDFs… — the stapler (`Feature_list.md:438`, `:758`).
 *
 * ⚠⚠ **THE ORDER IS THE FEATURE, NOT A DETAIL.** `Feature_list.md:1188` lists
 * *"rearrange the file order"* first, and the engine takes the sources exactly as
 * given for that reason.
 *
 * ⚠ Inline styles only where no class exists. `ui/classNames.test.ts` requires
 * every rendered class to resolve to a rule in `tokens.css`.
 */

export interface CombineFileEntry {
  path: string;
  rotate: CombineRotation;
}

interface CombineItem extends CombineFileEntry {
  id: string;
}

interface Props {
  open: boolean;
  /** Paths chosen so far. ⚠ The DIALOG owns their order and rotation once open. */
  files: readonly string[];
  busy?: boolean;
  error?: string | null;
  /** Opens the app's own multi-file chooser; resolves to what was picked. */
  onPickFiles: () => Promise<string[]>;
  onClose: () => void;
  onCombine: (files: CombineFileEntry[], options: CombineOptions) => void;
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p;
let nextItemId = 1;
const makeItem = (path: string, rotate: CombineRotation = 0): CombineItem => ({
  id: `cmb-${nextItemId++}`,
  path,
  rotate,
});

export function CombineDialog({ open, files, busy, error, onPickFiles, onClose, onCombine }: Props) {
  const tr = useT();
  const [items, setItems] = useState<CombineItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState(0);
  const [previewPageCount, setPreviewPageCount] = useState(0);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [bookmarks, setBookmarks] = useState(true);
  const [attachments, setAttachments] = useState(true);
  const [layers, setLayers] = useState(true);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<{ path: string; renderer: PdfJsRenderer } | null>(null);

  /* ⚠ Seeded when the dialog OPENS, not on every render: the user's arrangement
     and per-file rotations must survive unrelated re-renders. */
  useEffect(() => {
    if (open) {
      const seeded = files.map((p) => makeItem(p));
      setItems(seeded);
      setSelectedId(seeded[0]?.id ?? null);
      setPreviewPage(0);
      setPreviewPageCount(0);
      setPreviewError(null);
    } else if (rendererRef.current) {
      rendererRef.current.renderer.destroy();
      rendererRef.current = null;
    }
  }, [open, files]);

  useEffect(() => {
    return () => {
      if (rendererRef.current) {
        rendererRef.current.renderer.destroy();
        rendererRef.current = null;
      }
    };
  }, []);

  useModalEscape(open && !busy, onClose);

  const selected = items.find((it) => it.id === selectedId) ?? items[0] ?? null;
  const selectedPath = selected?.path ?? null;
  const selectedRotate: CombineRotation = selected?.rotate ?? 0;

  useEffect(() => {
    if (!open || !selectedPath) {
      setPreviewPageCount(0);
      setPreviewError(null);
      setPreviewBusy(false);
      return;
    }
    let live = true;
    setPreviewBusy(true);
    setPreviewError(null);
    void (async () => {
      try {
        if (!rendererRef.current || rendererRef.current.path !== selectedPath) {
          rendererRef.current?.renderer.destroy();
          rendererRef.current = null;
          const bytes = await readPdfBytes(selectedPath);
          if (!live) return;
          const r = new PdfJsRenderer();
          await r.load(bytes);
          if (!live) {
            r.destroy();
            return;
          }
          rendererRef.current = { path: selectedPath, renderer: r };
        }
        const renderer = rendererRef.current.renderer;
        const count = Math.max(1, renderer.pageCount());
        setPreviewPageCount(count);
        const clamped = Math.max(0, Math.min(previewPage, count - 1));
        if (clamped !== previewPage) setPreviewPage(clamped);
        const shown = await renderer.renderPage(clamped, 1, selectedRotate, { maxDim: 420 });
        if (!live) return;
        const cv = canvasRef.current;
        if (cv) {
          const ctx = cv.getContext("2d");
          const px = shown.renderScale ?? 1;
          cv.width = shown.width * px;
          cv.height = shown.height * px;
          if (ctx) {
            ctx.fillStyle = "#ffffff";
            ctx.fillRect(0, 0, cv.width, cv.height);
            ctx.drawImage(shown.bitmap, 0, 0, cv.width, cv.height);
          }
        }
      } catch (e) {
        if (live) setPreviewError(e instanceof Error ? e.message : "Could not preview this PDF.");
      } finally {
        if (live) setPreviewBusy(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [open, selectedPath, selectedRotate, previewPage]);

  if (!open) return null;

  const move = (i: number, by: -1 | 1) => setItems(moveInList(items, i, by));

  const rotateItem = (id: string, delta: 90 | -90) => {
    setItems((cur) => cur.map((it) => (it.id === id ? { ...it, rotate: stepRotation(it.rotate, delta) } : it)));
    if (selected?.id !== id) {
      setSelectedId(id);
      setPreviewPage(0);
    }
  };

  const removeItem = (idx: number) => {
    const target = items[idx];
    const next = items.filter((_, k) => k !== idx);
    setItems(next);
    if (target && selected?.id === target.id) {
      const replacement = next[Math.min(idx, next.length - 1)] ?? null;
      setSelectedId(replacement?.id ?? null);
      setPreviewPage(0);
    }
  };

  const add = () => {
    void onPickFiles().then((picked) => {
      /* ⚠ APPENDED, and duplicates are kept. Combining the same file twice is a
         real thing to want (a cover sheet at both ends), so silently
         de-duplicating would refuse a legitimate arrangement. */
      if (!picked.length) return;
      const added = picked.map((p) => makeItem(p));
      setItems((cur) => [...cur, ...added]);
      if (!selectedId) {
        setSelectedId(added[0]!.id);
        setPreviewPage(0);
      }
    });
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-label={tr("dlg.combine.title")} onClick={(e) => e.stopPropagation()}>
        <header className="modal-head">
          <strong>{tr("dlg.combine.title")}</strong>
        </header>
        <div className="modal-body">
          <div className="combine-layout">
            <div>
              <label className="frow">
                <span>Files ({items.length})</span>
                <button className="tool" onClick={add} disabled={busy}>Add PDFs…</button>
              </label>

              {items.length === 0 ? (
                <p className="hint">No files chosen yet. Add PDFs and click any row to preview or rotate it.</p>
              ) : (
                <ol className="combine-list">
                  {items.map((item, i) => {
                    const name = baseName(item.path);
                    const active = selected?.id === item.id;
                    return (
                      <li
                        key={item.id}
                        className={`combine-row${active ? " active" : ""}`}
                        title={item.path}
                        onClick={() => {
                          setSelectedId(item.id);
                          if (selected?.id !== item.id) setPreviewPage(0);
                        }}
                      >
                        <span className="combine-name">
                          {i + 1}. {name}
                          {item.rotate !== 0 && <span className="combine-rot">{item.rotate}°</span>}
                        </span>
                        <span className="combine-actions" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="tool"
                            aria-label={`Rotate ${name} counter-clockwise 90°`}
                            title="Rotate 90° counter-clockwise"
                            disabled={busy}
                            onClick={() => rotateItem(item.id, -90)}
                          >
                            ↺
                          </button>
                          <button
                            className="tool"
                            aria-label={`Rotate ${name} clockwise 90°`}
                            title="Rotate 90° clockwise"
                            disabled={busy}
                            onClick={() => rotateItem(item.id, 90)}
                          >
                            ↻
                          </button>
                          <button
                            className="tool"
                            aria-label={`Move ${name} up`}
                            disabled={busy || i === 0}
                            onClick={() => move(i, -1)}
                          >
                            ↑
                          </button>
                          <button
                            className="tool"
                            aria-label={`Move ${name} down`}
                            disabled={busy || i === items.length - 1}
                            onClick={() => move(i, 1)}
                          >
                            ↓
                          </button>
                          <button
                            className="tool"
                            aria-label={`Remove ${name}`}
                            disabled={busy}
                            onClick={() => removeItem(i)}
                          >
                            ✕
                          </button>
                        </span>
                      </li>
                    );
                  })}
                </ol>
              )}

              <label className="frow"><span>Include bookmarks</span>
                <input type="checkbox" checked={bookmarks} disabled={busy}
                  onChange={(e) => setBookmarks(e.target.checked)} /></label>
              <label className="frow"><span>Include attachments</span>
                <input type="checkbox" checked={attachments} disabled={busy}
                  onChange={(e) => setAttachments(e.target.checked)} /></label>
              <label className="frow"><span>Merge layers</span>
                <input type="checkbox" checked={layers} disabled={busy}
                  onChange={(e) => setLayers(e.target.checked)} /></label>
            </div>

            <div className="combine-preview" aria-label="Selected PDF preview">
              <div className="combine-preview-head">
                <strong className="combine-name">
                  {selected ? baseName(selected.path) : "Preview"}
                </strong>
                {selected && (
                  <span className="combine-actions">
                    <button
                      className="tool"
                      aria-label="Rotate selected PDF counter-clockwise 90°"
                      title="Rotate 90° counter-clockwise"
                      disabled={busy}
                      onClick={() => rotateItem(selected.id, -90)}
                    >
                      ↺
                    </button>
                    <button
                      className="tool"
                      aria-label="Rotate selected PDF clockwise 90°"
                      title="Rotate 90° clockwise"
                      disabled={busy}
                      onClick={() => rotateItem(selected.id, 90)}
                    >
                      ↻
                    </button>
                  </span>
                )}
              </div>

              <div className="combine-preview-stage">
                {!selected ? (
                  <p className="hint">Click a PDF in the list to preview its pages.</p>
                ) : previewError ? (
                  <p className="hint warn">{previewError}</p>
                ) : (
                  <canvas ref={canvasRef} className="combine-preview-canvas" />
                )}
              </div>

              {selected && !previewError && (
                <div className="batch-pager">
                  {previewPageCount > 1 && (
                    <button
                      className="tool"
                      aria-label="Previous preview page"
                      disabled={previewBusy || previewPage <= 0}
                      onClick={() => setPreviewPage((p) => Math.max(0, p - 1))}
                    >
                      ‹
                    </button>
                  )}
                  <span className="hint">
                    {previewBusy
                      ? "Loading preview…"
                      : previewPageCount > 1
                        ? `Page ${previewPage + 1} / ${previewPageCount}${selectedRotate ? ` · Rotated ${selectedRotate}°` : ""}`
                        : `1 page${selectedRotate ? ` · Rotated ${selectedRotate}°` : ""}`}
                  </span>
                  {previewPageCount > 1 && (
                    <button
                      className="tool"
                      aria-label="Next preview page"
                      disabled={previewBusy || previewPage >= previewPageCount - 1}
                      onClick={() => setPreviewPage((p) => Math.min(previewPageCount - 1, p + 1))}
                    >
                      ›
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <p className="hint">
            Bookmarks adds one per file. Layers from every file stay switchable; two files with a
            layer of the same name keep both, because a shared name does not make them the same
            layer. Form fields are always kept.
          </p>
          {error && <p className="error">{error}</p>}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button className="tool" onClick={onClose} disabled={busy}>{tr("submittal.cancel")}</button>
          <button
            className="btn"
            disabled={busy || items.length === 0}
            title={busy ? tr("dlg.combine.running") : items.length === 0 ? "Add at least one PDF first" : undefined}
            onClick={() => onCombine(items.map(({ path, rotate }) => ({ path, rotate })), { bookmarks, attachments, layers })}
          >
            {busy ? tr("dlg.combine.running") : tr("dlg.combine.run", { count: items.length || "" }).trim()}
          </button>
        </footer>
      </div>
    </div>
  );
}

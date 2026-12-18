import { useRef, useState } from "react";
import { buildSubmittalPackage, type SubmittalItem } from "../engine/documents/submittalPackage";
import { currentAuthor } from "../state/authorStore";
import { pickSavePdf, writeFileBytes } from "../ipc/commands";
import { bus } from "../ipc/bus";
import { useModalEscape } from "./useModalEscape";
import { useT } from "./useT";

interface Props {
  open: boolean;
  onDone: (msg: string) => void;
  onError: (msg: string) => void;
  onClose: () => void;
}

export function SubmittalBuilderDialog({ open, onDone, onError, onClose }: Props) {
  const tr = useT();
  const [projectTitle, setProjectTitle] = useState("Project Submittal Package");
  const [submittalNumber, setSubmittalNumber] = useState("01");
  const [preparedBy, setPreparedBy] = useState(() => currentAuthor() || "");
  const [includeCover, setIncludeCover] = useState(true);
  const [includeToc, setIncludeToc] = useState(true);
  const [includeFooters, setIncludeFooters] = useState(true);
  const [includeBookmarks, setIncludeBookmarks] = useState(true);
  const [items, setItems] = useState<SubmittalItem[]>([]);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useModalEscape(open && !busy, onClose);

  if (!open) return null;

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next: SubmittalItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const bytes = new Uint8Array(await f.arrayBuffer());
      next.push({
        name: f.name,
        title: f.name.replace(/\.[^.]+$/, ""),
        specSection: "",
        bytes,
      });
    }
    setItems((prev) => [...prev, ...next]);
  };

  const moveItem = (idx: number, delta: -1 | 1) => {
    setItems((prev) => {
      const target = idx + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved!);
      return copy;
    });
  };

  const updateItem = (idx: number, patch: Partial<SubmittalItem>) => {
    setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, ...patch } : it)));
  };

  const removeItem = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const runBuild = async (mode: "open" | "save") => {
    if (items.length === 0 || busy) return;
    setBusy(true);
    try {
      const result = await buildSubmittalPackage({
        projectTitle,
        submittalNumber,
        preparedBy,
        includeCover,
        includeToc,
        includeFooters,
        includeBookmarks,
        items,
      });
      const safeName = `${(projectTitle || "submittal").replace(/[^a-zA-Z0-9._-]+/g, "_")}.pdf`;
      if (mode === "open") {
        const ab = result.bytes.buffer.slice(
          result.bytes.byteOffset,
          result.bytes.byteOffset + result.bytes.byteLength,
        ) as ArrayBuffer;
        bus.emit("document:openBytes", { name: safeName, bytes: ab });
        onDone(
          `Built submittal package (${result.pageCount} pages, ${result.linksCreated} TOC links) and opened ${safeName}.`,
        );
        onClose();
      } else {
        const path = await pickSavePdf(safeName);
        if (!path) return;
        await writeFileBytes(path, result.bytes);
        onDone(`Saved submittal package (${result.pageCount} pages, ${result.linksCreated} TOC links).`);
        onClose();
      }
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div
        className="modal modal-wide"
        data-testid="submittal-builder-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("submittal.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("submittal.title")}</strong>
          <span className="hint">{items.length} file(s) queued</span>
        </header>
        <div className="modal-body" style={{ display: "grid", gap: 10 }}>
          <label className="frow">
            <span>Project Title</span>
            <input
              type="text"
              data-testid="submittal-project-input"
              value={projectTitle}
              onChange={(e) => setProjectTitle(e.target.value)}
            />
          </label>
          <label className="frow">
            <span>Submittal No.</span>
            <input
              type="text"
              data-testid="submittal-number-input"
              value={submittalNumber}
              onChange={(e) => setSubmittalNumber(e.target.value)}
            />
          </label>
          <label className="frow">
            <span>Prepared By</span>
            <input
              type="text"
              data-testid="submittal-author-input"
              value={preparedBy}
              onChange={(e) => setPreparedBy(e.target.value)}
            />
          </label>

          <div className="pnl-btnrow">
            <label className="frow">
              <input type="checkbox" checked={includeCover} onChange={(e) => setIncludeCover(e.target.checked)} />
              <span>Cover Sheet</span>
            </label>
            <label className="frow">
              <input type="checkbox" checked={includeToc} onChange={(e) => setIncludeToc(e.target.checked)} />
              <span>Clickable TOC</span>
            </label>
            <label className="frow">
              <input type="checkbox" checked={includeFooters} onChange={(e) => setIncludeFooters(e.target.checked)} />
              <span>Page Footers</span>
            </label>
            <label className="frow">
              <input
                type="checkbox"
                checked={includeBookmarks}
                onChange={(e) => setIncludeBookmarks(e.target.checked)}
              />
              <span>Outline Bookmarks</span>
            </label>
          </div>

          <div className="sigreq-card">
            <div className="sigreq-row">
              <strong>Submittal Sections ({items.length})</strong>
              <button
                type="button"
                className="pnl-btn pnl-btn--sm"
                data-testid="submittal-add-files"
                onClick={() => fileInputRef.current?.click()}
              >
                + Add Files…
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.md,.html,.csv,.dxf,.svg"
                style={{ display: "none" }}
                onChange={(e) => {
                  void handleFiles(e.target.files);
                  e.target.value = "";
                }}
              />
            </div>

            {items.length === 0 ? (
              <p className="hint">Add PDFs, images, text specs, DXF, or SVG sheets to assemble into a submittal binder.</p>
            ) : (
              items.map((it, idx) => (
                <div className="sigreq-signer-row" key={`${it.name}-${idx}`}>
                  <input
                    type="text"
                    placeholder="Spec (e.g. 23 05 00)"
                    value={it.specSection ?? ""}
                    onChange={(e) => updateItem(idx, { specSection: e.target.value })}
                  />
                  <input
                    type="text"
                    placeholder="Section title"
                    value={it.title}
                    onChange={(e) => updateItem(idx, { title: e.target.value })}
                  />
                  <button
                    type="button"
                    className="tool"
                    disabled={idx === 0}
                    title="Move up"
                    onClick={() => moveItem(idx, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="tool"
                    disabled={idx === items.length - 1}
                    title="Move down"
                    onClick={() => moveItem(idx, 1)}
                  >
                    ↓
                  </button>
                  <button type="button" className="tool" title="Remove" onClick={() => removeItem(idx)}>
                    ×
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
        <footer className="modal-foot">
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            {tr("submittal.cancel")}
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="tool"
            data-testid="submittal-save-btn"
            disabled={busy || items.length === 0}
            onClick={() => void runBuild("save")}
          >
            {tr("submittal.save")}
          </button>
          <button
            type="button"
            className="btn"
            data-testid="submittal-open-btn"
            disabled={busy || items.length === 0}
            onClick={() => void runBuild("open")}
          >
            {busy ? tr("submittal.building") : tr("submittal.open")}
          </button>
        </footer>
      </div>
    </div>
  );
}

import { useMemo, useRef, useState } from "react";
import { useModalEscape } from "./useModalEscape";
import { Select } from "./common/Select";
import { GroupSwatch } from "./panels/toolboxParts";
import { addToMyTools } from "../engine/toolbox/toolbox";
import { useSceneStore } from "../state/sceneStore";
import {
  buildImageStampTool,
  buildTextStampTool,
  resolveStampPreviewTool,
  type StampBorder,
  type StampSize,
} from "../engine/symbols/customStamp";

interface Props {
  open: boolean;
  onClose: () => void;
}

const STAMP_COLORS = ["#ef4a4a", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#1e293b"] as const;
const TOKENS = ["{date}", "{user}", "{initials}", "{sheet}", "{count}", "{alpha}", "{bates}", "{rev}"] as const;
const MAX_IMPORT_DIM = 960;

async function blobToScaledPng(blob: Blob): Promise<{ src: string; width: number; height: number }> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image."));
      el.src = url;
    });
    const nw = Math.max(1, img.naturalWidth || img.width);
    const nh = Math.max(1, img.naturalHeight || img.height);
    const scale = Math.min(1, MAX_IMPORT_DIM / Math.max(nw, nh));
    const width = Math.max(1, Math.round(nw * scale));
    const height = Math.max(1, Math.round(nh * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    ctx.drawImage(img, 0, 0, width, height);
    return { src: canvas.toDataURL("image/png"), width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function importStampFile(file: File): Promise<{ src: string; width: number; height: number }> {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const { PdfJsRenderer } = await import("../engine/render/PdfJsRenderer");
    const renderer = new PdfJsRenderer();
    try {
      await renderer.load(await file.arrayBuffer());
      if (renderer.pageCount() < 1) throw new Error("The selected PDF has no pages.");
      const blob = await renderer.renderThumbnail(0, MAX_IMPORT_DIM);
      return await blobToScaledPng(blob);
    } finally {
      renderer.destroy();
    }
  }
  return await blobToScaledPng(file);
}

/**
 * Custom Stamp Builder & Importer (Stamp Collection ▸ "+ Create Stamp…").
 * Builds either a text/dynamic vector stamp or a rasterized image/PDF artwork
 * stamp, saves it to My Stamps, and immediately arms it for placement.
 */
export function CustomStampDialog({ open, onClose }: Props) {
  const [tab, setTab] = useState<"text" | "image">("text");
  const [name, setName] = useState("Approved Stamp");
  const [caption, setCaption] = useState("APPROVED");
  const [body, setBody] = useState("{user} · {date}");
  const [color, setColor] = useState<string>(STAMP_COLORS[0]);
  const [border, setBorder] = useState<StampBorder>("double");
  const [tintedFill, setTintedFill] = useState(true);
  const [size, setSize] = useState<StampSize>("md");

  const [imgName, setImgName] = useState("");
  const [imgData, setImgData] = useState<{ src: string; width: number; height: number } | null>(null);
  const [placedWidthPt, setPlacedWidthPt] = useState(144);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useModalEscape(open && !busy, onClose);

  const builtTextTool = useMemo(
    () => buildTextStampTool({ name, caption, body, color, border, tintedFill, size }),
    [name, caption, body, color, border, tintedFill, size],
  );
  const previewTextTool = useMemo(() => resolveStampPreviewTool(builtTextTool), [builtTextTool]);

  if (!open) return null;

  const insertToken = (tok: string) => {
    setBody((cur) => (cur ? `${cur} ${tok}` : tok));
  };

  const onFileChosen = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const res = await importStampFile(file);
      setImgData(res);
      if (!imgName.trim()) setImgName(file.name.replace(/\.[^.]+$/, ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const canSave =
    tab === "text"
      ? !!(caption.trim() || body.trim())
      : !busy && !!imgData;

  const saveAndPlace = () => {
    if (!canSave) return;
    const tool =
      tab === "text"
        ? builtTextTool
        : buildImageStampTool({
            name: imgName,
            src: imgData!.src,
            naturalWidth: imgData!.width,
            naturalHeight: imgData!.height,
            placedWidthPt,
          });
    const saved = addToMyTools(tool);
    useSceneStore.getState().setActiveStampGroup(saved);
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label="Create Custom Stamp"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>Create Custom Stamp</strong>
        </header>
        <div className="modal-body">
          <div className="pnl-sig-tabs" role="tablist" aria-label="Custom stamp type">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "text"}
              className={`tool${tab === "text" ? " sel" : ""}`}
              onClick={() => { setTab("text"); setError(null); }}
            >
              Text & Dynamic
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "image"}
              className={`tool${tab === "image" ? " sel" : ""}`}
              onClick={() => { setTab("image"); setError(null); }}
            >
              Image / PDF
            </button>
          </div>

          {tab === "text" ? (
            <>
              <div className="stp-preview-box">
                <GroupSwatch tool={previewTextTool} size={112} />
              </div>

              <label className="frow">
                <span>Stamp name</span>
                <input
                  type="text"
                  autoFocus
                  value={name}
                  placeholder="My Stamp"
                  onChange={(e) => setName(e.target.value)}
                />
              </label>

              <label className="frow">
                <span>Header text</span>
                <input
                  type="text"
                  value={caption}
                  placeholder="APPROVED"
                  onChange={(e) => setCaption(e.target.value)}
                />
              </label>

              <label className="frow">
                <span>Second line</span>
                <input
                  type="text"
                  value={body}
                  placeholder="Optional text or {user} · {date}"
                  onChange={(e) => setBody(e.target.value)}
                />
              </label>

              <div className="stp-token-row" role="group" aria-label="Insert dynamic token">
                <span className="hint">Tokens:</span>
                {TOKENS.map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    className="tool"
                    onClick={() => insertToken(tok)}
                    title={`Insert ${tok}`}
                  >
                    {tok}
                  </button>
                ))}
              </div>

              <div className="frow">
                <span>Color</span>
                <div className="pnl-place-colors">
                  {STAMP_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`pnl-color-dot${color === c ? " sel" : ""}`}
                      style={{ backgroundColor: c }}
                      onClick={() => setColor(c)}
                      aria-label={`Color ${c}`}
                    />
                  ))}
                </div>
              </div>

              <label className="frow">
                <span>Border</span>
                <Select<StampBorder>
                  value={border}
                  ariaLabel="Border style"
                  onChange={setBorder}
                  options={[
                    { value: "double", label: "Double border" },
                    { value: "single", label: "Single border" },
                    { value: "none", label: "No border" },
                  ]}
                />
              </label>

              <label className="frow">
                <span>Size</span>
                <Select<StampSize>
                  value={size}
                  ariaLabel="Stamp size"
                  onChange={setSize}
                  options={[
                    { value: "sm", label: "Small" },
                    { value: "md", label: "Medium" },
                    { value: "lg", label: "Large" },
                  ]}
                />
              </label>

              <label className="frow check">
                <input
                  type="checkbox"
                  checked={tintedFill}
                  onChange={(e) => setTintedFill(e.target.checked)}
                />
                <span>Light tinted background</span>
              </label>
            </>
          ) : (
            <>
              <p className="hint">
                Import a PNG, SVG, JPEG logo, or the first page of a PDF seal to reuse as a stamp.
              </p>
              <input
                ref={fileRef}
                type="file"
                accept="image/*,.pdf,application/pdf"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  void onFileChosen(f);
                }}
              />
              <div className="stp-active-row">
                <button
                  type="button"
                  className="tool"
                  disabled={busy}
                  onClick={() => fileRef.current?.click()}
                >
                  {busy ? "Rendering…" : imgData ? "Choose Another File…" : "Choose Image or PDF…"}
                </button>
                {imgData && (
                  <span className="hint">
                    {imgData.width} × {imgData.height} px
                  </span>
                )}
              </div>

              {imgData && (
                <div className="stp-preview-box">
                  <img src={imgData.src} alt="Stamp preview" className="stp-preview-img" />
                </div>
              )}

              <label className="frow">
                <span>Stamp name</span>
                <input
                  type="text"
                  value={imgName}
                  placeholder="Company Seal"
                  onChange={(e) => setImgName(e.target.value)}
                />
              </label>

              <label className="frow">
                <span>Width (pt)</span>
                <input
                  type="number"
                  min={24}
                  max={400}
                  step={12}
                  value={placedWidthPt}
                  onChange={(e) => setPlacedWidthPt(Math.max(24, Math.min(400, Number(e.target.value) || 144)))}
                />
              </label>
            </>
          )}

          {error && <p className="hint warn">{error}</p>}
        </div>
        <footer className="modal-foot">
          <span className="spacer" />
          <button type="button" className="tool" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" disabled={!canSave} onClick={saveAndPlace}>
            Save & Place
          </button>
        </footer>
      </div>
    </div>
  );
}

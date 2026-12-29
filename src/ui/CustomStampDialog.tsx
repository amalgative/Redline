import { useMemo, useRef, useState } from "react";
import { useT } from "./useT";
import { useModalEscape } from "./useModalEscape";
import { Select } from "./common/Select";
import { ColorField } from "./common/ColorField";
import { useColorFieldText } from "./colorFieldText";
import { GroupSwatch } from "./panels/toolboxParts";
import { addToMyTools } from "../engine/toolbox/toolbox";
import { useSceneStore } from "../state/sceneStore";
import type { StampPromptField } from "../engine/settings/schema";
import {
  SUBMITTAL_REVIEW_PRESETS,
  buildSubmittalReviewStampTool,
  type SubmittalReviewAction,
} from "../engine/symbols/submittalStamps";
import {
  STAMP_SHAPES,
  buildImageStampTool,
  buildTextStampTool,
  resolveStampPreviewTool,
  type StampBorder,
  type StampShape,
  type StampSize,
} from "../engine/symbols/customStamp";
import { buildQrStampDataUrl } from "../engine/symbols/qrStamp";

interface Props {
  open: boolean;
  onClose: () => void;
}

const STAMP_COLORS = ["#ef4a4a", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#1e293b", "#ffffff"] as const;
const BG_COLORS = ["#ffffff", "#fef08a", "#fee2e2", "#dbeafe", "#dcfce7", "#e2e8f0", "#1e293b"] as const;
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
  const tr = useT();
  const colorFieldText = useColorFieldText();
  const [tab, setTab] = useState<"text" | "image" | "review" | "qr">("text");
  const [qrName, setQrName] = useState("Sheet QR Link");
  const [qrPayload, setQrPayload] = useState("amalgative://open?kind=planroom");
  const [qrCaption, setQrCaption] = useState("");
  const [qrSizePt, setQrSizePt] = useState(96);
  const [revCompany, setRevCompany] = useState("Reviewing Firm");
  const [revAction, setRevAction] = useState<SubmittalReviewAction>("approved-as-noted");
  const [revSpec, setRevSpec] = useState("");
  const [revSubNo, setRevSubNo] = useState("");
  const [revName, setRevName] = useState("");
  const [promptFields, setPromptFields] = useState<StampPromptField[]>([]);
  const [newFieldLabel, setNewFieldLabel] = useState("");
  const [newFieldKind, setNewFieldKind] = useState<StampPromptField["kind"]>("text");
  const [name, setName] = useState("Approved Stamp");
  const [caption, setCaption] = useState("APPROVED");
  const [body, setBody] = useState("{user} · {date}");
  const [color, setColor] = useState<string>(STAMP_COLORS[0]);
  const [shape, setShape] = useState<StampShape>("rectangle");
  const [bgMode, setBgMode] = useState<"none" | "tint" | "custom">("tint");
  const [bgColor, setBgColor] = useState<string>("#ffffff");
  const [bgOpacity, setBgOpacity] = useState<string>("0.12");
  const [border, setBorder] = useState<StampBorder>("double");
  const [size, setSize] = useState<StampSize>("md");

  const [imgName, setImgName] = useState("");
  const [imgData, setImgData] = useState<{ src: string; width: number; height: number } | null>(null);
  const [placedWidthPt, setPlacedWidthPt] = useState(144);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useModalEscape(open && !busy, onClose);

  const effectiveFillColor = bgMode === "none" ? null : bgMode === "tint" ? color : bgColor;
  const effectiveFillOpacity = bgMode === "none" ? 0 : Math.max(0.05, Math.min(1, Number(bgOpacity) || 0.12));

  const builtTextTool = useMemo(
    () =>
      buildTextStampTool({
        name,
        caption,
        body,
        color,
        border,
        tintedFill: bgMode !== "none",
        size,
        shape,
        fillColor: effectiveFillColor,
        fillOpacity: effectiveFillOpacity,
      }),
    [name, caption, body, color, border, bgMode, size, shape, effectiveFillColor, effectiveFillOpacity],
  );
  const previewTextTool = useMemo(() => resolveStampPreviewTool(builtTextTool), [builtTextTool]);

  const builtReviewTool = useMemo(
    () =>
      buildSubmittalReviewStampTool({
        name: revName.trim() || undefined,
        companyName: revCompany,
        action: revAction,
        specSection: revSpec,
        submittalNo: revSubNo,
      }),
    [revName, revCompany, revAction, revSpec, revSubNo],
  );

  const qrPreview = useMemo(() => {
    const trimmed = qrPayload.trim();
    if (!trimmed) return { ok: false as const, error: "Enter a URL, sheet link, or text payload." };
    try {
      const src = buildQrStampDataUrl({ payload: trimmed, caption: qrCaption.trim() || undefined });
      return { ok: true as const, src };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  }, [qrPayload, qrCaption]);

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
      : tab === "review"
        ? !!revCompany.trim()
        : tab === "qr"
          ? qrPreview.ok
          : !busy && !!imgData;

  const saveAndPlace = () => {
    if (!canSave) return;
    const baseTool =
      tab === "text"
        ? builtTextTool
        : tab === "review"
          ? builtReviewTool
          : tab === "qr"
            ? buildImageStampTool({
                name: qrName.trim() || "QR Code Stamp",
                src: qrPreview.ok ? qrPreview.src : "",
                naturalWidth: 1,
                naturalHeight: qrCaption.trim() ? 1.12 : 1,
                placedWidthPt: qrSizePt,
              })
            : buildImageStampTool({
                name: imgName,
                src: imgData!.src,
                naturalWidth: imgData!.width,
                naturalHeight: imgData!.height,
                placedWidthPt,
              });
    const tool =
      tab !== "image" && tab !== "qr" && promptFields.length > 0
        ? { ...baseTool, promptFields }
        : baseTool;
    const saved = addToMyTools(tool);
    useSceneStore.getState().setActiveStampGroup(saved);
    onClose();
  };

  const addPromptField = () => {
    const label = newFieldLabel.trim();
    if (!label) return;
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || `field_${promptFields.length + 1}`;
    const id = promptFields.some((f) => f.id === slug) ? `${slug}_${promptFields.length + 1}` : slug;
    const next: StampPromptField = {
      id,
      label,
      kind: newFieldKind,
      ...(newFieldKind === "select" ? { options: ["Approved", "Revise", "Rejected"] } : {}),
    };
    setPromptFields((cur) => [...cur, next]);
    setNewFieldLabel("");
    if (tab === "text") insertToken(`{field:${id}}`);
    else if (tab === "review") setRevSubNo((cur) => (cur ? `${cur} {field:${id}}` : `{field:${id}}`));
  };

  const applyPromptPreset = (preset: "submittal" | "rfi") => {
    if (preset === "submittal") {
      setPromptFields([
        { id: "submittal_no", label: "Submittal No", kind: "text", required: true },
        { id: "spec_section", label: "Spec Section", kind: "text" },
        { id: "review_date", label: "Review Date", kind: "date" },
      ]);
      setRevSubNo("{field:submittal_no}");
      setRevSpec("{field:spec_section}");
    } else {
      setPromptFields([
        { id: "rfi_no", label: "RFI #", kind: "text", required: true },
        { id: "status", label: "Status", kind: "select", options: ["Open", "Answered", "Closed"] },
      ]);
      if (tab === "text") setBody((cur) => `${cur ? cur + " · " : ""}{field:rfi_no} ({field:status})`);
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal modal--wide"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.customStamp.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.customStamp.title")}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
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
            <button
              type="button"
              role="tab"
              aria-selected={tab === "review"}
              className={`tool${tab === "review" ? " sel" : ""}`}
              data-testid="stamp-tab-review"
              onClick={() => { setTab("review"); setError(null); }}
            >
              Review Stamp
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "qr"}
              className={`tool${tab === "qr" ? " sel" : ""}`}
              data-testid="stamp-tab-qr"
              onClick={() => { setTab("qr"); setError(null); }}
            >
              QR Code
            </button>
          </div>

          {tab === "qr" ? (
            <>
              <div className="stp-preview-box">
                {qrPreview.ok ? (
                  <img
                    src={qrPreview.src}
                    alt="QR code stamp preview"
                    style={{ maxWidth: 140, maxHeight: 156, background: "#fff", borderRadius: 4, padding: 4 }}
                  />
                ) : (
                  <span className="hint warn">{qrPreview.error}</span>
                )}
              </div>
              <label className="frow">
                <span>Stamp name</span>
                <input
                  type="text"
                  data-testid="stamp-qr-name"
                  value={qrName}
                  placeholder="Sheet QR Link"
                  onChange={(e) => setQrName(e.target.value)}
                />
              </label>
              <label className="frow">
                <span>URL / Payload</span>
                <input
                  type="text"
                  data-testid="stamp-qr-payload"
                  value={qrPayload}
                  placeholder="https://… or amalgative://open?…"
                  onChange={(e) => setQrPayload(e.target.value)}
                />
              </label>
              <label className="frow">
                <span>Caption (optional)</span>
                <input
                  type="text"
                  data-testid="stamp-qr-caption"
                  value={qrCaption}
                  placeholder="e.g. A-101 · Latest"
                  onChange={(e) => setQrCaption(e.target.value)}
                />
              </label>
              <label className="frow">
                <span>Size (pt)</span>
                <input
                  type="number"
                  min={48}
                  max={288}
                  step={12}
                  value={qrSizePt}
                  onChange={(e) => setQrSizePt(Math.max(48, Math.min(288, Number(e.target.value) || 96)))}
                />
              </label>
              <p className="hint">Generates a crisp vector SVG QR code stamp (up to 106 UTF-8 bytes, EC Level M) for title blocks and field sheets.</p>
            </>
          ) : tab === "review" ? (
            <>
              <label className="frow">
                <span>Stamp name</span>
                <input type="text" value={revName} placeholder="Submittal Review Block" onChange={(e) => setRevName(e.target.value)} />
              </label>
              <label className="frow">
                <span>Company / Firm</span>
                <input type="text" value={revCompany} placeholder="Reviewing Firm" onChange={(e) => setRevCompany(e.target.value)} />
              </label>
              <label className="frow">
                <span>Review Action</span>
                <Select<SubmittalReviewAction>
                  value={revAction}
                  ariaLabel="Review Action"
                  onChange={setRevAction}
                  options={SUBMITTAL_REVIEW_PRESETS.map((p) => ({ value: p.action, label: p.label }))}
                />
              </label>
              <label className="frow">
                <span>Spec Section</span>
                <input type="text" value={revSpec} placeholder="e.g. 23 05 00" onChange={(e) => setRevSpec(e.target.value)} />
              </label>
              <label className="frow">
                <span>Submittal No.</span>
                <input type="text" value={revSubNo} placeholder="e.g. S-01" onChange={(e) => setRevSubNo(e.target.value)} />
              </label>
              <p className="hint">Builds a bordered AEC submittal review block stamp with checkboxes and dynamic reviewer/date tokens.</p>
            </>
          ) : tab === "text" ? (
            <>
              <div className="stp-preview-box">
                <GroupSwatch tool={previewTextTool} size={128} />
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
                <span>Shape</span>
                <Select<StampShape>
                  value={shape}
                  ariaLabel="Stamp shape"
                  onChange={setShape}
                  options={[...STAMP_SHAPES]}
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
                <span>Text &amp; border</span>
                <div className="pnl-actions">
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
                  <ColorField
                    text={colorFieldText}
                    allowNone={false}
                    ariaLabel="Custom text and border color"
                    value={color}
                    onChange={(v) => v && setColor(v)}
                  />
                </div>
              </div>

              <div className="frow">
                <span>Background</span>
                <div className="dlg-row-inline--wrap">
                  <button
                    type="button"
                    className={`tool${bgMode === "none" ? " sel" : ""}`}
                    onClick={() => setBgMode("none")}
                  >
                    None
                  </button>
                  <button
                    type="button"
                    className={`tool${bgMode === "tint" ? " sel" : ""}`}
                    onClick={() => {
                      setBgMode("tint");
                      if (bgOpacity === "1") setBgOpacity("0.12");
                    }}
                  >
                    Tint
                  </button>
                  {BG_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`pnl-color-dot${bgMode === "custom" && bgColor === c ? " sel" : ""}`}
                      style={{ backgroundColor: c }}
                      onClick={() => {
                        setBgMode("custom");
                        setBgColor(c);
                        if (bgOpacity === "0.12") setBgOpacity("1");
                      }}
                      aria-label={`Background color ${c}`}
                    />
                  ))}
                  <ColorField
                    text={colorFieldText}
                    allowNone={false}
                    ariaLabel="Custom background color"
                    value={bgMode === "custom" ? bgColor : color}
                    onChange={(v) => {
                      if (!v) return;
                      setBgMode("custom");
                      setBgColor(v);
                      if (bgOpacity === "0.12") setBgOpacity("1");
                    }}
                  />
                </div>
              </div>

              {bgMode !== "none" && (
                <label className="frow">
                  <span>Background opacity</span>
                  <Select<string>
                    value={bgOpacity}
                    ariaLabel="Background opacity"
                    onChange={setBgOpacity}
                    options={[
                      { value: "0.12", label: "Subtle (12%)" },
                      { value: "0.25", label: "Light (25%)" },
                      { value: "0.5", label: "Medium (50%)" },
                      { value: "0.85", label: "Strong (85%)" },
                      { value: "1", label: "Solid (100%)" },
                    ]}
                  />
                </label>
              )}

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
                className="pnl-hidden-file"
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

          {tab !== "image" && tab !== "qr" && (
            <div className="pnl-section" data-testid="custom-stamp-prompts">
              <div className="pnl-subhead">Prompted Fields (filled on placement)</div>
              <div className="pnl-row-wrap">
                <button type="button" className="tool" onClick={() => applyPromptPreset("submittal")}>
                  + Submittal preset
                </button>
                <button type="button" className="tool" onClick={() => applyPromptPreset("rfi")}>
                  + RFI preset
                </button>
              </div>
              {promptFields.map((f) => (
                <div className="pp-box-row" key={f.id}>
                  <span>
                    {f.label} <code className="hint">{`{field:${f.id}}`}</code>
                  </span>
                  <span className="pnl-actions">
                    <span className="hint">{f.kind}</span>
                    <button
                      type="button"
                      className="tool"
                      aria-label={`Remove ${f.label}`}
                      onClick={() => setPromptFields((cur) => cur.filter((x) => x.id !== f.id))}
                    >
                      ×
                    </button>
                  </span>
                </div>
              ))}
              <div className="pnl-row-wrap">
                <input
                  type="text"
                  placeholder="Field label (e.g. Reviewer)"
                  value={newFieldLabel}
                  onChange={(e) => setNewFieldLabel(e.target.value)}
                />
                <Select<StampPromptField["kind"]>
                  value={newFieldKind}
                  ariaLabel="Prompt field type"
                  onChange={setNewFieldKind}
                  options={[
                    { value: "text", label: "Text" },
                    { value: "date", label: "Date" },
                    { value: "select", label: "Dropdown" },
                    { value: "checkbox", label: "Checkbox" },
                  ]}
                />
                <button type="button" className="tool" disabled={!newFieldLabel.trim()} onClick={addPromptField}>
                  + Add Field
                </button>
              </div>
            </div>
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

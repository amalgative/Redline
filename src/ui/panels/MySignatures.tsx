import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSettingsStore } from "../../state/settingsStore";
import { useSceneStore } from "../../state/sceneStore";
import { useDocumentsStore } from "../../state/documentsStore";
import { confirmAction } from "../../state/confirmStore";
import { newId } from "../../engine/scene/markup";
import {
  SIGNATURE_INK_COLORS,
  SIGNATURE_PLACED_HEIGHT,
  SIGNATURE_TYPE_STYLES,
  formatSignatureDetailLines,
  localSignatureDate,
  renderSignatureBlock,
  strokesToPng,
  type SavedSignature,
  type SignatureDetails,
  type SignatureTypeStyleId,
  type Stroke,
} from "../../engine/signature/signatureImage";

/**
 * "My signatures" — interactive Fill & Sign e-signature builder and placer.
 *
 * ## ⚠⚠⚠ A VISUAL E-SIGNATURE STAMP, NOT A CRYPTOGRAPHIC CERTIFICATE SIGNATURE
 *
 * This builds a composite PNG of the user's signature mark (typed, drawn, or
 * imported) plus optional signer details (name, title, date, reason, location)
 * and places it as an image markup. It proves nothing cryptographically and must
 * never be described as a verified X.509 digital signature.
 */
const REASON_PRESETS = ["Approved", "Reviewed", "Issued for Construction", "Issued for Permit"];

function makeDomCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

export function MySignatures() {
  const signatures = useSettingsStore((s) => s.settings.signatures);
  const activeId = useSettingsStore((s) => s.settings.activeSignatureId);
  const signerName = useSettingsStore((s) => s.settings.signature.name);
  const signerTitle = useSettingsStore((s) => s.settings.signature.title);
  const activeDocId = useDocumentsStore((s) => s.activeDocId);
  const activeTool = useSceneStore((s) => s.activeTool);
  const setActiveTool = useSceneStore((s) => s.setActiveTool);

  const [mode, setMode] = useState<"type" | "draw" | "import">("type");
  const [customTyped, setCustomTyped] = useState("");
  const [typeStyle, setTypeStyle] = useState<SignatureTypeStyleId>("script");
  const [inkColor, setInkColor] = useState<string>(SIGNATURE_INK_COLORS[0].value);

  const [includeDetails, setIncludeDetails] = useState(true);
  const [includeWatermark, setIncludeWatermark] = useState(true);
  const [reason, setReason] = useState("");
  const [location, setLocation] = useState("");
  const [signDate, setSignDate] = useState(() => localSignatureDate());

  const [imported, setImported] = useState<{
    name: string;
    img: HTMLImageElement;
    w: number;
    h: number;
  } | null>(null);

  const drawCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const drawingRef = useRef(false);
  const [strokeVersion, setStrokeVersion] = useState(0);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const reasonListId = useId();

  const updateIdentity = (patch: Partial<{ name: string; title: string }>) => {
    useSettingsStore.getState().update((st) => ({
      ...st,
      signature: { ...st.signature, ...patch },
    }));
  };

  const effectiveTyped = (customTyped || signerName).trim();

  const detailsObj: SignatureDetails | undefined = useMemo(
    () =>
      includeDetails
        ? {
            name: signerName,
            title: signerTitle,
            date: signDate,
            reason,
            location,
          }
        : undefined,
    [includeDetails, signerName, signerTitle, signDate, reason, location],
  );

  const buildCurrentBlock = () => {
    if (mode === "type") {
      if (!effectiveTyped) return null;
      return renderSignatureBlock({
        mark: { mode: "typed", text: effectiveTyped, styleId: typeStyle, color: inkColor },
        details: detailsObj,
        watermark: includeWatermark,
        makeCanvas: makeDomCanvas,
      });
    }

    if (mode === "draw") {
      if (!includeWatermark && (!detailsObj || formatSignatureDetailLines(detailsObj).length === 0)) {
        const png = strokesToPng(strokesRef.current, {
          color: inkColor,
          makeCanvas: makeDomCanvas,
        });
        return png ? { ...png, placedHeight: SIGNATURE_PLACED_HEIGHT } : null;
      }
      return renderSignatureBlock({
        mark: { mode: "strokes", strokes: strokesRef.current, color: inkColor },
        details: detailsObj,
        watermark: includeWatermark,
        makeCanvas: makeDomCanvas,
      });
    }

    if (mode === "import" && imported) {
      return renderSignatureBlock({
        mark: {
          mode: "graphic",
          w: imported.w,
          h: imported.h,
          draw: (ctx, x, y, w, h) => {
            ctx.drawImage(imported.img, x, y, w, h);
          },
        },
        details: detailsObj,
        watermark: includeWatermark,
        makeCanvas: makeDomCanvas,
      });
    }

    return null;
  };

  const [preview, setPreview] = useState<{ src: string; w: number; h: number; placedHeight: number } | null>(null);

  useEffect(() => {
    setPreview(buildCurrentBlock());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, effectiveTyped, typeStyle, inkColor, detailsObj, includeWatermark, strokeVersion, imported]);

  const paintDrawPad = (color = inkColor) => {
    const c = drawCanvasRef.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    for (const s of strokesRef.current) {
      if (!s.length) continue;
      ctx.beginPath();
      if (s.length === 1) {
        ctx.moveTo(s[0].x, s[0].y);
        ctx.lineTo(s[0].x, s[0].y);
      } else {
        ctx.moveTo(s[0].x, s[0].y);
        for (let i = 1; i < s.length; i++) ctx.lineTo(s[i].x, s[i].y);
      }
      ctx.stroke();
    }
  };

  useEffect(() => {
    if (mode === "draw") paintDrawPad(inkColor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, inkColor]);

  const canvasPoint = (e: React.PointerEvent) => {
    const c = e.target as HTMLCanvasElement;
    const r = c.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * c.width) / Math.max(r.width, 1),
      y: ((e.clientY - r.top) * c.height) / Math.max(r.height, 1),
    };
  };

  const onFile = (f: File | null) => {
    if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      const src = String(r.result || "");
      if (!src.startsWith("data:image/")) return;
      const img = new Image();
      img.onload = () => {
        setImported({
          name: f.name.replace(/\.[^.]+$/, "") || "Imported",
          img,
          w: img.width,
          h: img.height,
        });
      };
      img.src = src;
    };
    r.readAsDataURL(f);
  };

  const save = (sig: SavedSignature, arm: boolean) => {
    useSettingsStore.getState().update((st) => ({
      ...st,
      signatures: [...st.signatures, sig],
      // ⚠ A signature you just made is the one you want to stamp.
      activeSignatureId: sig.id,
    }));
    if (arm && activeDocId) {
      setActiveTool("signature");
    }
  };

  const handleSave = (arm: boolean) => {
    const block = buildCurrentBlock();
    if (!block) return;
    const fallbackName =
      mode === "type"
        ? effectiveTyped
        : mode === "import" && imported
          ? imported.name
          : signerName.trim() || "Drawn signature";
    save(
      {
        id: newId(),
        label: fallbackName,
        src: block.src,
        w: block.w,
        h: block.h,
        placedHeight: block.placedHeight,
      },
      arm,
    );
  };

  const remove = async (s: SavedSignature) => {
    if (
      !(await confirmAction({
        message: `Delete saved signature “${s.label}”?`,
        confirmLabel: "Delete",
      }))
    )
      return;
    useSettingsStore.getState().update((st) => ({
      ...st,
      signatures: st.signatures.filter((item) => item.id !== s.id),
      activeSignatureId: st.activeSignatureId === s.id ? "" : st.activeSignatureId,
    }));
  };

  const setActive = (id: string) =>
    useSettingsStore.getState().update((st) => ({ ...st, activeSignatureId: id }));

  const armTool = (id: string) => {
    setActive(id);
    if (activeDocId) setActiveTool("signature");
  };

  const isPlacing = activeTool === "signature" && !!activeDocId && signatures.length > 0;

  return (
    <div className="pnl-sig-form">
      <p className="pnl-note">
        Visual e-signature stamp — places your signature &amp; details onto the page (not a certificate signature).
      </p>

      {isPlacing && (
        <div className="pnl-sig-banner" role="status">
          <span>Click anywhere on the sheet to place your signature (Esc to cancel).</span>
          <button type="button" className="tool" onClick={() => setActiveTool("select")}>
            Done
          </button>
        </div>
      )}

      <label className="pnl-sig-field">
        <span className="pnl-sig-label">Full Name</span>
        <input
          type="text"
          className="pnl-inp"
          aria-label="Signer full name"
          placeholder="Your full name"
          value={signerName}
          onChange={(e) => updateIdentity({ name: e.target.value })}
        />
      </label>

      <label className="pnl-sig-field">
        <span className="pnl-sig-label">Title / Role (optional)</span>
        <input
          type="text"
          className="pnl-inp"
          aria-label="Signer title or role"
          placeholder="e.g. Principal Engineer"
          value={signerTitle}
          onChange={(e) => updateIdentity({ title: e.target.value })}
        />
      </label>

      <div className="pnl-sig-grid">
        <label className="pnl-sig-field">
          <span className="pnl-sig-label">Reason</span>
          <input
            type="text"
            className="pnl-inp"
            aria-label="Signing reason"
            placeholder="e.g. Approved"
            list={reasonListId}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <datalist id={reasonListId}>
            {REASON_PRESETS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </label>

        <label className="pnl-sig-field">
          <span className="pnl-sig-label">Location</span>
          <input
            type="text"
            className="pnl-inp"
            aria-label="Signing location"
            placeholder="City / office"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </label>
      </div>

      <label className="pnl-sig-check">
        <input
          type="checkbox"
          checked={includeDetails}
          onChange={(e) => setIncludeDetails(e.target.checked)}
        />
        <span>Include details &amp; date under signature</span>
      </label>

      {includeDetails && (
        <label className="pnl-sig-field">
          <span className="pnl-sig-label">Date</span>
          <input
            type="text"
            className="pnl-inp"
            aria-label="Signing date"
            placeholder="YYYY-MM-DD"
            value={signDate}
            onChange={(e) => setSignDate(e.target.value)}
          />
        </label>
      )}

      <label className="pnl-sig-check">
        <input
          type="checkbox"
          checked={includeWatermark}
          onChange={(e) => setIncludeWatermark(e.target.checked)}
        />
        <span>Show Amalgative Redline watermark</span>
      </label>

      <div className="pnl-sig-tabs" role="tablist" aria-label="Signature input method">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "type"}
          className={mode === "type" ? "tool active" : "tool"}
          onClick={() => setMode("type")}
        >
          Type
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "draw"}
          className={mode === "draw" ? "tool active" : "tool"}
          onClick={() => setMode("draw")}
        >
          Draw
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "import"}
          className={mode === "import" ? "tool active" : "tool"}
          onClick={() => setMode("import")}
        >
          Import
        </button>
      </div>

      {mode === "type" && (
        <>
          <label className="pnl-sig-field">
            <span className="pnl-sig-label">Signature mark (optional override)</span>
            <input
              type="text"
              className="pnl-inp"
              aria-label="Signature text"
              placeholder={signerName.trim() ? `Using “${signerName.trim()}” (or enter initials)` : "Type your signature…"}
              value={customTyped}
              onChange={(e) => setCustomTyped(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSave(!!activeDocId)}
            />
          </label>
          <div className="pnl-sig-grid">
            <label className="pnl-sig-field">
              <span className="pnl-sig-label">Style</span>
              <select
                className="pnl-inp"
                aria-label="Signature style"
                value={typeStyle}
                onChange={(e) => setTypeStyle(e.target.value as SignatureTypeStyleId)}
              >
                {SIGNATURE_TYPE_STYLES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="pnl-sig-field">
              <span className="pnl-sig-label">Ink</span>
              <select
                className="pnl-inp"
                aria-label="Ink color"
                value={inkColor}
                onChange={(e) => setInkColor(e.target.value)}
              >
                {SIGNATURE_INK_COLORS.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </>
      )}

      {mode === "draw" && (
        <>
          <canvas
            ref={drawCanvasRef}
            width={240}
            height={84}
            className="pnl-sig-canvas"
            aria-label="Draw your signature"
            onPointerDown={(e) => {
              drawingRef.current = true;
              (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);
              strokesRef.current.push([canvasPoint(e)]);
              setStrokeVersion((n) => n + 1);
              paintDrawPad();
            }}
            onPointerMove={(e) => {
              if (!drawingRef.current) return;
              strokesRef.current[strokesRef.current.length - 1]?.push(canvasPoint(e));
              setStrokeVersion((n) => n + 1);
              paintDrawPad();
            }}
            onPointerUp={() => (drawingRef.current = false)}
            onPointerLeave={() => (drawingRef.current = false)}
          />
          <div className="pnl-toolbar">
            {SIGNATURE_INK_COLORS.map((c) => (
              <button
                key={c.value}
                type="button"
                className={`tool${inkColor === c.value ? " active" : ""}`}
                aria-label={`${c.label} ink`}
                title={`${c.label} ink`}
                onClick={() => {
                  setInkColor(c.value);
                  paintDrawPad(c.value);
                }}
              >
                {c.label}
              </button>
            ))}
            <button
              type="button"
              className="tool"
              disabled={strokesRef.current.length === 0}
              onClick={() => {
                strokesRef.current.pop();
                setStrokeVersion((n) => n + 1);
                paintDrawPad();
              }}
            >
              Undo
            </button>
            <button
              type="button"
              className="tool"
              disabled={strokesRef.current.length === 0}
              onClick={() => {
                strokesRef.current = [];
                setStrokeVersion((n) => n + 1);
                paintDrawPad();
              }}
            >
              Clear
            </button>
          </div>
        </>
      )}

      {mode === "import" && (
        <div className="pnl-toolbar">
          <button type="button" className="tool" onClick={() => fileRef.current?.click()}>
            {imported ? "Replace Image…" : "Choose Image…"}
          </button>
          {imported && (
            <>
              <span className="hint pnl-grow">{imported.name}</span>
              <button type="button" className="tool" onClick={() => setImported(null)}>
                Clear
              </button>
            </>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            aria-label="Import a signature image"
            onChange={(e) => {
              onFile(e.target.files?.[0] ?? null);
              // ⚠ Cleared so importing the SAME file twice fires `change` again.
              e.target.value = "";
            }}
          />
        </div>
      )}

      <div className="pnl-sig-field">
        <span className="pnl-sig-label">Preview</span>
        <div className="pnl-sig-card">
          {preview ? (
            <img src={preview.src} alt="Signature preview" />
          ) : (
            <span>
              {mode === "type"
                ? "Enter your Full Name above to preview your signature"
                : mode === "draw"
                  ? "Draw your signature above"
                  : "Choose a signature image to preview"}
            </span>
          )}
        </div>
      </div>

      <div className="pnl-sig-actions">
        {activeDocId ? (
          <>
            <button
              type="button"
              className="btn"
              disabled={!preview}
              title="Save & Place on Sheet"
              onClick={() => handleSave(true)}
            >
              Save &amp; Place
            </button>
            <button
              type="button"
              className="tool"
              disabled={!preview}
              onClick={() => handleSave(false)}
            >
              Save
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn"
            disabled={!preview}
            onClick={() => handleSave(false)}
          >
            Save Signature
          </button>
        )}
      </div>

      {signatures.length > 0 && (
        <div className="pnl-sig-saved">
          <span className="pnl-sig-label">Saved signatures ({signatures.length})</span>
          {signatures.map((s) => {
            const isSelected = s.id === activeId;
            const isArmed = isPlacing && isSelected;
            return (
              <div
                className={`pnl-sig-item${isSelected ? " pnl-sig-item--active" : ""}`}
                key={s.id}
              >
                <span className="act-reorder">
                  <input
                    type="radio"
                    name="active-signature"
                    checked={isSelected}
                    onChange={() => setActive(s.id)}
                    aria-label={`Use ${s.label}`}
                  />
                  <span className="pnl-sig-preview">
                    <img src={s.src} alt={s.label} className="pnl-sig-item-thumb" />
                  </span>
                </span>
                <span className="act-reorder">
                  <button
                    type="button"
                    className={isArmed ? "tool active" : "tool"}
                    disabled={!activeDocId}
                    onClick={() => armTool(s.id)}
                    title={
                      activeDocId
                        ? "Click sheet to place signature"
                        : "Open a document to place signature"
                    }
                  >
                    {isArmed ? "Placing…" : "Place"}
                  </button>
                  <button
                    type="button"
                    className="act-move"
                    aria-label={`Delete ${s.label}`}
                    onClick={() => void remove(s)}
                  >
                    ✕
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

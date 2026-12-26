import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "./useT";
import {
  PHOTO_ANNOTATOR_COLORS,
  bakeAnnotatedPhoto,
  createPhotoAnnotation,
  drawPhotoAnnotations,
  type PhotoAnnotation,
  type PhotoAnnotationTool,
} from "../engine/scene/photoMarkup";
import { useModalEscape } from "./useModalEscape";

interface Props {
  open: boolean;
  photoSrc: string;
  photoLabel: string;
  onSave: (annotatedDataUrl: string, width: number, height: number) => void;
  onClose: () => void;
}

const TOOL_BUTTONS: readonly { id: PhotoAnnotationTool; label: string }[] = [
  { id: "arrow", label: "Arrow" },
  { id: "rect", label: "Box" },
  { id: "circle", label: "Circle" },
  { id: "freehand", label: "Ink" },
  { id: "callout", label: "Callout" },
];

const STROKE_WIDTHS = [2, 4, 6] as const;

export function PhotoAnnotatorDialog({ open, photoSrc, photoLabel, onSave, onClose }: Props) {
  const tr = useT();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [imgSize, setImgSize] = useState<{ w: number; h: number }>({ w: 800, h: 600 });
  const [imgReady, setImgReady] = useState(false);
  const [tool, setTool] = useState<PhotoAnnotationTool>("arrow");
  const [color, setColor] = useState<string>(PHOTO_ANNOTATOR_COLORS[0]);
  const [strokeWidth, setStrokeWidth] = useState<number>(4);
  const [calloutText, setCalloutText] = useState("Check");
  const [annotations, setAnnotations] = useState<PhotoAnnotation[]>([]);
  const [draft, setDraft] = useState<PhotoAnnotation | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const freehandRef = useRef<{ x: number; y: number }[]>([]);

  useModalEscape(open, onClose);

  useEffect(() => {
    if (!open) return;
    setAnnotations([]);
    setDraft(null);
    setError(null);
    setImgReady(false);
    const img = new Image();
    img.onload = () => {
      imgRef.current = img;
      setImgSize({ w: Math.max(1, img.naturalWidth || 800), h: Math.max(1, img.naturalHeight || 600) });
      setImgReady(true);
    };
    img.onerror = () => {
      setError("Could not load site photo for annotation.");
    };
    img.src = photoSrc;
  }, [open, photoSrc]);

  useEffect(() => {
    if (!open || !imgReady) return;
    const canvas = canvasRef.current;
    const img = imgRef.current;
    if (!canvas || !img) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const all = draft ? [...annotations, draft] : annotations;
    drawPhotoAnnotations(ctx, canvas.width, canvas.height, all);
  }, [open, imgReady, imgSize, annotations, draft]);

  if (!open) return null;

  const normPoint = (e: ReactPointerEvent<HTMLCanvasElement>): { x: number; y: number } => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!imgReady) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const pt = normPoint(e);
    if (tool === "callout") {
      const next = createPhotoAnnotation({
        kind: "callout",
        color,
        strokeWidth,
        x: pt.x,
        y: pt.y,
        text: calloutText.trim() || "Check",
      });
      setAnnotations((prev) => [...prev, next]);
      return;
    }
    dragStartRef.current = pt;
    if (tool === "freehand") {
      freehandRef.current = [pt];
      setDraft(createPhotoAnnotation({ kind: "freehand", color, strokeWidth, points: [pt] }));
    } else {
      setDraft(
        createPhotoAnnotation({
          kind: tool,
          color,
          strokeWidth,
          x1: pt.x,
          y1: pt.y,
          x2: pt.x,
          y2: pt.y,
        }),
      );
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!dragStartRef.current) return;
    const pt = normPoint(e);
    const start = dragStartRef.current;
    if (tool === "freehand") {
      freehandRef.current.push(pt);
      setDraft(
        createPhotoAnnotation({
          kind: "freehand",
          color,
          strokeWidth,
          points: [...freehandRef.current],
        }),
      );
    } else if (tool !== "callout") {
      setDraft(
        createPhotoAnnotation({
          kind: tool,
          color,
          strokeWidth,
          x1: start.x,
          y1: start.y,
          x2: pt.x,
          y2: pt.y,
        }),
      );
    }
  };

  const commitDraft = () => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    if (draft) {
      setAnnotations((prev) => [...prev, draft]);
      setDraft(null);
    }
    freehandRef.current = [];
  };

  const handleSave = () => {
    const img = imgRef.current;
    if (!img || !imgReady) return;
    try {
      const dataUrl = bakeAnnotatedPhoto(img, imgSize.w, imgSize.h, annotations, 0.88);
      onSave(dataUrl, imgSize.w, imgSize.h);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal modal--wide"
        data-testid="photo-annotator-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={tr("dlg.photo.title")}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="modal-head">
          <strong>{tr("dlg.photo.title")} — {photoLabel || "Site Photo"}</strong>
        </header>
        <div className="modal-body dlg-body dlg-form">
          <div className="pa-toolbar" role="toolbar" aria-label="Photo annotation tools">
            {TOOL_BUTTONS.map((tb) => (
              <button
                key={tb.id}
                type="button"
                className={`tool${tool === tb.id ? " sel" : ""}`}
                aria-pressed={tool === tb.id}
                data-testid={`pa-tool-${tb.id}`}
                onClick={() => setTool(tb.id)}
              >
                {tb.label}
              </button>
            ))}
            <div className="pa-swatches" role="group" aria-label="Annotation color">
              {PHOTO_ANNOTATOR_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`pa-swatch${color === hex ? " pa-swatch--active" : ""}`}
                  style={{ backgroundColor: hex }}
                  aria-label={`Color ${hex}`}
                  aria-pressed={color === hex}
                  onClick={() => setColor(hex)}
                />
              ))}
            </div>
            <div className="pnl-btnrow">
              {STROKE_WIDTHS.map((w) => (
                <button
                  key={w}
                  type="button"
                  className={`tool${strokeWidth === w ? " sel" : ""}`}
                  aria-pressed={strokeWidth === w}
                  onClick={() => setStrokeWidth(w)}
                >
                  {w}px
                </button>
              ))}
            </div>
            <button
              type="button"
              className="tool"
              data-testid="pa-undo-btn"
              disabled={annotations.length === 0}
              onClick={() => setAnnotations((prev) => prev.slice(0, -1))}
            >
              Undo
            </button>
            <button
              type="button"
              className="tool"
              data-testid="pa-clear-btn"
              disabled={annotations.length === 0}
              onClick={() => setAnnotations([])}
            >
              Clear
            </button>
          </div>
          {tool === "callout" && (
            <label className="frow">
              <span>Callout Text</span>
              <input
                type="text"
                data-testid="pa-callout-text"
                value={calloutText}
                placeholder="Label placed on click"
                onChange={(e) => setCalloutText(e.target.value)}
              />
            </label>
          )}
          <div className="pa-canvas-wrap">
            <canvas
              ref={canvasRef}
              className="pa-canvas"
              data-testid="pa-canvas"
              width={imgSize.w}
              height={imgSize.h}
              aria-label="Site photo drawing canvas"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={commitDraft}
              onPointerCancel={commitDraft}
            />
          </div>
          {error && (
            <p className="hint warn" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer className="modal-foot">
          <span className="dlg-foot-meta" role="status" aria-live="polite">
            {annotations.length} annotation{annotations.length === 1 ? "" : "s"}
          </span>
          <span className="spacer" />
          <button type="button" className="tool" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn"
            data-testid="pa-save-btn"
            disabled={!imgReady}
            onClick={handleSave}
          >
            Save Annotated Photo
          </button>
        </footer>
      </div>
    </div>
  );
}

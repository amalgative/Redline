import { newId } from "./markup";

export type PhotoAnnotationTool = "arrow" | "rect" | "circle" | "freehand" | "callout";

export const PHOTO_ANNOTATOR_COLORS = [
  "#e5484d",
  "#f59e0b",
  "#10b981",
  "#3b82f6",
  "#ffffff",
] as const;

export interface PhotoAnnotationBase {
  id: string;
  color: string;
  strokeWidth: number;
}

export interface PhotoArrowAnnotation extends PhotoAnnotationBase {
  kind: "arrow";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PhotoRectAnnotation extends PhotoAnnotationBase {
  kind: "rect";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PhotoCircleAnnotation extends PhotoAnnotationBase {
  kind: "circle";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface PhotoFreehandAnnotation extends PhotoAnnotationBase {
  kind: "freehand";
  points: { x: number; y: number }[];
}

export interface PhotoCalloutAnnotation extends PhotoAnnotationBase {
  kind: "callout";
  x: number;
  y: number;
  text: string;
}

export type PhotoAnnotation =
  | PhotoArrowAnnotation
  | PhotoRectAnnotation
  | PhotoCircleAnnotation
  | PhotoFreehandAnnotation
  | PhotoCalloutAnnotation;

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

function clampNorm(v: number): number {
  if (!Number.isFinite(v)) return 0;
  if (v < 0) return 0;
  if (v > 1) return 1;
  return v;
}

/** Create a normalized (0..1) photo annotation with coordinates clamped to image bounds. */
export function createPhotoAnnotation(input: DistributiveOmit<PhotoAnnotation, "id">): PhotoAnnotation {
  const id = newId();
  const strokeWidth = Math.max(1, Math.min(24, Number.isFinite(input.strokeWidth) ? input.strokeWidth : 3));
  if (input.kind === "freehand") {
    return {
      ...input,
      id,
      strokeWidth,
      points: input.points.map((pt) => ({ x: clampNorm(pt.x), y: clampNorm(pt.y) })),
    };
  }
  if (input.kind === "callout") {
    return {
      ...input,
      id,
      strokeWidth,
      x: clampNorm(input.x),
      y: clampNorm(input.y),
      text: (input.text || "Note").trim() || "Note",
    };
  }
  return {
    ...input,
    id,
    strokeWidth,
    x1: clampNorm(input.x1),
    y1: clampNorm(input.y1),
    x2: clampNorm(input.x2),
    y2: clampNorm(input.y2),
  };
}

/** Render normalized photo annotations onto a 2D canvas context scaled to `width × height`. */
export function drawPhotoAnnotations(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  annotations: readonly PhotoAnnotation[],
): void {
  const scaleFactor = Math.max(1, Math.min(width, height) / 480);
  for (const ann of annotations) {
    ctx.save();
    ctx.strokeStyle = ann.color;
    ctx.fillStyle = ann.color;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const lw = Math.max(1.5, ann.strokeWidth * scaleFactor);
    ctx.lineWidth = lw;

    if (ann.kind === "arrow") {
      const x1 = ann.x1 * width;
      const y1 = ann.y1 * height;
      const x2 = ann.x2 * width;
      const y2 = ann.y2 * height;
      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(10 * scaleFactor, lw * 4);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
      ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
      ctx.closePath();
      ctx.fill();
    } else if (ann.kind === "rect") {
      const x = Math.min(ann.x1, ann.x2) * width;
      const y = Math.min(ann.y1, ann.y2) * height;
      const w = Math.abs(ann.x2 - ann.x1) * width;
      const h = Math.abs(ann.y2 - ann.y1) * height;
      ctx.beginPath();
      ctx.rect(x, y, w, h);
      ctx.stroke();
    } else if (ann.kind === "circle") {
      const cx = ((ann.x1 + ann.x2) / 2) * width;
      const cy = ((ann.y1 + ann.y2) / 2) * height;
      const rx = Math.max(1, (Math.abs(ann.x2 - ann.x1) / 2) * width);
      const ry = Math.max(1, (Math.abs(ann.y2 - ann.y1) / 2) * height);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (ann.kind === "freehand") {
      if (ann.points.length >= 2) {
        ctx.beginPath();
        ctx.moveTo(ann.points[0]!.x * width, ann.points[0]!.y * height);
        for (let i = 1; i < ann.points.length; i++) {
          ctx.lineTo(ann.points[i]!.x * width, ann.points[i]!.y * height);
        }
        ctx.stroke();
      }
    } else if (ann.kind === "callout") {
      const px = ann.x * width;
      const py = ann.y * height;
      const fontSize = Math.round(Math.max(13, 14 * scaleFactor));
      ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
      const metrics = ctx.measureText(ann.text);
      const padX = Math.round(7 * scaleFactor);
      const padY = Math.round(4 * scaleFactor);
      const pillW = Math.ceil(metrics.width + padX * 2);
      const pillH = Math.ceil(fontSize + padY * 2);
      const boxX = Math.max(2, Math.min(width - pillW - 2, px));
      const boxY = Math.max(2, Math.min(height - pillH - 2, py - pillH));
      const isLightInk = ann.color.toLowerCase() === "#ffffff";

      ctx.fillStyle = isLightInk ? "rgba(18, 22, 30, 0.88)" : ann.color;
      ctx.strokeStyle = isLightInk ? "#ffffff" : "rgba(18, 22, 30, 0.6)";
      ctx.lineWidth = Math.max(1, scaleFactor);
      ctx.beginPath();
      ctx.rect(boxX, boxY, pillW, pillH);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = isLightInk ? "#ffffff" : "#111318";
      ctx.textBaseline = "middle";
      ctx.fillText(ann.text, boxX + padX, boxY + pillH / 2);
    }

    ctx.restore();
  }
}

/** Bake base photo image + vector annotations into an offline JPEG data URL. */
export function bakeAnnotatedPhoto(
  image: CanvasImageSource,
  width: number,
  height: number,
  annotations: readonly PhotoAnnotation[],
  quality = 0.88,
): string {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const canvas = document.createElement("canvas");
  canvas.width = safeW;
  canvas.height = safeH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable for photo export.");
  ctx.drawImage(image, 0, 0, safeW, safeH);
  drawPhotoAnnotations(ctx, safeW, safeH, annotations);
  return canvas.toDataURL("image/jpeg", quality);
}

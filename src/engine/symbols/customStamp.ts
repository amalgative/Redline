import type { CustomTool } from "../settings/schema";
import type { ImageMarkup, Markup, RectangleMarkup, TextMarkup } from "../scene/markup";
import { newId } from "../scene/markup";
import { previewStampLabel } from "./stampVars";

export type StampBorder = "single" | "double" | "none";
export type StampSize = "sm" | "md" | "lg";

export interface TextStampSpec {
  name: string;
  caption: string;
  body: string;
  color: string;
  border: StampBorder;
  tintedFill: boolean;
  size: StampSize;
}

const SIZE_DIMS: Record<StampSize, { w: number; h: number; capPt: number; bodyPt: number }> = {
  sm: { w: 124, h: 42, capPt: 11, bodyPt: 8.5 },
  md: { w: 172, h: 54, capPt: 14, bodyPt: 10 },
  lg: { w: 224, h: 66, capPt: 17, bodyPt: 11.5 },
};

function baseFields(subject: string, strokeColor: string) {
  return {
    id: newId(),
    page: 0,
    layerId: "layer-default",
    author: "",
    createdAt: 0,
    subject,
    strokeColor,
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null as string | null,
    fillOpacity: 1,
    lineStyle: "solid" as const,
  };
}

/**
 * Build a composite-stamp `CustomTool` (`baseTool: "group"`) with optional
 * single/double border, tinted wash, bold caption, and optional dynamic body
 * line (retaining `{date}`, `{user}`, `{sheet}`, `{count}`, `{alpha}`, etc.
 * so `groupStampMarkups` expands them cleanly on every placement).
 */
export function buildTextStampTool(spec: TextStampSpec): CustomTool {
  const caption = spec.caption.trim();
  const body = spec.body.trim();
  const name = spec.name.trim() || caption || body || "Custom Stamp";
  const dims = SIZE_DIMS[spec.size];

  const expandedLongest = Math.max(
    caption.length,
    (previewStampLabel(body) ?? body).length * 0.72,
  );
  const w = Math.max(dims.w, Math.min(340, Math.round(expandedLongest * dims.capPt * 0.65 + 28)));
  const h = caption && body ? dims.h : Math.round(dims.h * 0.8);
  const subject = caption || name;
  const markups: Markup[] = [];

  const outer: RectangleMarkup = {
    ...baseFields(subject, spec.color),
    type: "rectangle",
    x: 0,
    y: 0,
    width: w,
    height: h,
    strokeWidth: spec.border === "none" ? 0 : 2,
    noStroke: spec.border === "none",
    fillColor: spec.tintedFill ? spec.color : null,
    fillOpacity: spec.tintedFill ? 0.08 : 0,
  };
  markups.push(outer);

  if (spec.border === "double") {
    const inset = 4;
    const inner: RectangleMarkup = {
      ...baseFields(subject, spec.color),
      type: "rectangle",
      x: inset,
      y: inset,
      width: Math.max(8, w - inset * 2),
      height: Math.max(8, h - inset * 2),
      strokeWidth: 1,
      fillColor: null,
      fillOpacity: 0,
    };
    markups.push(inner);
  }

  const makeText = (
    content: string,
    y: number,
    height: number,
    fontSize: number,
    bold: boolean,
  ): TextMarkup => ({
    ...baseFields(subject, spec.color),
    type: "text",
    strokeWidth: 0,
    noStroke: true,
    fillColor: null,
    fillOpacity: 0,
    x: 6,
    y,
    width: Math.max(12, w - 12),
    height,
    content,
    fontFamily: "Helvetica",
    fontSize,
    textColor: spec.color,
    bold,
    italic: false,
    underline: false,
    align: "center",
    vAlign: "middle",
    autoSize: false,
    lineHeight: 1.15,
  });

  if (caption && body) {
    const padY = spec.border === "double" ? 6 : 4;
    const innerH = h - padY * 2;
    const capH = Math.round(innerH * 0.56);
    const bodyH = innerH - capH;
    // Canonical Y-up: caption sits on the upper half, body on the lower half.
    markups.push(makeText(caption, padY + bodyH, capH, dims.capPt, true));
    markups.push(makeText(body, padY, bodyH, dims.bodyPt, false));
  } else {
    const text = caption || body || "STAMP";
    markups.push(makeText(text, 4, h - 8, dims.capPt, true));
  }

  return {
    id: newId(),
    name,
    baseTool: "group",
    style: { strokeColor: spec.color },
    markups,
  };
}

/**
 * Resolve dynamic `{tokens}` inside a preview copy of a composite stamp so
 * `GroupSwatch` displays concrete preview text without mutating the template.
 */
export function resolveStampPreviewTool(tool: CustomTool): CustomTool {
  if (!tool.markups?.length) return tool;
  return {
    ...tool,
    markups: tool.markups.map((raw) => {
      const m = raw as Markup & { content?: string };
      if ((m.type === "text" || m.type === "callout") && typeof m.content === "string") {
        return { ...m, content: previewStampLabel(m.content) ?? m.content };
      }
      return m;
    }),
  };
}

/**
 * Build a composite stamp `CustomTool` wrapping a rasterized PNG/JPEG artwork
 * (imported logo, seal, or rendered PDF page).
 */
export function buildImageStampTool(args: {
  name: string;
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  placedWidthPt: number;
}): CustomTool {
  const nw = Math.max(1, args.naturalWidth);
  const nh = Math.max(1, args.naturalHeight);
  const width = Math.max(24, Math.min(400, Math.round(args.placedWidthPt)));
  const height = Math.max(16, Math.round((width * nh) / nw));
  const name = args.name.trim() || "Image Stamp";

  const img: ImageMarkup = {
    ...baseFields(name, "#1a1a1a"),
    type: "image",
    src: args.src,
    x: 0,
    y: 0,
    width,
    height,
  };

  return {
    id: newId(),
    name,
    baseTool: "group",
    style: {},
    markups: [img],
  };
}

import { newId, type ArrowHead } from "../scene/markup";
import type { CustomTool } from "../settings/schema";
import { CustomToolSchema } from "../settings/subSchemas";

/**
 * Bluebeam `.btx` XML toolset importer + shared toolset import diagnostics.
 *
 * Parses `<RevuToolChest>` / `<ToolChest>` XML files produced by Bluebeam Revu
 * (supporting both direct XML child fields and hex-encoded `<Raw>` PDF
 * annotation dictionary streams) using detect · retain · report: supported tools
 * become validated `CustomTool` entries with fresh IDs; unsupported entries are
 * returned in `refused` with a plain-English reason rather than silently dropped
 * or failing the entire file.
 */

export interface ToolSetRefusal {
  index: number;
  name: string;
  reason: string;
}

export interface ToolSetImportResult {
  name: string;
  tools: CustomTool[];
  refused: ToolSetRefusal[];
  /** Fatal file-level error (malformed XML/JSON or wrong root element). */
  fileRefusal?: string;
}

export interface XmlParserLike {
  parseFromString(str: string, type: string): Document;
}

const VALID_ARROW_HEADS = new Set<ArrowHead>(["arrow", "open", "dot", "bar", "none"]);

/** Convert RGB components (either 0..1 PDF floats or 0..255 ints) to `#rrggbb`. */
function rgbToHex(r: number, g: number, b: number, forceUnit = false): string {
  const unit = forceUnit || (r <= 1 && g <= 1 && b <= 1);
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(unit ? v * 255 : v)))
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

/** Normalize `#rgb`, `#rrggbb`, `#aarrggbb`, `r,g,b`, or `[r g b]` color text. */
function parseColorText(raw: string): { hex: string; alpha?: number } | null {
  const s = raw.trim();
  if (!s || /^none$|^transparent$/i.test(s)) return null;
  if (/^#[0-9a-f]{6}$/i.test(s)) return { hex: s.toLowerCase() };
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return {
      hex: `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase(),
    };
  }
  if (/^#[0-9a-f]{8}$/i.test(s)) {
    const a = parseInt(s.slice(1, 3), 16) / 255;
    return { hex: `#${s.slice(3)}`.toLowerCase(), alpha: a };
  }
  const nums = s.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (nums.length >= 3 && nums.every(Number.isFinite)) {
    return { hex: rgbToHex(nums[0], nums[1], nums[2]) };
  }
  return null;
}

/** Decode a Bluebeam hex-encoded `<Raw>` PDF dictionary string into plain text, or
 *  return the text directly if it already looks like a PDF dictionary (`<<...>>`). */
export function decodeRawBtxText(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return "";
  if (trimmed.includes("<<") && trimmed.includes("/Subtype")) return trimmed;
  const hex = trimmed.replace(/\s+/g, "");
  if (hex.length >= 4 && hex.length % 2 === 0 && /^[0-9a-f]+$/i.test(hex)) {
    let out = "";
    for (let i = 0; i < hex.length; i += 2) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
    }
    return out;
  }
  return trimmed;
}

function unescapePdfLiteral(s: string): string {
  return s
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\([()\\])/g, "$1")
    .trim();
}

export interface ParsedRawPdfDict {
  subtype?: string;
  intent?: string;
  subject?: string;
  label?: string;
  strokeColor?: string;
  fillColor?: string;
  strokeWidth?: number;
  strokeOpacity?: number;
  lineStyle?: "solid" | "dashed" | "dotted" | "dashdot" | "cloud";
  dashArray?: number[];
  arrowHead?: ArrowHead;
  closed?: boolean;
}

function mapLineEnd(le: string | undefined): ArrowHead | undefined {
  if (!le) return undefined;
  const k = le.trim().replace(/^\//, "").toLowerCase();
  if (k === "closedarrow" || k === "arrow") return "arrow";
  if (k === "openarrow") return "open";
  if (k === "circle") return "dot";
  if (k === "butt" || k === "slash") return "bar";
  if (k === "none") return "none";
  return VALID_ARROW_HEADS.has(k as ArrowHead) ? (k as ArrowHead) : undefined;
}

function mapLineStyleName(raw: string | undefined): ParsedRawPdfDict["lineStyle"] {
  if (!raw) return undefined;
  const s = raw.trim().replace(/^\//, "").toLowerCase();
  if (s === "solid" || s === "s") return "solid";
  if (s === "dashed" || s === "d") return "dashed";
  if (s === "dotted") return "dotted";
  if (s === "dashdot") return "dashdot";
  if (s === "cloudy" || s === "cloud" || s === "c") return "cloud";
  return undefined;
}

/** Extract styling and intent tokens from a Bluebeam `<Raw>` PDF dictionary blob. */
export function parseRawBtxPdfDict(rawText: string): ParsedRawPdfDict {
  const text = decodeRawBtxText(rawText);
  if (!text) return {};
  const out: ParsedRawPdfDict = {};

  const subtype = /\/Subtype\s*\/([A-Za-z0-9]+)/.exec(text)?.[1];
  if (subtype) out.subtype = subtype;

  const intent = /\/IT\s*\/([A-Za-z0-9]+)/.exec(text)?.[1];
  if (intent) out.intent = intent;

  const subj = /\/Subj\s*\(((?:\\.|[^()])*)\)/.exec(text)?.[1];
  if (subj !== undefined) out.subject = unescapePdfLiteral(subj);

  const title = /\/T\s*\(((?:\\.|[^()])*)\)/.exec(text)?.[1];
  if (title !== undefined && !out.subject) out.subject = unescapePdfLiteral(title);

  const label = /\/Contents\s*\(((?:\\.|[^()])*)\)/.exec(text)?.[1];
  if (label !== undefined) out.label = unescapePdfLiteral(label);

  const cMatch = /\/C\s*\[\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\]/.exec(text);
  if (cMatch) out.strokeColor = rgbToHex(Number(cMatch[1]), Number(cMatch[2]), Number(cMatch[3]), true);

  const icMatch = /\/IC\s*\[\s*([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)\s*\]/.exec(text);
  if (icMatch) out.fillColor = rgbToHex(Number(icMatch[1]), Number(icMatch[2]), Number(icMatch[3]), true);

  const caMatch = /\/CA\s+([0-9.]+)/.exec(text);
  if (caMatch) {
    const ca = Number(caMatch[1]);
    if (Number.isFinite(ca) && ca >= 0 && ca <= 1) out.strokeOpacity = ca;
  }

  const bsBlock = /\/BS\s*<<([\s\S]*?)>>/.exec(text)?.[1];
  if (bsBlock) {
    const wMatch = /\/W\s+([0-9.]+)/.exec(bsBlock);
    if (wMatch) out.strokeWidth = Number(wMatch[1]);
    const sMatch = /\/S\s*\/([A-Za-z0-9]+)/.exec(bsBlock);
    if (sMatch) out.lineStyle = mapLineStyleName(sMatch[1]);
    const dMatch = /\/D\s*\[\s*([0-9.\s]+)\s*\]/.exec(bsBlock);
    if (dMatch) {
      const nums = dMatch[1].trim().split(/\s+/).map(Number).filter((n) => Number.isFinite(n) && n >= 0);
      if (nums.length > 0 && nums.some((n) => n > 0)) out.dashArray = nums.slice(0, 8);
    }
  }

  const beBlock = /\/BE\s*<<[\s\S]*?\/S\s*\/C/.exec(text);
  if (beBlock) out.lineStyle = "cloud";

  const leMatch = /\/LE\s*\[\s*\/([A-Za-z0-9]+)(?:\s+\/([A-Za-z0-9]+))?\s*\]/.exec(text);
  if (leMatch) {
    out.arrowHead = mapLineEnd(leMatch[2]) ?? mapLineEnd(leMatch[1]);
  }

  return out;
}

function childText(el: Element, tag: string): string {
  for (const child of Array.from(el.childNodes ?? [])) {
    if (child.nodeType === 1) {
      const c = child as Element;
      const local = c.tagName.replace(/^.*:/, "");
      if (local.toLowerCase() === tag.toLowerCase()) {
        return (c.textContent ?? "").trim();
      }
    }
  }
  return (el.getAttribute(tag) ?? "").trim();
}

function mapBaseTool(
  rawType: string,
  intent: string,
  arrowHead: ArrowHead | undefined,
): CustomTool["baseTool"] | null {
  const t = rawType.trim().toLowerCase();
  const it = intent.trim().toLowerCase();
  const combined = `${t} ${it}`;

  if (t === "count" || t === "countmeasurement" || it === "count") return "count";
  if (t === "square" || t === "rectangle" || t === "rect") return "rectangle";
  if (t === "circle" || t === "ellipse" || t === "oval") return "ellipse";
  if (t === "freetext" || t === "typewriter" || t === "textbox" || t === "text") return "text";
  if (t === "arrow" || it === "linearrow") return "arrow";
  if (t === "length" || it === "linedimension" || t === "dimension") return "length";
  if (t === "line") {
    if (arrowHead && arrowHead !== "none") return "arrow";
    if (combined.includes("dimension")) return "length";
    return "line";
  }
  if (t === "perimeter" || it.includes("perimeter")) return "perimeter";
  if (t === "multilength" || t === "polylength" || it === "polylinedimension") return "multilength";
  if (t === "polyline") {
    if (it.includes("dimension")) return "multilength";
    return "polyline";
  }
  if (t === "area" || t === "volume" || it === "polygondimension" || it.includes("area")) return "area";
  if (t === "polygon") {
    if (it.includes("dimension")) return "area";
    return "polygon";
  }
  return null;
}

/**
 * Parse a Bluebeam `.btx` XML tool chest file into validated Redline tools.
 */
export function parseBtxFile(
  xml: string,
  opts: { fallbackName?: string; parser?: XmlParserLike } = {},
): ToolSetImportResult {
  const trimmed = xml.trim();
  if (!trimmed) {
    return { name: opts.fallbackName ?? "Imported Tool Set", tools: [], refused: [], fileRefusal: "The file is empty." };
  }
  const parser = opts.parser ?? new (globalThis as unknown as { DOMParser: new () => XmlParserLike }).DOMParser();
  let doc: Document;
  try {
    doc = parser.parseFromString(trimmed, "application/xml");
  } catch (e) {
    return {
      name: opts.fallbackName ?? "Imported Tool Set",
      tools: [],
      refused: [],
      fileRefusal: `Invalid XML: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  if (doc.getElementsByTagName("parsererror").length > 0) {
    return {
      name: opts.fallbackName ?? "Imported Tool Set",
      tools: [],
      refused: [],
      fileRefusal: "Invalid .btx XML syntax.",
    };
  }

  const root = doc.documentElement;
  if (!root) {
    return {
      name: opts.fallbackName ?? "Imported Tool Set",
      tools: [],
      refused: [],
      fileRefusal: "No XML root element found.",
    };
  }
  const rootName = root.tagName.replace(/^.*:/, "").toLowerCase();
  if (rootName !== "revutoolchest" && rootName !== "toolchest") {
    return {
      name: opts.fallbackName ?? "Imported Tool Set",
      tools: [],
      refused: [],
      fileRefusal: `Unsupported XML root <${root.tagName}>; expected <RevuToolChest>.`,
    };
  }

  const setName =
    childText(root, "Name") ||
    childText(root, "Title") ||
    opts.fallbackName ||
    "Imported Tool Set";

  const items = Array.from(doc.getElementsByTagName("ToolChestItem"));
  const fallbackItems = items.length ? items : Array.from(doc.getElementsByTagName("Item"));

  const tools: CustomTool[] = [];
  const refused: ToolSetRefusal[] = [];

  fallbackItems.forEach((el, index) => {
    const rawBlob = childText(el, "Raw");
    const rawDict = rawBlob ? parseRawBtxPdfDict(rawBlob) : {};

    const xmlType = childText(el, "Type") || childText(el, "Subtype") || rawDict.subtype || "";
    const xmlIntent = childText(el, "Intent") || rawDict.intent || "";
    const subject = childText(el, "Subject") || rawDict.subject || "";
    const label = childText(el, "Label") || rawDict.label || "";
    const name = childText(el, "Name") || subject || label || (xmlType ? `${xmlType} ${index + 1}` : `Tool ${index + 1}`);

    const xmlArrow = mapLineEnd(childText(el, "LineEnd"));
    const arrowHead = xmlArrow ?? rawDict.arrowHead;

    const baseTool = mapBaseTool(xmlType, xmlIntent, arrowHead);
    if (!baseTool) {
      refused.push({
        index,
        name,
        reason: xmlType ? `Unsupported .btx item type “${xmlType}”.` : "Missing item type / annotation subtype.",
      });
      return;
    }

    const color = parseColorText(childText(el, "Color"));
    const fill = parseColorText(childText(el, "FillColor"));
    const widthNum = Number(childText(el, "LineWidth") || childText(el, "Width"));
    const opNum = Number(childText(el, "Opacity"));
    const fillOpNum = Number(childText(el, "FillOpacity"));
    const depthNum = Number(childText(el, "Depth"));
    const lineStyle = mapLineStyleName(childText(el, "LineStyle")) ?? rawDict.lineStyle;

    const style: Record<string, unknown> = {};
    const strokeColor = color?.hex ?? rawDict.strokeColor;
    if (strokeColor) style.strokeColor = strokeColor;
    const fillColor = fill?.hex ?? rawDict.fillColor;
    if (fillColor) style.fillColor = fillColor;

    const strokeWidth = Number.isFinite(widthNum) && widthNum >= 0 ? widthNum : rawDict.strokeWidth;
    if (strokeWidth !== undefined) {
      if (strokeWidth === 0) style.noStroke = true;
      else style.strokeWidth = strokeWidth;
    }

    const opacity = Number.isFinite(opNum) && opNum > 0
      ? (opNum > 1 ? Math.min(1, opNum / 100) : opNum)
      : (color?.alpha ?? rawDict.strokeOpacity);
    if (opacity !== undefined && opacity >= 0 && opacity <= 1) style.strokeOpacity = opacity;

    const fillOpacity = Number.isFinite(fillOpNum) && fillOpNum > 0
      ? (fillOpNum > 1 ? Math.min(1, fillOpNum / 100) : fillOpNum)
      : fill?.alpha;
    if (fillOpacity !== undefined && fillOpacity >= 0 && fillOpacity <= 1) style.fillOpacity = fillOpacity;

    if (lineStyle) style.lineStyle = lineStyle;
    if (rawDict.dashArray) style.dashArray = rawDict.dashArray;
    if (arrowHead && baseTool === "arrow") style.arrowHead = arrowHead;

    const fontSizeNum = Number(childText(el, "FontSize"));
    const fontFamily = childText(el, "FontName") || childText(el, "Font");
    const textProps =
      baseTool === "text" && ((Number.isFinite(fontSizeNum) && fontSizeNum > 0) || fontFamily || strokeColor)
        ? {
            ...(Number.isFinite(fontSizeNum) && fontSizeNum > 0 ? { fontSize: fontSizeNum } : {}),
            ...(fontFamily ? { fontFamily } : {}),
            ...(strokeColor ? { color: strokeColor } : {}),
          }
        : undefined;

    const candidate: Record<string, unknown> = {
      id: newId(),
      name,
      baseTool,
      style,
      ...(textProps ? { text: textProps } : {}),
      ...(subject ? { subject } : {}),
      ...(label ? { label } : {}),
      ...(Number.isFinite(depthNum) && depthNum > 0 ? { depth: depthNum } : {}),
    };

    const parsed = CustomToolSchema.safeParse(candidate);
    if (!parsed.success) {
      refused.push({
        index,
        name,
        reason: parsed.error.issues[0]?.message ?? "Tool validation failed.",
      });
      return;
    }
    tools.push(parsed.data);
  });

  if (fallbackItems.length === 0) {
    return {
      name: setName,
      tools: [],
      refused: [],
      fileRefusal: "No <ToolChestItem> entries found in this .btx file.",
    };
  }

  return { name: setName, tools, refused };
}

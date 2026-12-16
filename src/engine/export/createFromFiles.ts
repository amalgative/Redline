import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { orientedSize, PAGE_TEMPLATES } from "./newPdf";
import { winAnsiSafe } from "./winAnsi";
import {
  parseDraftDto,
  renderAiToPdf,
  renderCad3dSheetToPdf,
  renderDraftDtoToPdf,
  renderDxfToPdf,
  renderSvgToPdf,
} from "./draftConvert";
import {
  parseAmsqDto,
  parseIcsSchedule,
  parseScheduleXml,
  parseXerSchedule,
  renderSequenceToPdf,
} from "./sequenceConvert";

export type ConvertibleInputKind =
  | "image"
  | "text"
  | "markdown"
  | "html"
  | "csv"
  | "draft"
  | "dxf"
  | "svg"
  | "ai"
  | "cad3d"
  | "sequence";

export interface ConvertibleFileInput {
  name: string;
  bytes: Uint8Array;
  /** Optional pre-extracted JSON from desktop SQLite `.amdr`/`.amdt`/`.amsys`/`.amsq` containers. */
  preExtractedJson?: string;
}

export interface CreateFromFilesOptions {
  /** Use `"fit-image"` for natural image sizing or a preset template id (`letter`, `a4`, etc.). */
  pageSize?: string;
  orientation?: "portrait" | "landscape" | "auto";
  marginPt?: number;
  /** Optional browser decoder for WebP images into PNG bytes. */
  transcodeImageToPng?: (bytes: Uint8Array, mime: string) => Promise<Uint8Array>;
}

export interface CreateFromFilesResult {
  bytes: Uint8Array;
  pageCount: number;
  convertedCount: number;
  skipped: string[];
  suggestedName: string;
}

const MAX_PAGE_PT = 14400;

export const DRAFT_NATIVE_EXTENSIONS = ["amdr", "amdt", "amsys"] as const;

export const DRAFT_CAD_NATIVE_EXTENSIONS = [
  "dxf",
  "svg",
  "ai",
  "stl",
  "obj",
  "ply",
  "ifc",
  "step",
  "stp",
  "igs",
  "iges",
  "3dm",
  "glb",
  "gltf",
  "3mf",
] as const;

export const SEQUENCE_EXTENSIONS = ["amsq", "xer", "xml", "ics"] as const;

export const CONVERTIBLE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "txt",
  "md",
  "html",
  "htm",
  "csv",
  ...DRAFT_NATIVE_EXTENSIONS,
  ...DRAFT_CAD_NATIVE_EXTENSIONS,
  ...SEQUENCE_EXTENSIONS,
] as const;

export const OFFICE_EXTENSIONS = [
  "docx",
  "doc",
  "xlsx",
  "xls",
  "pptx",
  "ppt",
  "odt",
  "ods",
  "odp",
  "rtf",
] as const;

export const CAD_EXTENSIONS = ["dwg", "dwt", "dwf", "dwfx"] as const;

export type ExternalBridgeKind = "office" | "cad";

/** Classify desktop-bridged Office or CAD documents (converted via local CLI tools). */
export function classifyExternalBridgeFile(name: string): ExternalBridgeKind | null {
  const ext = name.split(".").pop()?.trim().toLowerCase() ?? "";
  if ((OFFICE_EXTENSIONS as readonly string[]).includes(ext)) return "office";
  if ((CAD_EXTENSIONS as readonly string[]).includes(ext)) return "cad";
  return null;
}

const CAD3D_EXTS = new Set(["stl", "obj", "ply", "ifc", "step", "stp", "igs", "iges", "3dm", "glb", "gltf", "3mf"]);

export function classifyDropOrInputFile(name: string): "pdf" | "amed" | ConvertibleInputKind | null {
  const ext = name.split(".").pop()?.trim().toLowerCase() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "amed") return "amed";
  if (ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "webp") return "image";
  if (ext === "txt") return "text";
  if (ext === "md") return "markdown";
  if (ext === "html" || ext === "htm") return "html";
  if (ext === "csv") return "csv";
  if (ext === "amdr" || ext === "amdt" || ext === "amsys") return "draft";
  if (ext === "dxf") return "dxf";
  if (ext === "svg") return "svg";
  if (ext === "ai") return "ai";
  if (CAD3D_EXTS.has(ext)) return "cad3d";
  if (ext === "amsq" || ext === "xer" || ext === "xml" || ext === "ics") return "sequence";
  return null;
}

export function isConvertibleFileName(name: string): boolean {
  const k = classifyDropOrInputFile(name);
  return k !== null && k !== "pdf" && k !== "amed";
}

function sniffImageFormat(bytes: Uint8Array, name: string): "png" | "jpeg" | "webp" | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp";
  }
  const ext = name.split(".").pop()?.toLowerCase();
  if (ext === "png") return "png";
  if (ext === "jpg" || ext === "jpeg") return "jpeg";
  if (ext === "webp") return "webp";
  return null;
}

/** Parse RFC-4180 CSV text into rows of cell strings cleanly. */
export function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === "\"") {
        if (text[i + 1] === "\"") {
          cell += "\"";
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === "\"") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

export type DocBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; text: string }
  | { kind: "code"; lines: string[] }
  | { kind: "rule" }
  | { kind: "table"; rows: string[][] };

function stripInlineMarkdown(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/_([^_]+)_/g, "$1");
}

/** Convert Markdown source into simple layout blocks without external parsers. */
export function markdownToBlocks(source: string): DocBlock[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: DocBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*```/.test(line)) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", lines: codeLines });
      continue;
    }
    const h = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (h) {
      blocks.push({ kind: "heading", level: h[1]!.length as 1 | 2 | 3, text: stripInlineMarkdown(h[2]!.trim()) });
      i++;
      continue;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push({ kind: "rule" });
      i++;
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1]!)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) {
        const rawRow = lines[i]!.trim();
        if (!/^\|?[\s:-]+(\|[\s:-]+)*\|?$/.test(rawRow)) {
          const cells = rawRow
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => stripInlineMarkdown(c.trim()));
          rows.push(cells);
        }
        i++;
      }
      if (rows.length > 0) blocks.push({ kind: "table", rows });
      continue;
    }
    const listMatch = /^\s*(?:([-*+])|(\d+\.))\s+(.+)$/.exec(line);
    if (listMatch) {
      const prefix = listMatch[2] ? `${listMatch[2]} ` : "• ";
      blocks.push({ kind: "list", text: `${prefix}${stripInlineMarkdown(listMatch[3]!.trim())}` });
      i++;
      continue;
    }
    const para: string[] = [line.trim()];
    i++;
    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^\s*```/.test(lines[i]!) &&
      !/^#{1,3}\s+/.test(lines[i]!.trim()) &&
      !/^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i]!)
    ) {
      para.push(lines[i]!.trim());
      i++;
    }
    blocks.push({ kind: "paragraph", text: stripInlineMarkdown(para.join(" ")) });
  }
  return blocks;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n) || 32));
}

function stripTags(s: string): string {
  return decodeHtmlEntities(s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
}

/** Pure-TS HTML block extractor (strips `<script>`/`<style>`) usable in both Node and browser. */
export function htmlToBlocks(html: string): DocBlock[] {
  const cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");

  const tokenRe = /<(h[1-6]|p|li|pre|hr|tr)\b[^>]*>([\s\S]*?)<\/\1>|<hr\s*\/?>/gi;
  const blocks: DocBlock[] = [];
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    const tag = (match[1] ?? "hr").toLowerCase();
    const inner = match[2] ?? "";
    if (tag === "hr") {
      blocks.push({ kind: "rule" });
      continue;
    }
    if (tag === "pre") {
      const codeLines = stripTags(inner).replace(/\r\n?/g, "\n").split("\n");
      blocks.push({ kind: "code", lines: codeLines });
      continue;
    }
    if (tag === "tr") {
      const cells: string[] = [];
      const cellRe = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
      let cm: RegExpExecArray | null;
      while ((cm = cellRe.exec(inner)) !== null) {
        cells.push(stripTags(cm[1]!).replace(/\s+/g, " ").trim());
      }
      if (cells.length > 0) blocks.push({ kind: "table", rows: [cells] });
      continue;
    }
    const text = stripTags(inner).replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (tag.startsWith("h")) {
      const lvl = Math.min(3, Math.max(1, Number(tag.slice(1)) || 1)) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level: lvl, text });
    } else if (tag === "li") {
      blocks.push({ kind: "list", text: `• ${text}` });
    } else {
      blocks.push({ kind: "paragraph", text });
    }
  }

  // Coalesce consecutive single-row `tr` tables
  const merged: DocBlock[] = [];
  for (const b of blocks) {
    const prev = merged[merged.length - 1];
    if (b.kind === "table" && prev?.kind === "table") {
      prev.rows.push(...b.rows);
    } else {
      merged.push(b);
    }
  }

  if (merged.length === 0) {
    const fallback = stripTags(cleaned).replace(/\s+/g, " ").trim();
    if (fallback) merged.push({ kind: "paragraph", text: fallback });
  }
  return merged;
}

function wrapLines(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const safe = winAnsiSafe(text);
  const words = safe.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const cand = line ? `${line} ${word}` : word;
    if (font.widthOfTextAtSize(cand, size) <= maxWidth) {
      line = cand;
    } else {
      if (line) lines.push(line);
      if (font.widthOfTextAtSize(word, size) <= maxWidth) {
        line = word;
      } else {
        // Hard-break overly long tokens
        let chunk = "";
        for (const ch of word) {
          if (font.widthOfTextAtSize(chunk + ch, size) > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        line = chunk;
      }
    }
  }
  if (line) lines.push(line);
  return lines;
}

function resolvePageDims(
  preset: string,
  orientation: "portrait" | "landscape" | "auto",
  imgWidth?: number,
  imgHeight?: number,
  preferLandscape = false,
): { width: number; height: number } {
  if (preset === "fit-image" && imgWidth && imgHeight) {
    const scale = Math.min(1, MAX_PAGE_PT / Math.max(imgWidth, imgHeight));
    return {
      width: Math.max(72, Math.round(imgWidth * scale)),
      height: Math.max(72, Math.round(imgHeight * scale)),
    };
  }
  const tplKey = preset === "fit-image" ? "letter" : preset;
  const tpl = PAGE_TEMPLATES.find((t) => t.id === tplKey) ?? PAGE_TEMPLATES[0]!;
  let orient: "portrait" | "landscape" =
    orientation === "auto"
      ? (imgWidth && imgHeight ? (imgWidth > imgHeight ? "landscape" : "portrait") : preferLandscape ? "landscape" : "portrait")
      : orientation;
  return orientedSize(tpl, orient);
}

interface LayoutCursor {
  doc: PDFDocument;
  page: PDFPage;
  width: number;
  height: number;
  margin: number;
  y: number;
  regular: PDFFont;
  bold: PDFFont;
  mono: PDFFont;
}

function addFormattedPage(
  doc: PDFDocument,
  width: number,
  height: number,
  margin: number,
  regular: PDFFont,
  bold: PDFFont,
  mono: PDFFont,
  headerTitle?: string,
): LayoutCursor {
  const page = doc.addPage([width, height]);
  let y = height - margin;
  if (headerTitle) {
    page.drawText(winAnsiSafe(headerTitle), {
      x: margin,
      y: y - 9,
      size: 8.5,
      font: regular,
      color: rgb(0.45, 0.45, 0.5),
    });
    y -= 20;
  }
  return { doc, page, width, height, margin, y, regular, bold, mono };
}

function ensureSpace(cur: LayoutCursor, needed: number, headerTitle?: string): void {
  if (cur.y - needed >= cur.margin) return;
  const next = addFormattedPage(cur.doc, cur.width, cur.height, cur.margin, cur.regular, cur.bold, cur.mono, headerTitle);
  cur.page = next.page;
  cur.y = next.y;
}

function drawBlocks(cur: LayoutCursor, blocks: readonly DocBlock[], headerTitle?: string): void {
  const maxW = Math.max(120, cur.width - cur.margin * 2);
  for (const b of blocks) {
    if (b.kind === "rule") {
      ensureSpace(cur, 14, headerTitle);
      cur.page.drawLine({
        start: { x: cur.margin, y: cur.y - 6 },
        end: { x: cur.width - cur.margin, y: cur.y - 6 },
        thickness: 0.75,
        color: rgb(0.72, 0.72, 0.76),
      });
      cur.y -= 14;
      continue;
    }
    if (b.kind === "heading") {
      const size = b.level === 1 ? 18 : b.level === 2 ? 14 : 12;
      const lh = size * 1.35;
      const lines = wrapLines(b.text, cur.bold, size, maxW);
      cur.y -= 4;
      for (const l of lines) {
        ensureSpace(cur, lh + 4, headerTitle);
        cur.page.drawText(l, { x: cur.margin, y: cur.y - size, size, font: cur.bold, color: rgb(0.08, 0.08, 0.1) });
        cur.y -= lh;
      }
      cur.y -= 4;
      continue;
    }
    if (b.kind === "paragraph" || b.kind === "list") {
      const size = 10.5;
      const lh = 14.5;
      const indent = b.kind === "list" ? 14 : 0;
      const lines = wrapLines(b.text, cur.regular, size, maxW - indent);
      for (const l of lines) {
        ensureSpace(cur, lh + 2, headerTitle);
        cur.page.drawText(l, { x: cur.margin + indent, y: cur.y - size, size, font: cur.regular, color: rgb(0.12, 0.12, 0.14) });
        cur.y -= lh;
      }
      cur.y -= b.kind === "list" ? 2 : 6;
      continue;
    }
    if (b.kind === "code") {
      const size = 9;
      const lh = 12.5;
      for (const rawLine of b.lines) {
        const subLines = wrapLines(rawLine.replace(/\t/g, "  "), cur.mono, size, maxW - 12);
        for (const l of subLines) {
          ensureSpace(cur, lh + 4, headerTitle);
          cur.page.drawRectangle({
            x: cur.margin,
            y: cur.y - lh,
            width: maxW,
            height: lh,
            color: rgb(0.95, 0.96, 0.97),
          });
          cur.page.drawText(l, { x: cur.margin + 6, y: cur.y - size - 1, size, font: cur.mono, color: rgb(0.15, 0.15, 0.18) });
          cur.y -= lh;
        }
      }
      cur.y -= 6;
      continue;
    }
    if (b.kind === "table") {
      drawTableRows(cur, b.rows, headerTitle);
      cur.y -= 8;
    }
  }
}

function drawTableRows(cur: LayoutCursor, rows: readonly string[][], headerTitle?: string): void {
  if (rows.length === 0) return;
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const maxW = Math.max(140, cur.width - cur.margin * 2);
  const colW = maxW / cols;
  const fontSize = cols > 7 ? 7.5 : 8.5;
  const lineH = fontSize + 3.5;

  const paintRow = (cells: readonly string[], isHeader: boolean) => {
    const wrappedPerCol = Array.from({ length: cols }, (_, ci) =>
      wrapLines(cells[ci] ?? "", isHeader ? cur.bold : cur.regular, fontSize, Math.max(24, colW - 8)),
    );
    const maxLines = Math.max(1, ...wrappedPerCol.map((ls) => ls.length));
    const rowH = maxLines * lineH + 6;
    ensureSpace(cur, rowH + 2, headerTitle);
    const topY = cur.y;
    if (isHeader) {
      cur.page.drawRectangle({
        x: cur.margin,
        y: topY - rowH,
        width: maxW,
        height: rowH,
        color: rgb(0.92, 0.94, 0.97),
      });
    }
    for (let ci = 0; ci < cols; ci++) {
      const x = cur.margin + ci * colW;
      cur.page.drawRectangle({
        x,
        y: topY - rowH,
        width: colW,
        height: rowH,
        borderColor: rgb(0.78, 0.8, 0.84),
        borderWidth: 0.5,
      });
      const lines = wrappedPerCol[ci] ?? [""];
      for (let li = 0; li < lines.length; li++) {
        cur.page.drawText(lines[li]!, {
          x: x + 4,
          y: topY - 4 - fontSize - li * lineH,
          size: fontSize,
          font: isHeader ? cur.bold : cur.regular,
          color: rgb(0.1, 0.1, 0.12),
        });
      }
    }
    cur.y -= rowH;
  };

  const headerRow = rows[0]!;
  paintRow(headerRow, true);
  for (let ri = 1; ri < rows.length; ri++) {
    const beforePage = cur.page;
    paintRow(rows[ri]!, false);
    if (cur.page !== beforePage) {
      // Repeat header visually at top of next rows after page break
      cur.y -= 2;
    }
  }
}

/** Build a PDF document from one or more non-PDF files (images, Markdown, plain text, HTML, CSV). */
export async function createPdfFromInputs(
  inputs: readonly ConvertibleFileInput[],
  opts: CreateFromFilesOptions = {},
): Promise<CreateFromFilesResult> {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const pageSize = opts.pageSize ?? "fit-image";
  const orientation = opts.orientation ?? "auto";
  const margin = Math.max(12, Math.min(108, opts.marginPt ?? 36));
  const decoder = new TextDecoder();

  const skipped: string[] = [];
  let convertedCount = 0;

  for (const input of inputs) {
    const kind = classifyDropOrInputFile(input.name);
    if (!kind || kind === "pdf" || kind === "amed") {
      skipped.push(input.name);
      continue;
    }
    if (kind === "image") {
      const fmt = sniffImageFormat(input.bytes, input.name);
      if (!fmt) {
        skipped.push(input.name);
        continue;
      }
      let imgBytes = input.bytes;
      let embedFmt: "png" | "jpeg" = fmt === "jpeg" ? "jpeg" : "png";
      if (fmt === "webp") {
        if (!opts.transcodeImageToPng) {
          skipped.push(input.name);
          continue;
        }
        imgBytes = await opts.transcodeImageToPng(input.bytes, "image/webp");
        embedFmt = "png";
      }
      const embedded = embedFmt === "jpeg" ? await doc.embedJpg(imgBytes) : await doc.embedPng(imgBytes);
      const dims = resolvePageDims(pageSize, orientation, embedded.width, embedded.height);
      const page = doc.addPage([dims.width, dims.height]);
      if (pageSize === "fit-image") {
        page.drawImage(embedded, { x: 0, y: 0, width: dims.width, height: dims.height });
      } else {
        const availW = Math.max(10, dims.width - margin * 2);
        const availH = Math.max(10, dims.height - margin * 2);
        const fitScale = Math.min(availW / embedded.width, availH / embedded.height);
        const drawW = embedded.width * fitScale;
        const drawH = embedded.height * fitScale;
        page.drawImage(embedded, {
          x: (dims.width - drawW) / 2,
          y: (dims.height - drawH) / 2,
          width: drawW,
          height: drawH,
        });
      }
      convertedCount++;
      continue;
    }

    const isSqliteBytes = (b: Uint8Array) =>
      b.length >= 16 &&
      b[0] === 0x53 &&
      b[1] === 0x51 &&
      b[2] === 0x4c &&
      b[3] === 0x69 &&
      b[4] === 0x74 &&
      b[5] === 0x65;

    const appendRenderedPdf = async (rendered: Uint8Array) => {
      const sub = await PDFDocument.load(rendered);
      const copied = await doc.copyPages(sub, sub.getPageIndices());
      for (const p of copied) doc.addPage(p);
      convertedCount++;
    };

    if (kind === "draft") {
      const jsonStr =
        input.preExtractedJson ??
        (isSqliteBytes(input.bytes)
          ? (() => {
              throw new Error(
                `Binary SQLite container '${input.name}' requires the desktop app. Export DXF/SVG/PDF from Amalgative Draft or open in Redline Desktop.`,
              );
            })()
          : decoder.decode(input.bytes));
      const rendered = await renderDraftDtoToPdf(parseDraftDto(jsonStr, input.name), {
        pageSize: pageSize === "fit-image" ? "letter" : pageSize,
        orientation,
        marginPt: margin,
      });
      await appendRenderedPdf(rendered);
      continue;
    }

    if (kind === "dxf") {
      const rendered = await renderDxfToPdf(input.bytes, input.name, {
        pageSize: pageSize === "fit-image" ? "letter" : pageSize,
        orientation,
        marginPt: margin,
      });
      if (!rendered) {
        throw new Error(`Binary DXF '${input.name}' requires the desktop CAD bridge (dwg2pdf) or ASCII DXF export.`);
      }
      await appendRenderedPdf(rendered);
      continue;
    }

    if (kind === "svg") {
      const rendered = await renderSvgToPdf(input.bytes, input.name, {
        pageSize: pageSize === "fit-image" ? "letter" : pageSize,
        orientation,
        marginPt: margin,
        transcodeImageToPng: opts.transcodeImageToPng,
      });
      await appendRenderedPdf(rendered);
      continue;
    }

    if (kind === "ai") {
      await appendRenderedPdf(await renderAiToPdf(input.bytes, input.name));
      continue;
    }

    if (kind === "cad3d") {
      const ext = input.name.split(".").pop()?.trim().toLowerCase() ?? "3d";
      await appendRenderedPdf(
        await renderCad3dSheetToPdf(input.bytes, ext, input.name, {
          pageSize: pageSize === "fit-image" ? "letter" : pageSize,
          orientation,
          marginPt: margin,
        }),
      );
      continue;
    }

    if (kind === "sequence") {
      const ext = input.name.split(".").pop()?.trim().toLowerCase() ?? "";
      let model;
      if (ext === "amsq") {
        const jsonStr =
          input.preExtractedJson ??
          (isSqliteBytes(input.bytes)
            ? (() => {
                throw new Error(
                  `Binary SQLite schedule '${input.name}' requires the desktop app. Export XER, Schedule XML, or ICS or open in Redline Desktop.`,
                );
              })()
            : decoder.decode(input.bytes));
        model = parseAmsqDto(jsonStr, input.name);
      } else if (ext === "xer") {
        model = parseXerSchedule(decoder.decode(input.bytes), input.name);
      } else if (ext === "xml") {
        model = parseScheduleXml(decoder.decode(input.bytes), input.name);
      } else {
        model = parseIcsSchedule(decoder.decode(input.bytes), input.name);
      }
      await appendRenderedPdf(
        await renderSequenceToPdf(model, {
          pageSize: pageSize === "fit-image" ? "letter" : pageSize,
          orientation,
          marginPt: margin,
        }),
      );
      continue;
    }

    const text = decoder.decode(input.bytes);
    if (kind === "csv") {
      const rows = parseCsvRows(text);
      const colCount = Math.max(1, ...rows.map((r) => r.length));
      const dims = resolvePageDims(pageSize === "fit-image" ? "letter" : pageSize, orientation, undefined, undefined, colCount > 6);
      const cur = addFormattedPage(doc, dims.width, dims.height, margin, regular, bold, mono, input.name);
      if (rows.length === 0) {
        cur.page.drawText("(empty spreadsheet)", { x: margin, y: cur.y - 11, size: 11, font: regular, color: rgb(0.4, 0.4, 0.45) });
      } else {
        drawTableRows(cur, rows, input.name);
      }
      convertedCount++;
      continue;
    }

    const dims = resolvePageDims(pageSize === "fit-image" ? "letter" : pageSize, orientation);
    const cur = addFormattedPage(doc, dims.width, dims.height, margin, regular, bold, mono, input.name);
    if (kind === "markdown") {
      drawBlocks(cur, markdownToBlocks(text), input.name);
    } else if (kind === "html") {
      drawBlocks(cur, htmlToBlocks(text), input.name);
    } else {
      const lines = text.replace(/\r\n?/g, "\n").split("\n");
      const maxW = Math.max(120, cur.width - cur.margin * 2);
      for (const l of lines) {
        if (l === "") {
          cur.y -= 10;
          ensureSpace(cur, 14, input.name);
          continue;
        }
        const wrapped = wrapLines(l.replace(/\t/g, "  "), mono, 9.5, maxW);
        for (const wl of wrapped) {
          ensureSpace(cur, 14, input.name);
          cur.page.drawText(wl, { x: cur.margin, y: cur.y - 9.5, size: 9.5, font: mono, color: rgb(0.12, 0.12, 0.14) });
          cur.y -= 13;
        }
      }
    }
    convertedCount++;
  }

  if (convertedCount === 0 || doc.getPageCount() === 0) {
    throw new Error("None of the selected files could be converted to PDF.");
  }

  const firstBase = inputs[0]?.name.replace(/\.[^.]+$/, "") || "Converted";
  const suggestedName = inputs.length === 1 ? `${firstBase}.pdf` : `${firstBase} (${inputs.length} files).pdf`;
  return {
    bytes: await doc.save(),
    pageCount: doc.getPageCount(),
    convertedCount,
    skipped,
    suggestedName,
  };
}

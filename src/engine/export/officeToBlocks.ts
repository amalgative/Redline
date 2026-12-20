import { readZip } from "./zipArchive";
import type { DocBlock } from "./createFromFiles";

const utf8 = new TextDecoder("utf-8", { fatal: false });

export interface ParsedXlsxSheet {
  name: string;
  rows: string[][];
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&");
}

function extractParagraphText(pXml: string): string {
  const parts: string[] = [];
  const tokenRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\b[^>]*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(pXml)) !== null) {
    if (m[1] !== undefined) {
      parts.push(decodeXmlEntities(m[1]));
    } else if (m[0].startsWith("<w:tab")) {
      parts.push("    ");
    } else {
      parts.push(" ");
    }
  }
  return parts.join("").replace(/\s+/g, " ").trim();
}

function parseDocxParagraph(pXml: string): DocBlock | null {
  const text = extractParagraphText(pXml);
  if (!text) return null;

  const styleMatch = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/i.exec(pXml);
  const style = (styleMatch?.[1] ?? "").toLowerCase();
  if (style === "title" || style === "heading1" || style === "heading 1") {
    return { kind: "heading", level: 1, text };
  }
  if (style === "subtitle" || style === "heading2" || style === "heading 2") {
    return { kind: "heading", level: 2, text };
  }
  if (style.startsWith("heading") || style === "heading 3") {
    return { kind: "heading", level: 3, text };
  }
  if (/<w:numPr\b/.test(pXml)) {
    return { kind: "list", text: `• ${text}` };
  }
  return { kind: "paragraph", text };
}

function parseDocxTable(tblXml: string): DocBlock | null {
  const rows: string[][] = [];
  const trRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRe.exec(tblXml)) !== null) {
    const rowXml = trMatch[1]!;
    const cells: string[] = [];
    const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let tcMatch: RegExpExecArray | null;
    while ((tcMatch = tcRe.exec(rowXml)) !== null) {
      const cellXml = tcMatch[1]!;
      const paras: string[] = [];
      const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
      let pm: RegExpExecArray | null;
      while ((pm = pRe.exec(cellXml)) !== null) {
        const t = extractParagraphText(pm[1]!);
        if (t) paras.push(t);
      }
      cells.push(paras.join(" "));
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows.length > 0 ? { kind: "table", rows } : null;
}

/** Parse an OOXML `.docx` archive into layout blocks using pure TypeScript. */
export async function parseDocxToBlocks(bytes: Uint8Array): Promise<DocBlock[]> {
  const zip = await readZip(bytes);
  const docBytes = zip.get("word/document.xml");
  if (!docBytes) {
    throw new Error("Invalid .docx file: missing word/document.xml.");
  }
  const xml = utf8.decode(docBytes);
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(xml);
  const body = bodyMatch ? bodyMatch[1]! : xml;

  const blocks: DocBlock[] = [];
  let cursor = 0;
  while (cursor < body.length) {
    const nextTbl = body.indexOf("<w:tbl", cursor);
    const nextP = body.indexOf("<w:p", cursor);
    const validP = nextP >= 0 && /[>\s/]/.test(body[nextP + 4] ?? "");
    const tblPos = nextTbl >= 0 && /[>\s/]/.test(body[nextTbl + 6] ?? "") ? nextTbl : -1;
    const pPos = validP ? nextP : -1;

    if (tblPos < 0 && pPos < 0) break;

    if (tblPos >= 0 && (pPos < 0 || tblPos < pPos)) {
      const endTag = body.indexOf("</w:tbl>", tblPos);
      if (endTag < 0) break;
      const tblXml = body.slice(tblPos, endTag + 8);
      const block = parseDocxTable(tblXml);
      if (block) blocks.push(block);
      cursor = endTag + 8;
    } else if (pPos >= 0) {
      const selfClose = body.indexOf("/>", pPos);
      const openEnd = body.indexOf(">", pPos);
      if (openEnd < 0) break;
      if (selfClose >= 0 && selfClose === openEnd - 1) {
        cursor = selfClose + 2;
        continue;
      }
      const endTag = body.indexOf("</w:p>", openEnd);
      if (endTag < 0) break;
      const pXml = body.slice(pPos, endTag + 6);
      const block = parseDocxParagraph(pXml);
      if (block) blocks.push(block);
      cursor = endTag + 6;
    } else {
      cursor += 4;
    }
  }
  return blocks;
}

function colRefToIndex(ref: string): number {
  const letters = /^[A-Za-z]+/.exec(ref)?.[0] ?? "";
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.toUpperCase().charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null) {
    const inner = m[1]!;
    const texts: string[] = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(inner)) !== null) {
      texts.push(decodeXmlEntities(tm[1]!));
    }
    out.push(texts.join(""));
  }
  return out;
}

function parseSheetXml(xml: string, sharedStrings: readonly string[]): string[][] {
  const rows: string[][] = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rowRe.exec(xml)) !== null) {
    const rowXml = rm[1]!;
    const cells: string[] = [];
    const cRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm: RegExpExecArray | null;
    let nextCol = 0;
    while ((cm = cRe.exec(rowXml)) !== null) {
      const attrs = cm[1] ?? "";
      const body = cm[2] ?? "";
      const refMatch = /\br="([A-Za-z]+\d+)"/.exec(attrs);
      const col = refMatch ? colRefToIndex(refMatch[1]!) : nextCol;
      nextCol = col + 1;

      const tMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = tMatch?.[1] ?? "";
      let value = "";
      if (cellType === "inlineStr") {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        const parts: string[] = [];
        let tm: RegExpExecArray | null;
        while ((tm = tRe.exec(body)) !== null) parts.push(decodeXmlEntities(tm[1]!));
        value = parts.join("");
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const raw = vMatch ? decodeXmlEntities(vMatch[1]!) : "";
        if (cellType === "s") {
          const idx = parseInt(raw, 10);
          value = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : raw;
        } else if (cellType === "b") {
          value = raw === "1" ? "TRUE" : "FALSE";
        } else {
          value = raw;
        }
      }
      while (cells.length < col) cells.push("");
      cells[col] = value;
    }
    if (cells.some((c) => c.length > 0)) {
      rows.push(cells);
    }
  }
  return rows;
}

/** Parse an OOXML `.xlsx` archive into named sheet tables using pure TypeScript. */
export async function parseXlsxToSheets(bytes: Uint8Array): Promise<ParsedXlsxSheet[]> {
  const zip = await readZip(bytes);
  const ssBytes = zip.get("xl/sharedStrings.xml");
  const sharedStrings = ssBytes ? parseSharedStrings(utf8.decode(ssBytes)) : [];

  const relsBytes = zip.get("xl/_rels/workbook.xml.rels");
  const relTargets = new Map<string, string>();
  if (relsBytes) {
    const relsXml = utf8.decode(relsBytes);
    const relRe = /<Relationship\b([^>]+?)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const attrs = rm[1]!;
      const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
      const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !target) continue;
      const norm = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
      relTargets.set(id, norm);
    }
  }

  const sheets: ParsedXlsxSheet[] = [];
  const wbBytes = zip.get("xl/workbook.xml");
  if (wbBytes) {
    const wbXml = utf8.decode(wbBytes);
    const sheetRe = /<sheet\b([^>]+?)\/?>/g;
    let sm: RegExpExecArray | null;
    let fallbackIdx = 1;
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      const attrs = sm[1]!;
      const name = decodeXmlEntities(/\bname="([^"]+)"/.exec(attrs)?.[1] ?? `Sheet ${fallbackIdx}`);
      const rId = /\br:id="([^"]+)"/.exec(attrs)?.[1];
      const path = (rId ? relTargets.get(rId) : undefined) ?? `xl/worksheets/sheet${fallbackIdx}.xml`;
      fallbackIdx++;
      const sBytes = zip.get(path);
      if (!sBytes) continue;
      sheets.push({ name, rows: parseSheetXml(utf8.decode(sBytes), sharedStrings) });
    }
  }

  if (sheets.length === 0) {
    const fallbackNames = Array.from(zip.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    for (let i = 0; i < fallbackNames.length; i++) {
      const sBytes = zip.get(fallbackNames[i]!);
      if (sBytes) {
        sheets.push({ name: `Sheet ${i + 1}`, rows: parseSheetXml(utf8.decode(sBytes), sharedStrings) });
      }
    }
  }

  if (sheets.length === 0) {
    throw new Error("Invalid .xlsx file: no worksheets found.");
  }
  return sheets;
}

export interface ParsedPptxSlide {
  index: number;
  title?: string;
  blocks: DocBlock[];
  widthPt?: number;
  heightPt?: number;
}

function parsePptxSlideXml(xml: string, index: number, widthPt?: number, heightPt?: number): ParsedPptxSlide {
  const blocks: DocBlock[] = [];
  let title: string | undefined;

  const spRe = /<p:sp\b[^>]*>([\s\S]*?)<\/p:sp>/g;
  let spm: RegExpExecArray | null;
  while ((spm = spRe.exec(xml)) !== null) {
    const spXml = spm[1]!;
    const isTitle = /<p:ph\b[^>]*\btype="(?:title|ctrTitle)"/i.test(spXml);
    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(spXml)) !== null) {
      const pXml = pm[1]!;
      const texts: string[] = [];
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let tm: RegExpExecArray | null;
      while ((tm = tRe.exec(pXml)) !== null) {
        texts.push(decodeXmlEntities(tm[1]!));
      }
      const line = texts.join("").replace(/\s+/g, " ").trim();
      if (!line) continue;
      if (isTitle && !title) {
        title = line;
        blocks.push({ kind: "heading", level: 1, text: line });
      } else if (/<a:buChar\b|<a:buAutoNum\b/.test(pXml)) {
        blocks.push({ kind: "list", text: `• ${line}` });
      } else {
        blocks.push({ kind: "paragraph", text: line });
      }
    }
  }

  const tblRe = /<a:tbl\b[^>]*>([\s\S]*?)<\/a:tbl>/g;
  let tm: RegExpExecArray | null;
  while ((tm = tblRe.exec(xml)) !== null) {
    const rows: string[][] = [];
    const trRe = /<a:tr\b[^>]*>([\s\S]*?)<\/a:tr>/g;
    let trm: RegExpExecArray | null;
    while ((trm = trRe.exec(tm[1]!)) !== null) {
      const cells: string[] = [];
      const tcRe = /<a:tc\b[^>]*>([\s\S]*?)<\/a:tc>/g;
      let tcm: RegExpExecArray | null;
      while ((tcm = tcRe.exec(trm[1]!)) !== null) {
        const texts: string[] = [];
        const atRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
        let atm: RegExpExecArray | null;
        while ((atm = atRe.exec(tcm[1]!)) !== null) texts.push(decodeXmlEntities(atm[1]!));
        cells.push(texts.join(" ").replace(/\s+/g, " ").trim());
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length > 0) blocks.push({ kind: "table", rows });
  }

  return { index, title, blocks, widthPt, heightPt };
}

/** Parse an OOXML `.pptx` archive into ordered slide layout blocks using pure TypeScript. */
export async function parsePptxToSlides(bytes: Uint8Array): Promise<ParsedPptxSlide[]> {
  const zip = await readZip(bytes);
  let widthPt: number | undefined;
  let heightPt: number | undefined;
  const relTargets = new Map<string, string>();

  const relsBytes = zip.get("ppt/_rels/presentation.xml.rels");
  if (relsBytes) {
    const relsXml = utf8.decode(relsBytes);
    const relRe = /<Relationship\b([^>]+?)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRe.exec(relsXml)) !== null) {
      const attrs = rm[1]!;
      const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
      const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
      if (!id || !target) continue;
      const norm = target.startsWith("/") ? target.slice(1) : target.startsWith("ppt/") ? target : `ppt/${target}`;
      relTargets.set(id, norm);
    }
  }

  const orderedPaths: string[] = [];
  const presBytes = zip.get("ppt/presentation.xml");
  if (presBytes) {
    const presXml = utf8.decode(presBytes);
    const szMatch = /<p:sldSz\b([^>]+?)\/?>/.exec(presXml);
    if (szMatch) {
      const cx = Number(/\bcx="(\d+)"/.exec(szMatch[1]!)?.[1] ?? 0);
      const cy = Number(/\bcy="(\d+)"/.exec(szMatch[1]!)?.[1] ?? 0);
      if (cx > 0 && cy > 0) {
        widthPt = Math.max(144, Math.min(2000, Math.round(cx / 12700)));
        heightPt = Math.max(144, Math.min(2000, Math.round(cy / 12700)));
      }
    }
    const sldIdRe = /<p:sldId\b[^>]*\br:id="([^"]+)"[^>]*\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sldIdRe.exec(presXml)) !== null) {
      const p = relTargets.get(sm[1]!);
      if (p && zip.has(p)) orderedPaths.push(p);
    }
  }

  if (orderedPaths.length === 0) {
    const fallback = Array.from(zip.keys())
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(/slide(\d+)\.xml/i.exec(a)?.[1] ?? 0);
        const nb = Number(/slide(\d+)\.xml/i.exec(b)?.[1] ?? 0);
        return na - nb;
      });
    orderedPaths.push(...fallback);
  }

  if (orderedPaths.length === 0) {
    throw new Error("Invalid .pptx file: no slides found.");
  }

  return orderedPaths.map((p, idx) =>
    parsePptxSlideXml(utf8.decode(zip.get(p)!), idx, widthPt, heightPt),
  );
}

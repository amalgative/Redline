/**
 * Pure OOXML XML package builders for Word (`.docx`) and PowerPoint (`.pptx`).
 */

import { buildZip, type ZipEntry } from "./zipArchive";

const enc = new TextEncoder();

function xmlEscape(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code >= 0x20) {
      const ch = s[i]!;
      out += ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : ch === ">" ? "&gt;" : ch === '"' ? "&quot;" : ch;
    }
  }
  return out;
}

export interface DocxTableInput {
  title?: string;
  headers: string[];
  rows: string[][];
}

export interface DocxMarkupSummaryInput {
  page: number;
  type: string;
  subject: string;
  author: string;
  text: string;
}

export interface DocxPageInput {
  label: string;
  text: string;
  imageBytes?: Uint8Array;
  imageMime?: "image/jpeg" | "image/png";
  widthPx?: number;
  heightPx?: number;
  tables?: DocxTableInput[];
  headings?: readonly { level: 1 | 2; text: string }[];
  markups?: readonly DocxMarkupSummaryInput[];
}

function renderDocxTableXml(table: DocxTableInput): string {
  const cols = Math.max(1, table.headers.length, ...table.rows.map((r) => r.length));
  const colW = Math.max(480, Math.floor(9360 / cols));
  const gridCols = Array.from({ length: cols }, () => `<w:gridCol w:w="${colW}"/>`).join("");
  const cellBorders =
    `<w:tcBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/></w:tcBorders>`;
  const renderRow = (cells: readonly string[], isHeader: boolean): string => {
    const tcs = Array.from({ length: cols }, (_, ci) => {
      const val = cells[ci] ?? "";
      const shd = isHeader ? `<w:shd w:val="clear" w:color="auto" w:fill="E8ECF4"/>` : "";
      const rPr = isHeader ? `<w:rPr><w:b/><w:sz w:val="20"/></w:rPr>` : `<w:rPr><w:sz w:val="20"/></w:rPr>`;
      return `<w:tc><w:tcPr><w:tcW w:w="${colW}" w:type="dxa"/>${cellBorders}${shd}</w:tcPr><w:p><w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(val)}</w:t></w:r></w:p></w:tc>`;
    }).join("");
    return `<w:tr>${tcs}</w:tr>`;
  };
  const headerXml = table.headers.length ? renderRow(table.headers, true) : "";
  const rowsXml = table.rows.map((r) => renderRow(r, false)).join("");
  const titleXml = table.title
    ? `<w:p><w:pPr><w:spacing w:before="120" w:after="60"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${xmlEscape(table.title)}</w:t></w:r></w:p>`
    : "";
  return `${titleXml}<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/></w:tblBorders></w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${headerXml}${rowsXml}</w:tbl>`;
}

/** Build a clean Word `.docx` document with section headings, optional sheet images, and extracted tables per PDF sheet. */
export function buildDocxFromPages(pages: readonly DocxPageInput[], title = "Document"): Uint8Array {
  const blocksOut: string[] = [
    `<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(title)}</w:t></w:r></w:p>`,
  ];
  const mediaEntries: ZipEntry[] = [];
  const docRelEntries: string[] = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`,
  ];
  let hasPng = false;
  let hasJpg = false;
  let nextRelId = 3;
  let imgSeq = 0;

  pages.forEach((p, idx) => {
    const breakXml = idx > 0 ? `<w:r><w:br w:type="page"/></w:r>` : "";
    blocksOut.push(
      `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>${breakXml}<w:r><w:t xml:space="preserve">${xmlEscape(p.label)}</w:t></w:r></w:p>`,
    );

    if (p.imageBytes && p.imageBytes.length > 0) {
      imgSeq += 1;
      const rId = `rId${nextRelId++}`;
      const isPng = p.imageMime === "image/png";
      if (isPng) hasPng = true;
      else hasJpg = true;
      const ext = isPng ? "png" : "jpg";
      const target = `media/image${imgSeq}.${ext}`;
      mediaEntries.push({ name: `word/${target}`, data: p.imageBytes });
      docRelEntries.push(
        `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${target}"/>`,
      );
      const maxW = 5943600; // 6.5 in printable width
      const maxH = 6858000; // 7.5 in max height
      const wPx = Math.max(1, p.widthPx ?? 1200);
      const hPx = Math.max(1, p.heightPx ?? 900);
      const scale = Math.min(maxW / wPx, maxH / hPx);
      const cx = Math.round(wPx * scale);
      const cy = Math.round(hPx * scale);
      blocksOut.push(
        `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${imgSeq}" name="Sheet ${idx + 1}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="image${imgSeq}.${ext}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
      );
    }

    if (p.headings?.length) {
      for (const h of p.headings) {
        const styleId = h.level === 1 ? "Heading1" : "Heading2";
        blocksOut.push(
          `<w:p><w:pPr><w:pStyle w:val="${styleId}"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(h.text)}</w:t></w:r></w:p>`,
        );
      }
    }

    const headingNormSet = new Set(
      (p.headings ?? []).map((h) => h.text.replace(/\s+/g, " ").trim().toLowerCase()),
    );
    const trimmed = p.text.replace(/\r\n/g, "\n").trim();
    if (!trimmed) {
      if (!p.imageBytes?.length && !p.tables?.length) {
        blocksOut.push(
          `<w:p><w:r><w:rPr><w:i/><w:color w:val="666666"/></w:rPr><w:t>(No text layer on this sheet.)</w:t></w:r></w:p>`,
        );
      }
    } else {
      const listRe = /^(?:[•●◦▪*\-–—]|\d+[.)]|[a-zA-Z][.)])\s+/;
      const textBlocks = trimmed.split(/\n{2,}/);
      for (const block of textBlocks) {
        const lines = block
          .split("\n")
          .filter((line) => {
            const norm = line.replace(/\s+/g, " ").trim().toLowerCase();
            return norm.length > 0 && !headingNormSet.has(norm);
          });
        let proseLines: string[] = [];
        const flushProse = () => {
          if (proseLines.length === 0) return;
          const runs = proseLines
            .map((line, li) => `${li > 0 ? "<w:br/>" : ""}<w:t xml:space="preserve">${xmlEscape(line)}</w:t>`)
            .join("");
          blocksOut.push(`<w:p><w:r>${runs}</w:r></w:p>`);
          proseLines = [];
        };
        for (const line of lines) {
          if (listRe.test(line.trim())) {
            flushProse();
            blocksOut.push(
              `<w:p><w:pPr><w:ind w:left="360" w:hanging="180"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(line.trim())}</w:t></w:r></w:p>`,
            );
          } else {
            proseLines.push(line);
          }
        }
        flushProse();
      }
    }

    if (p.tables?.length) {
      for (const tbl of p.tables) {
        blocksOut.push(renderDocxTableXml(tbl));
      }
    }

    if (p.markups?.length) {
      blocksOut.push(
        renderDocxTableXml({
          title: `${p.label} — Markups & Comments (${p.markups.length})`,
          headers: ["Type", "Subject", "Author", "Comment / Text"],
          rows: p.markups.map((m) => [m.type, m.subject, m.author, m.text]),
        }),
      );
    }
  });

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${hasPng ? `<Default Extension="png" ContentType="image/png"/>` : ""}
  ${hasJpg ? `<Default Extension="jpg" ContentType="image/jpeg"/>` : ""}
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;

  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xmlEscape(title)}</dc:title>
  <dc:creator>Amalgative Redline</dc:creator>
</cp:coreProperties>`;

  const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">
  <Application>Amalgative Redline</Application>
</Properties>`;

  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:sz w:val="18"/><w:color w:val="64748B"/></w:rPr><w:t xml:space="preserve">${xmlEscape(title)} — Page </w:t></w:r><w:fldSimple w:instr="PAGE"/></w:p>
</w:ftr>`;

  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${docRelEntries.join("")}
</Relationships>`;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="36"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="Heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="30"/><w:color w:val="1E293B"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="Heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="200" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="334155"/></w:rPr>
  </w:style>
</w:styles>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
  <w:body>
    ${blocksOut.join("")}
    <w:sectPr><w:footerReference w:type="default" r:id="rId2"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

  return buildZip([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "docProps/core.xml", data: enc.encode(coreXml) },
    { name: "docProps/app.xml", data: enc.encode(appXml) },
    { name: "word/_rels/document.xml.rels", data: enc.encode(docRels) },
    { name: "word/styles.xml", data: enc.encode(styles) },
    { name: "word/footer1.xml", data: enc.encode(footerXml) },
    { name: "word/document.xml", data: enc.encode(documentXml) },
    ...mediaEntries,
  ]);
}

export interface PptxSlideInput {
  label: string;
  slideTitle?: string;
  imageBytes: Uint8Array;
  mime: "image/jpeg" | "image/png";
  widthPx: number;
  heightPx: number;
  notes?: string;
}

export interface PptxSummaryRow {
  label: string;
  count: number;
  detail?: string;
}

export interface PptxBuildOptions {
  title?: string;
  subtitle?: string;
  includeCoverSlide?: boolean;
  aspectRatio?: "16:9" | "4:3";
  summaryRows?: readonly PptxSummaryRow[];
}

const SLIDE_W_16_9 = 12192000;
const SLIDE_W_4_3 = 9144000;
const SLIDE_H = 6858000;
const HEADER_H = 540000;
const MARGIN = 240000;

function renderPptxTextSlideXml(title: string, subtitle: string, slideW: number): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Cover Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="720000" y="2100000"/><a:ext cx="${slideW - 1440000}" cy="1100000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="3200" b="1"><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill></a:rPr><a:t>${xmlEscape(title)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Cover Subtitle"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="720000" y="3300000"/><a:ext cx="${slideW - 1440000}" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1600"><a:solidFill><a:srgbClr val="475569"/></a:solidFill></a:rPr><a:t>${xmlEscape(subtitle)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

function renderPptxSummarySlideXml(rows: readonly PptxSummaryRow[], slideW: number): string {
  const usableW = slideW - MARGIN * 2;
  const col1 = Math.round(usableW * 0.44);
  const col2 = Math.round(usableW * 0.14);
  const col3 = usableW - col1 - col2;
  const cellXml = (text: string, header = false) =>
    `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1200"${header ? ' b="1"' : ""}><a:solidFill><a:srgbClr val="${header ? "1E293B" : "334155"}"/></a:solidFill></a:rPr><a:t>${xmlEscape(text)}</a:t></a:r></a:p></a:txBody><a:tcPr><a:solidFill><a:srgbClr val="${header ? "E2E8F0" : "FFFFFF"}"/></a:solidFill></a:tcPr></a:tc>`;
  const bodyRows = rows.slice(0, 14).map((r) =>
    `<a:tr h="340000">${cellXml(r.label)}${cellXml(String(r.count))}${cellXml(r.detail ?? "")}</a:tr>`,
  );
  const tableRows = [
    `<a:tr h="380000">${cellXml("Subject / Category", true)}${cellXml("Count", true)}${cellXml("Notes", true)}</a:tr>`,
    ...bodyRows,
  ].join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Summary Heading"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="${MARGIN}" y="120000"/><a:ext cx="${usableW}" cy="400000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1800" b="1"><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill></a:rPr><a:t>Markup &amp; Punch Summary</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:graphicFrame>
        <p:nvGraphicFramePr><p:cNvPr id="3" name="Summary Table"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>
        <p:xfrm><a:off x="${MARGIN}" y="680000"/><a:ext cx="${usableW}" cy="5600000"/></p:xfrm>
        <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid><a:gridCol w="${col1}"/><a:gridCol w="${col2}"/><a:gridCol w="${col3}"/></a:tblGrid>${tableRows}</a:tbl></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

/** Build a PowerPoint `.pptx` presentation (16:9 or 4:3) with optional cover slide, summary slide, sheet images, and speaker notes. */
export function buildPptxFromSlides(slides: readonly PptxSlideInput[], opts: PptxBuildOptions = {}): Uint8Array {
  const slideW = opts.aspectRatio === "4:3" ? SLIDE_W_4_3 : SLIDE_W_16_9;
  const deckTitle = opts.title || "Presentation";
  const entries: ZipEntry[] = [];
  const slideOverrides: string[] = [];
  const noteOverrides: string[] = [];
  const sldIdLst: string[] = [];
  let hasNotesMaster = false;
  let relSeq = 2;
  let slideSeq = 0;

  const presRels: string[] = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
  ];

  const pushStaticSlide = (slideXml: string) => {
    slideSeq += 1;
    const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`;
    entries.push({ name: `ppt/slides/slide${slideSeq}.xml`, data: enc.encode(slideXml) });
    entries.push({ name: `ppt/slides/_rels/slide${slideSeq}.xml.rels`, data: enc.encode(relsXml) });
    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${slideSeq}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );
    const rId = `rId${relSeq++}`;
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideSeq}.xml"/>`,
    );
    sldIdLst.push(`<p:sldId id="${255 + slideSeq}" r:id="${rId}"/>`);
  };

  if (opts.includeCoverSlide) {
    const sub = opts.subtitle || `${slides.length} sheet${slides.length === 1 ? "" : "s"} — Generated by Amalgative Redline`;
    pushStaticSlide(renderPptxTextSlideXml(deckTitle, sub, slideW));
  }

  const hasPng = slides.some((s) => s.mime === "image/png");
  const hasJpg = slides.some((s) => s.mime === "image/jpeg");

  const availW = slideW - MARGIN * 2;
  const availH = SLIDE_H - HEADER_H - MARGIN * 2;

  slides.forEach((s, i) => {
    slideSeq += 1;
    const imgNum = i + 1;
    const ext = s.mime === "image/png" ? "png" : "jpg";
    entries.push({ name: `ppt/media/image${imgNum}.${ext}`, data: s.imageBytes });

    const wPx = Math.max(1, s.widthPx);
    const hPx = Math.max(1, s.heightPx);
    const scale = Math.min(availW / wPx, availH / hPx);
    const picW = Math.round(wPx * scale);
    const picH = Math.round(hPx * scale);
    const picX = Math.round((slideW - picW) / 2);
    const picY = Math.round(HEADER_H + MARGIN + (availH - picH) / 2);

    const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Sheet Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="${MARGIN}" y="120000"/><a:ext cx="${availW}" cy="400000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>
        <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="1600" b="1"><a:solidFill><a:srgbClr val="1E293B"/></a:solidFill></a:rPr><a:t>${xmlEscape(s.slideTitle || s.label)}</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:pic>
        <p:nvPicPr><p:cNvPr id="3" name="Sheet Image"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>
        <p:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr><a:xfrm><a:off x="${picX}" y="${picY}"/><a:ext cx="${picW}" cy="${picH}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
      </p:pic>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

    const notesText = s.notes?.replace(/\r\n/g, "\n").trim();
    const notesRel = notesText
      ? `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideSeq}.xml"/>`
      : "";

    const slideRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${imgNum}.${ext}"/>
  ${notesRel}
</Relationships>`;

    entries.push({ name: `ppt/slides/slide${slideSeq}.xml`, data: enc.encode(slideXml) });
    entries.push({ name: `ppt/slides/_rels/slide${slideSeq}.xml.rels`, data: enc.encode(slideRels) });

    if (notesText) {
      hasNotesMaster = true;
      const noteParas = notesText
        .split("\n")
        .map((line) => `<a:p><a:r><a:rPr lang="en-US"/><a:t>${xmlEscape(line)}</a:t></a:r></a:p>`)
        .join("");
      const notesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
        <p:spPr/>
        <p:txBody><a:bodyPr/><a:lstStyle/>${noteParas}</p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:notes>`;
      const notesRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideSeq}.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="../notesMasters/notesMaster1.xml"/>
</Relationships>`;
      entries.push({ name: `ppt/notesSlides/notesSlide${slideSeq}.xml`, data: enc.encode(notesXml) });
      entries.push({ name: `ppt/notesSlides/_rels/notesSlide${slideSeq}.xml.rels`, data: enc.encode(notesRels) });
      noteOverrides.push(
        `<Override PartName="/ppt/notesSlides/notesSlide${slideSeq}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
      );
    }

    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${slideSeq}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );
    const rId = `rId${relSeq++}`;
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideSeq}.xml"/>`,
    );
    sldIdLst.push(`<p:sldId id="${255 + slideSeq}" r:id="${rId}"/>`);
  });

  if (opts.summaryRows?.length) {
    pushStaticSlide(renderPptxSummarySlideXml(opts.summaryRows, slideW));
  }

  let notesMasterIdLst = "";
  let notesMasterContentType = "";
  if (hasNotesMaster) {
    const nmRelId = `rId${relSeq++}`;
    presRels.push(
      `<Relationship Id="${nmRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesMaster" Target="notesMasters/notesMaster1.xml"/>`,
    );
    notesMasterIdLst = `<p:notesMasterIdLst><p:notesMasterId r:id="${nmRelId}"/></p:notesMasterIdLst>`;
    notesMasterContentType = `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml"/>`;
    const notesMasterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notesMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
</p:notesMaster>`;
    const notesMasterRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;
    entries.push({ name: "ppt/notesMasters/notesMaster1.xml", data: enc.encode(notesMasterXml) });
    entries.push({ name: "ppt/notesMasters/_rels/notesMaster1.xml.rels", data: enc.encode(notesMasterRels) });
  }

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${hasPng ? `<Default Extension="png" ContentType="image/png"/>` : ""}
  ${hasJpg ? `<Default Extension="jpg" ContentType="image/jpeg"/>` : ""}
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${notesMasterContentType}
  ${slideOverrides.join("")}
  ${noteOverrides.join("")}
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`;

  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xmlEscape(deckTitle)}</dc:title>
  <dc:creator>Amalgative Redline</dc:creator>
</cp:coreProperties>`;

  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  ${notesMasterIdLst}
  <p:sldIdLst>${sldIdLst.join("")}</p:sldIdLst>
  <p:sldSz cx="${slideW}" cy="${SLIDE_H}"/>
  <p:notesSz cx="${SLIDE_H}" cy="${slideW}"/>
</p:presentation>`;

  const slideMaster = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`;

  const slideMasterRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;

  const slideLayout = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

  const slideLayoutRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;

  const theme = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Amalgative">
  <a:themeElements>
    <a:clrScheme name="Default">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="1E293B"/></a:dk2><a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="D93829"/></a:accent1><a:accent2><a:srgbClr val="2563EB"/></a:accent2>
      <a:accent3><a:srgbClr val="16A34A"/></a:accent3><a:accent4><a:srgbClr val="CA8A04"/></a:accent4>
      <a:accent5><a:srgbClr val="7C3AED"/></a:accent5><a:accent6><a:srgbClr val="0891B2"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme>
    <a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements>
</a:theme>`;

  entries.push(
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "docProps/core.xml", data: enc.encode(coreXml) },
    { name: "ppt/presentation.xml", data: enc.encode(presentation) },
    { name: "ppt/_rels/presentation.xml.rels", data: enc.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels.join("")}</Relationships>`) },
    { name: "ppt/slideMasters/slideMaster1.xml", data: enc.encode(slideMaster) },
    { name: "ppt/slideMasters/_rels/slideMaster1.xml.rels", data: enc.encode(slideMasterRels) },
    { name: "ppt/slideLayouts/slideLayout1.xml", data: enc.encode(slideLayout) },
    { name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels", data: enc.encode(slideLayoutRels) },
    { name: "ppt/theme/theme1.xml", data: enc.encode(theme) },
  );

  return buildZip(entries);
}

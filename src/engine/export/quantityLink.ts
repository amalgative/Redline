/**
 * Quantity Link: live takeoff bindings from Redline measurements/counts across
 * open documents into existing or new Excel `.xlsx` workbooks without disturbing
 * existing formulas, formatting, or sheets.
 */

import { resolveCalibration, type DocCalibration } from "../measure/calibration";
import { resolveAssemblies, rollupAssemblies, type TakeoffAssembly } from "../measure/assemblies";
import { computeMeasurement, measureAnchor } from "../measure/measurement";
import { evaluateCustomColumn } from "../scene/customColumns";
import type { Markup } from "../scene/markup";
import type { MarkupCustomColumn } from "../settings/schema";
import { spaceForMarkup, type Space } from "../spaces/spaces";
import { buildZip, readZip, type ZipEntry } from "./zipArchive";
import type {
  DraftExportedQuantityLink,
  DraftQuantityLinkDocument,
  QuantityLinkMeasure,
} from "../interop/draftBimInterop";

export type QuantityMetric = "count" | "length" | "area" | "volume" | "wallArea" | "custom" | "assembly";

export interface QuantityBinding {
  id: string;
  sheetName: string;
  cellRef: string;
  subject: string;
  space?: string;
  metric: QuantityMetric;
  customColumnId?: string;
  assemblyComponentId?: string;
  wastePct?: number;
  docName?: string;
  sequenceServerUrl?: string;
  sequenceRoomId?: string;
  sequenceSheetId?: string;
  sequenceRowId?: string;
  sequenceColumnId?: string;
}

export interface QuantitySourceDoc {
  docName: string;
  markups: readonly Markup[];
  calibration?: DocCalibration | null;
  spaces?: readonly Space[];
  customColumns?: readonly MarkupCustomColumn[];
  assemblies?: readonly TakeoffAssembly[];
}

const enc = new TextEncoder();
const dec = new TextDecoder();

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

function xmlUnescape(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&");
}

function parseCellRef(raw: string): { ref: string; colIdx: number; rowNum: number } | null {
  const m = /^([A-Za-z]{1,3})(\d+)$/.exec(raw.trim());
  if (!m) return null;
  const colStr = m[1]!.toUpperCase();
  const rowNum = Number(m[2]);
  if (!Number.isInteger(rowNum) || rowNum < 1 || rowNum > 1048576) return null;
  let colNum = 0;
  for (let i = 0; i < colStr.length; i++) {
    colNum = colNum * 26 + (colStr.charCodeAt(i) - 64);
  }
  if (colNum < 1 || colNum > 16384) return null;
  return { ref: `${colStr}${rowNum}`, colIdx: colNum - 1, rowNum };
}

function colLetter(idxZeroBased: number): string {
  let n = idxZeroBased + 1;
  let col = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    col = String.fromCharCode(65 + rem) + col;
    n = Math.floor((n - 1) / 26);
  }
  return col;
}

function attrVal(attrs: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*"([^"]*)"`, "i");
  const m = re.exec(attrs);
  return m ? xmlUnescape(m[1]!) : null;
}

/** Aggregate the live takeoff quantity matching a binding across source documents. */
export function computeQuantityValue(
  binding: QuantityBinding,
  sources: readonly QuantitySourceDoc[],
): number {
  const wantSubject = binding.subject.trim().toLowerCase();
  const wantSpace = (binding.space ?? "").trim().toLowerCase();
  const wantDoc = (binding.docName ?? "").trim();
  let total = 0;

  for (const doc of sources) {
    if (wantDoc && doc.docName !== wantDoc) continue;
    const spaces = doc.spaces ?? [];
    const customCols = doc.customColumns ?? [];
    const customCol =
      binding.metric === "custom" && binding.customColumnId
        ? customCols.find((c) => c.id === binding.customColumnId)
        : undefined;
    if (binding.metric === "assembly") {
      if (!binding.assemblyComponentId) continue;
      const matching = doc.markups.filter((m) => {
        if (wantSubject && (m.subject ?? "").trim().toLowerCase() !== wantSubject) return false;
        if (wantSpace) {
          const sp = spaceForMarkup(spaces, m)?.name?.trim().toLowerCase() ?? "";
          if (sp !== wantSpace) return false;
        }
        return true;
      });
      const rollup = rollupAssemblies(matching, resolveAssemblies(doc.assemblies), doc.calibration ?? null);
      for (const r of rollup) {
        if (r.componentId === binding.assemblyComponentId) total += r.quantity;
      }
      continue;
    }
    for (const m of doc.markups) {
      if (wantSubject && (m.subject ?? "").trim().toLowerCase() !== wantSubject) continue;
      if (wantSpace) {
        const sp = spaceForMarkup(spaces, m)?.name?.trim().toLowerCase() ?? "";
        if (sp !== wantSpace) continue;
      }
      if (binding.metric === "custom") {
        if (!customCol) continue;
        const ev = evaluateCustomColumn(customCol, m, customCols, doc.calibration ?? null);
        if (ev.num !== null && Number.isFinite(ev.num)) total += ev.num;
        continue;
      }
      if (binding.metric === "count") {
        total += 1;
        continue;
      }
      const anchor = measureAnchor(m);
      const cal = doc.calibration ? resolveCalibration(doc.calibration, m.page ?? 0, anchor ?? undefined) : undefined;
      const meas = computeMeasurement(m, cal);
      if (!meas) continue;
      if (binding.metric === "length" && meas.kind === "length") {
        total += meas.value;
      } else if (binding.metric === "wallArea" && meas.kind === "length" && typeof m.depth === "number" && m.depth > 0) {
        total += meas.value * m.depth;
      } else if (binding.metric === "area" && meas.kind === "area") {
        total += meas.value;
      } else if (binding.metric === "volume" && meas.kind === "area" && typeof m.depth === "number" && m.depth > 0) {
        total += meas.value * m.depth;
      }
    }
  }
  const waste = typeof binding.wastePct === "number" && Number.isFinite(binding.wastePct) && binding.wastePct > 0 ? 1 + binding.wastePct / 100 : 1;
  return Math.round(total * waste * 1e6) / 1e6;
}

interface SheetRefEntry {
  name: string;
  rId: string;
  partPath: string;
}

function parseWorkbookSheets(zip: Map<string, Uint8Array>): SheetRefEntry[] {
  const wbBytes = zip.get("xl/workbook.xml");
  if (!wbBytes) throw new Error("Not a valid .xlsx workbook (missing xl/workbook.xml).");
  const wbXml = dec.decode(wbBytes);

  const relsBytes = zip.get("xl/_rels/workbook.xml.rels");
  const relsXml = relsBytes ? dec.decode(relsBytes) : "";
  const relTargets = new Map<string, string>();
  const relRe = /<Relationship\b([^>]*)\/?>/g;
  for (let m: RegExpExecArray | null; (m = relRe.exec(relsXml)) !== null; ) {
    const attrs = m[1]!;
    const id = attrVal(attrs, "Id");
    const target = attrVal(attrs, "Target");
    if (id && target) {
      const norm = target.startsWith("/") ? target.slice(1) : target.startsWith("xl/") ? target : `xl/${target}`;
      relTargets.set(id, norm);
    }
  }

  const out: SheetRefEntry[] = [];
  const sheetRe = /<sheet\b([^>]*)\/?>/g;
  for (let m: RegExpExecArray | null; (m = sheetRe.exec(wbXml)) !== null; ) {
    const attrs = m[1]!;
    const name = attrVal(attrs, "name");
    const rId = attrVal(attrs, "r:id");
    const partPath = rId ? relTargets.get(rId) : undefined;
    if (name && rId && partPath) out.push({ name, rId, partPath });
  }
  return out;
}

/** Return the ordered worksheet names inside an `.xlsx` workbook. */
export async function inspectXlsxSheets(xlsxBytes: Uint8Array): Promise<string[]> {
  const zip = await readZip(xlsxBytes);
  return parseWorkbookSheets(zip).map((s) => s.name);
}

function patchWorksheetXml(xml: string, updates: Map<string, { colIdx: number; rowNum: number; value: number }>): string {
  const openMatch = /<sheetData(?:\s[^>]*)?>/.exec(xml);
  let sheetDataOpen = "<sheetData>";
  let body = "";
  let prefix = "";
  let suffix = "";

  const emptyTag = /<sheetData(?:\s[^>]*)?\/>/.exec(xml);
  if (openMatch && xml.includes("</sheetData>")) {
    const closeIdx = xml.indexOf("</sheetData>", openMatch.index + openMatch[0].length);
    sheetDataOpen = openMatch[0];
    prefix = xml.slice(0, openMatch.index);
    body = xml.slice(openMatch.index + openMatch[0].length, closeIdx);
    suffix = xml.slice(closeIdx + "</sheetData>".length);
  } else if (emptyTag) {
    prefix = xml.slice(0, emptyTag.index);
    suffix = xml.slice(emptyTag.index + emptyTag[0].length);
  } else {
    throw new Error("Worksheet XML does not contain <sheetData>.");
  }

  interface ParsedRow {
    rowNum: number;
    attrs: string;
    cells: Map<number, { ref: string; xml: string }>;
  }
  const rows = new Map<number, ParsedRow>();
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;

  for (let rm: RegExpExecArray | null; (rm = rowRe.exec(body)) !== null; ) {
    const rAttrs = rm[1]!;
    const rVal = attrVal(rAttrs, "r");
    const rowNum = rVal ? Number(rVal) : 0;
    if (!rowNum) continue;
    const cells = new Map<number, { ref: string; xml: string }>();
    const inner = rm[2] ?? "";
    for (let cm: RegExpExecArray | null; (cm = cellRe.exec(inner)) !== null; ) {
      const cAttrs = cm[1]!;
      const ref = attrVal(cAttrs, "r");
      const parsed = ref ? parseCellRef(ref) : null;
      if (!parsed) continue;
      cells.set(parsed.colIdx, { ref: parsed.ref, xml: cm[0] });
    }
    rows.set(rowNum, { rowNum, attrs: rAttrs, cells });
  }

  for (const upd of updates.values()) {
    let row = rows.get(upd.rowNum);
    if (!row) {
      row = { rowNum: upd.rowNum, attrs: ` r="${upd.rowNum}"`, cells: new Map() };
      rows.set(upd.rowNum, row);
    }
    const existing = row.cells.get(upd.colIdx);
    let styleAttr = "";
    if (existing) {
      const openCell = /^<c\b([^>]*)/.exec(existing.xml);
      const s = openCell ? attrVal(openCell[1]!, "s") : null;
      if (s !== null) styleAttr = ` s="${s}"`;
    }
    const cellRef = `${colLetter(upd.colIdx)}${upd.rowNum}`;
    const numStr = Number.isFinite(upd.value) ? String(Number(upd.value.toFixed(6))) : "0";
    row.cells.set(upd.colIdx, {
      ref: cellRef,
      xml: `<c r="${cellRef}"${styleAttr} t="n"><v>${numStr}</v></c>`,
    });
  }

  const rebuiltRows = [...rows.values()]
    .sort((a, b) => a.rowNum - b.rowNum)
    .map((r) => {
      const cellXml = [...r.cells.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, c]) => c.xml)
        .join("");
      return `<row${r.attrs}>${cellXml}</row>`;
    })
    .join("");

  return `${prefix}${sheetDataOpen}${rebuiltRows}</sheetData>${suffix}`;
}

function forceFullCalcOnLoad(wbXml: string): string {
  if (/<calcPr\b[^>]*\/>/.test(wbXml)) {
    return wbXml.replace(/<calcPr\b([^>]*)\/>/, (_full, attrs: string) => {
      if (/fullCalcOnLoad="/.test(attrs)) {
        return `<calcPr${attrs.replace(/fullCalcOnLoad="[^"]*"/, 'fullCalcOnLoad="1"')}/>`;
      }
      return `<calcPr${attrs} fullCalcOnLoad="1"/>`;
    });
  }
  return wbXml.replace("</workbook>", '<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
}

/**
 * Patch an existing Excel `.xlsx` workbook in memory with live Redline takeoff
 * quantities, preserving formatting, formulas, charts, and other sheets.
 */
export async function applyQuantityLinksToXlsx(
  xlsxBytes: Uint8Array,
  bindings: readonly QuantityBinding[],
  sources: readonly QuantitySourceDoc[],
): Promise<{ bytes: Uint8Array; updated: number; missingSheets: string[] }> {
  const zip = await readZip(xlsxBytes);
  const sheets = parseWorkbookSheets(zip);
  const byName = new Map(sheets.map((s) => [s.name, s]));

  const perPart = new Map<string, Map<string, { colIdx: number; rowNum: number; value: number }>>();
  const missingSet = new Set<string>();
  let updated = 0;

  for (const b of bindings) {
    const sheet = byName.get(b.sheetName);
    if (!sheet) {
      missingSet.add(b.sheetName);
      continue;
    }
    const parsed = parseCellRef(b.cellRef);
    if (!parsed) continue;
    let map = perPart.get(sheet.partPath);
    if (!map) {
      map = new Map();
      perPart.set(sheet.partPath, map);
    }
    const val = computeQuantityValue(b, sources);
    map.set(parsed.ref, { colIdx: parsed.colIdx, rowNum: parsed.rowNum, value: val });
    updated += 1;
  }

  for (const [partPath, updates] of perPart.entries()) {
    const raw = zip.get(partPath);
    if (!raw) continue;
    const patched = patchWorksheetXml(dec.decode(raw), updates);
    zip.set(partPath, enc.encode(patched));
  }

  // Force Excel recalculation on open and drop stale calcChain so formulas stay accurate.
  const wbBytes = zip.get("xl/workbook.xml");
  if (wbBytes) {
    zip.set("xl/workbook.xml", enc.encode(forceFullCalcOnLoad(dec.decode(wbBytes))));
  }
  if (zip.delete("xl/calcChain.xml")) {
    const ct = zip.get("[Content_Types].xml");
    if (ct) {
      const cleaned = dec.decode(ct).replace(/<Override[^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/g, "");
      zip.set("[Content_Types].xml", enc.encode(cleaned));
    }
  }

  const entries: ZipEntry[] = [...zip.entries()].map(([name, data]) => ({ name, data }));
  return {
    bytes: buildZip(entries),
    updated,
    missingSheets: [...missingSet],
  };
}

/** Build a clean starter `.xlsx` workbook populated with the configured bindings. */
export function buildLinkedTemplateXlsx(
  bindings: readonly QuantityBinding[],
  sources: readonly QuantitySourceDoc[],
): Uint8Array {
  const sheetNames = [...new Set(bindings.map((b) => b.sheetName.trim() || "Takeoff"))];
  if (sheetNames.length === 0) sheetNames.push("Takeoff");
  const scheduleSheetName = sheetNames.includes("Redline Links") ? "Link Schedule" : "Redline Links";
  const allSheets = [...sheetNames, scheduleSheetName];

  const entries: ZipEntry[] = [];
  const sheetTags: string[] = [];
  const wbRelTags: string[] = [];
  const ctOverrides: string[] = [];

  allSheets.forEach((name, idx) => {
    const n = idx + 1;
    const part = `worksheets/sheet${n}.xml`;
    sheetTags.push(`<sheet name="${xmlEscape(name)}" sheetId="${n}" r:id="rId${n}"/>`);
    wbRelTags.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${part}"/>`);
    ctOverrides.push(`<Override PartName="/xl/${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`);

    let xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>`;

    if (name === scheduleSheetName) {
      const header = ["Subject", "Space", "Metric", "Document", "Target Sheet", "Target Cell", "Live Quantity"]
        .map((h, ci) => `<c r="${colLetter(ci)}1" s="1" t="inlineStr"><is><t>${xmlEscape(h)}</t></is></c>`)
        .join("");
      const dataRows = bindings
        .map((b, ri) => {
          const rowNum = ri + 2;
          const val = computeQuantityValue(b, sources);
          const cells = [
            b.subject,
            b.space ?? "",
            b.metric,
            b.docName || "(All open)",
            b.sheetName.trim() || "Takeoff",
            b.cellRef.trim().toUpperCase(),
          ].map((text, ci) => `<c r="${colLetter(ci)}${rowNum}" t="inlineStr"><is><t>${xmlEscape(text)}</t></is></c>`);
          cells.push(`<c r="${colLetter(6)}${rowNum}" t="n"><v>${val}</v></c>`);
          return `<row r="${rowNum}">${cells.join("")}</row>`;
        })
        .join("");
      xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${header}</row>${dataRows}</sheetData></worksheet>`;
    } else {
      const updates = new Map<string, { colIdx: number; rowNum: number; value: number }>();
      for (const b of bindings) {
        if ((b.sheetName.trim() || "Takeoff") !== name) continue;
        const parsed = parseCellRef(b.cellRef);
        if (!parsed) continue;
        updates.set(parsed.ref, {
          colIdx: parsed.colIdx,
          rowNum: parsed.rowNum,
          value: computeQuantityValue(b, sources),
        });
      }
      xml = patchWorksheetXml(xml, updates);
    }

    entries.push({ name: `xl/${part}`, data: enc.encode(xml) });
  });

  const styleRid = `rId${allSheets.length + 1}`;
  wbRelTags.push(`<Relationship Id="${styleRid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`);

  entries.push(
    {
      name: "[Content_Types].xml",
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${ctOverrides.join("")}
</Types>`),
    },
    {
      name: "_rels/.rels",
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    },
    {
      name: "xl/workbook.xml",
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetTags.join("")}</sheets>
  <calcPr calcId="191029" fullCalcOnLoad="1"/>
</workbook>`),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${wbRelTags.join("")}</Relationships>`),
    },
    {
      name: "xl/styles.xml",
      data: enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8ECF2"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs>
</styleSheet>`),
    },
  );

  return buildZip(entries);
}

export interface BuildTakeoffAmqtyOptions {
  projectName?: string;
  projectNumber?: string;
  /** Optional explicit bindings; when empty/omitted, groups all takeoff markups automatically. */
  bindings?: readonly QuantityBinding[];
}

function slugKey(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s || "item";
}

function shortUnit(raw: string | undefined): string {
  switch ((raw ?? "").trim().toLowerCase()) {
    case "foot":
    case "feet":
    case "ft":
      return "ft";
    case "inch":
    case "inches":
    case "in":
      return "in";
    case "meter":
    case "meters":
    case "m":
      return "m";
    case "millimeter":
    case "millimeters":
    case "mm":
      return "mm";
    case "centimeter":
    case "centimeters":
    case "cm":
      return "cm";
    case "yard":
    case "yards":
    case "yd":
      return "yd";
    default:
      return (raw ?? "").trim();
  }
}

function unitForMeasure(measure: QuantityLinkMeasure, unitHint?: string): string {
  if (measure === "count") return "ea";
  const u = shortUnit(unitHint);
  if (u) {
    if (measure === "volume") return u.endsWith("3") ? u : `${u.replace(/[²2]$/, "")}3`;
    if (measure === "area") return u.endsWith("2") ? u : `${u}2`;
    return u;
  }
  if (measure === "volume") return "ft3";
  if (measure === "area") return "ft2";
  return "ft";
}

/**
 * Build a deterministic `.amqty` (`QuantityLinkDocument` v1) JSON payload from
 * Redline 2D sheet takeoff markups or explicit Quantity Link bindings, matching
 * the wire contract consumed by Amalgative Record (`draft-handoff.ts`) and
 * Amalgative Draft (`quantityLink.ts`).
 *
 * Carries zero wall-clock timestamps so identical takeoffs export byte-identically.
 */
export function buildTakeoffAmqtyDocument(
  sources: readonly QuantitySourceDoc[],
  options: BuildTakeoffAmqtyOptions = {},
): { bytes: Uint8Array; doc: DraftQuantityLinkDocument } {
  const projectName = (
    options.projectName ||
    sources[0]?.docName.replace(/\.pdf$/i, "") ||
    "Redline Takeoff"
  ).trim();
  const projectNumber = (options.projectNumber ?? "").trim();
  const bindings = options.bindings ?? [];
  const links: DraftExportedQuantityLink[] = [];

  if (bindings.length > 0) {
    for (let i = 0; i < bindings.length; i++) {
      const b = bindings[i]!;
      const value = computeQuantityValue(b, sources);
      const wantSubject = b.subject.trim().toLowerCase();
      const wantSpace = (b.space ?? "").trim().toLowerCase();
      const wantDoc = (b.docName ?? "").trim();
      let elementCount = 0;
      let unitHint = "";
      for (const doc of sources) {
        if (wantDoc && doc.docName !== wantDoc) continue;
        const spaces = doc.spaces ?? [];
        for (const m of doc.markups) {
          if (wantSubject && (m.subject ?? "").trim().toLowerCase() !== wantSubject) continue;
          if (wantSpace) {
            const sp = spaceForMarkup(spaces, m)?.name?.trim().toLowerCase() ?? "";
            if (sp !== wantSpace) continue;
          }
          elementCount++;
          if (!unitHint && b.metric !== "count" && b.metric !== "custom" && b.metric !== "assembly") {
            const anchor = measureAnchor(m);
            const cal = doc.calibration ? resolveCalibration(doc.calibration, m.page ?? 0, anchor ?? undefined) : undefined;
            if (cal?.unit) unitHint = cal.unit;
          }
        }
      }
      const measure: QuantityLinkMeasure =
        b.metric === "length"
          ? "length"
          : b.metric === "area" || b.metric === "wallArea"
            ? "area"
            : b.metric === "volume"
              ? "volume"
              : "count";
      const unit =
        b.metric === "wallArea"
          ? unitForMeasure("area", unitHint ? `${unitHint}2` : undefined)
          : b.metric === "volume"
            ? unitForMeasure("volume", unitHint ? `${unitHint.replace(/[²2]$/, "")}3` : undefined)
            : unitForMeasure(measure, unitHint);
      const qualifiers = [
        b.space ? `Space: ${b.space}` : "",
        b.docName ? b.docName : "",
        b.wastePct ? `+${b.wastePct}% waste` : "",
      ].filter(Boolean);
      const basisText =
        measure === "count"
          ? ""
          : `Redline 2D ${b.metric} takeoff (${elementCount} markup${elementCount === 1 ? "" : "s"}${qualifiers.length ? ` · ${qualifiers.join(" · ")}` : ""})`;
      links.push({
        id: b.id || `rl-qty-${slugKey(b.subject)}-${measure}-${i + 1}`,
        name: b.space ? `${b.subject} (${b.space})` : b.subject,
        measure,
        value: Number(value.toFixed(3)),
        unit,
        basisText,
        elementCount,
        phase: null,
      });
    }
  } else {
    interface Bucket {
      subject: string;
      measure: QuantityLinkMeasure;
      value: number;
      unit: string;
      elementCount: number;
    }
    const buckets = new Map<string, Bucket>();
    const add = (subject: string, measure: QuantityLinkMeasure, delta: number, unit: string) => {
      const cleanSubj = subject.trim() || "Takeoff Item";
      const key = `${cleanSubj.toLowerCase()}::${measure}`;
      const existing = buckets.get(key);
      if (existing) {
        existing.value += delta;
        existing.elementCount += 1;
        if (!existing.unit && unit) existing.unit = unit;
      } else {
        buckets.set(key, {
          subject: cleanSubj,
          measure,
          value: delta,
          unit,
          elementCount: 1,
        });
      }
    };

    for (const doc of sources) {
      for (const m of doc.markups) {
        const label = "label" in m && typeof m.label === "string" ? m.label.trim() : "";
        const subject = m.subject?.trim() || label || m.type;
        const anchor = measureAnchor(m);
        const cal = doc.calibration ? resolveCalibration(doc.calibration, m.page ?? 0, anchor ?? undefined) : undefined;
        const meas = computeMeasurement(m, cal);
        const rawUnit = meas?.calibrated && cal?.unit ? cal.unit : "pt";
        if (meas && meas.kind === "length") {
          add(subject, "length", meas.value, rawUnit);
        } else if (meas && meas.kind === "area") {
          if (typeof m.depth === "number" && m.depth > 0) {
            add(subject, "volume", meas.value * m.depth, rawUnit);
          } else {
            add(subject, "area", meas.value, rawUnit);
          }
        } else if (m.type === "count" || (m.subject && m.subject.trim().length > 0)) {
          add(subject, "count", 1, "ea");
        }
      }
    }

    const sorted = [...buckets.values()].sort((a, b) =>
      a.subject.localeCompare(b.subject) || a.measure.localeCompare(b.measure),
    );
    for (const b of sorted) {
      links.push({
        id: `rl-qty-${slugKey(b.subject)}-${b.measure}`,
        name: b.subject,
        measure: b.measure,
        value: Number(b.value.toFixed(3)),
        unit: unitForMeasure(b.measure, b.unit),
        basisText:
          b.measure === "count"
            ? ""
            : `Redline 2D calibrated ${b.measure} (${b.elementCount} markup${b.elementCount === 1 ? "" : "s"})`,
        elementCount: b.elementCount,
        phase: null,
      });
    }
  }

  const doc: DraftQuantityLinkDocument = {
    schemaVersion: 1,
    project: { name: projectName, number: projectNumber },
    links,
  };
  return { bytes: enc.encode(JSON.stringify(doc, null, 2)), doc };
}

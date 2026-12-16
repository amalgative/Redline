import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRawStream,
  PDFRef,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import type { CryptoFindings, SignAppearancePayload } from "../../ipc/commands";
import {
  buildDigitalSignatureLayout,
  fitWrappedAppearanceLines,
  formatDisplayDate,
  splitDisplayNameLines,
} from "./signAppearance";
import { base64ToBytes, bytesToHex, concatBytes, sha256 } from "./webAsn1";
import { buildCmsSignedData, verifyCmsSignature } from "./webCms";
import { webIdUnlock, webTrustedCertDers } from "./webIdStore";
import { fetchWebTimestamp } from "./webTimestamp";

const RESERVED_BYTES = 16384;
const RANGE_WIDTH = 10;
const RANGE_FIELD = RANGE_WIDTH * 4 + 3 + 2; // 45 bytes
const EOF_SLACK = 32;

const enc = new TextEncoder();
const dec = new TextDecoder("latin1");

export interface NewObject {
  id: number;
  gen: number;
  body: Uint8Array;
}

export function serializePdfObject(obj: PDFObject): Uint8Array {
  const buf = new Uint8Array(obj.sizeInBytes());
  obj.copyBytesInto(buf, 0);
  return buf;
}

function pdfLiteral(s: string): string {
  let out = "(";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    const ch = code <= 0xff ? String.fromCharCode(code) : "?";
    if (ch === "\\" || ch === "(" || ch === ")") out += "\\" + ch;
    else if (ch === "\r" || ch === "\n") out += " ";
    else out += ch;
  }
  return out + ")";
}

function formatPdfDateLocal(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const offsetMin = -d.getTimezoneOffset();
  const absMin = Math.abs(offsetMin);
  const tz =
    offsetMin === 0
      ? "+00'00'"
      : `${offsetMin >= 0 ? "+" : "-"}${pad(Math.floor(absMin / 60))}'${pad(absMin % 60)}'`;
  return (
    `D:${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${tz}`
  );
}

/**
 * Compute the lowest unused object number above every object AND /Size in the
 * base PDF. `pdf-lib`'s `largestObjectNumber` excludes /ObjStm and /XRef stream
 * object ids (e.g. reporting 4 on a file whose /XRef is object 6 and /Size is 7),
 * so allocating `largestObjectNumber + 1` collided with live /ObjStm / /XRef ids.
 */
export function baseObjectCeiling(base: Uint8Array, doc: PDFDocument): number {
  let ceiling = doc.context.largestObjectNumber + 1;
  const text = dec.decode(base);
  for (const m of text.matchAll(/\/Size\s+(\d+)/g)) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > ceiling) ceiling = n;
  }
  for (const m of text.matchAll(/(?:^|[\r\n])\s*(\d+)\s+\d+\s+obj\b/g)) {
    const n = Number(m[1]);
    if (Number.isInteger(n) && n + 1 > ceiling) ceiling = n + 1;
  }
  return ceiling;
}

export function syntheticIdString(): string {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(32));
  const h = bytesToHex(b).toUpperCase();
  return `[<${h.slice(0, 32)}> <${h.slice(32)}>]`;
}

function findLastStartxref(base: Uint8Array): number {
  const needle = "startxref";
  const from = Math.max(0, base.length - 2048);
  const tail = dec.decode(base.subarray(from));
  const at = tail.lastIndexOf(needle);
  if (at < 0) throw new Error("PDF has no startxref near end of file.");
  const rest = dec.decode(base.subarray(from + at + needle.length));
  const m = /^\s*(\d+)/.exec(rest);
  if (!m) throw new Error("PDF startxref has no offset.");
  const off = Number(m[1]);
  if (!Number.isFinite(off) || off < 0 || off >= base.length) {
    throw new Error(`Invalid startxref offset ${off}.`);
  }
  return off;
}

function isXrefTable(base: Uint8Array, off: number): boolean {
  let i = off;
  while (i < base.length && (base[i] === 0x20 || base[i] === 0x09 || base[i] === 0x0a || base[i] === 0x0d)) {
    i++;
  }
  return dec.decode(base.subarray(i, i + 4)) === "xref";
}

function indexPairs(sorted: ReadonlyArray<{ id: number }>): string {
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i].id;
    let n = 1;
    while (i + n < sorted.length && sorted[i + n].id === start + n) n++;
    parts.push(`${start} ${n}`);
    i += n;
  }
  return parts.join(" ");
}

export function trailerRefString(val: PDFObject | undefined): string | null {
  return val instanceof PDFRef ? `${val.objectNumber} ${val.generationNumber} R` : null;
}

export function trailerIdString(val: PDFObject | undefined): string | null {
  if (!(val instanceof PDFArray) || val.size() !== 2) return null;
  const parts: string[] = [];
  for (let i = 0; i < 2; i++) {
    const item = val.get(i);
    if (item instanceof PDFHexString || item instanceof PDFString) {
      parts.push(`<${bytesToHex(item.asBytes()).toUpperCase()}>`);
    } else {
      return null;
    }
  }
  return `[${parts[0]} ${parts[1]}]`;
}

export function incrementalAppend(opts: {
  base: Uint8Array;
  objects: NewObject[];
  prevSize: number;
  rootRef: string;
  infoRef: string | null;
  idStr: string | null;
}): { out: Uint8Array; bodyOffsets: Map<number, number> } {
  const startxref = findLastStartxref(opts.base);
  const useTable = isXrefTable(opts.base, startxref);

  const chunks: Uint8Array[] = [opts.base];
  let cursor = opts.base.length;
  const lastByte = opts.base[opts.base.length - 1];
  if (lastByte !== 0x0a && lastByte !== 0x0d) {
    chunks.push(enc.encode("\n"));
    cursor += 1;
  }

  const bodyOffsets = new Map<number, number>();
  const offsets: Array<{ id: number; gen: number; off: number }> = [];
  for (const obj of opts.objects) {
    const objOff = cursor;
    const head = enc.encode(`${obj.id} ${obj.gen} obj\n`);
    const tail = enc.encode("\nendobj\n");
    offsets.push({ id: obj.id, gen: obj.gen, off: objOff });
    bodyOffsets.set(obj.id, objOff + head.length);
    chunks.push(head, obj.body, tail);
    cursor += head.length + obj.body.length + tail.length;
  }

  const xrefAt = cursor;

  if (useTable) {
    const sorted = [...offsets].sort((a, b) => a.id - b.id);
    const maxId = sorted[sorted.length - 1]?.id ?? 0;
    const size = Math.max(opts.prevSize, maxId + 1);
    let xrefText = "xref\n";
    let i = 0;
    while (i < sorted.length) {
      const start = sorted[i].id;
      let n = 1;
      while (i + n < sorted.length && sorted[i + n].id === start + n) n++;
      xrefText += `${start} ${n}\n`;
      for (let k = 0; k < n; k++) {
        const entry = sorted[i + k];
        xrefText += `${String(entry.off).padStart(10, "0")} ${String(entry.gen).padStart(5, "0")} n \n`;
      }
      i += n;
    }
    xrefText += `trailer\n<<\n/Size ${size}\n/Prev ${startxref}\n/Root ${opts.rootRef}\n`;
    if (opts.infoRef) xrefText += `/Info ${opts.infoRef}\n`;
    if (opts.idStr) xrefText += `/ID ${opts.idStr}\n`;
    xrefText += `>>\nstartxref\n${xrefAt}\n%%EOF\n`;
    chunks.push(enc.encode(xrefText));
  } else {
    const maxObj = Math.max(...offsets.map((o) => o.id), 0);
    const xrefObjId = Math.max(opts.prevSize, maxObj + 1);
    const allEntries = [...offsets, { id: xrefObjId, gen: 0, off: xrefAt }].sort((a, b) => a.id - b.id);
    const size = xrefObjId + 1;

    // W = [1 4 2] (7 bytes/entry; supports up to 4 GiB PDF offsets cleanly)
    const streamData = new Uint8Array(allEntries.length * 7);
    const view = new DataView(streamData.buffer);
    for (let i = 0; i < allEntries.length; i++) {
      const entry = allEntries[i];
      const basePos = i * 7;
      streamData[basePos] = 1;
      view.setUint32(basePos + 1, entry.off >>> 0, false);
      view.setUint16(basePos + 5, entry.gen & 0xffff, false);
    }

    let head = `${xrefObjId} 0 obj\n<<\n/Type /XRef\n/Size ${size}\n/Prev ${startxref}\n`;
    head += `/Root ${opts.rootRef}\n`;
    if (opts.infoRef) head += `/Info ${opts.infoRef}\n`;
    if (opts.idStr) head += `/ID ${opts.idStr}\n`;
    head += `/W [1 4 2]\n/Index [${indexPairs(allEntries)}]\n/Length ${streamData.length}\n>>\nstream\n`;
    const foot = `\nendstream\nendobj\nstartxref\n${xrefAt}\n%%EOF\n`;
    chunks.push(enc.encode(head), streamData, enc.encode(foot));
  }

  return { out: concatBytes(...chunks), bodyOffsets };
}

function estimateTextWidthEm(text: string, bold: boolean): number {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (" !',.:;Iijl|".includes(ch)) w += 0.28;
    else if ("()[]frt-/".includes(ch)) w += 0.34;
    else if ("1Jcksvxyz".includes(ch)) w += 0.5;
    else if ("MWmw".includes(ch)) w += 0.83;
    else if ("@%".includes(ch)) w += 0.92;
    else if (ch >= "A" && ch <= "Z") w += 0.69;
    else w += 0.56;
  }
  return Math.max(0.5, bold ? w * 1.07 : w);
}

function truncateLine(text: string, maxWidth: number, fontSize: number, bold: boolean): string {
  if (estimateTextWidthEm(text, bold) * fontSize <= maxWidth) return text;
  const ellW = estimateTextWidthEm("...", bold) * fontSize;
  if (maxWidth <= ellW) return text.slice(0, 1);
  let out = text;
  while (out.length > 1 && estimateTextWidthEm(out + "...", bold) * fontSize > maxWidth) {
    out = out.slice(0, -1);
  }
  return out + "...";
}

function buildAppearanceObjects(opts: {
  nextId: () => number;
  appearance: SignAppearancePayload;
  pageRotation?: number;
  signerName: string;
  dn?: string;
  dateText: string;
  reason: string;
  location: string;
}): { apObjId: number; objects: NewObject[] } {
  const objects: NewObject[] = [];
  const { appearance } = opts;
  const bw = Math.max(1, Math.abs(appearance.rect[2] - appearance.rect[0]));
  const bh = Math.max(1, Math.abs(appearance.rect[3] - appearance.rect[1]));
  const rot = (((opts.pageRotation ?? 0) % 360) + 360) % 360;
  const visW = rot === 90 || rot === 270 ? bh : bw;
  const visH = rot === 90 || rot === 270 ? bw : bh;
  const matrixEntry =
    rot === 90
      ? ` /Matrix [0 1 -1 0 ${bw.toFixed(3)} 0]`
      : rot === 180
        ? ` /Matrix [-1 0 0 -1 ${bw.toFixed(3)} ${bh.toFixed(3)}]`
        : rot === 270
          ? ` /Matrix [0 -1 1 0 0 ${bh.toFixed(3)}]`
          : "";

  let imObjId: number | null = null;
  if (
    appearance.graphicRgbBase64 &&
    appearance.graphicWidth &&
    appearance.graphicHeight &&
    appearance.graphicWidth > 0 &&
    appearance.graphicHeight > 0
  ) {
    const rgb = base64ToBytes(appearance.graphicRgbBase64);
    let smaskObjId: number | null = null;
    if (appearance.graphicAlphaBase64) {
      const alpha = base64ToBytes(appearance.graphicAlphaBase64);
      smaskObjId = opts.nextId();
      const head = enc.encode(
        `<< /Type /XObject /Subtype /Image /Width ${appearance.graphicWidth} /Height ${appearance.graphicHeight} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${alpha.length} >>\nstream\n`,
      );
      objects.push({
        id: smaskObjId,
        gen: 0,
        body: concatBytes(head, alpha, enc.encode("\nendstream")),
      });
    }
    imObjId = opts.nextId();
    const smaskPart = smaskObjId ? ` /SMask ${smaskObjId} 0 R` : "";
    const head = enc.encode(
      `<< /Type /XObject /Subtype /Image /Width ${appearance.graphicWidth} /Height ${appearance.graphicHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8${smaskPart} /Length ${rgb.length} >>\nstream\n`,
    );
    objects.push({
      id: imObjId,
      gen: 0,
      body: concatBytes(head, rgb, enc.encode("\nendstream")),
    });
  }

  const layout = buildDigitalSignatureLayout({
    width: visW,
    height: visH,
    draft: {
      name: "Signature",
      graphicId: imObjId ? "custom" : "",
      graphicLayout: appearance.graphicLayout,
      showName: appearance.showName,
      showDn: appearance.showDn,
      showDate: appearance.showDate,
      showReason: appearance.showReason,
      showLocation: appearance.showLocation,
      showLabels: appearance.showLabels,
      showBorder: appearance.showBorder,
    },
    signerName: opts.signerName || "Signer",
    dn: opts.dn,
    dateText: opts.dateText,
    reason: opts.reason,
    location: opts.location,
    hasGraphic: imObjId !== null,
  });

  const ops: string[] = [];
  // Subtle Amalgative Redline vector AR emblem behind text (unless user chose a custom background graphic)
  const useRedlineWatermark = !(imObjId !== null && appearance.graphicLayout === "background");
  if (useRedlineWatermark) {
    const wmSize = Math.min(visW * 0.85, visH * 0.85);
    const s = wmSize / 100;
    const tx = (visW - wmSize) * 0.5;
    const ty = (visH - wmSize) * 0.5;
    ops.push("q");
    ops.push("/GS1 gs");
    // R (offset x -6 in viewBox)
    ops.push(`${s.toFixed(4)} 0 0 ${s.toFixed(4)} ${(tx - 6 * s).toFixed(3)} ${ty.toFixed(3)} cm`);
    ops.push("0.937 0.267 0.267 rg");
    ops.push("54 23.5 m 66 23.5 l 66 76.5 l 54 76.5 l h");
    ops.push("66 76.5 m 78 76.5 l 87 76.5 94.25 69.2 94.25 60.25 c 94.25 51.3 87 44 78 44 c 66 44 l h");
    ops.push("66 64.5 m 78 64.5 l 80.3 64.5 82.25 62.6 82.25 60.25 c 82.25 57.9 80.3 56 78 56 c 66 56 l h");
    ops.push("f*");
    ops.push("65.32 48 m 77.32 48 l 94 23.5 l 82 23.5 l h f");
    ops.push("Q");
    // A (offset x +6 in viewBox)
    ops.push("q");
    ops.push("/GS1 gs");
    ops.push(`${s.toFixed(4)} 0 0 ${s.toFixed(4)} ${(tx + 6 * s).toFixed(3)} ${ty.toFixed(3)} cm`);
    ops.push("0.278 0.333 0.412 rg");
    ops.push("6 23.5 m 54 76.5 l 54 23.5 l 42 23.5 l 42 45.4 l 22.2 23.5 l h f");
    ops.push("Q");
  }

  if (appearance.showBorder) {
    ops.push("q 0.22 0.34 0.50 RG 0.8 w");
    ops.push(`0.8 0.8 ${Math.max(1, visW - 1.6).toFixed(2)} ${Math.max(1, visH - 1.6).toFixed(2)} re S Q`);
  }

  if (imObjId !== null && layout.imgBox && appearance.graphicWidth && appearance.graphicHeight) {
    const b = layout.imgBox;
    const scale = Math.min(b.w / appearance.graphicWidth, b.h / appearance.graphicHeight);
    const dw = appearance.graphicWidth * scale;
    const dh = appearance.graphicHeight * scale;
    const dx = b.x + (b.w - dw) * 0.5;
    const dy = b.y + (b.h - dh) * 0.5;
    const pdfY = visH - (dy + dh);
    ops.push("q");
    if (appearance.graphicLayout === "background") ops.push("/GSBg gs");
    ops.push(`${dw.toFixed(2)} 0 0 ${dh.toFixed(2)} ${dx.toFixed(2)} ${pdfY.toFixed(2)} cm /Im1 Do Q`);
  }

  if (layout.leftNameBox) {
    const lb = layout.leftNameBox;
    const displayLines = splitDisplayNameLines(opts.signerName || "Signer");
    const maxChars = Math.max(1, ...displayLines.map((l) => l.length));
    const fs = Math.max(7.5, Math.min(16, lb.h / (displayLines.length * 1.35), lb.w / (maxChars * 0.58)));
    const lh = fs * 1.22;
    const totalH = lh * displayLines.length;
    const topPad = Math.max(0, (lb.h - totalH) * 0.5);
    let ly = visH - lb.y - topPad - fs * 0.86;
    ops.push("q BT 0.07 0.09 0.15 rg");
    for (const line of displayLines) {
      const shown = truncateLine(line, lb.w, fs, true);
      ops.push(`/F2 ${fs.toFixed(2)} Tf 1 0 0 1 ${lb.x.toFixed(2)} ${ly.toFixed(2)} Tm ${pdfLiteral(shown)} Tj`);
      ly -= lh;
    }
    ops.push("ET Q");
  }

  if (layout.dividerX !== null && layout.textBox) {
    const y0 = visH - (layout.textBox.y + layout.textBox.h - 2);
    const y1 = visH - (layout.textBox.y + 2);
    ops.push("q 0.80 0.84 0.88 RG 0.6 w");
    ops.push(`${layout.dividerX.toFixed(2)} ${y0.toFixed(2)} m ${layout.dividerX.toFixed(2)} ${y1.toFixed(2)} l S Q`);
  }

  if (layout.textBox && layout.lines.length > 0) {
    const t = layout.textBox;
    const fitted = fitWrappedAppearanceLines(layout.lines, t.w * 0.96, t.h, { maxFs: 11.5, minFs: 4.5 });
    const baseFs = fitted.fontSize;
    const lineH = fitted.lineHeight;
    const totalH = lineH * fitted.lines.length;
    const topPad = Math.max(0, (t.h - totalH) * 0.5);
    let y = visH - t.y - topPad - baseFs * 0.86;

    ops.push("q BT 0.10 0.14 0.20 rg");
    for (const line of fitted.lines) {
      const fs = line.bold ? Math.min(12.5, baseFs * 1.08) : baseFs;
      const fontName = line.bold ? "/F2" : "/F1";
      ops.push(`${fontName} ${fs.toFixed(2)} Tf 1 0 0 1 ${t.x.toFixed(2)} ${y.toFixed(2)} Tm ${pdfLiteral(line.text)} Tj`);
      y -= lineH;
    }
    ops.push("ET Q");
  }

  const streamStr = ops.join("\n");
  const streamBytes = enc.encode(streamStr);
  const xobjRes = imObjId ? ` /XObject << /Im1 ${imObjId} 0 R >>` : "";
  const gsRes = " /ExtGState << /GS1 << /Type /ExtGState /ca 0.14 /CA 0.14 >> /GSBg << /Type /ExtGState /ca 0.25 /CA 0.25 >> >>";
  const apObjId = opts.nextId();
  const apHead = enc.encode(
    `<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 ${visW.toFixed(3)} ${visH.toFixed(3)}]${matrixEntry} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> /F2 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> >>${xobjRes}${gsRes} >> /Length ${streamBytes.length} >>\nstream\n`,
  );
  objects.push({
    id: apObjId,
    gen: 0,
    body: concatBytes(apHead, streamBytes, enc.encode("\nendstream")),
  });

  return { apObjId, objects };
}

export function fieldNameOf(w: PDFDict): string {
  const parts: string[] = [];
  let cur: PDFDict | undefined = w;
  const seen = new Set<PDFDict>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const t = cur.lookup(PDFName.of("T"));
    if (t instanceof PDFString || t instanceof PDFHexString) {
      const s = t.decodeText();
      if (s) parts.unshift(s);
    }
    const p: unknown = cur.lookup(PDFName.of("Parent"));
    cur = p instanceof PDFDict ? p : undefined;
  }
  return parts.join(".");
}

function collectSignatureFieldNames(doc: PDFDocument): Set<string> {
  const names = new Set<string>();
  const acro = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  const fields = acro?.lookupMaybe(PDFName.of("Fields"), PDFArray);
  if (fields) {
    const walk = (arr: PDFArray) => {
      for (let i = 0; i < arr.size(); i++) {
        const d = arr.lookup(i);
        if (!(d instanceof PDFDict)) continue;
        const n = fieldNameOf(d);
        if (n) names.add(n);
        const kids = d.lookupMaybe(PDFName.of("Kids"), PDFArray);
        if (kids) walk(kids);
      }
    };
    walk(fields);
  }
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (w instanceof PDFDict) {
        const n = fieldNameOf(w);
        if (n) names.add(n);
      }
    }
  }
  return names;
}

function nextSignatureFieldName(existing: Set<string>): string {
  let n = 1;
  while (existing.has(`Signature${n}`)) n++;
  return `Signature${n}`;
}

function docMdpNumber(certify: string): number | null {
  if (certify === "no-changes") return 1;
  if (certify === "form-fill") return 2;
  if (certify === "form-fill-and-annotate") return 3;
  return null;
}

function defaultVisibleAppearance(page: number, rect: [number, number, number, number]): SignAppearancePayload {
  return {
    page,
    rect,
    showName: true,
    showDn: true,
    showDate: true,
    showReason: true,
    showLocation: true,
    showLabels: true,
    showBorder: true,
    graphicLayout: "left",
  };
}

function appendAcroFormRegistration(
  doc: PDFDocument,
  fieldRef: PDFRef,
  newObjects: NewObject[],
  nextId: () => number,
): boolean {
  const acroVal = doc.catalog.get(PDFName.of("AcroForm"));
  const acroDict = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  const hasRef = (arr: PDFArray, target: PDFRef) => {
    for (let i = 0; i < arr.size(); i++) {
      const item = arr.get(i);
      if (item instanceof PDFRef && item.objectNumber === target.objectNumber) return true;
    }
    return false;
  };
  const nextSigFlags = (dict?: PDFDict) => {
    const prev = dict?.lookupMaybe(PDFName.of("SigFlags"), PDFNumber)?.asNumber() ?? 0;
    return PDFNumber.of((Number.isFinite(prev) ? prev : 0) | 3);
  };

  if (acroDict && acroVal instanceof PDFRef) {
    const nextAcro = acroDict.clone(doc.context);
    const fieldsVal = acroDict.get(PDFName.of("Fields"));
    let fieldsChangedInline = false;
    if (fieldsVal instanceof PDFRef) {
      const fArr = doc.context.lookupMaybe(fieldsVal, PDFArray);
      if (!fArr || !hasRef(fArr, fieldRef)) {
        const nextFields = fArr ? fArr.clone(doc.context) : doc.context.obj([]);
        nextFields.push(fieldRef);
        newObjects.push({ id: fieldsVal.objectNumber, gen: fieldsVal.generationNumber, body: serializePdfObject(nextFields) });
      }
    } else {
      const nextFields = fieldsVal instanceof PDFArray ? fieldsVal.clone(doc.context) : doc.context.obj([]);
      if (!hasRef(nextFields, fieldRef)) {
        nextFields.push(fieldRef);
        nextAcro.set(PDFName.of("Fields"), nextFields);
        fieldsChangedInline = true;
      }
    }
    const prevFlags = acroDict.lookupMaybe(PDFName.of("SigFlags"), PDFNumber)?.asNumber() ?? 0;
    if (fieldsChangedInline || (prevFlags & 3) !== 3) {
      nextAcro.set(PDFName.of("SigFlags"), nextSigFlags(acroDict));
      newObjects.push({ id: acroVal.objectNumber, gen: acroVal.generationNumber, body: serializePdfObject(nextAcro) });
    }
    return false;
  }

  const nextAcro = acroDict ? acroDict.clone(doc.context) : doc.context.obj({});
  const existingFields = acroDict?.lookupMaybe(PDFName.of("Fields"), PDFArray);
  const nextFields = existingFields ? existingFields.clone(doc.context) : doc.context.obj([]);
  if (!hasRef(nextFields, fieldRef)) nextFields.push(fieldRef);
  nextAcro.set(PDFName.of("Fields"), nextFields);
  nextAcro.set(PDFName.of("SigFlags"), nextSigFlags(acroDict));
  const acroId = nextId();
  newObjects.push({ id: acroId, gen: 0, body: serializePdfObject(nextAcro) });
  doc.catalog.set(PDFName.of("AcroForm"), PDFRef.of(acroId));
  return true;
}

function locateHoleAndPatchByteRange(out: Uint8Array, sigBodyStart: number): { ltPos: number; digestInput: Uint8Array } {
  const sigSlice = dec.decode(out.subarray(sigBodyStart, Math.min(out.length, sigBodyStart + 512)));
  const brTag = "/ByteRange ";
  const brIdx = sigSlice.indexOf(brTag);
  const ctTag = "/Contents <";
  const ctIdx = sigSlice.indexOf(ctTag);
  if (brIdx < 0 || ctIdx < 0) throw new Error("Signature placeholder markers missing.");

  const rangeStart = sigBodyStart + brIdx + brTag.length;
  const ltPos = sigBodyStart + ctIdx + "/Contents ".length;
  const gtPos = ltPos + 1 + RESERVED_BYTES * 2;
  if (out[ltPos] !== 0x3c || out[gtPos] !== 0x3e) {
    throw new Error("Signature /Contents placeholder delimiters do not align.");
  }

  const a = ltPos;
  const b = gtPos + 1;
  const c = out.length - b;
  const rangeStr = `[0 ${a} ${b} ${c}]`.padEnd(RANGE_FIELD, " ");
  if (rangeStr.length !== RANGE_FIELD) throw new Error("PDF /ByteRange exceeds fixed width.");
  out.set(enc.encode(rangeStr), rangeStart);
  return { ltPos, digestInput: concatBytes(out.subarray(0, a), out.subarray(b, b + c)) };
}

function readDssCertDers(doc: PDFDocument): Uint8Array[] {
  const out: Uint8Array[] = [];
  const dss = doc.catalog.lookupMaybe(PDFName.of("DSS"), PDFDict);
  const certsArr = dss?.lookupMaybe(PDFName.of("Certs"), PDFArray);
  if (!certsArr) return out;
  for (let i = 0; i < certsArr.size(); i++) {
    const item = certsArr.lookup(i);
    if (item instanceof PDFRawStream) {
      try {
        out.push(decodePDFRawStream(item).decode());
      } catch {
        // Skip malformed /DSS /Certs stream
      }
    }
  }
  return out;
}

/**
 * Cryptographically sign or certify `req.pdf` in memory inside the browser using an
 * unlocked local Digital ID and pure incremental PDF appending + WebCrypto RSA PKCS#7.
 */
export async function signPdfWeb(req: {
  pdf: Uint8Array;
  id: string;
  passphrase: string;
  name: string;
  reason: string;
  location: string;
  timestampUrl?: string;
  relayUrl?: string;
  certify: string;
  targetField?: string;
  appearance?: SignAppearancePayload;
  fetchImpl?: typeof fetch;
}): Promise<Uint8Array> {
  const { privateKey, certDer, chainDers, subject, dn, email } = await webIdUnlock(req.id, req.passphrase);
  const signerName = req.name.trim() || subject;
  const now = new Date();

  const doc = await PDFDocument.load(req.pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const rootRef = trailerRefString(doc.context.trailerInfo.Root);
  if (!rootRef) throw new Error("PDF trailer has no /Root catalog reference.");
  const infoRef = trailerRefString(doc.context.trailerInfo.Info);
  const idStr = trailerIdString(doc.context.trailerInfo.ID) ?? syntheticIdString();

  const baseCeiling = baseObjectCeiling(req.pdf, doc);
  let allocId = baseCeiling;
  const nextId = () => allocId++;

  const sigObjId = nextId();
  const sigRef = PDFRef.of(sigObjId);
  const newObjects: NewObject[] = [];

  const certP = docMdpNumber(req.certify);
  let docMdpPart = "";
  if (certP !== null) {
    docMdpPart = `\n/Reference [<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P ${certP} /V /1.2 >> /Data ${rootRef} >>]`;
  }
  const placeholderRange = `[0 ${"0".repeat(RANGE_WIDTH)} ${"0".repeat(RANGE_WIDTH)} ${"0".repeat(RANGE_WIDTH)}]`.padEnd(
    RANGE_FIELD,
    " ",
  );
  const placeholderHex = "0".repeat(RESERVED_BYTES * 2);
  let sigBodyText = `<<\n/Type /Sig\n/Filter /Adobe.PPKLite\n/SubFilter /adbe.pkcs7.detached\n/ByteRange ${placeholderRange}\n/Contents <${placeholderHex}>\n/Name ${pdfLiteral(signerName)}\n/M ${pdfLiteral(formatPdfDateLocal(now))}`;
  if (req.reason.trim()) sigBodyText += `\n/Reason ${pdfLiteral(req.reason.trim())}`;
  if (req.location.trim()) sigBodyText += `\n/Location ${pdfLiteral(req.location.trim())}`;
  if (email?.trim()) sigBodyText += `\n/ContactInfo ${pdfLiteral(email.trim())}`;
  sigBodyText += `${docMdpPart}\n>>`;
  newObjects.push({ id: sigObjId, gen: 0, body: enc.encode(sigBodyText) });

  let catalogModified = certP !== null;
  let fieldRefToRegister: PDFRef | null = null;

  if (req.targetField) {
    let foundWidget: PDFDict | null = null;
    let foundRef: PDFRef | null = null;
    let foundPageIdx = 0;
    const pages = doc.getPages();
    for (let pi = 0; pi < pages.length; pi++) {
      const annots = pages[pi].node.lookupMaybe(PDFName.of("Annots"), PDFArray);
      if (!annots) continue;
      for (let i = 0; i < annots.size(); i++) {
        const ref = annots.get(i);
        const w = annots.lookup(i);
        if (!(w instanceof PDFDict)) continue;
        const parent = w.lookup(PDFName.of("Parent"));
        const ft = w.lookup(PDFName.of("FT")) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of("FT")) : undefined);
        if (String(ft) !== "/Sig") continue;
        if (fieldNameOf(w) === req.targetField) {
          foundWidget = w;
          foundRef = ref instanceof PDFRef ? ref : doc.context.getObjectRef(w) ?? null;
          foundPageIdx = pi;
          break;
        }
      }
      if (foundWidget) break;
    }
    if (!foundWidget || !foundRef) {
      throw new Error(`Signature field “${req.targetField}” was not found.`);
    }

    const parentRef = foundWidget.get(PDFName.of("Parent"));
    const parentDict = parentRef instanceof PDFRef ? doc.context.lookupMaybe(parentRef, PDFDict) : undefined;
    const holder = parentDict && !foundWidget.has(PDFName.of("FT")) ? parentDict : foundWidget;
    if (holder.has(PDFName.of("V"))) {
      throw new Error(`Signature field “${req.targetField}” is already signed.`);
    }
    fieldRefToRegister = holder === parentDict && parentRef instanceof PDFRef ? parentRef : foundRef;

    const rectArr = foundWidget.lookupMaybe(PDFName.of("Rect"), PDFArray);
    let widgetRect: [number, number, number, number] = [0, 0, 0, 0];
    if (rectArr && rectArr.size() === 4) {
      widgetRect = [0, 1, 2, 3].map((k) => {
        const n = rectArr.lookup(k);
        return n instanceof PDFNumber ? n.asNumber() : 0;
      }) as [number, number, number, number];
    }

    let apObjId: number | null = null;
    const hasBox = Math.abs(widgetRect[2] - widgetRect[0]) > 1 && Math.abs(widgetRect[3] - widgetRect[1]) > 1;
    if (hasBox) {
      const pageRotation = pages[foundPageIdx]?.getRotation().angle ?? 0;
      const ap = buildAppearanceObjects({
        nextId,
        appearance: req.appearance ?? defaultVisibleAppearance(foundPageIdx, widgetRect),
        pageRotation,
        signerName,
        dn,
        dateText: formatDisplayDate(now),
        reason: req.reason.trim(),
        location: req.location.trim(),
      });
      apObjId = ap.apObjId;
      newObjects.push(...ap.objects);
    }

    if (parentDict && parentRef instanceof PDFRef && holder === parentDict) {
      const nextParent = parentDict.clone(doc.context);
      nextParent.set(PDFName.of("V"), sigRef);
      newObjects.push({ id: parentRef.objectNumber, gen: parentRef.generationNumber, body: serializePdfObject(nextParent) });
      if (apObjId !== null) {
        const nextWidget = foundWidget.clone(doc.context);
        nextWidget.set(PDFName.of("F"), PDFNumber.of(132));
        nextWidget.set(PDFName.of("AP"), doc.context.obj({ N: PDFRef.of(apObjId) }));
        newObjects.push({ id: foundRef.objectNumber, gen: foundRef.generationNumber, body: serializePdfObject(nextWidget) });
      }
    } else {
      const nextWidget = foundWidget.clone(doc.context);
      nextWidget.set(PDFName.of("V"), sigRef);
      nextWidget.set(PDFName.of("F"), PDFNumber.of(132));
      if (apObjId !== null) {
        nextWidget.set(PDFName.of("AP"), doc.context.obj({ N: PDFRef.of(apObjId) }));
      }
      newObjects.push({ id: foundRef.objectNumber, gen: foundRef.generationNumber, body: serializePdfObject(nextWidget) });
    }
  } else {
    // New signature field (invisible at [0 0 0 0], or visible via req.appearance)
    const pages = doc.getPages();
    const targetPageIdx = req.appearance ? Math.min(Math.max(0, req.appearance.page), pages.length - 1) : 0;
    const page = pages[targetPageIdx];
    const pageRef = page.ref;

    const existingNames = collectSignatureFieldNames(doc);
    const fieldName = nextSignatureFieldName(existingNames);

    let apObjId: number | null = null;
    let rect: [number, number, number, number] = [0, 0, 0, 0];
    if (req.appearance) {
      rect = req.appearance.rect;
      const hasBox = Math.abs(rect[2] - rect[0]) > 1 && Math.abs(rect[3] - rect[1]) > 1;
      if (hasBox) {
        const ap = buildAppearanceObjects({
          nextId,
          appearance: req.appearance,
          pageRotation: page.getRotation().angle,
          signerName,
          dn,
          dateText: formatDisplayDate(now),
          reason: req.reason.trim(),
          location: req.location.trim(),
        });
        apObjId = ap.apObjId;
        newObjects.push(...ap.objects);
      }
    }

    const widgetId = nextId();
    const widgetRef = PDFRef.of(widgetId);
    fieldRefToRegister = widgetRef;
    let widgetBody = `<<\n/Type /Annot\n/Subtype /Widget\n/FT /Sig\n/T ${pdfLiteral(fieldName)}\n/F 132\n/P ${pageRef.objectNumber} ${pageRef.generationNumber} R\n/Rect [${rect.map((n) => n.toFixed(2)).join(" ")}]\n/V ${sigObjId} 0 R`;
    if (apObjId !== null) widgetBody += `\n/AP << /N ${apObjId} 0 R >>`;
    widgetBody += "\n>>";
    newObjects.push({ id: widgetId, gen: 0, body: enc.encode(widgetBody) });

    // Update page /Annots
    const nextPage = page.node.clone(doc.context);
    const annotsVal = page.node.get(PDFName.of("Annots"));
    if (annotsVal instanceof PDFRef) {
      const arr = doc.context.lookupMaybe(annotsVal, PDFArray);
      const nextArr = arr ? arr.clone(doc.context) : doc.context.obj([]);
      nextArr.push(widgetRef);
      newObjects.push({ id: annotsVal.objectNumber, gen: annotsVal.generationNumber, body: serializePdfObject(nextArr) });
    } else {
      const nextArr = annotsVal instanceof PDFArray ? annotsVal.clone(doc.context) : doc.context.obj([]);
      nextArr.push(widgetRef);
      nextPage.set(PDFName.of("Annots"), nextArr);
      newObjects.push({ id: pageRef.objectNumber, gen: pageRef.generationNumber, body: serializePdfObject(nextPage) });
    }
  }

  // Ensure /AcroForm registers the field ref (if not already present) and sets /SigFlags (|= 3)
  if (fieldRefToRegister) {
    if (appendAcroFormRegistration(doc, fieldRefToRegister, newObjects, nextId)) {
      catalogModified = true;
    }
  }

  if (catalogModified) {
    const nextCat = doc.catalog.clone(doc.context);
    if (certP !== null) {
      nextCat.set(PDFName.of("Perms"), doc.context.obj({ DocMDP: sigRef }));
    }
    const catRef = doc.context.trailerInfo.Root as PDFRef;
    newObjects.push({ id: catRef.objectNumber, gen: catRef.generationNumber, body: serializePdfObject(nextCat) });
  }

  const prevSize = Math.max(baseCeiling, allocId);
  const { out, bodyOffsets } = incrementalAppend({
    base: req.pdf,
    objects: newObjects,
    prevSize,
    rootRef,
    infoRef,
    idStr,
  });

  const sigBodyStart = bodyOffsets.get(sigObjId);
  if (sigBodyStart === undefined) throw new Error("Signature object offset missing.");

  const { ltPos, digestInput } = locateHoleAndPatchByteRange(out, sigBodyStart);
  const digestSha256 = await sha256(digestInput);
  const tsaUrl = req.timestampUrl?.trim() ?? "";
  const cmsDer = await buildCmsSignedData({
    digestSha256,
    certDer,
    chainDers,
    privateKey,
    signingTime: now,
    fetchTimestampToken: tsaUrl ? (sigDigest) => fetchWebTimestamp(tsaUrl, sigDigest, req.fetchImpl, req.relayUrl) : undefined,
  });
  if (cmsDer.length > RESERVED_BYTES) {
    throw new Error(`CMS signature (${cmsDer.length} bytes) exceeds ${RESERVED_BYTES}-byte reservation.`);
  }

  const hex = bytesToHex(cmsDer);
  out.set(enc.encode(hex), ltPos + 1);
  return out;
}

/**
 * Append an incremental RFC 3161 `/DocTimeStamp` revision to `req.pdf` inside the
 * browser using a CORS-enabled TSA or relay URL (only the document hash is sent).
 */
export async function timestampPdfWeb(req: {
  pdf: Uint8Array;
  timestampUrl: string;
  relayUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<Uint8Array> {
  const url = req.timestampUrl.trim();
  if (!url) throw new Error("Set a timestamp authority URL in Manage IDs first.");
  const now = new Date();

  const doc = await PDFDocument.load(req.pdf, { updateMetadata: false, throwOnInvalidObject: false });
  const rootRef = trailerRefString(doc.context.trailerInfo.Root);
  if (!rootRef) throw new Error("PDF trailer has no /Root catalog reference.");
  const infoRef = trailerRefString(doc.context.trailerInfo.Info);
  const idStr = trailerIdString(doc.context.trailerInfo.ID) ?? syntheticIdString();

  const baseCeiling = baseObjectCeiling(req.pdf, doc);
  let allocId = baseCeiling;
  const nextId = () => allocId++;

  const pages = doc.getPages();
  const page = pages[0];
  const pageRef = page.ref;

  const sigObjId = nextId();
  const newObjects: NewObject[] = [];
  const placeholderRange = `[0 ${"0".repeat(RANGE_WIDTH)} ${"0".repeat(RANGE_WIDTH)} ${"0".repeat(RANGE_WIDTH)}]`.padEnd(
    RANGE_FIELD,
    " ",
  );
  const placeholderHex = "0".repeat(RESERVED_BYTES * 2);
  const sigBodyText = `<<\n/Type /DocTimeStamp\n/Filter /Adobe.PPKLite\n/SubFilter /ETSI.RFC3161\n/ByteRange ${placeholderRange}\n/Contents <${placeholderHex}>\n/M ${pdfLiteral(formatPdfDateLocal(now))}\n>>`;
  newObjects.push({ id: sigObjId, gen: 0, body: enc.encode(sigBodyText) });

  const existingNames = collectSignatureFieldNames(doc);
  let idx = 1;
  while (existingNames.has(`DocTimeStamp${idx}`)) idx++;
  const fieldName = `DocTimeStamp${idx}`;

  const widgetId = nextId();
  const widgetRef = PDFRef.of(widgetId);
  const widgetBody = `<<\n/Type /Annot\n/Subtype /Widget\n/FT /Sig\n/T ${pdfLiteral(fieldName)}\n/F 132\n/P ${pageRef.objectNumber} ${pageRef.generationNumber} R\n/Rect [0.00 0.00 0.00 0.00]\n/V ${sigObjId} 0 R\n>>`;
  newObjects.push({ id: widgetId, gen: 0, body: enc.encode(widgetBody) });

  const nextPage = page.node.clone(doc.context);
  const annotsVal = page.node.get(PDFName.of("Annots"));
  if (annotsVal instanceof PDFRef) {
    const arr = doc.context.lookupMaybe(annotsVal, PDFArray);
    const nextArr = arr ? arr.clone(doc.context) : doc.context.obj([]);
    nextArr.push(widgetRef);
    newObjects.push({ id: annotsVal.objectNumber, gen: annotsVal.generationNumber, body: serializePdfObject(nextArr) });
  } else {
    const nextArr = annotsVal instanceof PDFArray ? annotsVal.clone(doc.context) : doc.context.obj([]);
    nextArr.push(widgetRef);
    nextPage.set(PDFName.of("Annots"), nextArr);
    newObjects.push({ id: pageRef.objectNumber, gen: pageRef.generationNumber, body: serializePdfObject(nextPage) });
  }

  const catalogModified = appendAcroFormRegistration(doc, widgetRef, newObjects, nextId);
  if (catalogModified) {
    const nextCat = doc.catalog.clone(doc.context);
    const catRef = doc.context.trailerInfo.Root as PDFRef;
    newObjects.push({ id: catRef.objectNumber, gen: catRef.generationNumber, body: serializePdfObject(nextCat) });
  }

  const prevSize = Math.max(baseCeiling, allocId);
  const { out, bodyOffsets } = incrementalAppend({
    base: req.pdf,
    objects: newObjects,
    prevSize,
    rootRef,
    infoRef,
    idStr,
  });

  const sigBodyStart = bodyOffsets.get(sigObjId);
  if (sigBodyStart === undefined) throw new Error("Timestamp object offset missing.");
  const { ltPos, digestInput } = locateHoleAndPatchByteRange(out, sigBodyStart);
  const digestSha256 = await sha256(digestInput);
  const tokenDer = await fetchWebTimestamp(url, digestSha256, req.fetchImpl, req.relayUrl);
  if (tokenDer.length > RESERVED_BYTES) {
    throw new Error(`Timestamp token (${tokenDer.length} bytes) exceeds ${RESERVED_BYTES}-byte reservation.`);
  }
  out.set(enc.encode(bytesToHex(tokenDer)), ltPos + 1);
  return out;
}

/** Verify all cryptographic signatures in `pdf` locally in the browser. */
export async function verifyPdfSignaturesWeb(pdf: ArrayBuffer): Promise<CryptoFindings[]> {
  const bytes = new Uint8Array(pdf);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const pages = doc.getPages();
  const seen = new Set<string>();
  const trustedCertDers = webTrustedCertDers();
  const extraCertDers = readDssCertDers(doc);
  const out: CryptoFindings[] = [];

  for (let pi = 0; pi < pages.length; pi++) {
    const annots = pages[pi].node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const w = annots.lookup(i);
      if (!(w instanceof PDFDict)) continue;
      const parent = w.lookup(PDFName.of("Parent"));
      const ft = w.lookup(PDFName.of("FT")) ?? (parent instanceof PDFDict ? parent.lookup(PDFName.of("FT")) : undefined);
      if (String(ft) !== "/Sig") continue;
      const name = fieldNameOf(w) || `(unnamed #${seen.size + 1})`;
      if (seen.has(name)) continue;
      seen.add(name);

      const holder = w.has(PDFName.of("V")) ? w : parent instanceof PDFDict ? parent : w;
      const v = holder.lookupMaybe(PDFName.of("V"), PDFDict);
      if (!v) continue;

      const brArr = v.lookupMaybe(PDFName.of("ByteRange"), PDFArray);
      const contentsObj = v.lookup(PDFName.of("Contents"));
      if (!brArr || brArr.size() !== 4 || !(contentsObj instanceof PDFHexString || contentsObj instanceof PDFString)) {
        out.push({
          field: name,
          coversWholeDocument: false,
          bytesAfter: 0,
          digestMatches: false,
          signatureValid: false,
          signer: "",
          issuer: "",
          selfSigned: false,
          trusted: false,
          expired: false,
          notYetValid: false,
          timestamped: false,
          unsupported: "Signature dictionary is missing /ByteRange or /Contents.",
          trustedVia: "",
        });
        continue;
      }

      const br = [0, 1, 2, 3].map((k) => {
        const n = brArr.lookup(k);
        return n instanceof PDFNumber ? n.asNumber() : NaN;
      });
      const [a0, a1, a2, a3] = br;
      if (
        !br.every((n) => Number.isInteger(n) && n >= 0) ||
        a0 !== 0 ||
        a2 < a1 ||
        a2 + a3 > bytes.length
      ) {
        out.push({
          field: name,
          coversWholeDocument: false,
          bytesAfter: 0,
          digestMatches: false,
          signatureValid: false,
          signer: "",
          issuer: "",
          selfSigned: false,
          trusted: false,
          expired: false,
          notYetValid: false,
          timestamped: false,
          unsupported: "Signature /ByteRange extends outside the file.",
          trustedVia: "",
        });
        continue;
      }

      const bytesAfter = bytes.length - (a2 + a3);
      const coversWholeDocument = bytesAfter <= EOF_SLACK;
      const covered = concatBytes(bytes.subarray(a0, a0 + a1), bytes.subarray(a2, a2 + a3));
      const cmsDer = contentsObj.asBytes();

      const subFilter = String(v.lookup(PDFName.of("SubFilter")) ?? "").replace(/^\//, "");
      const checked = await verifyCmsSignature({
        cmsDer,
        coveredBytes: covered,
        trustedCertDers,
        extraCertDers,
        isDocTimeStamp: subFilter === "ETSI.RFC3161",
      });
      out.push({
        field: name,
        coversWholeDocument,
        bytesAfter,
        ...checked,
      });
    }
  }

  return out;
}

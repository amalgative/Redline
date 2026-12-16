import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFStream } from "pdf-lib";
import { authorA11yMetadata } from "../a11y/authorMetadata";
import { isEncryptedPdf } from "../documents/encryption";
import { sanitizePdf } from "../documents/sanitize";
import { addOutputIntent } from "../pdfa/pdfaDocument";
import { preflight, type PreflightStandard } from "./rules";

export type PreflightFixupId =
  | "add-srgb-output-intent"
  | "strip-javascript"
  | "set-a11y-metadata"
  | "strip-transparency-groups"
  | "fix-all-safe";

export interface PreflightFixupDescriptor {
  id: PreflightFixupId | "open-pdfa" | "open-a11y";
  kind: "apply" | "open-pdfa" | "open-a11y";
  label: string;
  hint: string;
}

export interface PreflightFixupResult {
  bytes: Uint8Array;
  message: string;
  changed: boolean;
}

export interface PageBoxReport {
  pageCount: number;
  pageNumber: number;
  mediaBox: [number, number, number, number];
  cropBox?: [number, number, number, number];
  trimBox?: [number, number, number, number];
  bleedBox?: [number, number, number, number];
  artBox?: [number, number, number, number];
  colorSpaces: string[];
  hasOutputIntent: boolean;
}

function toExactArrayBuffer(u8: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(u8.byteLength);
  copy.set(u8);
  return copy.buffer;
}

/** Return the recommended fixup or dialog handoff for a failing/warning Preflight rule. */
export function fixupForRule(ruleId: string): PreflightFixupDescriptor | null {
  switch (ruleId) {
    case "output.intent":
    case "color.deviceDependent":
      return {
        id: "add-srgb-output-intent",
        kind: "apply",
        label: "Embed sRGB Output Intent",
        hint: "Attaches a standard sRGB ICC output intent dictionary so device-dependent colours are profiled.",
      };
    case "doc.javascript":
      return {
        id: "strip-javascript",
        kind: "apply",
        label: "Strip JavaScript",
        hint: "Removes document-level and action JavaScript entries from the PDF.",
      };
    case "page.transparency":
      return {
        id: "strip-transparency-groups",
        kind: "apply",
        label: "Flatten Transparency Flags",
        hint: "Clears page/form transparency groups, soft masks, and resets fractional alpha states to opaque.",
      };
    case "ua.lang":
    case "ua.docTitle":
    case "ua.displayDocTitle":
      return {
        id: "set-a11y-metadata",
        kind: "apply",
        label: "Set Metadata Defaults",
        hint: "Sets document /Lang, XMP title, and /ViewerPreferences /DisplayDocTitle true.",
      };
    case "ua.widgetTU":
      return {
        id: "open-a11y",
        kind: "open-a11y",
        label: "Label Form Fields…",
        hint: "Open Document ▸ Accessibility… to enter human-authored labels for form fields.",
      };
    case "fonts.embedded":
    case "fonts.standard14":
      return {
        id: "open-pdfa",
        kind: "open-pdfa",
        label: "Save as PDF/A…",
        hint: "Font embedding uses Save a Copy as PDF/A… so substitute fonts can be reviewed explicitly.",
      };
    default:
      return null;
  }
}

function scrubDictTransparency(doc: PDFDocument, dict: PDFDict): boolean {
  let changed = false;
  const group = doc.context.lookupMaybe(dict.get(PDFName.of("Group")), PDFDict);
  if (group && group.get(PDFName.of("S")) === PDFName.of("Transparency")) {
    dict.delete(PDFName.of("Group"));
    changed = true;
  }
  const resources = doc.context.lookupMaybe(dict.get(PDFName.of("Resources")), PDFDict);
  if (!resources) return changed;

  const ext = doc.context.lookupMaybe(resources.get(PDFName.of("ExtGState")), PDFDict);
  if (ext) {
    for (const [, raw] of ext.entries()) {
      const gs = doc.context.lookupMaybe(raw, PDFDict);
      if (!gs) continue;
      const smask = gs.get(PDFName.of("SMask"));
      if (smask && smask !== PDFName.of("None")) {
        gs.delete(PDFName.of("SMask"));
        changed = true;
      }
      for (const alphaKey of ["ca", "CA"] as const) {
        const num = doc.context.lookupMaybe(gs.get(PDFName.of(alphaKey)), PDFNumber);
        if (num && num.asNumber() < 1) {
          gs.set(PDFName.of(alphaKey), PDFNumber.of(1));
          changed = true;
        }
      }
    }
  }

  const xobjs = doc.context.lookupMaybe(resources.get(PDFName.of("XObject")), PDFDict);
  if (xobjs) {
    for (const [, raw] of xobjs.entries()) {
      const xobj = doc.context.lookup(raw);
      if (xobj instanceof PDFStream && xobj.dict.get(PDFName.of("Subtype")) === PDFName.of("Form")) {
        if (scrubDictTransparency(doc, xobj.dict)) changed = true;
      }
    }
  }
  return changed;
}

async function applySingleFixup(
  bytes: ArrayBuffer,
  fixupId: Exclude<PreflightFixupId, "fix-all-safe">,
  opts?: { title?: string; lang?: string },
): Promise<PreflightFixupResult> {
  if (await isEncryptedPdf(bytes)) {
    throw new Error("Encrypted document — remove security before applying Preflight fixups.");
  }
  if (fixupId === "strip-javascript") {
    const r = await sanitizePdf(bytes, {
      metadata: false,
      pieceInfo: false,
      thumbnails: false,
      attachments: false,
      javascript: true,
      hiddenLayers: false,
      comments: false,
      links: false,
      formData: false,
    });
    const removed = r.removedCounts.javascript ?? 0;
    return {
      bytes: r.bytes,
      changed: removed > 0,
      message: removed > 0 ? `Stripped ${removed} JavaScript action(s).` : "No JavaScript actions found.",
    };
  }
  if (fixupId === "set-a11y-metadata") {
    const lang = (opts?.lang ?? "en-US").trim() || "en-US";
    const title = (opts?.title ?? "Untitled").trim() || "Untitled";
    const r = await authorA11yMetadata(bytes, { lang, title, fields: [] });
    return {
      bytes: r.bytes,
      changed: r.langSet || r.titleSet || r.displayDocTitleSet,
      message: "Updated document language, title metadata, and DisplayDocTitle preference.",
    };
  }

  const doc = await PDFDocument.load(bytes);
  let changed = false;
  let message = "No changes needed.";
  if (fixupId === "add-srgb-output-intent") {
    const res = addOutputIntent(doc);
    changed = res === "added";
    message = changed ? "Embedded sRGB output intent." : "Document already has an output intent.";
  } else if (fixupId === "strip-transparency-groups") {
    for (const page of doc.getPages()) {
      if (scrubDictTransparency(doc, page.node)) changed = true;
    }
    message = changed ? "Cleared transparency groups and fractional alpha states." : "No page transparency flags found.";
  }
  const out = changed ? await doc.save() : new Uint8Array(bytes);
  return { bytes: out, changed, message };
}

/** Apply a safe, reversible-before-save Preflight fixup (or all safe fixups for `standard`) to PDF bytes. */
export async function applyPreflightFixup(
  bytes: ArrayBuffer,
  fixupId: PreflightFixupId,
  opts?: { title?: string; lang?: string; standard?: PreflightStandard },
): Promise<PreflightFixupResult> {
  if (fixupId !== "fix-all-safe") {
    return applySingleFixup(bytes, fixupId, opts);
  }
  if (await isEncryptedPdf(bytes)) {
    throw new Error("Encrypted document — remove security before applying Preflight fixups.");
  }
  const standard = opts?.standard ?? "pdfx1a";
  const report = await preflight(bytes, standard);
  const needed = new Set<Exclude<PreflightFixupId, "fix-all-safe">>();
  for (const f of report.findings) {
    const desc = fixupForRule(f.rule);
    if (desc?.kind === "apply" && desc.id !== "fix-all-safe") {
      needed.add(desc.id as Exclude<PreflightFixupId, "fix-all-safe">);
    }
  }
  if (needed.size === 0) {
    return { bytes: new Uint8Array(bytes), changed: false, message: "No automatic safe fixups apply to current findings." };
  }

  let cur = new Uint8Array(bytes);
  const applied: string[] = [];
  for (const id of needed) {
    const res = await applySingleFixup(toExactArrayBuffer(cur), id, opts);
    if (res.changed) {
      cur = res.bytes;
      applied.push(res.message);
    }
  }
  return {
    bytes: cur,
    changed: applied.length > 0,
    message: applied.length > 0 ? applied.join(" ") : "No changes needed.",
  };
}

function readBox(doc: PDFDocument, dict: PDFDict, key: string): [number, number, number, number] | undefined {
  const arr = doc.context.lookupMaybe(dict.get(PDFName.of(key)), PDFArray);
  if (!arr || arr.size() !== 4) return undefined;
  const nums: number[] = [];
  for (let i = 0; i < 4; i++) {
    const n = doc.context.lookupMaybe(arr.get(i), PDFNumber);
    if (!n) return undefined;
    nums.push(Math.round(n.asNumber() * 100) / 100);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

/** Inspect page geometry boxes and colour spaces on a page for Print Production checks. */
export async function inspectPageBoxes(bytes: ArrayBuffer, pageIndex = 0): Promise<PageBoxReport> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const pages = doc.getPages();
  const pageCount = pages.length;
  const clamped = Math.max(0, Math.min(pageIndex, Math.max(0, pageCount - 1)));
  const page = pages[clamped];
  const catalogOi = doc.context.lookupMaybe(doc.catalog.get(PDFName.of("OutputIntents")), PDFArray);
  const hasOutputIntent = !!catalogOi && catalogOi.size() > 0;

  if (!page) {
    return {
      pageCount: 0,
      pageNumber: 0,
      mediaBox: [0, 0, 0, 0],
      colorSpaces: [],
      hasOutputIntent,
    };
  }
  const mb = page.getMediaBox();
  const mediaBox: [number, number, number, number] = [
    Math.round(mb.x * 100) / 100,
    Math.round(mb.y * 100) / 100,
    Math.round((mb.x + mb.width) * 100) / 100,
    Math.round((mb.y + mb.height) * 100) / 100,
  ];
  const colorSpaces = new Set<string>();
  const resources = doc.context.lookupMaybe(page.node.get(PDFName.of("Resources")), PDFDict);
  const csDict = resources ? doc.context.lookupMaybe(resources.get(PDFName.of("ColorSpace")), PDFDict) : undefined;
  if (csDict) {
    for (const [k, raw] of csDict.entries()) {
      const target = doc.context.lookup(raw);
      if (target instanceof PDFName) colorSpaces.add(target.asString().replace(/^\//, ""));
      else if (target instanceof PDFArray && target.size() > 0) {
        const first = doc.context.lookup(target.get(0));
        colorSpaces.add(first instanceof PDFName ? first.asString().replace(/^\//, "") : k.asString().replace(/^\//, ""));
      } else {
        colorSpaces.add(k.asString().replace(/^\//, ""));
      }
    }
  }
  const contentText = (() => {
    try {
      const readOne = (obj: unknown): string => {
        if (obj instanceof PDFRawStream) {
          return new TextDecoder("latin1").decode(decodePDFRawStream(obj).decode());
        }
        if (obj instanceof PDFStream) {
          return obj.getContentsString?.() ?? "";
        }
        return "";
      };
      const contents = page.node.get(PDFName.of("Contents"));
      const raw = doc.context.lookup(contents);
      if (raw instanceof PDFArray) {
        const parts: string[] = [];
        for (let i = 0; i < raw.size(); i++) {
          parts.push(readOne(doc.context.lookup(raw.get(i))));
        }
        return parts.join("\n");
      }
      return readOne(raw);
    } catch {
      return "";
    }
  })();
  if (/\b(?:rg|RG)\b/.test(contentText)) colorSpaces.add("DeviceRGB");
  if (/\b(?:k|K)\b/.test(contentText)) colorSpaces.add("DeviceCMYK");
  if (/\b(?:g|G)\b/.test(contentText)) colorSpaces.add("DeviceGray");

  return {
    pageCount,
    pageNumber: clamped + 1,
    mediaBox,
    cropBox: readBox(doc, page.node, "CropBox"),
    trimBox: readBox(doc, page.node, "TrimBox"),
    bleedBox: readBox(doc, page.node, "BleedBox"),
    artBox: readBox(doc, page.node, "ArtBox"),
    colorSpaces: [...colorSpaces].sort(),
    hasOutputIntent,
  };
}

/** Write TrimBox, BleedBox, and/or ArtBox coordinates `[x0, y0, x1, y1]` (points) on a page. */
export async function setPageBoxes(
  bytes: ArrayBuffer,
  pageIndex: number,
  boxes: {
    trimBox?: [number, number, number, number];
    bleedBox?: [number, number, number, number];
    artBox?: [number, number, number, number];
  },
): Promise<Uint8Array> {
  if (await isEncryptedPdf(bytes)) {
    throw new Error("Encrypted document — remove security before editing page geometry boxes.");
  }
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages();
  const clamped = Math.max(0, Math.min(pageIndex, Math.max(0, pages.length - 1)));
  const page = pages[clamped];
  if (!page) return new Uint8Array(bytes);

  if (boxes.bleedBox) {
    const [x0, y0, x1, y1] = boxes.bleedBox;
    page.setBleedBox(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
  }
  if (boxes.trimBox) {
    const [x0, y0, x1, y1] = boxes.trimBox;
    page.setTrimBox(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
  }
  if (boxes.artBox) {
    const [x0, y0, x1, y1] = boxes.artBox;
    page.setArtBox(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0));
  }
  return doc.save();
}

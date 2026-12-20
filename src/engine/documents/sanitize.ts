import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFRef, PDFStream } from "pdf-lib";
import { ENCRYPTED_SKIP_REASON, isEncryptedPdf } from "./encryption.ts";
import { sweepOrphans, transitiveClosure } from "./objectGraph.ts";

export type SanitizeOptionId =
  | "metadata"
  | "pieceInfo"
  | "thumbnails"
  | "attachments"
  | "javascript"
  | "hiddenLayers"
  | "comments"
  | "links"
  | "formData";

export type SanitizeOptions = Record<SanitizeOptionId, boolean>;

export const DEFAULT_SANITIZE_OPTIONS: SanitizeOptions = {
  metadata: true,
  pieceInfo: true,
  thumbnails: true,
  attachments: true,
  javascript: true,
  hiddenLayers: true,
  comments: false,
  links: false,
  formData: false,
};

export interface SanitizeFinding {
  id: SanitizeOptionId;
  label: string;
  note: string;
  count: number;
  present: boolean;
}

export interface SanitizeResult {
  bytes: Uint8Array;
  before: number;
  after: number;
  removed: SanitizeOptionId[];
  removedCounts: Partial<Record<SanitizeOptionId, number>>;
}

function namesDictOf(doc: PDFDocument): PDFDict | undefined {
  const r = doc.catalog.get(PDFName.of("Names"));
  return r ? doc.context.lookupMaybe(r, PDFDict) : undefined;
}

function isJsAction(doc: PDFDocument, obj: PDFObject | undefined): boolean {
  const d = obj ? doc.context.lookupMaybe(obj, PDFDict) : undefined;
  return !!d && String(d.get(PDFName.of("S"))) === "/JavaScript";
}

function countAnnotationTypes(doc: PDFDocument): {
  comments: number;
  links: number;
  fileAnnots: number;
} {
  let comments = 0;
  let links = 0;
  let fileAnnots = 0;
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      const sub = String(d.get(PDFName.of("Subtype")) ?? "");
      if (sub === "/Link") links++;
      else if (sub === "/FileAttachment") fileAnnots++;
      else if (sub !== "/Widget") comments++;
    }
  }
  return { comments, links, fileAnnots };
}

function countHiddenLayers(doc: PDFDocument): number {
  const ocProps = doc.catalog.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
  if (!ocProps) return 0;
  const def = ocProps.lookupMaybe(PDFName.of("D"), PDFDict);
  const off = def?.lookupMaybe(PDFName.of("OFF"), PDFArray);
  return off?.size() ?? 0;
}

function countFilledFields(doc: PDFDocument): number {
  const acro = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  if (!acro) return 0;
  const fields = acro.lookupMaybe(PDFName.of("Fields"), PDFArray);
  if (!fields) return 0;
  let count = 0;
  const hasValue = (d: PDFDict): boolean => {
    const v = d.get(PDFName.of("V"));
    const as = d.get(PDFName.of("AS"));
    return v !== undefined || (as !== undefined && String(as) !== "/Off");
  };
  const visit = (ref: PDFObject | undefined): void => {
    const d = ref ? doc.context.lookupMaybe(ref, PDFDict) : undefined;
    if (!d) return;
    if (String(d.get(PDFName.of("FT")) ?? "") === "/Sig") return;
    if (hasValue(d)) {
      count++;
      return;
    }
    const kids = d.lookupMaybe(PDFName.of("Kids"), PDFArray);
    if (kids && kids.size() > 0) {
      for (let i = 0; i < kids.size(); i++) {
        const kid = doc.context.lookupMaybe(kids.get(i), PDFDict);
        if (kid && String(kid.get(PDFName.of("FT")) ?? "") !== "/Sig" && hasValue(kid)) {
          count++;
          return;
        }
      }
    }
  };
  for (let i = 0; i < fields.size(); i++) visit(fields.get(i));
  return count;
}

function javaScriptLocations(doc: PDFDocument): {
  names: boolean;
  openAction: boolean;
  catalogAa: PDFName[];
  otherAa: { dict: PDFDict; keys: PDFName[] }[];
} {
  const names = namesDictOf(doc);
  const hasNames = !!names?.get(PDFName.of("JavaScript"));
  const openAction = isJsAction(doc, doc.catalog.get(PDFName.of("OpenAction")));
  const catalogAa: PDFName[] = [];
  const catAaDict = doc.catalog.lookupMaybe(PDFName.of("AA"), PDFDict);
  if (catAaDict) {
    for (const k of catAaDict.keys()) {
      if (isJsAction(doc, catAaDict.get(k))) catalogAa.push(k);
    }
  }
  const otherAa: { dict: PDFDict; keys: PDFName[] }[] = [];
  const checkAaOwner = (owner: PDFDict) => {
    const aa = owner.lookupMaybe(PDFName.of("AA"), PDFDict);
    if (!aa) return;
    const keys: PDFName[] = [];
    for (const k of aa.keys()) if (isJsAction(doc, aa.get(k))) keys.push(k);
    if (keys.length) otherAa.push({ dict: owner, keys });
  };
  for (const p of doc.getPages()) {
    checkAaOwner(p.node);
    const annots = p.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const d = doc.context.lookup(annots.get(i));
      if (d instanceof PDFDict) checkAaOwner(d);
    }
  }
  return { names: hasNames, openAction, catalogAa, otherAa };
}

/**
 * Inspect a PDF for metadata and hidden/sensitive structures before sanitizing.
 */
export async function analyzeForSanitize(bytes: ArrayBuffer): Promise<SanitizeFinding[]> {
  if (await isEncryptedPdf(bytes)) throw new Error(ENCRYPTED_SKIP_REASON);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });

  const infoDict = doc.context.trailerInfo.Info
    ? doc.context.lookupMaybe(doc.context.trailerInfo.Info, PDFDict)
    : undefined;
  const infoKeys = infoDict ? infoDict.keys().length : 0;
  const hasXmp = !!doc.catalog.get(PDFName.of("Metadata"));
  const metaCount = infoKeys + (hasXmp ? 1 : 0);

  let pieceCount = doc.catalog.get(PDFName.of("PieceInfo")) ? 1 : 0;
  let thumbCount = 0;
  for (const p of doc.getPages()) {
    if (p.node.get(PDFName.of("PieceInfo"))) pieceCount++;
    if (p.node.get(PDFName.of("Thumb"))) thumbCount++;
  }

  const names = namesDictOf(doc);
  const embeddedTree = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const embeddedArr = embeddedTree?.lookupMaybe(PDFName.of("Names"), PDFArray);
  const embeddedCount = embeddedArr ? Math.floor(embeddedArr.size() / 2) : embeddedTree ? 1 : 0;
  const annotCounts = countAnnotationTypes(doc);
  const attachCount = embeddedCount + annotCounts.fileAnnots;

  const js = javaScriptLocations(doc);
  const jsCount = (js.names ? 1 : 0) + (js.openAction ? 1 : 0) + js.catalogAa.length + js.otherAa.length;
  const hiddenCount = countHiddenLayers(doc);
  const formCount = countFilledFields(doc);

  return [
    {
      id: "metadata",
      label: "Document metadata & XMP",
      note: "Author, title, keywords, producer timestamps, and XML provenance.",
      count: metaCount,
      present: metaCount > 0,
    },
    {
      id: "pieceInfo",
      label: "Private application data",
      note: "CAD / editor-specific /PieceInfo blobs stored on the catalog or pages.",
      count: pieceCount,
      present: pieceCount > 0,
    },
    {
      id: "thumbnails",
      label: "Embedded page thumbnails",
      note: "Cached preview images stored inside the PDF (can expose unredacted content).",
      count: thumbCount,
      present: thumbCount > 0,
    },
    {
      id: "attachments",
      label: "Embedded file attachments",
      note: "Attached files and page FileAttachment pin annotations.",
      count: attachCount,
      present: attachCount > 0,
    },
    {
      id: "javascript",
      label: "Document & field JavaScript",
      note: "Embedded scripts triggered on open, page navigation, or field actions.",
      count: jsCount,
      present: jsCount > 0,
    },
    {
      id: "hiddenLayers",
      label: "Hidden layer (OCG) entries",
      note: "Removes off-by-default Optional Content Groups from the layer configuration.",
      count: hiddenCount,
      present: hiddenCount > 0,
    },
    {
      id: "comments",
      label: "Comments & review annotations",
      note: "⚠ Removes sticky notes, callouts, highlights, stamps, and reply threads.",
      count: annotCounts.comments,
      present: annotCounts.comments > 0,
    },
    {
      id: "links",
      label: "Hyperlink annotations",
      note: "⚠ Removes clickable /Link regions and external URLs.",
      count: annotCounts.links,
      present: annotCounts.links > 0,
    },
    {
      id: "formData",
      label: "Filled form field values",
      note: "⚠ Clears user-entered values on AcroForm fields while keeping the empty fields.",
      count: formCount,
      present: formCount > 0,
    },
  ];
}

function stripAnnotationRefs(doc: PDFDocument, pageNode: PDFDict, predicate: (dict: PDFDict) => boolean, doom: (v: unknown) => void): number {
  const annots = pageNode.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annots) return 0;
  const doomed = new Set<string>();
  for (let i = 0; i < annots.size(); i++) {
    const ref = annots.get(i);
    const d = doc.context.lookup(ref);
    if (!(d instanceof PDFDict) || !predicate(d)) continue;
    doomed.add(String(ref));
    doom(ref);
    const popup = d.get(PDFName.of("Popup"));
    if (popup instanceof PDFRef) {
      doomed.add(String(popup));
      doom(popup);
    }
  }
  if (!doomed.size) return 0;
  const keep = annots.asArray().filter((v) => !doomed.has(String(v)));
  if (keep.length === 0) pageNode.delete(PDFName.of("Annots"));
  else pageNode.set(PDFName.of("Annots"), doc.context.obj(keep));
  return doomed.size;
}

/**
 * Strip selected hidden information, metadata, scripts, attachments, or
 * review artifacts from a PDF and sweep detached objects so bytes are purged.
 */
export async function sanitizePdf(
  bytes: ArrayBuffer,
  options: Partial<SanitizeOptions> = {},
): Promise<SanitizeResult> {
  if (await isEncryptedPdf(bytes)) throw new Error(ENCRYPTED_SKIP_REASON);
  const opts = { ...DEFAULT_SANITIZE_OPTIONS, ...options };
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });

  const detached: unknown[] = [];
  const doom = (v: unknown): void => {
    if (v !== undefined) detached.push(v);
  };
  const removed: SanitizeOptionId[] = [];
  const removedCounts: Partial<Record<SanitizeOptionId, number>> = {};

  if (opts.metadata) {
    let n = 0;
    const xmp = doc.catalog.get(PDFName.of("Metadata"));
    if (xmp) {
      doom(xmp);
      doc.catalog.delete(PDFName.of("Metadata"));
      n++;
    }
    const infoRef = doc.context.trailerInfo.Info;
    if (infoRef) {
      const infoDict = doc.context.lookupMaybe(infoRef, PDFDict);
      n += infoDict ? infoDict.keys().length : 1;
      doom(infoRef);
      delete doc.context.trailerInfo.Info;
    }
    if (n > 0) {
      removed.push("metadata");
      removedCounts.metadata = n;
    }
  }

  if (opts.pieceInfo) {
    let n = 0;
    if (doc.catalog.get(PDFName.of("PieceInfo"))) {
      doom(doc.catalog.get(PDFName.of("PieceInfo")));
      doc.catalog.delete(PDFName.of("PieceInfo"));
      n++;
    }
    for (const p of doc.getPages()) {
      if (p.node.get(PDFName.of("PieceInfo"))) {
        doom(p.node.get(PDFName.of("PieceInfo")));
        p.node.delete(PDFName.of("PieceInfo"));
        n++;
      }
    }
    if (n > 0) {
      removed.push("pieceInfo");
      removedCounts.pieceInfo = n;
    }
  }

  if (opts.thumbnails) {
    let n = 0;
    for (const p of doc.getPages()) {
      const thumb = p.node.get(PDFName.of("Thumb"));
      if (thumb) {
        doom(thumb);
        p.node.delete(PDFName.of("Thumb"));
        n++;
      }
    }
    if (n > 0) {
      removed.push("thumbnails");
      removedCounts.thumbnails = n;
    }
  }

  if (opts.attachments) {
    let n = 0;
    const names = namesDictOf(doc);
    if (names?.get(PDFName.of("EmbeddedFiles"))) {
      doom(names.get(PDFName.of("EmbeddedFiles")));
      names.delete(PDFName.of("EmbeddedFiles"));
      n++;
    }
    for (const p of doc.getPages()) {
      n += stripAnnotationRefs(doc, p.node, (d) => String(d.get(PDFName.of("Subtype"))) === "/FileAttachment", doom);
    }
    if (n > 0) {
      removed.push("attachments");
      removedCounts.attachments = n;
    }
  }

  if (opts.javascript) {
    let n = 0;
    const js = javaScriptLocations(doc);
    const names = namesDictOf(doc);
    if (js.names && names) {
      doom(names.get(PDFName.of("JavaScript")));
      names.delete(PDFName.of("JavaScript"));
      n++;
    }
    if (js.openAction) {
      doom(doc.catalog.get(PDFName.of("OpenAction")));
      doc.catalog.delete(PDFName.of("OpenAction"));
      n++;
    }
    if (js.catalogAa.length) {
      const aaRef = doc.catalog.get(PDFName.of("AA"));
      const aa = aaRef ? doc.context.lookupMaybe(aaRef, PDFDict) : undefined;
      if (aa) {
        for (const k of js.catalogAa) {
          doom(aa.get(k));
          aa.delete(k);
          n++;
        }
        if (aa.keys().length === 0) {
          doom(aaRef);
          doc.catalog.delete(PDFName.of("AA"));
        }
      }
    }
    for (const item of js.otherAa) {
      const aaRef = item.dict.get(PDFName.of("AA"));
      const aa = aaRef ? doc.context.lookupMaybe(aaRef, PDFDict) : undefined;
      if (!aa) continue;
      for (const k of item.keys) {
        doom(aa.get(k));
        aa.delete(k);
        n++;
      }
      if (aa.keys().length === 0) {
        doom(aaRef);
        item.dict.delete(PDFName.of("AA"));
      }
    }
    if (n > 0) {
      removed.push("javascript");
      removedCounts.javascript = n;
    }
  }

  if (opts.hiddenLayers) {
    const ocProps = doc.catalog.lookupMaybe(PDFName.of("OCProperties"), PDFDict);
    const def = ocProps?.lookupMaybe(PDFName.of("D"), PDFDict);
    const off = def?.lookupMaybe(PDFName.of("OFF"), PDFArray);
    if (ocProps && off && off.size() > 0) {
      const hiddenSet = new Set(off.asArray().map(String));
      const filterArr = (container: PDFDict, key: string) => {
        const arr = container.lookupMaybe(PDFName.of(key), PDFArray);
        if (!arr) return;
        const kept = arr.asArray().filter((v) => !hiddenSet.has(String(v)));
        container.set(PDFName.of(key), doc.context.obj(kept));
      };
      for (const r of off.asArray()) doom(r);
      if (def) {
        filterArr(def, "ON");
        filterArr(def, "Order");
        def.delete(PDFName.of("OFF"));
      }
      filterArr(ocProps, "OCGs");
      const remaining = ocProps.lookupMaybe(PDFName.of("OCGs"), PDFArray);
      if (!remaining || remaining.size() === 0) {
        doom(doc.catalog.get(PDFName.of("OCProperties")));
        doc.catalog.delete(PDFName.of("OCProperties"));
      }
      removed.push("hiddenLayers");
      removedCounts.hiddenLayers = hiddenSet.size;
    }
  }

  if (opts.comments) {
    let n = 0;
    for (const p of doc.getPages()) {
      n += stripAnnotationRefs(
        doc,
        p.node,
        (d) => {
          const sub = String(d.get(PDFName.of("Subtype")) ?? "");
          return sub !== "/Widget" && sub !== "/Link" && sub !== "/FileAttachment";
        },
        doom,
      );
    }
    if (n > 0) {
      removed.push("comments");
      removedCounts.comments = n;
    }
  }

  if (opts.links) {
    let n = 0;
    for (const p of doc.getPages()) {
      n += stripAnnotationRefs(doc, p.node, (d) => String(d.get(PDFName.of("Subtype"))) === "/Link", doom);
    }
    if (n > 0) {
      removed.push("links");
      removedCounts.links = n;
    }
  }

  if (opts.formData) {
    const acro = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
    const fields = acro?.lookupMaybe(PDFName.of("Fields"), PDFArray);
    let n = 0;
    const clearDict = (d: PDFDict): boolean => {
      if (String(d.get(PDFName.of("FT")) ?? "") === "/Sig") return false;
      let dirty = false;
      if (d.get(PDFName.of("V")) !== undefined) {
        doom(d.get(PDFName.of("V")));
        d.delete(PDFName.of("V"));
        dirty = true;
      }
      if (d.get(PDFName.of("AS")) !== undefined && String(d.get(PDFName.of("AS"))) !== "/Off") {
        d.delete(PDFName.of("AS"));
        dirty = true;
      }
      if (dirty) {
        const ap = d.get(PDFName.of("AP"));
        if (ap instanceof PDFStream || ap instanceof PDFRef || ap instanceof PDFDict) {
          doom(ap);
          d.delete(PDFName.of("AP"));
        }
      }
      return dirty;
    };
    const clearField = (ref: PDFObject | undefined) => {
      const d = ref ? doc.context.lookupMaybe(ref, PDFDict) : undefined;
      if (!d || String(d.get(PDFName.of("FT")) ?? "") === "/Sig") return;
      let dirty = clearDict(d);
      const kids = d.lookupMaybe(PDFName.of("Kids"), PDFArray);
      if (kids && kids.size() > 0) {
        for (let i = 0; i < kids.size(); i++) {
          const kid = doc.context.lookupMaybe(kids.get(i), PDFDict);
          if (kid && clearDict(kid)) dirty = true;
        }
      }
      if (dirty) n++;
    };
    if (fields) {
      for (let i = 0; i < fields.size(); i++) clearField(fields.get(i));
    }
    if (n > 0) {
      removed.push("formData");
      removedCounts.formData = n;
    }
  }

  sweepOrphans(doc, transitiveClosure(doc, detached));
  const out = await doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  return {
    bytes: out,
    before: bytes.byteLength,
    after: out.length,
    removed,
    removedCounts,
  };
}

export interface SanitizeDiffRow {
  key: SanitizeOptionId;
  label: string;
  before: number;
  after: number;
  removed: number;
}

/**
 * Compute per-category before/after/removed item counts comparing pre-sanitize
 * and post-sanitize analyses of the same PDF.
 */
export function buildSanitizeDiff(
  beforeFindings: readonly SanitizeFinding[],
  afterFindings: readonly SanitizeFinding[],
): SanitizeDiffRow[] {
  const afterById = new Map(afterFindings.map((f) => [f.id, f]));
  return beforeFindings.map((b) => {
    const after = afterById.get(b.id)?.count ?? 0;
    return {
      key: b.id,
      label: b.label,
      before: b.count,
      after,
      removed: Math.max(0, b.count - after),
    };
  });
}

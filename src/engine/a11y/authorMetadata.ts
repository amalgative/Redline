import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { pdfText, readPdfText } from "../pdfText";

/**
 * `spec.md` §34.3's companion — **the accessibility facts this app can author HONESTLY**,
 * and nothing else.
 *
 * §34.1 measured that not one document this app opens carries any structure, and §34.4
 * is a NO-GO on inventing one. What is left is small, real, and checkable:
 *
 * - **`/Lang`** — a screen reader picks a voice and a pronunciation from it. Absent, it
 *   guesses, and an English drawing read in a French voice is unusable.
 * - **A title, in XMP and `/Info`, plus `/ViewerPreferences /DisplayDocTitle`** — without
 *   the flag a reader announces the FILENAME, which on a drawing set is
 *   `A-101_rev3_FINAL_v2.pdf`.
 * - **`/TU` on each form widget** — the label a reader speaks for a field. §34.1 found 18
 *   widgets across the fixtures with **none** labelled, so a blind user filling one is
 *   told nothing about what it wants.
 *
 * ## ⚠⚠⚠ WHAT IT DELIBERATELY WILL NOT WRITE
 *
 * **`pdfuaid:part`.** That is not metadata, it is a CONFORMANCE CLAIM: a file carrying it
 * declares itself PDF/UA. Writing it into an untagged drawing would put a false
 * declaration in a document — and unlike a wrong tag, this one is addressed to other
 * software, which may skip its own checks because the file says it is conformant.
 * ▶ A language and a label help a reader today. A claim helps nobody and misleads
 * validators. §34.3's report is where conformance is discussed, and it never says
 * "conformant" either.
 *
 * ⚠ Nor does it invent field labels. The user types them; an automatic guess from a
 * field's internal name (`Text1`, `f_04`) would be read aloud as fact.
 */

export interface A11yFieldLabel {
  /** The widget's fully qualified field name, as `readA11yFields` reports it. */
  name: string;
  /** What a screen reader should say. Empty clears the label. */
  label: string;
}

export interface A11yMetadata {
  /** A BCP-47 tag, e.g. `en-US`. Empty leaves `/Lang` alone. */
  lang: string;
  /** The document's title. Empty leaves the existing title alone. */
  title: string;
  fields: readonly A11yFieldLabel[];
}

export interface A11yFieldState {
  name: string;
  /** The existing `/TU`, or null when there is none (checks `/Parent` fallback). */
  label: string | null;
  /** 1-based page the widget sits on, for a user who needs to find it. */
  page: number;
  /** Widget type (`/FT`) when known. */
  fieldType?: string;
  /** Widget `/Rect` `[x1, y1, x2, y2]` when present. */
  rect?: [number, number, number, number];
}

export interface DocumentA11yMetadata {
  lang: string;
  title: string;
  displayDocTitle: boolean;
}

/** Read existing `/Lang`, `/Info`/XMP Title, and `/DisplayDocTitle` so AccessibilityDialog pre-fills honestly. */
export async function readDocumentA11yMetadata(bytes: ArrayBuffer): Promise<DocumentA11yMetadata> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: false });
  const lang = text(doc.catalog.get(PDFName.of("Lang"))) ?? "";
  let title = doc.getTitle() ?? "";
  if (!title) {
    const metaRef = doc.catalog.get(PDFName.of("Metadata"));
    const meta = metaRef ? doc.context.lookup(metaRef) : undefined;
    if (meta instanceof PDFRawStream) {
      try {
        const xml = new TextDecoder("utf-8", { fatal: false }).decode(decodePDFRawStream(meta).decode());
        const m = /<dc:title[\s\S]*?<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/i.exec(xml);
        if (m?.[1]) title = m[1].trim();
      } catch {
        // ignore unreadable XMP stream
      }
    }
  }
  const vp = doc.catalog.lookupMaybe(PDFName.of("ViewerPreferences"), PDFDict);
  const displayDocTitle = vp?.get(PDFName.of("DisplayDocTitle"))?.toString() === "true";
  return { lang, title, displayDocTitle };
}

function readTooltipWithParent(doc: PDFDocument, widget: PDFDict): string | null {
  const direct = text(widget.get(PDFName.of("TU")));
  if (direct) return direct;
  let node: PDFDict | undefined = widget;
  const seen = new Set<PDFDict>();
  while (node && !seen.has(node)) {
    seen.add(node);
    const parent: PDFDict | undefined = doc.context.lookupMaybe(node.get(PDFName.of("Parent")), PDFDict);
    if (!parent) break;
    const inherited = text(parent.get(PDFName.of("TU")));
    if (inherited) return inherited;
    node = parent;
  }
  return null;
}

function readFieldTypeWithParent(doc: PDFDocument, widget: PDFDict): string | undefined {
  let node: PDFDict | undefined = widget;
  const seen = new Set<PDFDict>();
  while (node && !seen.has(node)) {
    seen.add(node);
    const ft = node.get(PDFName.of("FT"))?.toString().replace(/^\//, "");
    if (ft) return ft;
    node = doc.context.lookupMaybe(node.get(PDFName.of("Parent")), PDFDict);
  }
  return undefined;
}

function readRect4(doc: PDFDocument, widget: PDFDict): [number, number, number, number] | undefined {
  const raw = doc.context.lookup(widget.get(PDFName.of("Rect")));
  if (!(raw instanceof PDFArray) || raw.size() < 4) return undefined;
  const nums = [0, 1, 2, 3].map((idx) => Number(raw.get(idx)?.toString() ?? "NaN"));
  return nums.every(Number.isFinite) ? [nums[0]!, nums[1]!, nums[2]!, nums[3]!] : undefined;
}

/** What `authorA11yMetadata` changed, for the sentence the user is shown. */
export interface A11yWriteResult {
  bytes: Uint8Array;
  langSet: boolean;
  titleSet: boolean;
  displayDocTitleSet: boolean;
  labelsSet: number;
  /**
   * ⚠ A part that could not be done, named. The XMP packet is the one that can defeat
   * us: a document may carry a shape this build will not edit blind, and mangling
   * somebody's metadata to add a title is worse than not adding it.
   */
  refusals: string[];
}

const text = (v: unknown): string | null => readPdfText(v);

/** Every widget a screen reader will meet, with the label it currently has. */
export async function readA11yFields(bytes: ArrayBuffer): Promise<A11yFieldState[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true, throwOnInvalidObject: false });
  const out: A11yFieldState[] = [];
  doc.getPages().forEach((page, i) => {
    const annots = doc.context.lookup(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) return;
    for (let k = 0; k < annots.size(); k++) {
      const a = doc.context.lookupMaybe(annots.get(k), PDFDict);
      if (a?.get(PDFName.of("Subtype"))?.toString() !== "/Widget") continue;
      const ft = readFieldTypeWithParent(doc, a);
      const rect = readRect4(doc, a);
      out.push({
        name: fieldName(doc, a),
        label: readTooltipWithParent(doc, a),
        page: i + 1,
        ...(ft ? { fieldType: ft } : {}),
        ...(rect ? { rect } : {}),
      });
    }
  });
  return out;
}

/**
 * A widget's fully qualified name — `/T` joined through its `/Parent` chain.
 *
 * ⚠ The chain matters: radio buttons and a field split across pages are KIDS of one
 * parent that holds the `/T`, so a widget's own dictionary often has no name at all. A
 * reader that only looked at `/T` would label the group as unnamed.
 */
function fieldName(doc: PDFDocument, widget: PDFDict): string {
  const parts: string[] = [];
  let node: PDFDict | undefined = widget;
  const seen = new Set<PDFDict>();
  while (node && !seen.has(node)) {
    seen.add(node);
    const t = text(node.get(PDFName.of("T")));
    if (t) parts.unshift(t);
    node = doc.context.lookupMaybe(node.get(PDFName.of("Parent")), PDFDict);
  }
  return parts.join(".") || "(unnamed field)";
}

/**
 * Write the facts in `meta`, returning new bytes and what changed.
 *
 * ⚠⚠ NO `ignoreEncryption`, matching `documents/properties.ts`'s writer: this one SAVES,
 * and saving a document loaded that way produces a file of plausible size whose pages are
 * noise. An encrypted file must fail here, loudly.
 */
export async function authorA11yMetadata(bytes: ArrayBuffer, meta: A11yMetadata): Promise<A11yWriteResult> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const refusals: string[] = [];

  /* ── /Lang ─────────────────────────────────────────────────────────────── */
  let langSet = false;
  if (meta.lang.trim()) {
    /**
     * ⚠⚠ `PDFString`, never a name. pdf-lib's `context.obj("en-US")` yields `/en-US`,
     * which reads plausibly in every dump and means nothing to a reader — §34.3 reports
     * that as a distinct failure precisely because it is what a careless writer produces.
     */
    doc.catalog.set(PDFName.of("Lang"), pdfText(meta.lang.trim()));
    langSet = true;
  }

  /* ── the title, and the flag that makes a reader say it ────────────────── */
  let titleSet = false;
  if (meta.title.trim()) {
    doc.setTitle(meta.title.trim());
    titleSet = true;
    const xmp = setXmpTitle(doc, meta.title.trim());
    if (xmp) refusals.push(xmp);
  }
  /**
   * ⚠ Set whenever anything else is: a title nobody announces is the defect this flag
   * exists for, and it is the one line of the three that users never think to ask for.
   * ⚠⚠ It is in `/ViewerPreferences`, which may not exist yet, and `doc.catalog.set` on a
   * missing dictionary would replace nothing — so it is created when absent.
   */
  let displayDocTitleSet = false;
  if (titleSet || langSet || meta.fields.some((f) => f.label.trim())) {
    const prefs = doc.catalog.lookupMaybe(PDFName.of("ViewerPreferences"), PDFDict);
    if (prefs) prefs.set(PDFName.of("DisplayDocTitle"), doc.context.obj(true));
    else doc.catalog.set(PDFName.of("ViewerPreferences"), doc.context.obj({ DisplayDocTitle: true }));
    displayDocTitleSet = true;
  }

  /* ── /TU per widget ───────────────────────────────────────────────────── */
  const wanted = new Map(meta.fields.map((f) => [f.name, f.label]));
  let labelsSet = 0;
  for (const page of doc.getPages()) {
    const annots = doc.context.lookup(page.node.get(PDFName.of("Annots")));
    if (!(annots instanceof PDFArray)) continue;
    for (let k = 0; k < annots.size(); k++) {
      const a = doc.context.lookupMaybe(annots.get(k), PDFDict);
      if (a?.get(PDFName.of("Subtype"))?.toString() !== "/Widget") continue;
      const label = wanted.get(fieldName(doc, a));
      if (label === undefined) continue;
      /* ⚠ An empty label CLEARS it, as `writeProperties` does for the Info fields: "this
         label was wrong" is a thing a user needs to be able to say. */
      if (label.trim()) {
        a.set(PDFName.of("TU"), pdfText(label.trim()));
        labelsSet++;
      } else if (a.has(PDFName.of("TU"))) {
        a.delete(PDFName.of("TU"));
      }
    }
  }

  doc.setModificationDate(new Date());
  return { bytes: await doc.save(), langSet, titleSet, displayDocTitleSet, labelsSet, refusals };
}

/**
 * Put `title` into the document's XMP `dc:title`, or say why not.
 *
 * ⚠⚠⚠ **AN EXISTING PACKET IS EDITED, NEVER REPLACED.** A drawing's XMP carries the
 * producer's own record — `dc:creator`, rights, a document id, sometimes a whole
 * provenance history — and overwriting it to add a title would destroy metadata nobody
 * asked us to touch. So: replace an existing `dc:title`, else insert one into the first
 * `rdf:Description`, else REFUSE and say so.
 *
 * ⚠ It is string surgery on XML, which is why the refusal exists rather than a best
 * effort: a packet this does not recognise is left exactly as it was.
 * ⚠ `pdfuaid:part` is never written here — see the module note.
 */
function setXmpTitle(doc: PDFDocument, title: string): string | null {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const element = `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${esc(title)}</rdf:li></rdf:Alt></dc:title>`;
  const ref = doc.catalog.get(PDFName.of("Metadata"));
  const stream = ref ? doc.context.lookup(ref as PDFRef) : undefined;

  if (!(stream instanceof PDFRawStream)) {
    const packet = `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${element}</rdf:Description>
</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
    doc.catalog.set(
      PDFName.of("Metadata"),
      doc.context.register(doc.context.stream(packet, { Type: PDFName.of("Metadata"), Subtype: PDFName.of("XML") })),
    );
    return null;
  }

  let xml: string;
  try {
    xml = new TextDecoder("utf-8").decode(decodePDFRawStream(stream).decode());
  } catch {
    return "the document's XMP metadata could not be read, so the title was written only to the document properties";
  }

  let next: string;
  if (/<dc:title>[\s\S]*?<\/dc:title>/.test(xml)) {
    next = xml.replace(/<dc:title>[\s\S]*?<\/dc:title>/, element);
  } else {
    const open = /<rdf:Description\b[^>]*>/.exec(xml);
    if (!open) {
      return "the document's XMP metadata is in a shape this build will not edit, so the title was written only to the document properties";
    }
    /* ⚠ The dc: prefix may not be declared on this Description; declaring it again is
       harmless and an undeclared prefix would make the packet unreadable. */
    const withNs = /xmlns:dc=/.test(open[0])
      ? open[0]
      : open[0].replace(/>$/, ' xmlns:dc="http://purl.org/dc/elements/1.1/">');
    next = xml.slice(0, open.index) + withNs + element + xml.slice(open.index + open[0].length);
  }
  doc.catalog.set(
    PDFName.of("Metadata"),
    doc.context.register(doc.context.stream(next, { Type: PDFName.of("Metadata"), Subtype: PDFName.of("XML") })),
  );
  return null;
}

/** One sentence naming what was written, for the banner. */
export function describeA11yWrite(r: A11yWriteResult): string {
  const parts: string[] = [];
  if (r.langSet) parts.push("the document language");
  if (r.titleSet) parts.push("the title");
  if (r.displayDocTitleSet) parts.push("the window-title flag");
  if (r.labelsSet) parts.push(`${r.labelsSet} field label${r.labelsSet === 1 ? "" : "s"}`);
  const refusals = r.refusals.length ? ` ⚠ ${r.refusals.join(" ")}` : "";
  if (!parts.length) return `Nothing was changed.${refusals}`;
  return `Set ${parts.join(", ")}. Save the document to keep the change.${refusals}`;
}

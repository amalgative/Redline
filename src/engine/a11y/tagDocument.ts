import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { operations, tokenize } from "../redaction/contentTokens";
import { preflight, type PreflightFinding } from "../preflight/rules";
import { pdfText, readPdfText } from "../pdfText";
import { authorA11yMetadata } from "./authorMetadata";
import { segmentPageStream, type StreamRect } from "./segmentPageStream";
import { buildAutoTagPlan, segmentPageWithAutoTags } from "./autoTagStructure";
import type { ReadingBlock } from "./readingOrder";

/**
 * **Save a Tagged Copy** — `spec.md` §34.6, Phase 1: *the sheet as a described figure.*
 *
 * ⛔⛔ **ONLY A FACT, OR THE USER'S OWN WORDS, BECOMES A TAG** (§34.6.1). The owner reversed
 * §34.4's NO-GO on generating tags on 2026-10-02; he did not reverse its reason — *"a wrong
 * tag is worse than no tag"*. So this module tags what is true of every drawing sheet (it is
 * a figure), what the file already states (a page, its label, an annotation and its
 * author's words), and what the caller was told by the user (language, title, a
 * description per sheet). It never promotes text to a heading, never orders anything by
 * position, and never describes what a drawing shows.
 *
 * ## How a page is tagged without touching its content
 *
 * `/Contents` may be an ARRAY that a reader concatenates (`docs/CONTENTS_PREPEND.md`). So
 * the page's own streams are left byte for byte as they were, and two tiny streams are put
 * around them: `/Figure <</MCID 0>> BDC` first, `EMC` last. Nothing is decoded and
 * re-encoded, which is the one thing §179 says a rewrite always costs.
 * ⚠ That only works if the page's own content is BALANCED — it must not end inside a text
 * object or leave a marked-content sequence open, or the wrapper nests wrongly. So each
 * page's content is read end to end first ({@link pageProblem}), and a page that cannot be
 * is a REFUSAL of the whole copy, by label: never a file tagged on some sheets and not
 * others (§34.6.3).
 *
 * ## What is NOT done here, and is said to the user by the caller
 *
 * - **Text on the sheet is inside the Figure.** A screen reader hears the description, not
 *   the labels. That is Phase 1's stated cost; Phase 2 exposes the text.
 * - **A form field's `/TU` is never invented** (`authorMetadata.ts`): unlabelled widgets
 *   are REPORTED, and the copy fails `ua.widgetTU` until the user labels them.
 * - **`pdfuaid:part` is not written by {@link tagForAccessibility}.** It is a conformance
 *   claim; {@link saveTaggedCopy} adds it with {@link claimPdfUa} only when the result
 *   passes every machine-checkable rule, and otherwise says which rule withheld it.
 * - **A markup's `/Contents` is NEVER written.** It is the markup's comment — the
 *   author's words, and what this app shows as the comment when the copy is opened again.
 *   What a reader announces for a markup with no comment goes on the structure element's
 *   `/Alt`, which is ours to write. *(The first draft wrote "Square annotation" into the
 *   annotation itself; a rectangle would have come back with a comment nobody typed.)*
 *
 * ## ⚠ Stated gaps of Phase 1
 *
 * - **Content this app baked into the page at export** (a header, a footer, a watermark)
 *   is inside the Figure like everything else in the stream; §34.6.2's "marked `/Artifact`"
 *   holds only for what is added AFTER tagging. Nothing here can tell baked content from
 *   the drawing's own.
 * - **A page that already marks some of its content `/Artifact`** keeps that marking,
 *   now INSIDE the Figure, which PDF/UA forbids (7.1). The copy is still written — the
 *   description is no less true — but the page is reported ({@link TagReport.artifactPages})
 *   and the conformance claim is withheld. Separating the two means rewriting the stream.
 * - **Form XObjects are not opened.** One that carries its own marked content is not seen.
 */

export type TagRefusal =
  | { kind: "no-language" }
  | { kind: "no-title" }
  | { kind: "encrypted" }
  | { kind: "already-tagged" }
  | { kind: "signed"; fields: number }
  | { kind: "unreadable-page"; page: number; label: string; why: string };

export interface TagOptions {
  /** A BCP-47 tag the USER chose — never detected (§34.6.2). Empty is a refusal. */
  lang: string;
  /** The title to announce. Empty keeps the document's own; a document with neither is refused. */
  title: string;
  /** Each page's label (the sheet number), by 0-based index. Missing → "page N". */
  pageLabels?: readonly (string | null | undefined)[];
  /** The user's description of each sheet, by 0-based index. Missing or blank → the default. */
  sheetDescriptions?: readonly (string | null | undefined)[];
  /**
   * Phase 2 (§34.6.4): expose text objects (`BT..ET`) as `/P` elements in
   * content-stream order while keeping non-text content in `/Figure`. Defaults
   * false so Phase 1 callers remain untouched.
   */
  exposeTextRuns?: boolean;
  /**
   * Phase 3 (§34.6.4): canonical user-picked title-block rectangle applied to
   * every sheet. Implies Phase 2 segmentation; matching text becomes `/Sect /T`
   * and leading `/P` elements.
   */
  titleBlockRect?: StreamRect | null;
  /**
   * Optional Unicode title-block strings per 0-based page extracted by the UI
   * renderer (used when present; falls back to stream-decoded text then sheet
   * label).
   */
  titleBlockTexts?: readonly (string | null | undefined)[];
  /**
   * Phase 4: heuristic document structure auto-tagging (`/H1`–`/H3`, `/P`, `/L`/`/LI`,
   * `/Table`/`/TR`/`/TH`/`/TD`, `/Figure`, and repeating header/footer `/Artifact`).
   */
  autoTagStructure?: boolean;
  /** Optional user-reordered Reading Order blocks by 0-based page index. */
  customOrderByPage?: Record<number, readonly ReadingBlock[]>;
}

export interface TagReport {
  pages: number;
  /** Markup annotations given an `/Annot` element. */
  annotations: number;
  links: number;
  widgets: number;
  /** Widgets with no `/TU` — the copy fails `ua.widgetTU` until they are labelled. */
  unlabelledWidgets: string[];
  /** 0-based pages whose description is still the default "Drawing sheet {label}". */
  defaultDescriptions: number[];
  /** 0-based pages whose own content already marks something `/Artifact` inside the Figure. */
  artifactPages: number[];
  /** Anything the metadata step could not do, in words. */
  notes: string[];
  /** True when at least one sheet was segmented with Phase 2 text `/P` runs. */
  textExposed?: boolean;
  /** Total `/P` text-object elements emitted across all sheets. */
  textRuns?: number;
  /** Count of sheets whose title-block region produced a `/Sect /T` or leading `/P`. */
  titleBlockPages?: number;
  /** Total leading `/P` elements extracted from `titleBlockRect`. */
  titleBlockRuns?: number;
  /** True when heuristic document structure auto-tagging ran. */
  heuristicTagged?: boolean;
  /** Total `/H1`–`/H3` headings generated under heuristic auto-tagging. */
  headingsTagged?: number;
  /** Total `/Table` elements generated under heuristic auto-tagging. */
  tablesTagged?: number;
  /** Total `/L` lists generated under heuristic auto-tagging. */
  listsTagged?: number;
  /** Total header/footer `/Artifact` runs marked under heuristic auto-tagging. */
  artifactsTagged?: number;
}

export type TagOutcome =
  | { ok: true; bytes: Uint8Array; report: TagReport }
  | { ok: false; refusal: TagRefusal };

/** The description a sheet gets when the user wrote none — true, and no more than true. */
export const defaultSheetDescription = (label: string): string => `Drawing sheet ${label}`;

/** What a refusal says to the user — §34.6.3, "each in words". */
export function describeTagRefusal(r: TagRefusal): string {
  switch (r.kind) {
    case "no-language":
      return "Choose the document's language first. A screen reader picks its voice from it, and this is never guessed.";
    case "no-title":
      return "Give the document a title first. A screen reader announces it in place of the file name, and this is never made up.";
    case "encrypted":
      return "This document is encrypted. Remove its protection first — a tagged copy would have to rewrite every page.";
    case "already-tagged":
      return "This document already has accessibility tags. Replacing real structure with generated structure would make it worse.";
    case "signed":
      return `This document is signed (${r.fields} signature${r.fields === 1 ? "" : "s"}). A tagged copy is a different document and would not carry the signature — save an unsigned copy first if that is what you want.`;
    case "unreadable-page":
      return `Sheet ${r.label} could not be tagged: ${r.why}. No copy was written, because a file tagged on some sheets and not others is worse than one that says it is untagged.`;
  }
}

/** A text string PDF/UA cares about. ⚠ NEVER `context.obj("…")` — that writes a NAME — and never a
 *  bare `PDFString.of`, which neither escapes nor encodes (`pdfText.ts`). */
const text = pdfText;

function contentBytes(doc: PDFDocument, contents: unknown): Uint8Array {
  const v = doc.context.lookup(contents as PDFObject);
  const streams = v instanceof PDFArray ? v.asArray().map((r) => doc.context.lookup(r)) : v ? [v] : [];
  const parts: Uint8Array[] = [];
  for (const s of streams) {
    if (!(s instanceof PDFRawStream)) throw new Error("a content stream is not a stream");
    parts.push(decodePDFRawStream(s).decode());
  }
  const total = parts.reduce((n, p) => n + p.length + 1, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
    out[at++] = 0x0a; // a reader joins the streams with whitespace between them
  }
  return out;
}

/**
 * Why a page's content cannot be wrapped, or null when it can.
 *
 * The wrapper is correct only if the page's own operators are balanced: every marked-content
 * sequence it opens it closes, it never closes one it did not open, and it does not end
 * inside a text object. ⚠ An unbalanced `q`/`Q` is NOT a reason — graphics state does not
 * nest with marked content, and plenty of real producers leave one open.
 */
export function pageProblem(bytes: Uint8Array): string | null {
  return readPage(bytes).problem;
}

/** {@link pageProblem}, and whether the content already marks something `/Artifact`. */
function readPage(bytes: Uint8Array): { problem: string | null; artifacts: number } {
  let depth = 0;
  let inText = false;
  let artifacts = 0;
  const bad = (problem: string) => ({ problem, artifacts });
  for (const o of operations(tokenize(bytes))) {
    if (o.op === "BT") inText = true;
    else if (o.op === "ET") inText = false;
    else if (o.op === "BMC" || o.op === "BDC") {
      depth++;
      const tag = o.operands[0];
      if (tag?.kind === "name" && tag.value === "Artifact") artifacts++;
    } else if (o.op === "EMC") {
      depth--;
      if (depth < 0) return bad("its content closes a marked-content sequence it never opened");
    }
  }
  if (depth > 0) return bad("its content leaves a marked-content sequence open");
  if (inText) return bad("its content ends inside a text object");
  return { problem: null, artifacts };
}

/** Every `/Sig` field carrying a value — a signature whose bytes a rewrite would break. */
function signedFields(doc: PDFDocument): number {
  let n = 0;
  const seen = new Set<PDFDict>();
  const visit = (d: PDFDict | undefined) => {
    if (!d || seen.has(d)) return;
    seen.add(d);
    if (d.get(PDFName.of("FT"))?.toString() === "/Sig" && d.has(PDFName.of("V"))) n++;
    const kids = doc.context.lookup(d.get(PDFName.of("Kids")));
    if (kids instanceof PDFArray) for (const k of kids.asArray()) visit(doc.context.lookupMaybe(k, PDFDict));
  };
  const form = doc.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  const fields = form ? doc.context.lookup(form.get(PDFName.of("Fields"))) : undefined;
  if (fields instanceof PDFArray) for (const f of fields.asArray()) visit(doc.context.lookupMaybe(f, PDFDict));
  // ⚠ "No catalog form" is not "no signatures" (`sign/signatures.ts`): the widgets too.
  for (const page of doc.getPages()) {
    const annots = doc.context.lookup(page.node.get(PDFName.of("Annots")));
    if (annots instanceof PDFArray) for (const a of annots.asArray()) visit(doc.context.lookupMaybe(a, PDFDict));
  }
  return n;
}

const isTagged = (doc: PDFDocument): boolean => {
  if (doc.catalog.has(PDFName.of("StructTreeRoot"))) return true;
  const mark = doc.catalog.lookupMaybe(PDFName.of("MarkInfo"), PDFDict);
  return mark?.get(PDFName.of("Marked"))?.toString() === "true";
};

const str = (doc: PDFDocument, v: PDFObject | undefined): string => {
  return readPdfText(v ? doc.context.lookup(v) : undefined)?.trim() ?? "";
};

/** A widget's fully qualified name, for the report. */
function fieldName(doc: PDFDocument, widget: PDFDict): string {
  const parts: string[] = [];
  let d: PDFDict | undefined = widget;
  const seen = new Set<PDFDict>();
  while (d && !seen.has(d)) {
    seen.add(d);
    const t = str(doc, d.get(PDFName.of("T")));
    if (t) parts.unshift(t);
    d = doc.context.lookupMaybe(d.get(PDFName.of("Parent")), PDFDict);
  }
  return parts.join(".") || "(unnamed field)";
}

/** Where a link goes, in words — read from its action, never from what is drawn under it. */
function linkTarget(doc: PDFDocument, link: PDFDict): string {
  const action = doc.context.lookupMaybe(link.get(PDFName.of("A")), PDFDict);
  const kind = action?.get(PDFName.of("S"))?.toString();
  if (kind === "/URI") {
    const uri = str(doc, action!.get(PDFName.of("URI")));
    if (uri) return `Link to ${uri}`;
  }
  if (kind === "/GoTo" || link.has(PDFName.of("Dest"))) return "Link to another place in this document";
  return "Link";
}

/** What is true of a document before anything is typed — for the dialog's form. */
export interface TagFacts {
  /** The document's own title, or null when it has none. */
  title: string | null;
  pages: number;
  /** Widgets with no `/TU`, by fully qualified name. */
  unlabelledWidgets: string[];
  /** 0-based pages whose content already marks something `/Artifact`. */
  artifactPages: number[];
}

/**
 * Every refusal that does not depend on what the user types, and the facts the form shows.
 *
 * ⚠⚠ **ONE definition, read twice**: by the dialog BEFORE the form is shown — nobody should
 * write forty sheet descriptions and then be told the document was already tagged — and by
 * {@link tagForAccessibility} again on the bytes it is about to tag. A second copy of
 * these checks in the dialog would be the copy that drifts.
 * ⚠ Reads with `ignoreEncryption` so an encrypted file is REFUSED IN WORDS rather than
 * thrown about; nothing is written from this load.
 */
export async function readTagFacts(
  bytes: ArrayBuffer,
  pageLabels?: readonly (string | null | undefined)[],
): Promise<{ ok: true; facts: TagFacts } | { ok: false; refusal: TagRefusal }> {
  const probe = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: false, ignoreEncryption: true });
  if (probe.isEncrypted) return { ok: false, refusal: { kind: "encrypted" } };
  if (isTagged(probe)) return { ok: false, refusal: { kind: "already-tagged" } };
  const signed = signedFields(probe);
  if (signed) return { ok: false, refusal: { kind: "signed", fields: signed } };

  const labelOf = (i: number) => pageLabels?.[i]?.trim() || `page ${i + 1}`;
  const pages = probe.getPages();
  const artifactPages: number[] = [];
  const unlabelledWidgets: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let why: string | null;
    try {
      const read = readPage(contentBytes(probe, pages[i].node.get(PDFName.of("Contents"))));
      why = read.problem;
      if (read.artifacts) artifactPages.push(i);
    } catch (e) {
      why = `its content could not be read (${e instanceof Error ? e.message : String(e)})`;
    }
    if (why) return { ok: false, refusal: { kind: "unreadable-page", page: i, label: labelOf(i), why } };

    const annots = probe.context.lookup(pages[i].node.get(PDFName.of("Annots")));
    if (annots instanceof PDFArray)
      for (const ref of annots.asArray()) {
        const a = probe.context.lookupMaybe(ref, PDFDict);
        if (a?.get(PDFName.of("Subtype"))?.toString() === "/Widget" && !str(probe, a.get(PDFName.of("TU")))) unlabelledWidgets.push(fieldName(probe, a));
      }
  }
  return { ok: true, facts: { title: probe.getTitle()?.trim() || null, pages: pages.length, unlabelledWidgets, artifactPages } };
}

/**
 * Tag `bytes` and return a NEW document, or the reason nothing was written.
 *
 * ⚠ Every refusal is decided before anything is built, so a refused run has written nothing.
 */
export async function tagForAccessibility(bytes: ArrayBuffer, opts: TagOptions): Promise<TagOutcome> {
  if (!opts.lang.trim()) return { ok: false, refusal: { kind: "no-language" } };
  const read = await readTagFacts(bytes, opts.pageLabels);
  if (!read.ok) return read;
  const { artifactPages } = read.facts;

  /* ⚠ The document's OWN title counts — a stated fact (§34.6.1) — but a title is never
     made up here: the dialog offers the file name and SAYS it is the file name. */
  const title = opts.title.trim() || read.facts.title || "";
  if (!title) return { ok: false, refusal: { kind: "no-title" } };
  const labelOf = (i: number) => opts.pageLabels?.[i]?.trim() || `page ${i + 1}`;

  /* The language, the title and the flag that makes a reader say it — the existing writer.
     ⚠ The title is passed even when it is the document's own: PDF/UA wants it in the XMP
     packet, and a document can have an Info title and no packet at all. */
  const meta = await authorA11yMetadata(bytes, { lang: opts.lang, title, fields: [] });
  const doc = await PDFDocument.load(meta.bytes, { updateMetadata: false, throwOnInvalidObject: false });
  const ctx = doc.context;

  const root = ctx.nextRef();
  const docElem = ctx.nextRef();
  const sects: PDFRef[] = [];
  /** `/ParentTree` entries: a page's key → the elements its MCIDs belong to; an annotation's key → its element. */
  const nums: PDFObject[] = [];
  let nextKey = 0;
  const report: TagReport = { pages: 0, annotations: 0, links: 0, widgets: 0, unlabelledWidgets: [], defaultDescriptions: [], artifactPages, notes: [...meta.refusals] };
  const segmentText = Boolean(opts.exposeTextRuns || opts.titleBlockRect || opts.autoTagStructure);
  const autoTagEnabled = Boolean(opts.autoTagStructure && !opts.titleBlockRect);
  const remainingArtifacts = new Set(artifactPages);
  let textRuns = 0;
  let titleBlockPages = 0;
  let titleBlockRuns = 0;
  let headingsTagged = 0;
  let tablesTagged = 0;
  let listsTagged = 0;
  let artifactsTagged = 0;
  let anySegmented = false;
  let anyHeuristic = false;

  const autoPlans = autoTagEnabled
    ? buildAutoTagPlan(
        doc.getPages().map((pg) => {
          const prev = pg.node.get(PDFName.of("Contents"));
          const raw = contentBytes(doc, prev);
          const { width, height } = pg.getSize();
          const resFonts = pg.node.Resources()?.lookupMaybe(PDFName.of("Font"), PDFDict);
          const isBoldFont = (fontResName: string) => {
            const fRef = resFonts?.get(PDFName.of(fontResName));
            const fDict = fRef ? ctx.lookupMaybe(fRef, PDFDict) : undefined;
            const base = fDict?.get(PDFName.of("BaseFont"))?.toString() ?? "";
            return /bold|black|heavy|demi|semibold/i.test(base);
          };
          return { raw, width, height, isBoldFont };
        }),
        opts.customOrderByPage,
      )
    : null;

  doc.getPages().forEach((page, i) => {
    const label = labelOf(i);
    let sectTitle = label;
    const sect = ctx.nextRef();
    const kids: PDFRef[] = [];

    const typed = opts.sheetDescriptions?.[i]?.trim();
    const prev = page.node.get(PDFName.of("Contents"));

    const addLeaf = (sTag: string, parent: PDFRef, mcid: number, parentMap: PDFRef[], targetKids: PDFRef[]): PDFRef => {
      const ref = ctx.register(
        ctx.obj({
          Type: PDFName.of("StructElem"),
          S: PDFName.of(sTag),
          P: parent,
          Pg: page.ref,
          K: PDFNumber.of(mcid),
        }),
      );
      targetKids.push(ref);
      parentMap[mcid] = ref;
      return ref;
    };
    const addPara = (mcid: number, parentMap: PDFRef[]) => addLeaf("P", sect, mcid, parentMap, kids);

    const autoPlan = autoPlans?.[i] ?? null;
    const autoSeg = autoPlan ? segmentPageWithAutoTags(contentBytes(doc, prev), autoPlan) : null;
    const seg = !autoSeg && segmentText ? segmentPageStream(contentBytes(doc, prev), opts.titleBlockRect ?? null) : null;
    if (autoSeg && autoSeg.fallback) {
      report.notes.push(`Sheet ${label}: ${autoSeg.reason}`);
    } else if (seg && seg.fallback) {
      report.notes.push(`Sheet ${label}: ${seg.reason}`);
    }

    if (autoPlan && autoSeg && !autoSeg.fallback && autoSeg.nextMcid > 0) {
      anySegmented = true;
      anyHeuristic = true;
      if (!autoSeg.hasArtifactInsideFigure) remainingArtifacts.delete(i);
      const streamRef = ctx.register(ctx.flateStream(autoSeg.bytes));
      page.node.set(PDFName.of("Contents"), ctx.obj([streamRef]));

      const pageParents: PDFRef[] = new Array(autoSeg.nextMcid);
      for (const el of autoPlan.elements) {
        if (el.kind === "heading") {
          const mcid = autoSeg.mcidOfRun.get(el.runIndex);
          if (mcid !== undefined) addLeaf(`H${el.level}`, sect, mcid, pageParents, kids);
        } else if (el.kind === "paragraph") {
          const mcid = autoSeg.mcidOfRun.get(el.runIndex);
          if (mcid !== undefined) addLeaf("P", sect, mcid, pageParents, kids);
        } else if (el.kind === "list") {
          const listRef = ctx.nextRef();
          const liRefs: PDFRef[] = [];
          for (const li of el.items) {
            const mcid = autoSeg.mcidOfRun.get(li.runIndex);
            if (mcid !== undefined) addLeaf("LI", listRef, mcid, pageParents, liRefs);
          }
          if (liRefs.length > 0) {
            ctx.assign(listRef, ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("L"), P: sect, K: liRefs }));
            kids.push(listRef);
          }
        } else if (el.kind === "table") {
          const tableRef = ctx.nextRef();
          const trRefs: PDFRef[] = [];
          for (const row of el.table.rows) {
            const trRef = ctx.nextRef();
            const cellRefs: PDFRef[] = [];
            for (const cell of row) {
              const mcid = autoSeg.mcidOfRun.get(cell.runIndex);
              if (mcid !== undefined) addLeaf(cell.isHeader ? "TH" : "TD", trRef, mcid, pageParents, cellRefs);
            }
            if (cellRefs.length > 0) {
              ctx.assign(trRef, ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("TR"), P: tableRef, K: cellRefs }));
              trRefs.push(trRef);
            }
          }
          if (trRefs.length > 0) {
            ctx.assign(tableRef, ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("Table"), P: sect, K: trRefs }));
            kids.push(tableRef);
          }
        } else if (el.kind === "figure" && autoSeg.figureMcids.length > 0) {
          if (!typed) report.defaultDescriptions.push(i);
          const figureK =
            autoSeg.figureMcids.length === 1
              ? PDFNumber.of(autoSeg.figureMcids[0])
              : ctx.obj(autoSeg.figureMcids.map((m) => PDFNumber.of(m)));
          const figure = ctx.register(
            ctx.obj({
              Type: PDFName.of("StructElem"),
              S: PDFName.of("Figure"),
              P: sect,
              Pg: page.ref,
              K: figureK,
              Alt: text(typed || defaultSheetDescription(label)),
            }),
          );
          kids.push(figure);
          for (const m of autoSeg.figureMcids) pageParents[m] = figure;
        }
      }
      for (let m = 0; m < autoSeg.nextMcid; m++) {
        if (!pageParents[m]) addLeaf("P", sect, m, pageParents, kids);
      }

      textRuns += autoSeg.mcidOfRun.size;
      headingsTagged += autoPlan.headings;
      tablesTagged += autoPlan.tables;
      listsTagged += autoPlan.lists;
      artifactsTagged += autoPlan.artifacts;

      page.node.set(PDFName.of("StructParents"), PDFNumber.of(nextKey));
      nums.push(PDFNumber.of(nextKey), ctx.obj(pageParents));
      nextKey++;
    } else if (seg && !seg.fallback && seg.nextMcid > 0) {
      anySegmented = true;
      if (!seg.hasArtifactInsideFigure) remainingArtifacts.delete(i);
      const streamRef = ctx.register(ctx.flateStream(seg.bytes));
      page.node.set(PDFName.of("Contents"), ctx.obj([streamRef]));

      const pageParents: PDFRef[] = new Array(seg.nextMcid);
      const titleText = (opts.titleBlockTexts?.[i]?.trim() || seg.titleText || "").trim();
      if (opts.titleBlockRect) {
        if (titleText || seg.titleParagraphs.length > 0) titleBlockPages++;
        if (titleText) sectTitle = titleText;
      }

      // Phase 3: title-block paragraphs are placed first in /Sect order.
      for (const p of seg.titleParagraphs) addPara(p.mcid, pageParents);
      titleBlockRuns += seg.titleParagraphs.length;

      // Non-text drawing graphics stay one described multi-MCID /Figure.
      if (seg.figureMcids.length > 0) {
        if (!typed) report.defaultDescriptions.push(i);
        const figureK =
          seg.figureMcids.length === 1
            ? PDFNumber.of(seg.figureMcids[0])
            : ctx.obj(seg.figureMcids.map((m) => PDFNumber.of(m)));
        const figure = ctx.register(
          ctx.obj({
            Type: PDFName.of("StructElem"),
            S: PDFName.of("Figure"),
            P: sect,
            Pg: page.ref,
            K: figureK,
            Alt: text(typed || defaultSheetDescription(label)),
          }),
        );
        kids.push(figure);
        for (const m of seg.figureMcids) pageParents[m] = figure;
      }

      // Phase 2: remaining text objects join in content-stream order.
      for (const p of seg.bodyParagraphs) addPara(p.mcid, pageParents);
      textRuns += seg.titleParagraphs.length + seg.bodyParagraphs.length;

      page.node.set(PDFName.of("StructParents"), PDFNumber.of(nextKey));
      nums.push(PDFNumber.of(nextKey), ctx.obj(pageParents));
      nextKey++;
    } else {
      /* ── Phase 1: the sheet's own content: ONE figure, ONE marked-content sequence ── */
      if (!typed) report.defaultDescriptions.push(i);
      const figure = ctx.register(
        ctx.obj({
          Type: PDFName.of("StructElem"),
          S: PDFName.of("Figure"),
          P: sect,
          Pg: page.ref,
          K: PDFNumber.of(0),
          Alt: text(typed || defaultSheetDescription(label)),
        }),
      );
      kids.push(figure);
      const list = prev instanceof PDFArray ? prev.asArray() : prev ? [prev] : [];
      const open = ctx.register(ctx.stream("/Figure <</MCID 0>> BDC\n"));
      const close = ctx.register(ctx.stream("\nEMC\n"));
      page.node.set(PDFName.of("Contents"), ctx.obj([open, ...list, close]));
      page.node.set(PDFName.of("StructParents"), PDFNumber.of(nextKey));
      nums.push(PDFNumber.of(nextKey), ctx.obj([figure]));
      nextKey++;
    }

    /* ── its annotations: the author's own words, never ours ── */
    const annots = ctx.lookup(page.node.get(PDFName.of("Annots")));
    if (annots instanceof PDFArray && annots.size() > 0) {
      const objr = (ref: PDFRef) => ctx.obj({ Type: PDFName.of("OBJR"), Obj: ref, Pg: page.ref });
      /** Give `annot` the next ParentTree key, resolving to `elem`. */
      const join = (annot: PDFDict, elem: PDFRef) => {
        annot.set(PDFName.of("StructParent"), PDFNumber.of(nextKey));
        nums.push(PDFNumber.of(nextKey), elem);
        nextKey++;
      };
      /** Each tagged markup's element, so its popup can be put inside it. */
      const elementOf = new Map<PDFRef, { elem: PDFRef; dict: PDFDict; refs: PDFRef[] }>();
      const popups: { ref: PDFRef; a: PDFDict }[] = [];

      for (const ref of annots.asArray()) {
        const a = ctx.lookupMaybe(ref, PDFDict);
        if (!a || !(ref instanceof PDFRef)) continue;
        const subtype = a.get(PDFName.of("Subtype"))?.toString() ?? "";
        if (subtype === "/Popup") {
          popups.push({ ref, a });
          continue;
        }
        const role = subtype === "/Link" ? "Link" : subtype === "/Widget" ? "Form" : "Annot";
        const contents = str(doc, a.get(PDFName.of("Contents")));
        const subject = str(doc, a.get(PDFName.of("Subj")));
        const tu = str(doc, a.get(PDFName.of("TU")));
        /* What a reader announces. A markup: what its author wrote, else its subject, else
           what KIND of annotation it is — a fact about the file, not a description of it. */
        const said =
          role === "Form" ? tu : role === "Link" ? contents || linkTarget(doc, a) : contents || subject || `${subtype.slice(1) || "Annotation"} annotation`;
        const dict = ctx.obj({
          Type: PDFName.of("StructElem"),
          S: PDFName.of(role),
          P: sect,
          Pg: page.ref,
          K: objr(ref),
          ...(said ? { Alt: text(said) } : {}),
        });
        const elem = ctx.register(dict);
        kids.push(elem);
        join(a, elem);
        elementOf.set(ref, { elem, dict, refs: [ref] });
        if (role === "Link") {
          report.links++;
          /* ⚠ UA 7.18.5-2 wants the description on the LINK ITSELF (`/Contents`), not on
             its element. A link has no comment for that to overwrite; what is written is
             where it goes — a fact the file states. */
          if (!contents) a.set(PDFName.of("Contents"), text(linkTarget(doc, a)));
        } else if (role === "Form") {
          report.widgets++;
          if (!tu) report.unlabelledWidgets.push(fieldName(doc, a));
        } else {
          // ⚠ `/Contents` is the markup's COMMENT and is left alone — see the module note.
          report.annotations++;
        }
      }

      /**
       * ⚠⚠ **A POPUP GOES INSIDE ITS MARKUP'S ELEMENT — it is not left out.** The first
       * version skipped it ("the window a comment opens in is not content"), which is
       * PDF/UA-2's rule. PDF/UA-1 exempts only Widget, Link, PrinterMark and the hidden:
       * veraPDF failed 7.18.1-1 and 7.18.1-2 on every visible popup, and the walked-back
       * tree could not have known. So the popup is a second object reference in the
       * element of the markup it belongs to, and is announced by THAT markup's words —
       * which is what it shows. It gets no words of its own.
       */
      for (const { ref, a } of popups) {
        const parent = a.get(PDFName.of("Parent"));
        const owner =
          (parent instanceof PDFRef ? elementOf.get(parent) : undefined) ??
          [...elementOf.entries()].find(([m]) => ctx.lookupMaybe(m, PDFDict)?.get(PDFName.of("Popup")) === ref)?.[1];
        if (owner) {
          owner.refs.push(ref);
          owner.dict.set(PDFName.of("K"), ctx.obj(owner.refs.map(objr)));
          join(a, owner.elem);
        } else {
          /* A popup belonging to nothing on this page: its own element, announced as what it is. */
          const elem = ctx.register(
            ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("Annot"), P: sect, Pg: page.ref, K: objr(ref), Alt: text("Popup annotation") }),
          );
          kids.push(elem);
          join(a, elem);
        }
      }
      // UA 7.18.3 — the tab order follows the structure.
      page.node.set(PDFName.of("Tabs"), PDFName.of("S"));
    }

    ctx.assign(sect, ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("Sect"), P: docElem, T: text(sectTitle), K: kids }));
    sects.push(sect);
    report.pages++;
  });

  report.artifactPages = [...remainingArtifacts].sort((a, b) => a - b);
  if (segmentText && anySegmented) {
    report.textExposed = true;
    report.textRuns = textRuns;
    if (opts.titleBlockRect) {
      report.titleBlockPages = titleBlockPages;
      report.titleBlockRuns = titleBlockRuns;
    }
    if (anyHeuristic) {
      report.heuristicTagged = true;
      report.headingsTagged = headingsTagged;
      report.tablesTagged = tablesTagged;
      report.listsTagged = listsTagged;
      report.artifactsTagged = artifactsTagged;
    }
  }

  ctx.assign(docElem, ctx.obj({ Type: PDFName.of("StructElem"), S: PDFName.of("Document"), P: root, K: sects }));
  const parentTree = ctx.register(ctx.obj({ Nums: nums }));
  ctx.assign(root, ctx.obj({ Type: PDFName.of("StructTreeRoot"), K: docElem, ParentTree: parentTree, ParentTreeNextKey: PDFNumber.of(nextKey) }));
  doc.catalog.set(PDFName.of("StructTreeRoot"), root);
  doc.catalog.set(PDFName.of("MarkInfo"), ctx.obj({ Marked: true }));

  return { ok: true, bytes: await doc.save({ useObjectStreams: false }), report };
}

/**
 * Add the PDF/UA conformance CLAIM (`pdfuaid:part 1`) to a tagged copy's XMP.
 *
 * ⛔⛔ **A CLAIM, ADDRESSED TO OTHER SOFTWARE.** `authorMetadata.ts` refuses to write it into
 * an untagged file because a reader may skip its own checks when a file says it conforms.
 * The caller therefore calls this ONLY when the tagged result passes every
 * machine-checkable rule of §34.3's report — and tells the user which rule withheld it
 * otherwise (§34.6.2).
 * ⚠ Returns null when the packet is in a shape this build will not edit: a claim is not
 * worth mangling somebody's metadata for.
 */
export async function claimPdfUa(tagged: Uint8Array): Promise<Uint8Array | null> {
  const doc = await PDFDocument.load(tagged, { updateMetadata: false, throwOnInvalidObject: false });
  const ref = doc.catalog.get(PDFName.of("Metadata"));
  const stream = ref ? doc.context.lookup(ref as PDFRef) : undefined;
  if (!(stream instanceof PDFRawStream)) return null;
  let xml: string;
  try {
    xml = new TextDecoder("utf-8").decode(decodePDFRawStream(stream).decode());
  } catch {
    return null;
  }
  if (/<pdfuaid:part>/.test(xml)) return tagged;
  const open = /<rdf:Description\b[^>]*>/.exec(xml);
  if (!open) return null;
  const withNs = /xmlns:pdfuaid=/.test(open[0]) ? open[0] : open[0].replace(/>$/, ' xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/">');
  const next = xml.slice(0, open.index) + withNs + "<pdfuaid:part>1</pdfuaid:part>" + xml.slice(open.index + open[0].length);
  doc.catalog.set(
    PDFName.of("Metadata"),
    doc.context.register(doc.context.stream(next, { Type: PDFName.of("Metadata"), Subtype: PDFName.of("XML") })),
  );
  return doc.save({ useObjectStreams: false });
}

/** What {@link saveTaggedCopy} wrote: the tagged copy, and whether it may say it conforms. */
export interface TaggedCopy {
  bytes: Uint8Array;
  report: TagReport;
  /** True when `pdfuaid:part 1` was written. */
  claimsPdfUa: boolean;
  /** Why not, one sentence each — empty exactly when `claimsPdfUa`. */
  withheld: string[];
}

/** The claim itself is not a reason to withhold the claim. */
const NOT_A_REASON = new Set(["ua.xmpUaid"]);

/**
 * §34.6.2 whole: tag, then add the conformance claim ONLY when nothing this build can
 * check stands against it.
 *
 * ⚠⚠ "Nothing this build can check" is §34.3's report run on the WRITTEN BYTES — a second
 * reading of the file, not the writer's opinion of what it wrote — plus the one thing the
 * writer knows that the report does not look for (an artifact inside the figure).
 * ⚠ It is still this app's own checker. veraPDF is the instrument that does not share our
 * misunderstandings, and it is a TEST, not something a user's machine has.
 */
export async function saveTaggedCopy(bytes: ArrayBuffer, opts: TagOptions): Promise<{ ok: true; copy: TaggedCopy } | { ok: false; refusal: TagRefusal }> {
  const tagged = await tagForAccessibility(bytes, opts);
  if (!tagged.ok) return tagged;
  const { report } = tagged;
  const exact = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  const checked = await preflight(exact(tagged.bytes), "pdfua1");
  const fails = checked.findings.filter((f: PreflightFinding) => f.severity === "fail" && !NOT_A_REASON.has(f.rule));
  const withheld = fails.map((f) => (f.detail ? `${f.label} — ${f.detail}` : f.label));
  if (report.artifactPages.length) {
    const n = report.artifactPages.length;
    withheld.push(`${n} sheet${n === 1 ? "" : "s"} already mark part of their content as an artifact, and it is now inside the figure`);
  }
  if (withheld.length) return { ok: true, copy: { bytes: tagged.bytes, report, claimsPdfUa: false, withheld } };
  const claimed = await claimPdfUa(tagged.bytes);
  if (!claimed) {
    return { ok: true, copy: { bytes: tagged.bytes, report, claimsPdfUa: false, withheld: ["the document's XMP metadata is in a shape this build will not edit"] } };
  }
  return { ok: true, copy: { bytes: claimed, report, claimsPdfUa: true, withheld: [] } };
}

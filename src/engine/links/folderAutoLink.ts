import { PDFDocument } from "pdf-lib";
import { writeLinks } from "../export/pdf/decorations";
import { matchRunsForPage } from "../search/textSearch";
import type { TextRun } from "../render/PdfRenderer";
import { EMPTY_DOC_SPACES } from "../spaces/spaces";
import {
  buildAutoLinkRegex,
  collectAutoLinkTargets,
  hyperlinksFromAutoHits,
  type AutoLinkOptions,
  type AutoLinkResult,
  type OutlineRefNode,
  type SheetTarget,
} from "./autoLink";
import type { Hyperlink, Place } from "./links";
import { basenameOf, formatGoToRTarget } from "./resolveLinkedFile";
import { parseSheetLabel } from "./sheetLinks";

/** One document participating in a folder-wide or Set-wide Auto-Link run. */
export interface CrossDocEntry {
  path: string;
  name: string;
  /** Present when the document is already open in the workspace. */
  docId?: string | null;
}

export interface CrossSheetTarget extends SheetTarget {
  docPath: string;
  docName: string;
}

export interface FolderAutoLinkOptions {
  autoOpts: AutoLinkOptions;
  /** Write relative paths for `/GoToR` when files sit in the same directory (default `true`). */
  relativePaths?: boolean;
  /** Write `/Link` (`/GoTo` + `/GoToR`) annotations out to unopened PDFs. */
  writeToFiles?: boolean;
  /** Optional output directory for updated PDFs; when omitted and `writeToFiles` is true, writes in-place. */
  outputDir?: string;
}

export interface CrossDocAutoLinkResult {
  entry: CrossDocEntry;
  links: Hyperlink[];
  duplicates: number;
  skippedSelf: number;
  crossFileCount: number;
  counts: AutoLinkResult["counts"];
  wroteFile: boolean;
}

export interface FolderAutoLinkSummary {
  docsTotal: number;
  docsScanned: number;
  linksCreated: number;
  crossFileLinks: number;
  sameFileLinks: number;
  duplicates: number;
  filesWritten: number;
  skippedEncrypted: number;
  skippedUnreadable: number;
  globalSheetCount: number;
  cancelled: boolean;
  perDoc: CrossDocAutoLinkResult[];
}

export interface OpenDocInspectResult {
  pageCount: number;
  pageLabels?: readonly (string | null | undefined)[];
  outline?: readonly OutlineRefNode[] | null;
  places?: readonly Place[];
  existingLinks?: readonly Hyperlink[];
  getPageTextRuns: (page: number) => Promise<TextRun[]>;
}

export interface PdfInspectSession {
  pageCount: number;
  pageLabels?: readonly (string | null | undefined)[];
  outline?: readonly OutlineRefNode[] | null;
  getPageTextRuns: (page: number) => Promise<TextRun[]>;
  destroy: () => void | Promise<void>;
}

export interface FolderAutoLinkReader {
  readOpenDoc?: (docId: string) => Promise<OpenDocInspectResult | null>;
  readFileBytes: (path: string) => Promise<ArrayBuffer>;
  writeFileBytes?: (path: string, bytes: Uint8Array) => Promise<void>;
  inspectPdf: (bytes: ArrayBuffer) => Promise<PdfInspectSession>;
  applyToOpenDoc?: (docId: string, links: Hyperlink[]) => void;
}

export interface FolderAutoLinkCallbacks {
  onProgress?: (done: number, total: number, phase: "index" | "match") => void;
  isCancelled?: () => boolean;
}

interface IndexedDocMeta {
  entry: CrossDocEntry;
  pageCount: number;
  places: readonly Place[];
  existingLinks: readonly Hyperlink[];
  isOpenDoc: boolean;
}

function stripExtension(name: string): string {
  return name.replace(/\.(pdf|amed)$/i, "");
}

function joinOutputPath(outputDir: string, fileName: string): string {
  if (outputDir.endsWith("/") || outputDir.endsWith("\\")) return `${outputDir}${fileName}`;
  const sep = outputDir.includes("\\") && !outputDir.includes("/") ? "\\" : "/";
  return `${outputDir}${sep}${fileName}`;
}

function isEncryptedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /password|encrypt/i.test(msg);
}

function registerSheetsForEntry(
  entry: CrossDocEntry,
  args: {
    pageCount: number;
    pageLabels?: readonly (string | null | undefined)[];
    outline?: readonly OutlineRefNode[] | null;
  },
  byKey: Map<string, CrossSheetTarget>,
): void {
  const local = collectAutoLinkTargets({
    pageCount: args.pageCount,
    pageLabels: args.pageLabels,
    outline: args.outline,
  });
  for (const s of local.sheets) {
    if (!byKey.has(s.key)) {
      byKey.set(s.key, { ...s, docPath: entry.path, docName: entry.name });
    }
  }
  if (local.sheets.length === 0 && args.pageCount > 0) {
    const stem = stripExtension(basenameOf(entry.name || entry.path));
    const parsed = parseSheetLabel(stem);
    if (parsed.number.length >= 2 && /[A-Z]/i.test(parsed.number)) {
      const key = parsed.number.toUpperCase();
      if (!byKey.has(key)) {
        byKey.set(key, {
          key,
          label: parsed.title ? `${key} — ${parsed.title}` : key,
          page: 0,
          docPath: entry.path,
          docName: entry.name,
        });
      }
    }
  }
}

/**
 * Two-pass cross-document Auto-Hyperlink over a folder, Set, or collection of
 * open documents:
 * 1. Builds a global sheet-number index across every reachable file (skipping
 *    encrypted/unreadable files cleanly and freeing temporary renderers after
 *    each file).
 * 2. Matches text runs across every page of every file against the combined
 *    index (`jumpPage` within the same file, `openFile` with target `page`
 *    across files), updates open documents via `applyToOpenDoc`, and optionally
 *    writes PDF `/Link` (`/GoTo` + `/GoToR`) annotations onto unopened PDFs.
 */
export async function runFolderAutoLink(
  entries: readonly CrossDocEntry[],
  opts: FolderAutoLinkOptions,
  reader: FolderAutoLinkReader,
  cb: FolderAutoLinkCallbacks = {},
): Promise<FolderAutoLinkSummary> {
  const sheetByKey = new Map<string, CrossSheetTarget>();
  const indexed: IndexedDocMeta[] = [];
  let skippedEncrypted = 0;
  let skippedUnreadable = 0;

  // Pass 1: Build global sheet index without holding all PDF buffers in memory at once.
  const total = entries.length;
  for (let idx = 0; idx < total; idx++) {
    if (cb.isCancelled?.()) {
      return {
        docsTotal: total,
        docsScanned: 0,
        linksCreated: 0,
        crossFileLinks: 0,
        sameFileLinks: 0,
        duplicates: 0,
        filesWritten: 0,
        skippedEncrypted,
        skippedUnreadable,
        globalSheetCount: sheetByKey.size,
        cancelled: true,
        perDoc: [],
      };
    }
    cb.onProgress?.(idx, total, "index");
    const entry = entries[idx]!;
    if (entry.docId && reader.readOpenDoc) {
      const openInfo = await reader.readOpenDoc(entry.docId);
      if (openInfo) {
        registerSheetsForEntry(entry, openInfo, sheetByKey);
        indexed.push({
          entry,
          pageCount: openInfo.pageCount,
          places: openInfo.places ?? [],
          existingLinks: openInfo.existingLinks ?? [],
          isOpenDoc: true,
        });
        continue;
      }
    }

    if (!/\.(pdf|amed)$/i.test(entry.path) && !/\.(pdf|amed)$/i.test(entry.name)) continue;

    let session: PdfInspectSession | null = null;
    try {
      const bytes = await reader.readFileBytes(entry.path);
      session = await reader.inspectPdf(bytes);
      registerSheetsForEntry(entry, session, sheetByKey);
      indexed.push({
        entry,
        pageCount: session.pageCount,
        places: [],
        existingLinks: [],
        isOpenDoc: false,
      });
    } catch (err) {
      if (isEncryptedError(err)) skippedEncrypted++;
      else skippedUnreadable++;
    } finally {
      await session?.destroy();
    }
  }
  cb.onProgress?.(total, total, "index");

  const globalSheets: SheetTarget[] = [...sheetByKey.values()];
  const stamp = Date.now();
  let nextIdx = 0;
  let linksCreated = 0;
  let crossFileLinks = 0;
  let sameFileLinks = 0;
  let duplicates = 0;
  let filesWritten = 0;
  const perDoc: CrossDocAutoLinkResult[] = [];

  // Pass 2: Match each document's pages against the global sheet targets.
  for (let i = 0; i < indexed.length; i++) {
    if (cb.isCancelled?.()) {
      return {
        docsTotal: total,
        docsScanned: perDoc.length,
        linksCreated,
        crossFileLinks,
        sameFileLinks,
        duplicates,
        filesWritten,
        skippedEncrypted,
        skippedUnreadable,
        globalSheetCount: globalSheets.length,
        cancelled: true,
        perDoc,
      };
    }
    cb.onProgress?.(i, indexed.length, "match");
    const meta = indexed[i]!;
    const docTargets = { sheets: globalSheets, places: [...meta.places] };
    const regex = buildAutoLinkRegex(docTargets, opts.autoOpts);
    if (!regex) continue;

    const hits = [];
    let rawBytes: ArrayBuffer | null = null;
    let session: PdfInspectSession | null = null;
    let openInfo: OpenDocInspectResult | null = null;

    try {
      if (meta.isOpenDoc && meta.entry.docId && reader.readOpenDoc) {
        openInfo = await reader.readOpenDoc(meta.entry.docId);
      } else {
        rawBytes = await reader.readFileBytes(meta.entry.path);
        session = await reader.inspectPdf(rawBytes);
      }

      const getRuns = openInfo?.getPageTextRuns ?? session?.getPageTextRuns;
      if (!getRuns) continue;

      for (let p = 0; p < meta.pageCount; p++) {
        if (cb.isCancelled?.()) break;
        const runs = await getRuns(p);
        hits.push(...matchRunsForPage(meta.entry.docId ?? meta.entry.path, p, runs, regex));
      }
    } catch (err) {
      if (!meta.isOpenDoc) {
        if (isEncryptedError(err)) skippedEncrypted++;
        else skippedUnreadable++;
      }
      continue;
    } finally {
      await session?.destroy();
    }

    if (cb.isCancelled?.()) {
      return {
        docsTotal: total,
        docsScanned: perDoc.length,
        linksCreated,
        crossFileLinks,
        sameFileLinks,
        duplicates,
        filesWritten,
        skippedEncrypted,
        skippedUnreadable,
        globalSheetCount: globalSheets.length,
        cancelled: true,
        perDoc,
      };
    }

    const res = hyperlinksFromAutoHits(
      hits,
      docTargets,
      meta.pageCount,
      meta.existingLinks,
      () => `autolink-${stamp}-${nextIdx++}`,
      opts.autoOpts,
      {
        currentDocPath: meta.entry.path,
        formatTargetPath: (targetPath) =>
          opts.relativePaths === false ? targetPath : formatGoToRTarget(targetPath, meta.entry.path),
      },
    );

    const crossCount = res.links.filter((l) => l.action.kind === "openFile").length;
    const sameCount = res.links.length - crossCount;
    linksCreated += res.links.length;
    crossFileLinks += crossCount;
    sameFileLinks += sameCount;
    duplicates += res.duplicates;

    let wroteFile = false;
    if (res.links.length > 0) {
      if (meta.isOpenDoc && meta.entry.docId && reader.applyToOpenDoc) {
        reader.applyToOpenDoc(meta.entry.docId, res.links);
      } else if (
        !meta.isOpenDoc &&
        opts.writeToFiles &&
        reader.writeFileBytes &&
        rawBytes &&
        /\.pdf$/i.test(meta.entry.path)
      ) {
        const pdfDoc = await PDFDocument.load(rawBytes, { ignoreEncryption: false });
        await writeLinks(pdfDoc, pdfDoc.getPages(), { places: [], hyperlinks: res.links }, EMPTY_DOC_SPACES);
        const saved = await pdfDoc.save();
        const destPath = opts.outputDir
          ? joinOutputPath(opts.outputDir, basenameOf(meta.entry.name || meta.entry.path))
          : meta.entry.path;
        await reader.writeFileBytes(destPath, saved);
        wroteFile = true;
        filesWritten++;
      }
    }

    perDoc.push({
      entry: meta.entry,
      links: res.links,
      duplicates: res.duplicates,
      skippedSelf: res.skippedSelf,
      crossFileCount: crossCount,
      counts: res.counts,
      wroteFile,
    });
  }
  cb.onProgress?.(indexed.length, indexed.length, "match");

  return {
    docsTotal: total,
    docsScanned: perDoc.length,
    linksCreated,
    crossFileLinks,
    sameFileLinks,
    duplicates,
    filesWritten,
    skippedEncrypted,
    skippedUnreadable,
    globalSheetCount: globalSheets.length,
    cancelled: false,
    perDoc,
  };
}

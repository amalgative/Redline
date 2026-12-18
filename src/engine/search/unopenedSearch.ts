import type { TextRun } from "../render/PdfRenderer";
import type { Markup } from "../scene/markup";
import {
  matchMarkups,
  matchRunsForPage,
  searchRegex,
  type SearchHit,
  type SearchOptions,
  type SearchRun,
  type SearchTarget,
} from "./textSearch";

/** Prefix on `SearchHit.docId` marking a hit from an unopened file path/handle. */
export const FILE_DOC_PREFIX = "file:";

export interface DirEntryLike {
  name: string;
  path: string;
  isDir: boolean;
}

export interface CollectFolderOptions {
  recursive: boolean;
  maxFiles?: number;
  maxDepth?: number;
  isCancelled?: () => boolean;
  listDirectory: (dir: string) => Promise<DirEntryLike[]>;
  onScanDir?: (dir: string) => void;
}

export interface CollectFolderResult {
  paths: string[];
  truncated: boolean;
  dirsScanned: number;
  unreadableDirs: number;
}

export interface ExternalSearchOpenDoc {
  id: string;
  path?: string | null;
  amedPath?: string | null;
  pageCount: number;
}

export interface ExternalPageRenderer {
  load: (data: ArrayBuffer) => Promise<void>;
  pageCount: () => number;
  getPageTextRuns: (page: number) => Promise<TextRun[]>;
  destroy: () => void;
}

export interface ExternalSearchSummary {
  filesTotal: number;
  filesScanned: number;
  openDocsCount: number;
  externalFilesCount: number;
  skippedEncrypted: number;
  skippedUnreadable: number;
  truncated: boolean;
}

export interface ExternalSearchDeps {
  openDocs: ExternalSearchOpenDoc[];
  runOpenSearch: (
    targets: SearchTarget[],
    cb: {
      onHits: (hits: SearchHit[]) => void;
      onProgress: (done: number, total: number) => void;
      onDone: (cancelled: boolean) => void;
    },
  ) => SearchRun;
  readPdfBytes: (path: string) => Promise<ArrayBuffer>;
  loadMarkups?: (path: string) => Promise<Markup[]>;
  createRenderer: () => ExternalPageRenderer;
  /** Optional lazy source resolver (e.g. recursive folder walk) invoked inside the run. */
  resolveSources?: () => Promise<{ paths: string[]; truncated?: boolean }>;
}

export interface ExternalSearchCallbacks {
  onHits: (hits: SearchHit[]) => void;
  onProgress: (done: number, total: number) => void;
  onDone: (cancelled: boolean, summary: ExternalSearchSummary) => void;
}

const OPENABLE_RE = /\.(pdf|amed)$/i;

/**
 * Walk a root folder breadth-first (optionally into nested subfolders) to collect
 * searchable `.pdf` and `.amed` file paths, bounded by `maxFiles` and `maxDepth`
 * so cyclic symlinks cannot loop forever.
 */
export async function collectFolderFiles(
  rootDir: string,
  opts: CollectFolderOptions,
): Promise<CollectFolderResult> {
  const maxFiles = Math.max(1, opts.maxFiles ?? 500);
  const maxDepth = Math.max(0, opts.maxDepth ?? 24);
  const queue: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }];
  const seenDirs = new Set<string>();
  const seenFiles = new Set<string>();
  const paths: string[] = [];
  let truncated = false;
  let dirsScanned = 0;
  let unreadableDirs = 0;

  while (queue.length > 0 && !truncated) {
    if (opts.isCancelled?.()) break;
    const { dir, depth } = queue.shift()!;
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    opts.onScanDir?.(dir);

    let entries: DirEntryLike[];
    try {
      entries = await opts.listDirectory(dir);
      dirsScanned++;
    } catch {
      unreadableDirs++;
      continue;
    }

    if (opts.isCancelled?.()) break;

    for (const entry of entries) {
      if (opts.isCancelled?.()) break;
      if (entry.isDir) {
        if (opts.recursive && depth < maxDepth && !seenDirs.has(entry.path)) {
          queue.push({ dir: entry.path, depth: depth + 1 });
        }
      } else if (OPENABLE_RE.test(entry.name || entry.path) && !seenFiles.has(entry.path)) {
        seenFiles.add(entry.path);
        paths.push(entry.path);
        if (paths.length >= maxFiles) {
          truncated = true;
          break;
        }
      }
    }
  }

  return { paths, truncated, dirsScanned, unreadableDirs };
}

function isPasswordError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof Error) {
    return err.name === "PasswordRequiredError" || /password/i.test(err.message);
  }
  return false;
}

const yieldFrame = () => new Promise<void>((r) => setTimeout(r, 0));

/** Format a concise note describing external search skips or file caps. */
export function formatExternalSearchNote(s: ExternalSearchSummary): string | null {
  const notes: string[] = [];
  if (s.truncated) notes.push(`stopped at ${s.filesTotal} files`);
  if (s.skippedEncrypted > 0) {
    notes.push(`${s.skippedEncrypted} password-protected file${s.skippedEncrypted === 1 ? "" : "s"} skipped`);
  }
  if (s.skippedUnreadable > 0) {
    notes.push(`${s.skippedUnreadable} unreadable or missing file${s.skippedUnreadable === 1 ? "" : "s"} skipped`);
  }
  return notes.length ? notes.join(" · ") : null;
}

/**
 * Search across a list of file paths (open docs reuse cached stores/renderers;
 * unopened `.pdf` / `.amed` files stream bytes page-by-page and immediately destroy
 * their temporary renderer to keep memory bounded on large drawing folders).
 */
export function runExternalSearch(
  query: string,
  opts: SearchOptions,
  sources: string[],
  deps: ExternalSearchDeps,
  cb: ExternalSearchCallbacks,
): SearchRun {
  const re = searchRegex(query, opts);
  let cancelled = false;
  let openRun: SearchRun | null = null;
  const run: SearchRun = {
    cancel: () => {
      cancelled = true;
      openRun?.cancel();
    },
  };

  void (async () => {
    await Promise.resolve();
    const summary: ExternalSearchSummary = {
      filesTotal: 0,
      filesScanned: 0,
      openDocsCount: 0,
      externalFilesCount: 0,
      skippedEncrypted: 0,
      skippedUnreadable: 0,
      truncated: false,
    };

    if (!re || cancelled) {
      cb.onDone(cancelled, summary);
      return;
    }

    let resolvedPaths = sources;
    if (deps.resolveSources) {
      try {
        const res = await deps.resolveSources();
        resolvedPaths = res.paths;
        summary.truncated = Boolean(res.truncated);
      } catch {
        cb.onDone(cancelled, summary);
        return;
      }
    }

    if (cancelled) {
      cb.onDone(true, summary);
      return;
    }

    const deduped = [...new Set(resolvedPaths.filter((p) => OPENABLE_RE.test(p)))];
    summary.filesTotal = deduped.length;
    if (deduped.length === 0) {
      cb.onDone(false, summary);
      return;
    }

    const openByPath = new Map<string, ExternalSearchOpenDoc>();
    for (const d of deps.openDocs) {
      if (d.path) openByPath.set(d.path, d);
      if (d.amedPath) openByPath.set(d.amedPath, d);
    }

    const openTargets: SearchTarget[] = [];
    const seenOpenIds = new Set<string>();
    const diskPaths: string[] = [];

    for (const p of deduped) {
      const openDoc = openByPath.get(p);
      if (openDoc) {
        if (!seenOpenIds.has(openDoc.id)) {
          seenOpenIds.add(openDoc.id);
          openTargets.push({
            docId: openDoc.id,
            pages: Array.from({ length: openDoc.pageCount }, (_, i) => i),
          });
        }
      } else {
        diskPaths.push(p);
      }
    }

    summary.openDocsCount = openTargets.length;
    summary.externalFilesCount = diskPaths.length;

    let donePages = 0;
    let totalPages = openTargets.reduce((n, t) => n + t.pages.length, 0) + diskPaths.length;
    cb.onProgress(0, Math.max(1, totalPages));

    if (openTargets.length > 0 && !cancelled) {
      const openPageTotal = openTargets.reduce((n, t) => n + t.pages.length, 0);
      await new Promise<void>((resolve) => {
        const baseDone = donePages;
        openRun = deps.runOpenSearch(openTargets, {
          onHits: (hits) => {
            if (!cancelled) cb.onHits(hits);
          },
          onProgress: (d) => {
            if (!cancelled) cb.onProgress(baseDone + d, Math.max(1, totalPages));
          },
          onDone: () => {
            donePages = baseDone + openPageTotal;
            openRun = null;
            resolve();
          },
        });
      });
      summary.filesScanned += openTargets.length;
    }

    for (const diskPath of diskPaths) {
      if (cancelled) break;
      const docKey = `${FILE_DOC_PREFIX}${diskPath}`;

      if (!opts.searchPages && !opts.searchMarkups) {
        summary.filesScanned++;
        donePages++;
        cb.onProgress(donePages, Math.max(1, totalPages));
        continue;
      }

      if (opts.searchMarkups && deps.loadMarkups) {
        try {
          const markups = await deps.loadMarkups(diskPath);
          if (cancelled) break;
          if (markups.length > 0) {
            const markupHits = matchMarkups(docKey, markups, new RegExp(re.source, re.flags));
            if (markupHits.length > 0) cb.onHits(markupHits);
          }
        } catch {
          // Optional sidecar failure does not prevent searching content pages.
        }
      }

      if (!opts.searchPages) {
        summary.filesScanned++;
        donePages++;
        cb.onProgress(donePages, Math.max(1, totalPages));
        continue;
      }

      let renderer: ExternalPageRenderer | null = null;
      try {
        const raw = await deps.readPdfBytes(diskPath);
        if (cancelled) break;
        renderer = deps.createRenderer();
        await renderer.load(raw);
        if (cancelled) break;
        const count = renderer.pageCount();
        totalPages += Math.max(0, count - 1);
        cb.onProgress(donePages, Math.max(1, totalPages));

        for (let p = 0; p < count; p++) {
          if (cancelled) break;
          try {
            const runs = await renderer.getPageTextRuns(p);
            if (cancelled) break;
            const pageHits = matchRunsForPage(docKey, p, runs, new RegExp(re.source, re.flags));
            if (pageHits.length > 0) cb.onHits(pageHits);
          } catch {
            // Malformed content stream on one page should not abort the folder search.
          }
          donePages++;
          cb.onProgress(donePages, Math.max(1, totalPages));
          await yieldFrame();
        }
        if (!cancelled) summary.filesScanned++;
      } catch (err) {
        if (!cancelled) {
          if (isPasswordError(err)) summary.skippedEncrypted++;
          else summary.skippedUnreadable++;
          donePages++;
          cb.onProgress(donePages, Math.max(1, totalPages));
        }
      } finally {
        renderer?.destroy();
      }
    }

    cb.onDone(cancelled, summary);
  })();

  return run;
}

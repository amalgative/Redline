import type { OutlineNode } from "../render/PdfRenderer";
import type { BookmarkPath } from "./bookmarks";

export type BookmarkAuditKind =
  | "blank-title"
  | "missing-target"
  | "out-of-range"
  | "duplicate-title";

export interface BookmarkAuditFinding {
  kind: BookmarkAuditKind;
  path: BookmarkPath;
  title: string;
  pageIndex: number | null;
  detail: string;
}

export interface BookmarkAuditReport {
  total: number;
  findings: BookmarkAuditFinding[];
  counts: {
    blankTitle: number;
    missingTarget: number;
    outOfRange: number;
    duplicateTitle: number;
  };
}

/**
 * Audit a document's bookmark outline for structural problems:
 *   - blank titles
 *   - leaf bookmarks with no page target (parent section headings may omit a target)
 *   - out-of-range page targets (< 0 or >= pageCount)
 *   - duplicate non-empty titles among siblings under the same parent
 */
export function auditBookmarks(tree: readonly OutlineNode[], pageCount: number): BookmarkAuditReport {
  let total = 0;
  const findings: BookmarkAuditFinding[] = [];
  const counts = {
    blankTitle: 0,
    missingTarget: 0,
    outOfRange: 0,
    duplicateTitle: 0,
  };

  const walk = (nodes: readonly OutlineNode[], prefix: number[]) => {
    const seen = new Map<string, number>();
    nodes.forEach((node, idx) => {
      total += 1;
      const path = [...prefix, idx];
      const rawTitle = node.title ?? "";
      const trimmed = rawTitle.trim();

      if (!trimmed) {
        counts.blankTitle += 1;
        findings.push({
          kind: "blank-title",
          path,
          title: rawTitle,
          pageIndex: node.pageIndex,
          detail: "Bookmark title is blank.",
        });
      } else {
        const key = trimmed.toLowerCase();
        const prevCount = seen.get(key) ?? 0;
        if (prevCount >= 1) {
          counts.duplicateTitle += 1;
          findings.push({
            kind: "duplicate-title",
            path,
            title: trimmed,
            pageIndex: node.pageIndex,
            detail: `Duplicate sibling title "${trimmed}".`,
          });
        }
        seen.set(key, prevCount + 1);
      }

      if (node.pageIndex === null) {
        if (node.children.length === 0) {
          counts.missingTarget += 1;
          findings.push({
            kind: "missing-target",
            path,
            title: trimmed || "(untitled)",
            pageIndex: null,
            detail: "Leaf bookmark has no target page.",
          });
        }
      } else if (node.pageIndex < 0 || node.pageIndex >= pageCount) {
        counts.outOfRange += 1;
        findings.push({
          kind: "out-of-range",
          path,
          title: trimmed || "(untitled)",
          pageIndex: node.pageIndex,
          detail: `Target page ${node.pageIndex + 1} is out of range (1–${pageCount}).`,
        });
      }

      if (node.children.length > 0) walk(node.children, path);
    });
  };

  walk(tree, []);
  return { total, findings, counts };
}

/** Export the bookmark outline as an indented Markdown list. */
export function bookmarksToMarkdown(
  tree: readonly OutlineNode[],
  pageLabel: (pageIndex: number) => string = (p) => String(p + 1),
): string {
  const lines: string[] = [];
  const walk = (nodes: readonly OutlineNode[], depth: number) => {
    for (const node of nodes) {
      const indent = "  ".repeat(depth);
      const title = (node.title || "(untitled)").replace(/\r?\n/g, " ").trim() || "(untitled)";
      const suffix = node.pageIndex !== null && node.pageIndex >= 0 ? ` (p. ${pageLabel(node.pageIndex)})` : "";
      lines.push(`${indent}- ${title}${suffix}`);
      if (node.children.length > 0) walk(node.children, depth + 1);
    }
  };
  walk(tree, 0);
  return lines.join("\n") + (lines.length ? "\n" : "");
}

function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Export the bookmark outline as RFC 4180 CSV with formula-injection neutralization. */
export function bookmarksToCsv(
  tree: readonly OutlineNode[],
  pageLabel: (pageIndex: number) => string = (p) => String(p + 1),
): string {
  const lines: string[] = ["Depth,Path,Title,Page"];
  const walk = (nodes: readonly OutlineNode[], depth: number, prefix: number[]) => {
    nodes.forEach((node, idx) => {
      const path = [...prefix, idx];
      const title = (node.title ?? "").replace(/\r?\n/g, " ");
      const page = node.pageIndex !== null && node.pageIndex >= 0 ? pageLabel(node.pageIndex) : "";
      lines.push([depth, path.join("."), title, page].map(csvCell).join(","));
      if (node.children.length > 0) walk(node.children, depth + 1, path);
    });
  };
  walk(tree, 0, []);
  return lines.join("\r\n") + "\r\n";
}

export interface BookmarkRepairResult {
  tree: OutlineNode[];
  removed: number;
  renamed: number;
  trimmed: number;
  clearedTargets: number;
}

/**
 * Pure repair pass over a bookmark outline:
 *   - trims leading/trailing whitespace on titles
 *   - removes blank-titled leaves, leaves missing a target page, and leaves with out-of-range targets
 *   - clears out-of-range targets on parent headings while keeping valid subtrees
 *   - deduplicates sibling titles case-insensitively with ` (2)`, ` (3)`, ...
 */
export function repairBookmarks(tree: readonly OutlineNode[], pageCount: number): BookmarkRepairResult {
  let removed = 0;
  let renamed = 0;
  let trimmed = 0;
  let clearedTargets = 0;

  const walk = (nodes: readonly OutlineNode[]): OutlineNode[] => {
    const out: OutlineNode[] = [];
    const seen = new Set<string>();

    for (const node of nodes) {
      const nextChildren = walk(node.children);
      const rawTitle = node.title ?? "";
      let nextTitle = rawTitle.trim();

      const outOfRange = node.pageIndex !== null && (node.pageIndex < 0 || node.pageIndex >= pageCount);
      const missingLeafTarget = node.pageIndex === null && nextChildren.length === 0;
      const blankLeaf = !nextTitle && nextChildren.length === 0;

      if (blankLeaf || missingLeafTarget || (outOfRange && nextChildren.length === 0)) {
        removed += 1;
        continue;
      }

      if (nextTitle !== rawTitle && rawTitle.length > 0) trimmed += 1;

      let nextPageIndex = node.pageIndex;
      if (outOfRange) {
        nextPageIndex = null;
        clearedTargets += 1;
      }

      if (!nextTitle) {
        nextTitle = "Section";
        renamed += 1;
      }

      const baseKey = nextTitle.toLowerCase();
      if (seen.has(baseKey)) {
        let suffix = 2;
        while (seen.has(`${baseKey} (${suffix})`)) suffix += 1;
        nextTitle = `${nextTitle} (${suffix})`;
        renamed += 1;
      }
      seen.add(nextTitle.toLowerCase());

      out.push({
        ...node,
        title: nextTitle,
        pageIndex: nextPageIndex,
        children: nextChildren,
      });
    }

    return out;
  };

  return { tree: walk(tree), removed, renamed, trimmed, clearedTargets };
}

/** Generate a flat bookmark outline from resolved page labels (`0..pageCount-1`). */
export function buildBookmarksFromPageLabels(
  pageCount: number,
  pageLabel: (pageIndex: number) => string = (p) => String(p + 1),
): OutlineNode[] {
  const count = Math.max(0, Math.floor(pageCount));
  const out: OutlineNode[] = [];
  for (let i = 0; i < count; i++) {
    const label = (pageLabel(i) ?? "").trim();
    const title = label ? (/^\d+$/.test(label) ? `Page ${label}` : label) : `Page ${i + 1}`;
    out.push({ title, pageIndex: i, bold: false, italic: false, children: [] });
  }
  return out;
}

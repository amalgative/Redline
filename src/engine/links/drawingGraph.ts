import type { TextRun } from "../render/PdfRenderer";
import { auditBrokenCallouts, type CalloutAuditFinding, type SpecSectionTarget } from "./calloutAudit";
import type { Hyperlink, Place } from "./links";
import { normalizeSheetKey, parseSheetLabel } from "./sheetLinks";

export interface DrawingGraphNode {
  page: number;
  label: string;
  sheetNumber: string;
  isDetailSheet: boolean;
  inboundCount: number;
  outboundCount: number;
}

export interface DrawingGraphEdge {
  fromPage: number;
  fromLabel: string;
  toPage: number;
  toLabel: string;
  calloutText: string;
  detailCode?: string;
  rect?: { x: number; y: number; width: number; height: number };
  linkId?: string;
}

export interface DrawingKnowledgeGraph {
  nodes: DrawingGraphNode[];
  edges: DrawingGraphEdge[];
  orphanDetailPages: DrawingGraphNode[];
  deadCallouts: CalloutAuditFinding[];
  backRefsByPage: Record<number, DrawingGraphEdge[]>;
}

const DETAIL_SHEET_RX = /\b(?:[A-Z]{1,2}-?[45]\d{2}|DETAIL|SECTION|ELEVATION|ENLARGED)\b/i;
const CALLOUT_TOKEN_RX =
  /\b([A-Z0-9]{1,3})\s*\/\s*([A-Z]{1,3}-?\d{2,4}(?:\.\d{1,3})?[A-Z]?)\b/gi;

/**
 * Build a set-wide Drawing Knowledge Graph indexing every sheet node,
 * outbound detail/section callout edge, inbound back-reference, orphan detail
 * sheet (`A-5xx`/`S-5xx`/`DETAILS` with zero inbound references), and dead
 * callout finding.
 */
export function buildDrawingKnowledgeGraph(opts: {
  pageRuns: readonly { page: number; runs: readonly TextRun[] }[];
  pageLabels: readonly string[];
  pageCount: number;
  existingLinks: readonly Hyperlink[];
  places: readonly Place[];
  specTargets?: readonly SpecSectionTarget[];
}): DrawingKnowledgeGraph {
  const sheetToPage = new Map<string, number>();
  const nodes: DrawingGraphNode[] = [];

  for (let p = 0; p < opts.pageCount; p++) {
    const rawLabel = opts.pageLabels[p]?.trim() || `p.${p + 1}`;
    const parsed = parseSheetLabel(rawLabel);
    const sheetNumber = parsed.number || rawLabel;
    const nk = normalizeSheetKey(sheetNumber);
    if (nk && !sheetToPage.has(nk)) sheetToPage.set(nk, p);
    const fullNk = normalizeSheetKey(rawLabel);
    if (fullNk && !sheetToPage.has(fullNk)) sheetToPage.set(fullNk, p);

    nodes.push({
      page: p,
      label: rawLabel,
      sheetNumber,
      isDetailSheet: DETAIL_SHEET_RX.test(rawLabel),
      inboundCount: 0,
      outboundCount: 0,
    });
  }

  const edges: DrawingGraphEdge[] = [];
  const edgeKeys = new Set<string>();

  const addEdge = (edge: DrawingGraphEdge) => {
    if (edge.fromPage === edge.toPage) return;
    if (edge.toPage < 0 || edge.toPage >= opts.pageCount) return;
    const key = `${edge.fromPage}->${edge.toPage}:${edge.detailCode ?? edge.calloutText}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(edge);
    nodes[edge.fromPage]!.outboundCount++;
    nodes[edge.toPage]!.inboundCount++;
  };

  // 1. Existing jumpPage hyperlinks
  for (const h of opts.existingLinks) {
    if (h.action.kind !== "jumpPage") continue;
    const toPage = h.action.page;
    if (typeof toPage !== "number" || toPage < 0 || toPage >= opts.pageCount) continue;
    addEdge({
      fromPage: h.page,
      fromLabel: nodes[h.page]?.label ?? `p.${h.page + 1}`,
      toPage,
      toLabel: nodes[toPage]?.label ?? `p.${toPage + 1}`,
      calloutText: h.title?.trim() || nodes[toPage]?.sheetNumber || `p.${toPage + 1}`,
      rect: { x: h.x, y: h.y, width: h.width, height: h.height },
      linkId: h.id,
    });
  }

  // 2. Implicit detail/section callouts from page text runs (`3/A-501`)
  for (const pr of opts.pageRuns) {
    for (const run of pr.runs) {
      CALLOUT_TOKEN_RX.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = CALLOUT_TOKEN_RX.exec(run.str)) !== null) {
        const detailCode = m[1]!.toUpperCase();
        const targetSheet = normalizeSheetKey(m[2]!);
        const toPage = sheetToPage.get(targetSheet);
        if (toPage === undefined || toPage === pr.page) continue;
        addEdge({
          fromPage: pr.page,
          fromLabel: nodes[pr.page]?.label ?? `p.${pr.page + 1}`,
          toPage,
          toLabel: nodes[toPage]?.label ?? `p.${toPage + 1}`,
          calloutText: `${detailCode}/${m[2]!.toUpperCase()}`,
          detailCode,
          rect: {
            x: run.x,
            y: run.y,
            width: Math.max(16, run.width),
            height: Math.max(10, run.height),
          },
        });
      }
    }
  }

  const backRefsByPage: Record<number, DrawingGraphEdge[]> = {};
  for (const e of edges) {
    (backRefsByPage[e.toPage] ??= []).push(e);
  }

  const audit = auditBrokenCallouts({
    pageRuns: opts.pageRuns,
    pageLabels: opts.pageLabels,
    pageCount: opts.pageCount,
    existingLinks: opts.existingLinks,
    places: opts.places,
    ...(opts.specTargets ? { specTargets: opts.specTargets } : {}),
  });

  const orphanDetailPages = nodes.filter((n) => n.isDetailSheet && n.inboundCount === 0);

  return {
    nodes,
    edges,
    orphanDetailPages,
    deadCallouts: audit.findings,
    backRefsByPage,
  };
}

export function formatDrawingGraphMarkdown(graph: DrawingKnowledgeGraph): string {
  const lines: string[] = [
    `**Drawing Knowledge Graph:** ${graph.nodes.length} sheets · ${graph.edges.length} cross-sheet links · ${graph.orphanDetailPages.length} orphan detail sheets · ${graph.deadCallouts.length} broken callouts`,
  ];
  if (graph.deadCallouts.length > 0) {
    lines.push("", "| Page | Kind | Callout | Detail |", "| --- | --- | --- | --- |");
    for (const f of graph.deadCallouts.slice(0, 15)) {
      lines.push(`| p.${f.page + 1} | ${f.kind} | ${f.label} | ${f.detail} |`);
    }
  }
  if (graph.orphanDetailPages.length > 0) {
    lines.push(
      "",
      `**Unreferenced Detail Sheets:** ${graph.orphanDetailPages.map((n) => n.label).join(", ")}`,
    );
  }
  return lines.join("\n");
}

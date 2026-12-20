import type { Markup } from "../scene/markup";
import { replyRows } from "../scene/replyThread";
import { textMentionsSelf, type MentionInboxItem } from "./mentionInbox";

export type ReviewStreamScope = "all" | "mentions" | "unresolved";

export interface ReviewStreamItem {
  id: string;
  kind: "markup" | "mention";
  ts: number;
  author: string;
  status: string;
  subject: string;
  body: string;
  page?: number;
  markupId?: string;
  docId?: string;
  mentionsMe: boolean;
  unresolved: boolean;
  replyCount: number;
  replies: { id: string; author: string; text: string; depth: number; ts: number }[];
  sourceLabel: string;
}

export interface ReviewStreamFilter {
  scope: ReviewStreamScope;
  author?: string;
  status?: string;
  query?: string;
}

const RESOLVED_STATUSES = new Set([
  "completed",
  "resolved",
  "closed",
  "accepted",
  "approved",
  "back-checked",
]);

function isStatusUnresolved(status: string): boolean {
  const s = status.trim().toLowerCase();
  if (!s) return true;
  return !RESOLVED_STATUSES.has(s);
}

/**
 * Combine active-document markup threads and collaboration `@mention` inbox items
 * into one unified, newest-first review stream.
 */
export function buildReviewStream(opts: {
  markups: readonly Markup[];
  mentions: readonly MentionInboxItem[];
  selfHandle: string;
  docId?: string | null;
}): ReviewStreamItem[] {
  const out: ReviewStreamItem[] = [];
  const self = opts.selfHandle.trim();

  for (const m of opts.markups) {
    const body = (m.comments ?? "").trim();
    const rows = replyRows(m);
    const hasConversation = body.length > 0 || rows.length > 0 || (m.status ?? "").trim().length > 0;
    if (!hasConversation) continue;
    const status = (m.status ?? "").trim();
    const mentionsMe =
      (self.length > 0 && textMentionsSelf(body, self)) ||
      rows.some((r) => self.length > 0 && textMentionsSelf(r.reply.text, self));
    const parsedTs = typeof m.createdAt === "number" ? m.createdAt : 0;
    out.push({
      id: `mk:${m.id}`,
      kind: "markup",
      ts: Number.isFinite(parsedTs) ? parsedTs : 0,
      author: m.author || "Unknown",
      status,
      subject: m.subject || m.type,
      body: body || "(No comment)",
      page: m.page,
      markupId: m.id,
      docId: opts.docId ?? undefined,
      mentionsMe,
      unresolved: isStatusUnresolved(status),
      replyCount: rows.length,
      replies: rows.map((r) => ({
        id: r.reply.id,
        author: r.reply.author || "Unknown",
        text: r.reply.text,
        depth: r.depth,
        ts: r.reply.createdAt,
      })),
      sourceLabel: `p.${m.page + 1}`,
    });
  }

  for (const item of opts.mentions) {
    out.push({
      id: `mn:${item.id}`,
      kind: "mention",
      ts: item.ts || 0,
      author: item.sender || "Teammate",
      status: "",
      subject: item.roomName || item.sourceKind,
      body: item.text,
      page: item.refPage,
      markupId: item.markupId,
      docId: item.refDocId,
      mentionsMe: true,
      unresolved: true,
      replyCount: 0,
      replies: [],
      sourceLabel: item.sourceKind === "planroom" ? "Plan Room" : item.sourceKind === "cloud" ? "Cloud" : "Huddle",
    });
  }

  out.sort((a, b) => b.ts - a.ts);
  return out;
}

export function filterReviewStream(
  items: readonly ReviewStreamItem[],
  filter: ReviewStreamFilter,
): ReviewStreamItem[] {
  const q = (filter.query ?? "").trim().toLowerCase();
  const author = (filter.author ?? "").trim().toLowerCase();
  const status = (filter.status ?? "").trim().toLowerCase();
  return items.filter((item) => {
    if (filter.scope === "mentions" && !item.mentionsMe) return false;
    if (filter.scope === "unresolved" && !item.unresolved) return false;
    if (author && item.author.toLowerCase() !== author) return false;
    if (status && item.status.toLowerCase() !== status) return false;
    if (q) {
      const hay = `${item.subject} ${item.body} ${item.author} ${item.replies.map((r) => r.text).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

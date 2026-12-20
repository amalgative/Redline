import type { PunchItem } from "../flags/punchList";
import type { SignatureRequestEnvelope } from "../sign/signatureRequest";
import type { MentionInboxItem } from "./mentionInbox";

export type ProjectHubItemKind = "mention" | "punch" | "signature";
export type ProjectHubInboxFilter = "all" | ProjectHubItemKind;

export interface ProjectHubInboxItem {
  id: string;
  kind: ProjectHubItemKind;
  title: string;
  detail: string;
  badge: string;
  ts: number;
  docId?: string;
  page?: number;
  markupId?: string;
  messageId?: string;
  mention?: MentionInboxItem;
}

/**
 * Merge `@mentions`, open/active punch items, and pending e-signature envelopes
 * into a single sorted Project Hub Inbox stream with optional kind filtering.
 */
export function buildProjectHubInbox(opts: {
  mentions: readonly MentionInboxItem[];
  seenMentionIds?: readonly string[];
  punchItems: readonly PunchItem[];
  punchDocId?: string | null;
  signatureEnvelopes: readonly SignatureRequestEnvelope[];
  filter?: ProjectHubInboxFilter;
}): ProjectHubInboxItem[] {
  const seen = new Set(opts.seenMentionIds ?? []);
  const out: ProjectHubInboxItem[] = [];

  for (const m of opts.mentions) {
    out.push({
      id: `mention:${m.id}`,
      kind: "mention",
      title: `${m.sender} · ${m.roomName}`,
      detail: m.text,
      badge: seen.has(m.id) ? "Mention" : "Unread @",
      ts: m.ts,
      ...(m.refDocId ? { docId: m.refDocId } : {}),
      ...(m.refPage !== undefined ? { page: m.refPage } : {}),
      ...(m.markupId ? { markupId: m.markupId } : {}),
      messageId: m.messageId ?? m.id,
      mention: m,
    });
  }

  for (const p of opts.punchItems) {
    if (p.punchStatus === "closed" || p.punchStatus === "verified") continue;
    out.push({
      id: `punch:${p.id}`,
      kind: "punch",
      title: `${p.number} · ${p.title}`,
      detail: `${p.trade}${p.assignee ? ` · ${p.assignee}` : ""}${p.dueDate ? ` · Due ${p.dueDate}` : ""}`,
      badge: p.priority.toUpperCase(),
      ts: p.createdAt,
      ...(opts.punchDocId ? { docId: opts.punchDocId } : {}),
      page: p.page,
      markupId: p.id,
    });
  }

  for (const env of opts.signatureEnvelopes) {
    if (env.status === "completed") continue;
    const pendingCount = env.signers.filter((s) => s.status === "pending").length;
    out.push({
      id: `sig:${env.id}`,
      kind: "signature",
      title: env.title || env.documentName,
      detail: `${env.documentName} · ${pendingCount} signer${pendingCount === 1 ? "" : "s"} pending`,
      badge: env.status === "draft" ? "Draft" : "Pending Sig",
      ts: env.createdAt,
    });
  }

  const filtered = opts.filter && opts.filter !== "all" ? out.filter((x) => x.kind === opts.filter) : out;
  return filtered.sort((a, b) => b.ts - a.ts);
}

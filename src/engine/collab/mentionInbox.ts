import type { ChatMessage } from "../../ipc/huddleProtocol";

export interface MentionSource {
  sourceKind: "huddle" | "planroom";
  roomName: string;
  messages: readonly ChatMessage[];
}

export interface MentionInboxItem {
  id: string;
  sourceKind: "huddle" | "planroom" | "cloud";
  roomName: string;
  sender: string;
  text: string;
  ts: number;
  refDocId?: string;
  refPage?: number;
  messageId?: string;
  markupId?: string;
  cloudNotificationId?: string;
  cloudServer?: string;
  projectId?: string;
  resourceKind?: string;
  resourceId?: string;
}

const MENTION_RX = /(?:^|[\s(,;])@([A-Za-z0-9._+-]+(?:@[A-Za-z0-9.-]+)?)/g;
const MARKUP_REF_RX = /#markup:([A-Za-z0-9_:-]+)/;

/** Extract an explicit `#markup:<id>` reference from a chat message body. */
function extractMarkupRefFromText(text: string): string | undefined {
  const m = MARKUP_REF_RX.exec(text);
  return m?.[1];
}

/** Normalize a handle or display identity into comparable lowercase tokens. */
function selfTokens(selfIdentity: string): Set<string> {
  const tokens = new Set<string>();
  const clean = selfIdentity.trim().toLowerCase();
  if (!clean) return tokens;
  tokens.add(clean);
  // Match autocomplete `@First_Last` tokens emitted by `chatMentions.ts:mentionTokenFor`.
  const underscored = clean
    .replace(/\s+/g, "_")
    .replace(/[^a-z0-9._@-]/g, "")
    .replace(/^_+|_+$/g, "");
  if (underscored) tokens.add(underscored);
  const at = clean.indexOf("@");
  if (at > 0) tokens.add(clean.slice(0, at));
  for (const part of clean.split(/[\s._-]+/)) {
    // Require >= 3 chars for split parts so short particles like "de"/"al" don't false-positive.
    if (part.length >= 3) tokens.add(part);
  }
  return tokens;
}

/** Whether `text` explicitly `@mentions` the signed-in / joined user. */
export function textMentionsSelf(text: string, selfIdentity: string): boolean {
  const tokens = selfTokens(selfIdentity);
  if (tokens.size === 0 || !text) return false;
  MENTION_RX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = MENTION_RX.exec(text)) !== null) {
    const raw = (m[1] ?? "").toLowerCase();
    if (!raw) continue;
    if (tokens.has(raw)) return true;
    const beforeAt = raw.indexOf("@") > 0 ? raw.slice(0, raw.indexOf("@")) : raw;
    if (tokens.has(beforeAt)) return true;
  }
  return false;
}

/** Collect all `@mention` chat messages directed to the active user, newest first. */
export function collectMentionsForUser(
  sources: readonly MentionSource[],
  selfIdentity: string,
): MentionInboxItem[] {
  const out: MentionInboxItem[] = [];
  const meLower = selfIdentity.trim().toLowerCase();
  for (const src of sources) {
    for (const msg of src.messages) {
      if (!textMentionsSelf(msg.body, selfIdentity)) continue;
      const authorName = msg.senderName || msg.sender;
      if (meLower && (msg.sender.trim().toLowerCase() === meLower || msg.senderName.trim().toLowerCase() === meLower)) {
        continue;
      }
      const msgMarkupId = (msg as { markupId?: string }).markupId ?? extractMarkupRefFromText(msg.body);
      out.push({
        id: `${src.sourceKind}:${msg.id}`,
        sourceKind: src.sourceKind,
        roomName: src.roomName,
        sender: authorName,
        text: msg.body,
        ts: msg.at,
        messageId: msg.id,
        ...(msg.docId ? { refDocId: msg.docId } : {}),
        ...(typeof msg.page === "number" ? { refPage: msg.page } : {}),
        ...(msgMarkupId ? { markupId: msgMarkupId } : {}),
      });
    }
  }
  return out.sort((a, b) => b.ts - a.ts);
}

/** Count `@mention` items not yet marked seen by the user. */
export function countUnreadMentions(
  items: readonly MentionInboxItem[],
  seenIds: ReadonlySet<string> | readonly string[],
): number {
  const seen = seenIds instanceof Set ? seenIds : new Set(seenIds);
  let n = 0;
  for (const it of items) {
    if (!seen.has(it.id)) n++;
  }
  return n;
}

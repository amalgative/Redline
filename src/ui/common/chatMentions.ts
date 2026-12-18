/**
 * Pure `@mention` parsing, autocomplete matching, and insertion helpers for Huddle and Plan Room chat.
 * Must stay self-contained (zero `../` imports) per `src/ui/common/portable.test.ts`.
 */

export interface ChatParticipant {
  id: string;
  name: string;
  role?: string;
}

export interface ActiveMention {
  start: number;
  end: number;
  query: string;
}

export interface ChatBodySegment {
  type: "text" | "mention";
  value: string;
  token?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MENTION_EMAIL_BODY = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`;
const MENTION_HANDLE_BODY = String.raw`[A-Za-z0-9._-]+`;

/** Normalize a participant name or identity into a clean `@handle` or `@email@domain` token (without leading `@`). */
export function mentionTokenFor(participant: Pick<ChatParticipant, "id" | "name">): string {
  const name = participant.name.trim();
  const id = participant.id.trim();
  if (EMAIL_RE.test(name)) return name;
  if (EMAIL_RE.test(id)) return id;
  const base = name || id;
  const cleaned = base
    .replace(/\s+/g, "_")
    .replace(/[^A-Za-z0-9._-]/g, "")
    .replace(/^_+|_+$/g, "");
  return cleaned || "member";
}

/** Deduplicate and normalize candidate participants (excluding empty or anonymous placeholders). */
export function normalizeParticipants(
  raw: readonly ChatParticipant[],
): ChatParticipant[] {
  const byKey = new Map<string, ChatParticipant>();
  for (const item of raw) {
    const id = item.id.trim();
    const name = item.name.trim() || id;
    if (!name || name.toLowerCase() === "anonymous") continue;
    const tokenKey = mentionTokenFor({ id: id || name, name }).toLowerCase();
    const existing = byKey.get(tokenKey);
    if (!existing) {
      byKey.set(tokenKey, {
        id: id || name,
        name,
        ...(item.role ? { role: item.role } : {}),
      });
    } else if (!existing.role && item.role) {
      byKey.set(tokenKey, { ...existing, role: item.role });
    }
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Detect an active `@query` immediately before the caret if at index 0 or preceded by whitespace/punctuation. */
export function findActiveMention(text: string, caret: number): ActiveMention | null {
  const pos = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, pos);
  let i = before.length - 1;
  while (i >= 0 && !/\s/.test(before[i]!)) i--;
  const wordStart = i + 1;
  const word = before.slice(wordStart);
  if (!word.startsWith("@")) return null;
  if (wordStart > 0 && /[A-Za-z0-9._%+-]/.test(before[wordStart - 1]!)) return null;
  const query = word.slice(1);
  if (/[()[\]{}<>,;:!?]/.test(query)) return null;
  return { start: wordStart, end: pos, query };
}

/** Rank and filter participants matching `query`, putting other participants ahead of `currentUser`. */
export function filterParticipants(
  participants: readonly ChatParticipant[],
  query: string,
  currentUser?: string | null,
  limit = 8,
): ChatParticipant[] {
  const deduped = normalizeParticipants(participants);
  const q = query.trim().toLowerCase();
  const me = currentUser?.trim().toLowerCase() || "";
  const meToken = me ? mentionTokenFor({ id: me, name: me }).toLowerCase() : "";

  const isSelf = (p: ChatParticipant) => {
    if (!me) return false;
    const tok = mentionTokenFor(p).toLowerCase();
    return (
      p.id.toLowerCase() === me ||
      p.name.toLowerCase() === me ||
      tok === me ||
      tok === meToken
    );
  };

  const score = (p: ChatParticipant): number | null => {
    const token = mentionTokenFor(p).toLowerCase();
    const name = p.name.toLowerCase();
    const id = p.id.toLowerCase();
    const local = id.includes("@") ? id.split("@")[0]! : name.includes("@") ? name.split("@")[0]! : "";
    if (!q) return isSelf(p) ? 10 : 0;
    if (token.startsWith(q) || name.startsWith(q) || id.startsWith(q) || (local && local.startsWith(q))) {
      return isSelf(p) ? 5 : 1;
    }
    if (token.includes(q) || name.includes(q) || id.includes(q)) {
      return isSelf(p) ? 8 : 3;
    }
    return null;
  };

  return deduped
    .map((p) => ({ p, s: score(p) }))
    .filter((x): x is { p: ChatParticipant; s: number } => x.s !== null)
    .sort((a, b) => (a.s !== b.s ? a.s - b.s : a.p.name.localeCompare(b.p.name)))
    .slice(0, limit)
    .map((x) => x.p);
}

/** Replace the active `@query` span with `@<token> ` and return the updated text and caret offset. */
export function insertMention(
  text: string,
  active: Pick<ActiveMention, "start" | "end">,
  token: string,
): { nextText: string; nextCaret: number } {
  const prefix = text.slice(0, active.start);
  const suffix = text.slice(active.end);
  const mention = `@${token}`;
  const needsSpace = suffix.length === 0 || !/^\s/.test(suffix);
  const inserted = needsSpace ? `${mention} ` : mention;
  const nextText = `${prefix}${inserted}${suffix}`;
  const nextCaret = prefix.length + inserted.length + (needsSpace ? 0 : 1);
  return { nextText, nextCaret };
}

/**
 * Split a chat message body into plain text and `@mention` tokens.
 * Matches `@email@domain` before `@handle` so `@alice@firm.example` stays one intact mention,
 * while ignoring plain `alice@firm.example` email addresses that do not start with `@`.
 */
export function parseChatMentions(body: string): ChatBodySegment[] {
  if (!body) return [];
  const re = new RegExp(`(^|[^\\w@])@(${MENTION_EMAIL_BODY}|${MENTION_HANDLE_BODY})`, "g");
  const out: ChatBodySegment[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(body)) !== null) {
    const lead = match[1] ?? "";
    const token = match[2]!;
    const mentionStart = match.index + lead.length;
    if (mentionStart > cursor) {
      out.push({ type: "text", value: body.slice(cursor, mentionStart) });
    }
    out.push({ type: "mention", value: `@${token}`, token });
    cursor = mentionStart + 1 + token.length;
  }
  if (cursor < body.length) {
    out.push({ type: "text", value: body.slice(cursor) });
  }
  return out;
}

/** Check whether a chat message mentions the current user by handle, name, or email identity. */
export function messageMentionsUser(body: string, currentUser?: string | null): boolean {
  const me = currentUser?.trim().toLowerCase();
  if (!me) return false;
  const aliases = new Set<string>([me, mentionTokenFor({ id: me, name: me }).toLowerCase()]);
  if (me.includes("@")) {
    const local = me.split("@")[0]?.trim();
    if (local && local.length >= 2) aliases.add(local);
  }
  for (const part of me.split(/[\s._-]+/)) {
    if (part.length >= 2) aliases.add(part);
  }
  for (const seg of parseChatMentions(body)) {
    if (seg.type !== "mention" || !seg.token) continue;
    const tok = seg.token.toLowerCase();
    if (aliases.has(tok)) return true;
  }
  return false;
}

/** Filter chat messages to only those mentioning `currentUser` when `mentionsOnly` is enabled. */
export function filterChatMessagesForMentions<T extends { body: string }>(
  messages: readonly T[],
  currentUser: string | null | undefined,
  mentionsOnly: boolean,
): readonly T[] {
  if (!mentionsOnly || !currentUser?.trim()) return messages;
  return messages.filter((m) => messageMentionsUser(m.body, currentUser));
}

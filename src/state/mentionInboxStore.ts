import { create } from "zustand";
import type { ChatMessage } from "../ipc/huddleProtocol";
import {
  collectMentionsForUser,
  countUnreadMentions,
  type MentionInboxItem,
  type MentionSource,
} from "../engine/collab/mentionInbox";

const SEEN_MENTIONS_KEY = "amalgative-seen-mentions-v1";

function loadSeenMentionIds(): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(SEEN_MENTIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string").slice(-500)
      : [];
  } catch {
    return [];
  }
}

function saveSeenMentionIds(ids: readonly string[]): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(SEEN_MENTIONS_KEY, JSON.stringify(ids.slice(-500)));
  } catch {
    /* ignore storage quota failures */
  }
}

interface MentionInboxState {
  seenIds: string[];
  cloudMentions: MentionInboxItem[];
  markSeen: (id: string) => void;
  markAllSeen: (ids: readonly string[]) => void;
  upsertCloudMention: (item: MentionInboxItem) => void;
  setCloudMentions: (items: readonly MentionInboxItem[]) => void;
  clearCloudMentions: () => void;
}

export const useMentionInboxStore = create<MentionInboxState>((set) => ({
  seenIds: loadSeenMentionIds(),
  cloudMentions: [],
  markSeen: (id) =>
    set((s) => {
      if (s.seenIds.includes(id)) return s;
      const next = [...s.seenIds, id].slice(-500);
      saveSeenMentionIds(next);
      return { seenIds: next };
    }),
  markAllSeen: (ids) =>
    set((s) => {
      const merged = [...new Set([...s.seenIds, ...ids])].slice(-500);
      saveSeenMentionIds(merged);
      return { seenIds: merged };
    }),
  upsertCloudMention: (item) =>
    set((s) => {
      const next = [item, ...s.cloudMentions.filter((x) => x.id !== item.id)]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 200);
      return { cloudMentions: next };
    }),
  setCloudMentions: (items) =>
    set(() => ({
      cloudMentions: [...items].sort((a, b) => b.ts - a.ts).slice(0, 200),
    })),
  clearCloudMentions: () => set({ cloudMentions: [] }),
}));

/** Collect `@mentions` across active Huddle, Plan Room, and live Cloud SSE notifications. */
export function getUnreadMentionsForRooms(
  huddleChat: readonly ChatMessage[],
  planroomChat: readonly ChatMessage[],
  huddleSelf: string,
  planroomSelf: string,
  seenIds: readonly string[],
  opts?: {
    huddleRoomName?: string;
    planroomName?: string;
    cloudMentions?: readonly MentionInboxItem[];
  },
): { items: MentionInboxItem[]; unreadCount: number } {
  const sources: MentionSource[] = [];
  const me = huddleSelf || planroomSelf;
  if (huddleChat.length > 0 && huddleSelf) {
    sources.push({
      sourceKind: "huddle",
      roomName: opts?.huddleRoomName || "Huddle",
      messages: huddleChat,
    });
  }
  if (planroomChat.length > 0 && planroomSelf) {
    sources.push({
      sourceKind: "planroom",
      roomName: opts?.planroomName || "Plan Room",
      messages: planroomChat,
    });
  }
  const localItems = me && sources.length > 0 ? collectMentionsForUser(sources, me) : [];
  const byId = new Map<string, MentionInboxItem>();
  for (const item of localItems) byId.set(item.id, item);
  for (const item of opts?.cloudMentions ?? []) byId.set(item.id, item);
  const items = [...byId.values()].sort((a, b) => b.ts - a.ts);
  return { items, unreadCount: countUnreadMentions(items, seenIds) };
}

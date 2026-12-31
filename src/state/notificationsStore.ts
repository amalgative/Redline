import { create } from "zustand";
import { useAppStore } from "./store";

export type NotificationSeverity = "info" | "warning" | "error";
export type NotificationActionId =
  | "inspectSignatures"
  | "signNextField"
  | "openMarkups"
  | "openAi"
  | "reload";

export interface NotificationReplyChannel {
  kind: "planroom" | "huddle" | "ai";
  replyToId?: string;
  senderName?: string;
  placeholder?: string;
}

export interface AppNotification {
  id: string;
  docId?: string | null;
  severity: NotificationSeverity;
  message: string;
  createdAt: number;
  read: boolean;
  actionId?: NotificationActionId | null;
  actionLabel?: string | null;
  actionPayload?: string | null;
  replyChannel?: NotificationReplyChannel | null;
  repliedText?: string | null;
  source?: "import" | "signature" | "notice" | "error" | "chat" | "ai" | "system";
}

export type PushNotificationInput = Omit<AppNotification, "id" | "createdAt" | "read"> & {
  id?: string;
  createdAt?: number;
  read?: boolean;
};

interface NotificationsStore {
  items: AppNotification[];
  popoverOpen: boolean;
  setPopoverOpen: (open: boolean) => void;
  togglePopover: () => void;
  pushNotification: (input: PushNotificationInput) => string;
  recordNotificationReply: (id: string, repliedText: string) => void;
  dismissNotification: (id: string) => void;
  markAllRead: () => void;
  clearAll: () => void;
}

const MAX_ITEMS = 50;
const DEDUPE_WINDOW_MS = 3000;
let seq = 0;

function nextId(): string {
  seq += 1;
  return `ntf-${Date.now().toString(36)}-${seq}`;
}

export const useNotificationsStore = create<NotificationsStore>((set, get) => ({
  items: [],
  popoverOpen: false,
  setPopoverOpen: (popoverOpen) => set({ popoverOpen }),
  togglePopover: () => set((s) => ({ popoverOpen: !s.popoverOpen })),
  pushNotification: (input) => {
    const now = input.createdAt ?? Date.now();
    const cur = get().items;
    const head = cur[0];
    if (
      head &&
      head.message === input.message &&
      (head.docId ?? null) === (input.docId ?? null) &&
      (head.source ?? null) === (input.source ?? null) &&
      Math.abs(now - head.createdAt) <= DEDUPE_WINDOW_MS
    ) {
      return head.id;
    }
    const id = input.id ?? nextId();
    const entry: AppNotification = {
      id,
      docId: input.docId ?? null,
      severity: input.severity,
      message: input.message,
      createdAt: now,
      read: input.read ?? false,
      actionId: input.actionId ?? null,
      actionLabel: input.actionLabel ?? null,
      actionPayload: input.actionPayload ?? null,
      replyChannel: input.replyChannel ?? null,
      repliedText: input.repliedText ?? null,
      source: input.source ?? "system",
    };
    set({ items: [entry, ...cur].slice(0, MAX_ITEMS) });
    return id;
  },
  recordNotificationReply: (id, repliedText) =>
    set((s) => ({
      items: s.items.map((item) =>
        item.id === id ? { ...item, repliedText, read: true } : item,
      ),
    })),
  dismissNotification: (id) =>
    set((s) => ({ items: s.items.filter((item) => item.id !== id) })),
  markAllRead: () =>
    set((s) => ({ items: s.items.map((item) => (item.read ? item : { ...item, read: true })) })),
  clearAll: () => set({ items: [] }),
}));

// Mirror transient useAppStore error/notice messages into notification history
// so the user can review them in the bell popover at any time.
let prevError: string | null = useAppStore.getState().error;
let prevNotice: string | null = useAppStore.getState().notice;

useAppStore.subscribe((s) => {
  if (s.error && s.error !== prevError) {
    useNotificationsStore.getState().pushNotification({
      severity: "error",
      message: s.error,
      source: "error",
      actionId: s.errorAction === "reload" ? "reload" : null,
      actionLabel: s.errorAction === "reload" ? "Reload" : null,
    });
  }
  prevError = s.error;

  if (s.notice && s.notice !== prevNotice) {
    const actionId: NotificationActionId | null =
      s.noticeAction === "openAi"
        ? "openAi"
        : s.noticeAction === "openMarkupsBom"
          ? "openMarkups"
          : s.noticeAction === "reload"
            ? "reload"
            : null;
    const actionLabel =
      actionId === "reload"
        ? "Reload"
        : actionId === "openAi"
          ? "Open AI"
          : actionId === "openMarkups"
            ? "Markups List"
            : null;
    useNotificationsStore.getState().pushNotification({
      severity: "info",
      message: s.notice,
      source: "notice",
      actionId,
      actionLabel,
    });
  }
  prevNotice = s.notice;
});

/**
 * Being IN a Plan Room — `spec.md` §64, `docs/COLLAB_PLAN.md` Phase P1. `huddleSession.ts` is
 * the model, and this file differs from it only where a Plan Room differs from a Huddle.
 *
 * One Plan Room at a time: its tree (re-read over HTTP — the servers deliberately send no
 * `planroomState` frame in P1, PLANROOM.md §5.2 / Q-P7), and one markup ROOM per file the
 * person has opened at its CURRENT version (`doc:<planroomId>/<fileId>`). ⚠ Markups are on
 * the FILE, not on a version (§64.1): an OLD version opens as a read-only copy with no room,
 * its banner saying it is superseded — never bound to the room, where marking it up would put
 * the team's markups over the wrong drawing.
 *
 * ## ⚠⚠ What a Plan Room needs that a Huddle did not
 *
 * 1. **The tree is POLLED, and re-read after every action.** No frame carries it (Q-P7). A
 *    check-out somebody else takes shows within one poll; one THIS person takes, at once.
 * 2. **A whole-document lock is read-only for everyone but the holder — the host included.**
 *    The server enforces it (`document_locked`, naming the holder) and pushes `roomState`;
 *    the tree's `checkout` says the same thing a moment earlier or later. Either is enough to
 *    make the canvas read-only here, and the banner NAMES THE HOLDER (§64.3).
 * 3. **Under a whole-document lock the holder's markups must reach the room BEFORE the
 *    check-in** (PLANROOM.md §10): the check-in carries PDF bytes only, and once the lock is
 *    released nobody's queued ops are special. {@link flushFileRoom} sends what is queued and
 *    waits for the server to have READ it — a `pong` after the ops, on one ordered socket.
 */

import { create } from "zustand";
import { bus } from "../ipc/bus";
import { createCollabClient, webSocketTransport, type CollabClient, type CollabState, type CollabTransport } from "../ipc/collabClient";
import { clearCollabQueue, loadCollabQueue, saveCollabQueue } from "../ipc/collabQueueStore";
import { animationFrames, createCollabSync, sceneStoreBridge, type CollabSync, type FrameScheduler, type LostEdit, type SceneBridge } from "../ipc/collabSync";
import type { MarkupOp } from "../ipc/collabProtocol";
import { createPresenceSender, rosterFrom, type Peer, type PresenceSender } from "../ipc/collabPresence";
import type { Presence } from "../ipc/collabProtocol";
import type { ChatMessage } from "../ipc/huddleProtocol";
import type { PlanroomHistory, PlanroomSession } from "../ipc/planroomClient";
import { planroomControlRoom, planroomFileRoom, type PlanroomRole, type PlanroomStateFrame, type PlanroomSummary } from "../ipc/planroomProtocol";
import { revealOnPage } from "../engine/viewport/revealOnPage";
import { markupBounds, newId, type Markup } from "../engine/scene/markup";
import type { Layer } from "../engine/scene/layer";
import { useDocumentsStore } from "../state/documentsStore";
import { useSceneStore } from "../state/sceneStore";
import { colorForClient } from "./useCollabSession";
import { setReadOnly } from "../state/readOnlyStore";
import { setDocumentAuthor } from "../state/authorStore";
import { fileReadOnlyBanner, supersededBanner } from "./planroom/planroomModel";

/** Renew the ticket this often — well inside its ten minutes. */
export const PLANROOM_TICKET_RENEW_MS = 6 * 60_000;
/** Re-read the tree this often while in a Plan Room — no frame carries it in P1 (Q-P7). */
export const PLANROOM_POLL_MS = 15_000;

export interface PlanroomRoomView {
  /** The local document this room is bound to. */
  localDocId: string;
  /**
   * The version whose PDF that document holds. ⚠ The ROOM is the file's, whatever the version
   * (§64.1) — so after a check-in the markups still line up with the file, but the drawing
   * under them is the older one, and the panel says so.
   */
  version: number;
  state: CollabState;
  /** The server's `roomState`: read-only for this person (a whole-document lock, in a Plan Room). */
  readOnly: boolean;
  peers: Peer[];
  /** Count of locally queued markups waiting for reconnect/delivery. */
  queuedCount?: number;
  /** Snapshot of queued ops waiting for delivery. */
  queuedOps?: MarkupOp[];
  /** The last refusal of an op batch — `document_locked` names the holder. */
  refused?: string;
  /**
   * §63.15's report, as Huddle rooms keep it (main `9c38b591`): how long this file's room was
   * down, how many of my queued changes were sent after, and what was lost (and to whom).
   */
  merge?: { downMs: number; merged: number; lost: LostEdit[] };
}

/** A version opened as a read-only copy (not the current one, or opened to look). */
export interface PlanroomCopyView { localDocId: string; fileId: string; version: number }

export interface PlanroomStoreState {
  phase: "none" | "in" | "left";
  planroomId: string | null;
  summary: PlanroomSummary | null;
  /** Rooms this person has open, by file id — always the CURRENT version. */
  rooms: Record<string, PlanroomRoomView>;
  /** Superseded versions opened read-only, by local document id. */
  copies: Record<string, PlanroomCopyView>;
  /** Files being fetched, or whose fetch failed (with the words to show). */
  opening: Record<string, { phase: "downloading"; fraction?: number; loaded?: number; total?: number | null } | { phase: "failed"; message: string }>;
  /** Connected peers in the Plan Room control room (available to all roles). */
  controlPeers: Peer[];
  /** Histories loaded on demand, by file id. */
  histories: Record<string, PlanroomHistory>;
  /** The last Plan-Room-level problem — a refused refresh, a renewal refused. */
  problem: string | null;
  chat: ChatMessage[];
  chatSupported: boolean;
  chatLoading: boolean;
  chatHasMore: boolean;
  chatLoadingMore: boolean;
  chatError: string | null;
  chatUnread: number;
  selfIdentity: string;
}

const EMPTY: PlanroomStoreState = {
  phase: "none",
  planroomId: null,
  summary: null,
  rooms: {},
  copies: {},
  opening: {},
  controlPeers: [],
  histories: {},
  problem: null,
  chat: [],
  chatSupported: true,
  chatLoading: false,
  chatHasMore: false,
  chatLoadingMore: false,
  chatError: null,
  chatUnread: 0,
  selfIdentity: "",
};

function mergeChatMessages(existing: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] {
  const byId = new Map<string, ChatMessage>();
  for (const m of existing) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => (a.at !== b.at ? a.at - b.at : a.id.localeCompare(b.id)));
}

export const usePlanroomStore = create<PlanroomStoreState>(() => ({ ...EMPTY }));

/** Everything this module touches outside itself, injected so it runs under `node --test`. */
export interface PlanroomRuntime {
  transport: CollabTransport;
  bridge: SceneBridge;
  frames: FrameScheduler;
  openPdf: (name: string, bytes: Uint8Array) => Promise<string | null>;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
  newClientId: () => string;
}

const defaultRuntime = (): PlanroomRuntime => ({
  transport: webSocketTransport(),
  bridge: sceneStoreBridge(),
  frames: animationFrames(),
  openPdf: (name, bytes) => new Promise((resolve) => {
    const copy = bytes.slice().buffer as ArrayBuffer;
    bus.emit("document:openBytes", { name, bytes: copy, onOpened: resolve });
  }),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  newClientId: () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? `planroom-${crypto.randomUUID().slice(0, 8)}` : `planroom-${Math.random().toString(36).slice(2, 10)}`),
});

const socketUrl = (base: string): string => base.replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`);

interface Binding {
  clientId: string;
  client: CollabClient;
  sync: CollabSync;
  stopSync: () => void;
  presence: PresenceSender;
  /** Last reported page/cursor/selection so pointer moves never wipe selection and vice versa. */
  last?: Partial<Presence>;
  queueKey: string;
  /** Resolved by the next `pong` — {@link flushFileRoom}'s proof the server read what went before it. */
  pongWaiters: (() => void)[];
  /**
   * ⚠⚠ True once THIS connection's first frame (welcome or delta) has been applied — the
   * moment a flush is safe (main `9c38b591`: `joined` fires just BEFORE that frame, and a
   * queue sent ahead of it made screens diverge). {@link flushFileRoom} waits on this, not on
   * the phase.
   */
  synced: () => boolean;
}

let rt: PlanroomRuntime | null = null;
let session: PlanroomSession | null = null;
let control: CollabClient | null = null;
let renew: unknown = null;
let poll: unknown = null;
let planroomChatVisible = false;
const bindings = new Map<string, Binding>();
/** Downloaded bytes by content hash — what `If-None-Match` lets a second open skip. */
const cache = new Map<string, Uint8Array>();

const identity = (): string => session?.identity ?? "";
const presenceFor = (clientId: string): Presence => ({ name: identity() || "Anonymous", color: colorForClient(clientId) }) as Presence;

/** Enter a Plan Room that `joined` has joined: read the tree, then keep it and the ticket fresh. */
export async function enterPlanroom(joined: PlanroomSession, runtime: PlanroomRuntime = defaultRuntime()): Promise<void> {
  leavePlanroom();
  rt = runtime;
  session = joined;
  planroomChatVisible = false;
  usePlanroomStore.setState({ ...EMPTY, phase: "in", planroomId: joined.planroomId, selfIdentity: joined.identity ?? "", chatLoading: true });
  void joined.listChat({ limit: 50 }).then((r) => {
    if (session !== joined || !rt) return;
    if (r.ok) {
      usePlanroomStore.setState((st) => ({
        chat: mergeChatMessages(st.chat, r.value.messages),
        chatSupported: true,
        chatLoading: false,
        chatHasMore: r.value.hasMore,
        chatError: null,
      }));
    } else if (r.status === 404) {
      usePlanroomStore.setState({ chatSupported: false, chatLoading: false, chatHasMore: false, chatError: null });
      return;
    } else {
      usePlanroomStore.setState({ chatLoading: false, chatError: r.message });
    }
    // Open the control WebSocket even on transient chat HTTP errors (only skip on 404
    // older servers) so live `planroomState` push frames and `controlPeers` stay active.
    const cid = rt.newClientId();
    control = createCollabClient(
      {
        url: socketUrl(joined.base),
        room: planroomControlRoom(joined.planroomId),
        clientId: cid,
        token: joined.ticket,
        tokenFor: () => session?.ticket ?? "",
        presence: presenceFor(cid),
        ...(identity() ? { identity: identity() } : {}),
        pingMs: 20_000,
      },
      rt.transport,
      {
        onFrame: (frame) => {
          if (frame.t === "chatMessage") {
            let shouldNotify = false;
            usePlanroomStore.setState((st) => {
              const already = st.chat.some((m) => m.id === frame.message.id);
              const me = identity();
              const fromSelf = !!me && (frame.message.sender === me || frame.message.senderName === me);
              const bump = !already && !planroomChatVisible && !fromSelf ? 1 : 0;
              if (bump) shouldNotify = true;
              return {
                chat: mergeChatMessages(st.chat, [frame.message]),
                chatSupported: true,
                chatError: null,
                ...(bump ? { chatUnread: st.chatUnread + bump } : {}),
              };
            });
            if (shouldNotify) {
              const who = frame.message.senderName || frame.message.sender || "Teammate";
              void import("../state/notificationsStore").then(({ useNotificationsStore }) => {
                useNotificationsStore.getState().pushNotification({
                  severity: "info",
                  source: "chat",
                  message: `${who}: ${frame.message.body}`,
                  replyChannel: {
                    kind: "planroom",
                    replyToId: frame.message.id,
                    senderName: who,
                    placeholder: "Quick reply to Plan Room…",
                  },
                });
              });
            }
            return;
          }
          if (frame.t === "welcome" || frame.t === "presence") {
            usePlanroomStore.setState({ controlPeers: rosterFrom(frame, cid) });
            return;
          }
          if (frame.t === "planroomState") {
            applyPlanroomStateFrame(frame);
          }
        },
      },
    );
    control.connect();
  });
  renew = rt.setInterval(() => {
    void session?.rejoin().then((r) => {
      if (!r.ok) usePlanroomStore.setState({ problem: r.message });
    });
  }, PLANROOM_TICKET_RENEW_MS);
  poll = rt.setInterval(() => void refreshPlanroom(), PLANROOM_POLL_MS);
  await refreshPlanroom();
}

/** Apply a live `planroomState` push frame into `usePlanroomStore`. */
function applyPlanroomStateFrame(frame: PlanroomStateFrame): void {
  const cur = usePlanroomStore.getState();
  if (cur.phase !== "in" || cur.planroomId !== frame.planroomId) return;
  if (!cur.summary) {
    void refreshPlanroom();
    return;
  }
  const existingById = new Map(cur.summary.files.map((f) => [f.fileId, f]));
  let needsFullRefresh = false;
  const files = frame.files.map((f, index) => {
    const prev = existingById.get(f.fileId);
    if (!prev || prev.currentVersion !== f.currentVersion) needsFullRefresh = true;
    return {
      fileId: f.fileId,
      folder: f.folder,
      name: f.name,
      position: prev?.position ?? index,
      currentVersion: f.currentVersion,
      pdfHash: prev?.pdfHash ?? "0".repeat(64),
      bytes: prev?.bytes ?? 0,
      checkout: f.checkout
        ? {
            holder: f.checkout.holder,
            since: f.checkout.since,
            mode: f.checkout.mode,
            ...(f.checkout.note !== undefined ? { note: f.checkout.note } : {}),
            stale: prev?.checkout?.holder === f.checkout.holder ? prev.checkout.stale : false,
          }
        : null,
    };
  });
  usePlanroomStore.setState((st) =>
    st.summary && st.planroomId === frame.planroomId
      ? {
          summary: {
            ...st.summary,
            title: frame.title,
            state: frame.state,
            mode: frame.mode,
            lockMode: frame.lockMode,
            folders: frame.folders,
            files,
          },
          problem: null,
        }
      : st,
  );
  for (const fileId of [...bindings.keys()]) {
    if (!frame.files.some((f) => f.fileId === fileId)) closePlanroomFile(fileId);
  }
  if (needsFullRefresh) void refreshPlanroom();
}

/**
 * Re-read the tree. ⚠ A deleted Plan Room, or a person taken off its list, is SAID and the
 * session left — a panel that just goes quiet reads as a hung app.
 */
export async function refreshPlanroom(): Promise<void> {
  const s = session;
  if (!s) return;
  const r = await s.summary();
  if (session !== s) return;
  if (!r.ok) {
    if (r.status === 410 || r.status === 403) {
      leavePlanroom();
      usePlanroomStore.setState({
        problem: r.status === 410 ? "This Plan Room was deleted."
          : /no longer in this Plan Room/i.test(r.message) ? "You are no longer in this Plan Room — you were taken off its list, or it became invitation-only."
          : `The server refused this Plan Room: ${r.message}`,
      });
      return;
    }
    usePlanroomStore.setState({ problem: r.message });
    return;
  }
  usePlanroomStore.setState({ summary: r.value, problem: null });
  /* A file deleted meanwhile: its room is closed by the server — close ours too. */
  for (const fileId of [...bindings.keys()]) if (!r.value.files.some((f) => f.fileId === fileId)) closePlanroomFile(fileId);
}

/** Load (or reload) one file's history into the store. */
export async function loadHistory(fileId: string): Promise<string | null> {
  const s = session;
  if (!s) return "Not in a Plan Room.";
  const r = await s.history(fileId);
  if (session !== s) return null;
  if (!r.ok) return r.message;
  usePlanroomStore.setState((st) => ({ histories: { ...st.histories, [fileId]: r.value } }));
  return null;
}

/**
 * The PDF of a version, from the server — or from this session's cache when the server says
 * (304) the copy on hand is already it. ⚠ Hash-checked in the client either way it arrives.
 */
export async function fetchVersionBytes(
  fileId: string,
  version?: number,
  knownHash?: string,
  onProgress?: (fraction: number, loaded?: number, total?: number | null) => void,
): Promise<{ ok: true; bytes: Uint8Array; sha256: string; version: number | null } | { ok: false; message: string }> {
  const s = session;
  if (!s) return { ok: false, message: "Not in a Plan Room." };
  const have = knownHash && cache.has(knownHash) ? knownHash : undefined;
  const r = await s.fetchPdf(fileId, {
    ...(version !== undefined ? { version } : {}),
    ...(have ? { haveHash: have } : {}),
    ...(onProgress ? { onProgress } : {}),
  });
  if (!r.ok) return { ok: false, message: r.message };
  if (r.value.status === "unchanged") {
    const bytes = have ? cache.get(have) : undefined;
    return bytes ? { ok: true, bytes, sha256: have!, version: r.value.version } : { ok: false, message: "The server said the copy here is current, but there is no copy here. Try again." };
  }
  cache.set(r.value.sha256, r.value.pdf);
  return { ok: true, bytes: r.value.pdf, sha256: r.value.sha256, version: r.value.version };
}

/**
 * Open a file. The CURRENT version (no `version`, or the current number) opens bound to the
 * file's markup room; an OLDER one opens as a read-only copy that says it is superseded.
 * ⚠ A failed fetch is recorded against THAT file and nothing is bound.
 */
export async function openPlanroomFile(fileId: string, version?: number): Promise<boolean> {
  const s = session;
  const r = rt;
  const st = usePlanroomStore.getState();
  const file = st.summary?.files.find((f) => f.fileId === fileId);
  if (!s || !r || !file) return false;
  const current = version === undefined || version === file.currentVersion;
  if (current && bindings.has(fileId)) {
    /* Already open at the current version: nothing to do. Open at an OLDER one (a check-in
       since): close that room and open the new PDF — the markups come with the room. */
    if ((st.rooms[fileId]?.version ?? 0) >= file.currentVersion) return true;
    closePlanroomFile(fileId);
  }
  usePlanroomStore.setState((x) => ({ opening: { ...x.opening, [fileId]: { phase: "downloading" } } }));
  const got = await fetchVersionBytes(fileId, current ? undefined : version, current ? file.pdfHash : undefined, (fraction, loaded, total) => {
    if (session !== s) return;
    usePlanroomStore.setState((x) => {
      const cur = x.opening[fileId];
      if (!cur || cur.phase !== "downloading") return x;
      return { opening: { ...x.opening, [fileId]: { phase: "downloading", fraction, loaded, total } } };
    });
  });
  if (session !== s) return false;
  if (!got.ok) {
    usePlanroomStore.setState((x) => ({ opening: { ...x.opening, [fileId]: { phase: "failed", message: got.message } } }));
    return false;
  }
  const n = got.version ?? version ?? file.currentVersion;
  const name = current ? file.name : file.name.replace(/(\.pdf)?$/i, ` (v${n})$1`);
  const localDocId = await r.openPdf(name, got.bytes);
  if (session !== s) return false;
  if (!localDocId) {
    usePlanroomStore.setState((x) => ({ opening: { ...x.opening, [fileId]: { phase: "failed", message: `${file.name} could not be opened.` } } }));
    return false;
  }
  if (current) bindRoom(fileId, localDocId, n);
  else usePlanroomStore.setState((x) => ({ copies: { ...x.copies, [localDocId]: { localDocId, fileId, version: n } } }));
  usePlanroomStore.setState((x) => {
    const { [fileId]: _done, ...opening } = x.opening;
    return { opening };
  });
  return true;
}

function lookingPage(localDocId: string): number | undefined {
  const ds = useDocumentsStore.getState();
  if (ds.activeDocId !== localDocId) return undefined;
  return ds.documents.find((d) => d.id === localDocId)?.currentPage;
}

function docPresence(clientId: string, localDocId: string, last?: Partial<Presence>, pointer = false): Presence {
  const page = lookingPage(localDocId);
  if (page === undefined) return presenceFor(clientId);
  if (pointer && last) return { ...presenceFor(clientId), ...last, page: last.page ?? page } as Presence;
  return { ...presenceFor(clientId), ...(last?.selection ? { selection: last.selection } : {}), page } as Presence;
}

function reportPlanroomLooking(): void {
  const rooms = usePlanroomStore.getState().rooms;
  for (const [fileId, b] of bindings) {
    const local = rooms[fileId]?.localDocId;
    if (local) b.presence.update(docPresence(b.clientId, local, b.last));
  }
}

function bindRoom(fileId: string, localDocId: string, version: number): void {
  const r = rt!;
  const s = session!;
  const clientId = r.newClientId();
  const setRoom = (patch: Partial<PlanroomRoomView>) =>
    usePlanroomStore.setState((st) => {
      const prev = st.rooms[fileId] ?? { localDocId, version, state: { phase: "idle" } as CollabState, readOnly: false, peers: [] };
      return { rooms: { ...st.rooms, [fileId]: { ...prev, ...patch } } };
    });
  setRoom({});
  /* ⚠ The wire's document id is the FILE id, never the local per-open id (`huddleSession.ts`).
     The stamp's author carries the Plan Room identity, so a lost edit can say whom it lost to. */
  const who = identity();
  const queueKey = `planroom:${s.planroomId}:${fileId}`;
  const sync = createCollabSync(
    {
      docId: localDocId,
      roomDocId: fileId,
      clientId,
      ...(who ? { author: `${who}#${clientId}` } : {}),
      onQueueChange: (ops, lamport) => {
        setRoom({ queuedCount: ops.length, queuedOps: ops });
        void saveCollabQueue(queueKey, ops, lamport, client.clock());
      },
    },
    r.bridge,
    r.frames,
    (ops) => client.send({ t: "op", ops }),
  );
  let everJoined = false;
  let downSince: number | null = null;
  let flushAfterFirstFrame = false;
  let synced = false;
  const pendingLost: LostEdit[] = [];
  const afterFirstFrame = () => {
    if (!flushAfterFirstFrame) return;
    flushAfterFirstFrame = false;
    if (downSince !== null) {
      const merged = sync.queued();
      const lost = pendingLost.splice(0, pendingLost.length);
      if (merged + lost.length > 0) setRoom({ merge: { downMs: Date.now() - downSince, merged, lost } });
      downSince = null;
    }
    everJoined = true;
    synced = true;
    if (sync.flush()) void clearCollabQueue(queueKey);
    setRoom({ queuedCount: sync.queued(), queuedOps: sync.queuedOps() });
  };
  const binding: Partial<Binding> & { pongWaiters: (() => void)[] } = { pongWaiters: [], synced: () => synced };
  let hydrationDone = typeof indexedDB === "undefined";
  let deferredWelcome: Parameters<typeof sync.applyWelcome>[0] | null = null;
  const applyWelcomeFrame = (frame: Parameters<typeof sync.applyWelcome>[0]) => {
    const rep = sync.applyWelcome(frame, everJoined || sync.queued() > 0 ? { keepQueue: true } : {});
    pendingLost.push(...rep.unresolved);
    setRoom({ peers: rosterFrom(frame, clientId), queuedCount: sync.queued(), queuedOps: sync.queuedOps() });
    afterFirstFrame();
  };
  const client: CollabClient = createCollabClient(
    {
      url: socketUrl(s.base),
      room: planroomFileRoom(s.planroomId, fileId),
      clientId,
      token: s.ticket,
      tokenFor: () => session?.ticket ?? "",
      presence: docPresence(clientId, localDocId),
      presenceFor: () => docPresence(clientId, localDocId, binding.last),
      ...(identity() ? { identity: identity() } : {}),
      pingMs: 20_000,
    },
    r.transport,
    {
      onStateChange: (st) => {
        setRoom({ state: st });
        if (st.phase === "joined") flushAfterFirstFrame = true;
        else if (st.phase === "refused") {
          synced = false;
          void refreshPlanroom();
        } else {
          synced = false;
          if (everJoined && downSince === null && st.phase !== "idle") downSince = Date.now();
        }
      },
      onFrame: (frame) => {
        if (frame.t === "welcome") {
          if (!hydrationDone) {
            deferredWelcome = frame;
            return;
          }
          applyWelcomeFrame(frame);
          return;
        } else if (frame.t === "op") {
          const rep = sync.applyOps(frame);
          if (downSince !== null) pendingLost.push(...rep.lost);
        } else if (frame.t === "presence") {
          setRoom({ peers: rosterFrom(frame, clientId) });
        } else if (frame.t === "pong") {
          for (const w of binding.pongWaiters.splice(0)) w();
        } else if (frame.t === "roomState") {
          setRoom({ readOnly: frame.readOnly });
          void refreshPlanroom();
        } else if (frame.t === "error" && !frame.fatal) {
          setRoom({ refused: frame.message ?? frame.code });
          if (frame.code === "document_locked") void refreshPlanroom();
        }
        afterFirstFrame();
      },
    },
  );
  const presence = createPresenceSender((p) => client.send({ t: "presence", presence: p }), {
    setTimer: (fn, ms) => r.transport.setTimer(fn, ms),
    clearTimer: (h) => r.transport.clearTimer(h),
    now: () => Date.now(),
  });
  Object.assign(binding, { clientId, client, sync, stopSync: sync.start(), presence, queueKey });
  bindings.set(fileId, binding as Binding);
  void loadCollabQueue(queueKey)
    .then((persisted) => {
      if (bindings.get(fileId)?.sync !== sync) return;
      if (persisted?.ops.length) {
        sync.hydrateQueue(persisted.ops, persisted.lamport);
        setRoom({ queuedCount: sync.queued(), queuedOps: sync.queuedOps() });
      }
    })
    .finally(() => {
      hydrationDone = true;
      if (bindings.get(fileId)?.sync !== sync) return;
      if (deferredWelcome) {
        const w = deferredWelcome;
        deferredWelcome = null;
        applyWelcomeFrame(w);
      } else if (client.state().phase === "joined" && !flushAfterFirstFrame && sync.queued() > 0) {
        if (sync.flush()) void clearCollabQueue(queueKey);
        setRoom({ queuedCount: sync.queued(), queuedOps: sync.queuedOps() });
      }
    });
  /* Markups are by the person's Plan Room identity, not their app's signature. */
  if (identity()) setDocumentAuthor(localDocId, identity());
  client.connect();
}

/**
 * ⚠⚠ Send this person's queued markups on a file to its room, and wait until the server has
 * READ them — before a check-in under a whole-document lock (PLANROOM.md §10).
 *
 * "Read" is proved by a `pong`: the socket is ordered, so a pong answered AFTER the ops were
 * written means the server processed them first. A refusal of those ops (`document_locked`)
 * would have arrived before it too, and is reported. `ok: true, sent: 0` when the file is not
 * open here — nothing is queued, so nothing is owed.
 */
export async function flushFileRoom(fileId: string, timeoutMs = 10_000): Promise<{ ok: true; sent: number } | { ok: false; message: string }> {
  const b = bindings.get(fileId);
  if (!b) return { ok: true, sent: 0 };
  const deadline = Date.now() + timeoutMs;
  const wait = (ms: number) => new Promise<void>((res) => rt!.transport.setTimer(res, ms));
  /* ⚠ Not `phase === "joined"`: the queue is safe to send only once the join's first frame is
     applied (main `9c38b591`) — and the room flushes it itself at that moment. */
  while (!b.synced()) {
    if (Date.now() >= deadline) return { ok: false, message: "Your markups on this file could not reach the Plan Room — its connection is down. Check in when it reconnects, or they stay only on this computer." };
    await wait(250);
  }
  const queued = b.sync.queued();
  usePlanroomStore.setState((st) => (st.rooms[fileId] ? { rooms: { ...st.rooms, [fileId]: { ...st.rooms[fileId]!, refused: undefined } } } : st));
  if (!b.sync.flush()) return { ok: false, message: "Your markups on this file could not be sent. Try again." };
  const ponged = new Promise<boolean>((res) => {
    let done = false;
    let timer: unknown = null;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      if (timer !== null) rt?.transport.clearTimer(timer);
      res(ok);
    };
    b.pongWaiters.push(() => finish(true));
    timer = rt!.transport.setTimer(() => finish(false), Math.max(1, deadline - Date.now()));
  });
  b.client.send({ t: "ping" });
  if (!(await ponged)) return { ok: false, message: "The Plan Room did not confirm it received your markups. Try again." };
  const refused = usePlanroomStore.getState().rooms[fileId]?.refused;
  if (refused) return { ok: false, message: `The Plan Room refused your markups: ${refused}` };
  return { ok: true, sent: queued };
}

/**
 * Why a file's canvas is read-only for this person NOW, or null. The tree's check-out and the
 * room's `roomState` are two reports of one fact, and either makes it read-only.
 */
export function planroomReadOnly(s: Pick<PlanroomStoreState, "summary">, fileId: string, room: Pick<PlanroomRoomView, "readOnly">, me: string): { reason: string; message: string } | null {
  const file = s.summary?.files.find((f) => f.fileId === fileId);
  return fileReadOnlyBanner({ role: (s.summary?.role ?? "view") as PlanroomRole, me, checkout: file?.checkout ?? null, roomSaysLocked: room.readOnly });
}

/* Keep `readOnlyStore` in step: bound rooms by the lock and the role; copies always (superseded). */
let marked = new Set<string>();
usePlanroomStore.subscribe((s) => {
  const now = new Set<string>();
  const me = identity();
  for (const [fileId, room] of Object.entries(s.rooms)) {
    const ro = planroomReadOnly(s, fileId, room, me);
    setReadOnly(room.localDocId, ro);
    if (ro) now.add(room.localDocId);
  }
  for (const c of Object.values(s.copies)) {
    const file = s.summary?.files.find((f) => f.fileId === c.fileId);
    const current = file?.currentVersion ?? c.version;
    setReadOnly(c.localDocId, {
      reason: "superseded",
      message: c.version === current
        ? `This is a copy of v${c.version} of ${file?.name ?? "this file"}, opened to look at — open the file itself to mark it up.`
        : supersededBanner(file?.name ?? "this file", c.version, current),
    });
    now.add(c.localDocId);
  }
  for (const id of marked) if (!now.has(id)) setReadOnly(id, null);
  marked = now;
});

/** Close one file's room. ⚠ Presence, then minting, then the socket. The local document stays open. */
export function closePlanroomFile(fileId: string): void {
  const b = bindings.get(fileId);
  if (!b) return;
  b.presence.flush();
  b.presence.stop();
  b.stopSync();
  b.client.disconnect();
  bindings.delete(fileId);
  const local = usePlanroomStore.getState().rooms[fileId]?.localDocId;
  if (local) setDocumentAuthor(local, null);
  usePlanroomStore.setState((st) => {
    const { [fileId]: _gone, ...rooms } = st.rooms;
    return { rooms };
  });
}

/** Leave: every room, the renewal and the poll. Opened documents stay open, no longer bound. */
export function leavePlanroom(): void {
  const was = usePlanroomStore.getState().phase === "in";
  for (const fileId of [...bindings.keys()]) closePlanroomFile(fileId);
  control?.disconnect();
  control = null;
  if (renew !== null) rt?.clearInterval(renew);
  if (poll !== null) rt?.clearInterval(poll);
  renew = null;
  poll = null;
  session = null;
  planroomChatVisible = false;
  cache.clear();
  usePlanroomStore.setState({ ...EMPTY, phase: was ? "left" : "none" });
}

/** Where the pointer is, in one Plan Room file — for its presence channel. */
export function reportPlanroomPresence(fileId: string, p: Partial<Presence>): void {
  const b = bindings.get(fileId);
  if (!b) return;
  const local = usePlanroomStore.getState().rooms[fileId]?.localDocId;
  b.last = { ...b.last, ...p };
  if (local) b.presence.update(docPresence(b.clientId, local, b.last, p.cursor !== undefined));
  else b.presence.update({ ...presenceFor(b.clientId), ...b.last } as Presence);
}

/** Peers in the Plan Room file bound to `localDocId`, for the canvas cursor layer. */
export function planroomPeersFor(localDocId: string): Peer[] {
  for (const r of Object.values(usePlanroomStore.getState().rooms)) if (r.localDocId === localDocId) return r.peers;
  return [];
}

/** Report presence for whichever Plan Room file owns `localDocId`. */
export function reportPlanroomPresenceFor(localDocId: string, p: Partial<Presence>): void {
  for (const [fileId, r] of Object.entries(usePlanroomStore.getState().rooms)) {
    if (r.localDocId === localDocId) { reportPlanroomPresence(fileId, p); return; }
  }
}

/** Retry / flush queued edits across all bound Plan Room file rooms. */
export function retryPlanroomSync(): void {
  for (const [fileId, b] of bindings) {
    if (b.client.state().phase === "joined") {
      if (b.sync.flush() && b.sync.queued() === 0) void clearCollabQueue(b.queueKey);
    } else {
      b.client.retryNow();
    }
    usePlanroomStore.setState((st) => {
      const prev = st.rooms[fileId];
      return prev
        ? { rooms: { ...st.rooms, [fileId]: { ...prev, queuedCount: b.sync.queued(), queuedOps: b.sync.queuedOps() } } }
        : st;
    });
  }
}

/** Discard a single queued offline op for a Plan Room file. */
export function discardPlanroomQueuedOp(fileId: string, entityKey: string): boolean {
  const b = bindings.get(fileId);
  if (!b) return false;
  const ok = b.sync.discardOp(entityKey);
  if (ok && b.sync.queued() === 0) void clearCollabQueue(b.queueKey);
  return ok;
}

/** Clear all queued offline ops for a Plan Room file. */
export function clearPlanroomQueuedOps(fileId: string): void {
  const b = bindings.get(fileId);
  if (!b) return;
  b.sync.clearQueue();
  void clearCollabQueue(b.queueKey);
}

/** The session this module is using. `null` when not in one. */
export const currentPlanroomSession = (): PlanroomSession | null => session;

/** Update the recorded version of an open Plan Room file after in-place slip-sheet. */
export function updatePlanroomRoomVersion(fileId: string, version: number): void {
  usePlanroomStore.setState((st) => {
    const cur = st.rooms[fileId];
    if (!cur || cur.version === version) return st;
    return { rooms: { ...st.rooms, [fileId]: { ...cur, version } } };
  });
}

/** Resolve one Plan Room merge conflict: restore mine, keep both copies, or dismiss. */
export function resolvePlanroomLostEdit(fileId: string, key: string, action: "restore" | "dismiss" | "keepBoth"): void {
  const room = usePlanroomStore.getState().rooms[fileId];
  const item = room?.merge?.lost.find((l) => l.key === key);
  if (!room?.merge || !item) return;
  const b = bindings.get(fileId);
  if ((action === "restore" || action === "keepBoth") && b) {
    const scene = useSceneStore.getState().scenes[room.localDocId];
    if (scene) {
      const op = item.mine;
      if (op.kind === "put") {
        const m = op.markup as unknown as Markup;
        if (action === "keepBoth") {
          const copy: Markup = {
            ...m,
            id: newId(),
            comments: `${m.comments ? `${m.comments}\n` : ""}[Conflict copy]`,
          };
          useSceneStore.getState().setMarkups(room.localDocId, [...scene.markups, copy]);
        } else {
          const at = scene.markups.findIndex((x) => x.id === m.id);
          useSceneStore
            .getState()
            .setMarkups(room.localDocId, at === -1 ? [...scene.markups, m] : scene.markups.map((x, i) => (i === at ? m : x)));
        }
      } else if (op.kind === "delete" && action === "restore") {
        useSceneStore.getState().setMarkups(room.localDocId, scene.markups.filter((x) => x.id !== op.id));
      } else if (op.kind === "layers" && action === "restore") {
        useSceneStore.getState().setLayers(room.localDocId, op.layers as unknown as Layer[]);
      }
    }
  }
  usePlanroomStore.setState((st) => {
    const cur = st.rooms[fileId];
    if (!cur?.merge) return st;
    return {
      rooms: {
        ...st.rooms,
        [fileId]: { ...cur, merge: { ...cur.merge, lost: cur.merge.lost.filter((l) => l.key !== key) } },
      },
    };
  });
}

/** Dismiss a file's §63.15 merge report (the Plan Room shows it as the Huddles panel does). */
export function dismissPlanroomMerge(fileId: string): void {
  usePlanroomStore.setState((st) => {
    const cur = st.rooms[fileId];
    if (!cur?.merge) return st;
    const { merge: _gone, ...rest } = cur;
    return { rooms: { ...st.rooms, [fileId]: rest } };
  });
}

function newPlanroomChatId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `chat-${crypto.randomUUID().slice(0, 12)}`;
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function setPlanroomChatVisible(visible: boolean): void {
  planroomChatVisible = visible;
  if (visible && usePlanroomStore.getState().chatUnread > 0) {
    usePlanroomStore.setState({ chatUnread: 0 });
  }
}

export function markPlanroomChatRead(): void {
  if (usePlanroomStore.getState().chatUnread > 0) {
    usePlanroomStore.setState({ chatUnread: 0 });
  }
}

export async function sendPlanroomChat(
  body: string,
  opts?: { tagCurrentPage?: boolean; replyTo?: string },
): Promise<string | null> {
  const s = session;
  if (!s) return "Not in a Plan Room.";
  const trimmed = body.trim();
  if (!trimmed) return "Message cannot be empty.";
  let docRef: { docId: string; page?: number } | undefined;
  if (opts?.tagCurrentPage) {
    const ds = useDocumentsStore.getState();
    for (const [fileId, r] of Object.entries(usePlanroomStore.getState().rooms)) {
      if (r.localDocId === ds.activeDocId) {
        const page = ds.documents.find((d) => d.id === ds.activeDocId)?.currentPage;
        docRef = page !== undefined && Number.isInteger(page) && page >= 0 ? { docId: fileId, page } : { docId: fileId };
        break;
      }
    }
  }
  const r = await s.postChat({
    id: newPlanroomChatId(),
    body: trimmed,
    ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
    ...(docRef ?? {}),
  });
  if (!r.ok) {
    usePlanroomStore.setState({ chatError: r.message });
    return r.message;
  }
  usePlanroomStore.setState((st) => ({
    chat: mergeChatMessages(st.chat, [r.value]),
    chatSupported: true,
    chatError: null,
  }));
  return null;
}

export async function loadOlderPlanroomChat(): Promise<void> {
  const s = session;
  const st = usePlanroomStore.getState();
  if (!s || st.chatLoadingMore || !st.chatHasMore || st.chat.length === 0) return;
  const oldestAt = st.chat[0]!.at;
  usePlanroomStore.setState({ chatLoadingMore: true, chatError: null });
  const r = await s.listChat({ before: oldestAt, limit: 50 });
  if (session !== s) return;
  if (!r.ok) {
    usePlanroomStore.setState({ chatLoadingMore: false, chatError: r.message });
    return;
  }
  usePlanroomStore.setState((cur) => ({
    chat: mergeChatMessages(r.value.messages, cur.chat),
    chatLoadingMore: false,
    chatHasMore: r.value.hasMore,
  }));
}

export async function jumpToPlanroomChatRef(fileId: string, page?: number, markupId?: string): Promise<void> {
  const st = usePlanroomStore.getState();
  let room = st.rooms[fileId];
  if (!room) {
    if (!(await openPlanroomFile(fileId))) return;
    room = usePlanroomStore.getState().rooms[fileId];
    if (!room) return;
  }
  const ds = useDocumentsStore.getState();
  if (ds.activeDocId !== room.localDocId) ds.setActiveDoc(room.localDocId);
  if (page !== undefined && Number.isInteger(page) && page >= 0) {
    useDocumentsStore.getState().setCurrentPage(room.localDocId, page);
  }
  if (markupId) {
    const target = useSceneStore.getState().scenes[room.localDocId]?.markups.find((m) => m.id === markupId);
    if (target) {
      useSceneStore.getState().setSelection(room.localDocId, [markupId]);
      useDocumentsStore.getState().setCurrentPage(room.localDocId, target.page);
      revealOnPage({ docId: room.localDocId, page: target.page, rect: markupBounds(target), mode: "center" });
    }
  }
}

/* Push updated active page presence whenever the user switches tabs or sheets in a Plan Room. */
useDocumentsStore.subscribe((ds, prev) => {
  const active = ds.activeDocId;
  const page = ds.documents.find((d) => d.id === active)?.currentPage;
  const prevPage = prev.documents.find((d) => d.id === prev.activeDocId)?.currentPage;
  if (active === prev.activeDocId && page === prevPage) return;
  if (usePlanroomStore.getState().phase !== "in") return;
  reportPlanroomLooking();
});

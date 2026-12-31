/**
 * Being IN a Huddle — `docs/COLLAB_PLAN.md` H1.3, `spec.md` §63.3, §63.6.
 *
 * One Huddle at a time: its CONTROL room (`project:<huddleId>`, which carries no markups
 * and pushes this person's `huddleState`), and one DOCUMENT room per Huddle document the
 * person has opened (`doc:<huddleId>/<docId>`, markups as ever). §63.3: joining lands on
 * the document list; a document is fetched and bound only when the attendee opens it.
 *
 * ## ⚠⚠ Three things a Huddle needs that a single collaboration room did not
 *
 * 1. **Tickets expire; sessions do not.** A ticket lives ten minutes. Every socket reads
 *    its token at each handshake (`CollabOptions.tokenFor`), and this module renews the
 *    ticket on a timer well inside that window — so a reconnect an hour in sends a live
 *    ticket, instead of a dead one that the server refuses TERMINALLY.
 * 2. **A role can rise under an open connection.** The server re-resolves a role on every
 *    write, so a DEMOTION needs nothing here. A PROMOTION does: a connection's write flag
 *    is fixed at its handshake, so a document room that joined as View keeps answering
 *    "read-only" after the person becomes Markup. When `huddleState.role` rises, the
 *    document rooms reconnect (servers `CLIENT_INTEGRATION.md` §5.3).
 * 3. **N rooms, one store.** `useCollabSession.ts`'s single-room lift is the model, and
 *    its reason holds double here: the panel, the canvas and the document list must all
 *    read ONE session. ⚠ That module is left as it is — it serves the rooms list, which
 *    H1.9 replaces with the Huddles panel; until then the two coexist and never share a
 *    socket.
 *
 * ⚠ A read-only room (`roomState`) is RECORDED here and ENFORCED by the server; making the
 * tools refuse locally is the read-only banner's job (H1.4). Until then, an edit made in a
 * read-only room is refused by the server and stays local.
 */

import { create } from "zustand";
import { bus } from "../ipc/bus";
import { createCollabClient, webSocketTransport, type CollabClient, type CollabState, type CollabTransport } from "../ipc/collabClient";
import { clearCollabQueue, loadCollabQueue, saveCollabQueue } from "../ipc/collabQueueStore";
import { animationFrames, createCollabSync, sceneStoreBridge, type CollabSync, type FrameScheduler, type LostEdit, type SceneBridge } from "../ipc/collabSync";
import { createPresenceSender, rosterFrom, type Peer, type PresenceSender } from "../ipc/collabPresence";
import type { MarkupOp, Presence } from "../ipc/collabProtocol";
import { sha256Hex, type HuddleSession } from "../ipc/huddleClient";
import { docRegistry } from "../engine/documents/registry";
import { revealOnPage } from "../engine/viewport/revealOnPage";
import { findLocalCopy, heldCopies, type OpenCandidate } from "./huddles/localCopy";
import { diskCopies } from "./huddles/diskCopies";
import { markupBounds, newId, type Markup } from "../engine/scene/markup";
import type { Layer } from "../engine/scene/layer";
import { useSceneStore } from "../state/sceneStore";
import { useSettingsStore } from "../state/settingsStore";
import { useDocumentsStore } from "../state/documentsStore";
import { useAppStore } from "../state/store";
import { hostOf, noteHuddle, othersIn } from "./huddles/huddlesModel";
import {
  HUDDLE_ROLES,
  huddleControlRoom,
  huddleDocumentRoom,
  type ChatMessage,
  type HuddleRole,
  type HuddleStateFrame,
  type PresenterViewport,
  type RoomReadOnlyReason,
} from "../ipc/huddleProtocol";
import { colorForClient } from "./useCollabSession";
import { setReadOnly } from "../state/readOnlyStore";
import { setDocumentAuthor } from "../state/authorStore";
import { readOnlyBanner } from "./huddles/huddlesModel";

/** Renew the ticket this often — well inside its ten minutes, with room for a slow reply. */
export const TICKET_RENEW_MS = 6 * 60_000;

export interface HuddleRoomView {
  /** The id of the local document this room is bound to (`documentsStore`). */
  localDocId: string;
  state: CollabState;
  readOnly: boolean;
  reason?: RoomReadOnlyReason;
  peers: Peer[];
  /** Count of locally queued markups waiting for reconnect/delivery. */
  queuedCount?: number;
  /** Snapshot of queued ops waiting for delivery. */
  queuedOps?: MarkupOp[];
  /** §63.15 — what happened to my queued edits over the last disconnection, until dismissed. */
  merge?: MergeReport;
  /**
   * §63.5 — opened from a copy this computer already held, NOT downloaded: `open` = a
   * document open in the app, `held` = one downloaded or uploaded earlier this session.
   * Absent = it was downloaded.
   */
  reused?: "open" | "held" | "disk";
}

/**
 * §63.15's honest report: *"You were disconnected for 4 minutes. 17 of your markups were
 * merged; 2 lost to a later change by <name> and are listed."*
 */
export interface MergeReport {
  downMs: number;
  /** My queued changes that were sent after the reconnect. */
  merged: number;
  /** Lost to a later change (with who), or not checkable against a snapshot — listed. */
  lost: LostEdit[];
}

export interface HuddleStoreState {
  /** `none` until entered; `left` after leaving (so a surface can say so). */
  phase: "none" | "in" | "left";
  huddleId: string | null;
  /** This person's view of the Huddle, from the control room. `null` until the first frame. */
  huddle: HuddleStateFrame | null;
  control: CollabState;
  /** Document rooms this person has open, by the Huddle's docId. */
  rooms: Record<string, HuddleRoomView>;
  /** Documents being fetched, or whose fetch failed (with the words to show). */
  opening: Record<string, { phase: "downloading"; fraction?: number; loaded?: number; total?: number | null } | { phase: "failed"; message: string }>;
  /** The last thing that went wrong at the Huddle level — a renewal refused, say. */
  problem: string | null;
  /** §63.14 — am I following the presenter; and why I stopped, when it was not my choice to say. */
  following: boolean;
  followNote: string | null;
  /** Live chat messages in the Huddle control room, sorted chronologically. */
  chat: ChatMessage[];
  chatSupported: boolean;
  chatLoading: boolean;
  chatHasMore: boolean;
  chatLoadingMore: boolean;
  chatError: string | null;
  chatUnread: number;
  selfIdentity: string;
}

const EMPTY: HuddleStoreState = {
  phase: "none",
  huddleId: null,
  huddle: null,
  control: { phase: "idle" },
  rooms: {},
  opening: {},
  problem: null,
  following: false,
  followNote: null,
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

export const useHuddleStore = create<HuddleStoreState>(() => ({ ...EMPTY }));

/** Everything this module touches outside itself, injected so it runs under `node --test`. */
export interface HuddleRuntime {
  transport: CollabTransport;
  bridge: SceneBridge;
  frames: FrameScheduler;
  /** Open a PDF as a local document; resolves to its id, or null if it did not open. */
  openPdf: (name: string, bytes: Uint8Array) => Promise<string | null>;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (h: unknown) => void;
  newClientId: () => string;
  /**
   * Remember what was just learned about the Huddle — its state and round, a document's
   * content hash (§63.10's carry-back offer matches copies by it). Optional: tests omit it.
   */
  note?: (huddleId: string, patch: { state?: string; round?: number; purgeAt?: number | null; doc?: { docId: string; name: string; sha256: string }; here?: { count: number; at: number }; host?: string }) => void;
  /**
   * §63.5 — the documents open in the app, as candidates for "already has it with the same
   * content". Optional: tests omit it, and then only held copies are considered.
   */
  openCopies?: () => OpenCandidate[];
  /** §63.5 — hashes My Huddles remembers for a Huddle document (it records one on every fetch and upload). */
  knownHashes?: (huddleId: string, docId: string) => string[];
}

const defaultRuntime = (): HuddleRuntime => ({
  transport: webSocketTransport(),
  bridge: sceneStoreBridge(),
  frames: animationFrames(),
  openPdf: (name, bytes) => new Promise((resolve) => {
    const copy = bytes.slice().buffer as ArrayBuffer;
    bus.emit("document:openBytes", { name, bytes: copy, onOpened: resolve });
  }),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  note: (huddleId, patch) => useSettingsStore.getState().update((st) => ({ ...st, collab: noteHuddle(st.collab, huddleId, patch) })),
  openCopies: () =>
    useDocumentsStore.getState().documents.flatMap((d) => {
      const bytes = docRegistry.get(d.id)?.pdfBytes;
      return bytes ? [{ name: d.name, size: bytes.byteLength, bytes: () => new Uint8Array(bytes) }] : [];
    }),
  knownHashes: (huddleId, docId) =>
    (useSettingsStore.getState().settings.collab.huddles.find((h) => h.huddleId === huddleId)?.docs ?? [])
      .filter((d) => d.docId === docId).map((d) => d.sha256),
  newClientId: () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? `huddle-${crypto.randomUUID().slice(0, 8)}` : `huddle-${Math.random().toString(36).slice(2, 10)}`),
});

/** The socket URL for a server's HTTP base. */
export const socketUrl = (base: string): string => base.replace(/^http(s?):\/\//i, (_m, s: string) => `ws${s}://`);

const RANK = Object.fromEntries(HUDDLE_ROLES.map((r, i) => [r, i])) as Record<HuddleRole, number>;

interface Binding {
  clientId: string;
  client: CollabClient;
  sync: CollabSync;
  stopSync: () => void;
  presence: PresenceSender;
  queueKey: string;
  /** The canvas's last pointer/selection report for this document, minus its page (§63.5). */
  last?: Partial<Presence>;
}

let rt: HuddleRuntime | null = null;
let session: HuddleSession | null = null;
let control: CollabClient | null = null;
let renew: unknown = null;
let identity = "";
let lastRole: HuddleRole | null = null;
let controlRetries = 0;
let chatVisible = false;
/** The "others here" count last noted for My Huddles — so a frame notes only a change. */
let lastHere: number | null = null;
const bindings = new Map<string, Binding>();

const presenceFor = (clientId: string): Presence => ({ name: identity || "Anonymous", color: colorForClient(clientId) }) as Presence;

/**
 * §63.5 "what they are looking at" — the page a Huddle document's room is told: the
 * document's current page when it is the one in FRONT of this person, and no page at all
 * otherwise. ⚠ The server reads "has a page" as "is looking at it", so a document merely
 * open in a background tab must say no page — or everybody would appear to be looking at
 * everything they ever opened.
 */
function lookingPage(localDocId: string): number | undefined {
  const ds = useDocumentsStore.getState();
  if (ds.activeDocId !== localDocId) return undefined;
  return ds.documents.find((d) => d.id === localDocId)?.currentPage;
}
/**
 * ⚠⚠ ONE function builds every Huddle presence frame, whoever sends it — the canvas's
 * pointer reports (§63.6 cursors), this module's page watch, and each handshake.
 * - A document BEHIND another carries neither a page (§63.5: not looking at it) nor a
 *   pointer (a cursor left on a document nobody is looking at is a ghost on everyone
 *   else's screen) — whatever the canvas last said.
 * - A POINTER report on the document in front keeps the canvas's page: in continuous
 *   scroll that is the sheet UNDER THE POINTER, which can differ from the document's
 *   current page, and a cursor drawn against the wrong sheet lands in the wrong place.
 * - A PAGE CHANGE (or a handshake) sends the document's current page and the selection,
 *   and drops the pointer — it was on a sheet this person has moved away from; their next
 *   move puts it back.
 */
function docPresence(clientId: string, localDocId: string, last?: Partial<Presence>, pointer = false): Presence {
  const page = lookingPage(localDocId);
  if (page === undefined) return presenceFor(clientId);
  if (pointer && last) return { ...presenceFor(clientId), ...last, page: last.page ?? page } as Presence;
  return { ...presenceFor(clientId), ...(last?.selection ? { selection: last.selection } : {}), page } as Presence;
}
/** Tell every bound document room where this person is looking now. The sender drops a no-change. */
function reportLooking(): void {
  const rooms = useHuddleStore.getState().rooms;
  for (const [docId, b] of bindings) {
    const local = rooms[docId]?.localDocId;
    if (local) b.presence.update(docPresence(b.clientId, local, b.last));
  }
}

/**
 * Enter a Huddle that `session` has joined. Opens the control room at once; documents
 * open one by one through {@link openHuddleDocument}.
 */
export function enterHuddle(joined: HuddleSession, who: string, runtime: HuddleRuntime = defaultRuntime()): void {
  leaveHuddle();
  rt = runtime;
  session = joined;
  identity = who.trim();
  lastRole = joined.lastJoin.role;
  controlRetries = 0;
  lastHere = null;
  chatVisible = false;
  const clientId = rt.newClientId();
  const huddleId = joined.huddleId;
  useHuddleStore.setState({ ...EMPTY, phase: "in", huddleId, selfIdentity: identity, chatLoading: true });
  void joined.listChat({ limit: 50 }).then((r) => {
    if (session !== joined) return;
    if (r.ok) {
      useHuddleStore.setState((st) => ({
        chat: mergeChatMessages(st.chat, r.value.messages),
        chatSupported: true,
        chatLoading: false,
        chatHasMore: r.value.hasMore,
        chatError: null,
      }));
    } else if (r.status === 404) {
      useHuddleStore.setState({ chatSupported: false, chatLoading: false, chatHasMore: false, chatError: null });
    } else {
      useHuddleStore.setState({ chatLoading: false, chatError: r.message });
    }
  });

  control = createCollabClient(
    {
      url: socketUrl(joined.base),
      room: huddleControlRoom(huddleId),
      clientId,
      token: joined.ticket,
      tokenFor: () => session?.ticket ?? "",
      presence: presenceFor(clientId),
      ...(identity ? { identity } : {}),
      pingMs: 20_000,
    },
    rt.transport,
    {
      onStateChange: (st) => {
        useHuddleStore.setState({ control: st });
        /* ⚠ The host deleted it: every room is closed by the server, fatally. Leave, and
           SAY so — a panel that just went blank reads as a crash. */
        if (st.phase === "refused" && st.code === "huddle_purged") {
          queueMicrotask(() => {
            leaveHuddle();
            useHuddleStore.setState({ problem: "This Huddle was deleted by its host." });
          });
        } else if (st.phase === "refused") {
          /* ⚠⚠ Any OTHER fatal refusal of the control room — a removal from the list, a
             switch to invitation-only, a demotion to no role — arrives as a bare
             `unauthorized`. Ask the server WHY by joining again: refused → leave and say
             its reason; admitted (a stale ticket, a race) → reconnect. Guessing from the
             code alone would either strand a removed person on a dead panel or throw out
             someone whose ticket merely aged. */
          const was = session;
          void was?.rejoin().then((r) => {
            if (session !== was) return;
            /* ⚠ At most twice without a huddleState in between: a server that admits the
               join but refuses the room every time must not become a reconnect loop. */
            if (r.ok && controlRetries++ < 2) { control?.connect(); return; }
            leaveHuddle();
            useHuddleStore.setState({ problem: r.ok ? `The Huddle's server refused this computer: ${st.message ?? st.code}.` : `You are no longer in this Huddle. ${r.message}` });
          });
        }
      },
      onFrame: (frame) => {
        if (frame.t === "chatMessage") {
          let shouldNotify = false;
          useHuddleStore.setState((st) => {
            const already = st.chat.some((m) => m.id === frame.message.id);
            const fromSelf = !!identity && (frame.message.sender === identity || frame.message.senderName === identity);
            const bumpUnread = !already && !chatVisible && !fromSelf ? 1 : 0;
            if (bumpUnread) shouldNotify = true;
            return {
              chat: mergeChatMessages(st.chat, [frame.message]),
              chatSupported: true,
              chatError: null,
              ...(bumpUnread ? { chatUnread: st.chatUnread + bumpUnread } : {}),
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
                  kind: "huddle",
                  replyToId: frame.message.id,
                  senderName: who,
                  placeholder: "Quick reply to Huddle…",
                },
              });
            });
          }
          return;
        }
        if (frame.t !== "huddleState") return;
        const was = useHuddleStore.getState().huddle?.presenter;
        useHuddleStore.setState({ huddle: frame });
        controlRetries = 0;
        onPresenterFrame(was, frame.presenter);
        /* §63.5 — who else is here, remembered for My Huddles. ⚠ Only when the COUNT changes:
           frames arrive up to twice a second while markups move, and each note is a settings
           write. Leaving records the final count with the time (`leaveHuddle`). */
        const others = othersIn(frame.attendees, identity);
        /* §63.5 "the host" — the frame's own word, or the connected Host on an older server.
           `noteHuddle` writes nothing when it is unchanged, and never clears a known one. */
        const host = hostOf(frame);
        rt?.note?.(frame.huddleId, { state: frame.state, round: frame.round, purgeAt: frame.purgeAt ?? null, ...(others !== lastHere ? { here: { count: others, at: Date.now() } } : {}), ...(host ? { host } : {}) });
        lastHere = others;
        const rose = lastRole !== null && RANK[frame.role] > RANK[lastRole];
        lastRole = frame.role;
        /* ⚠ A promotion: every document room joined under the lower role still carries
           its handshake-time read-only flag. Reconnect them — the server re-resolves the
           role at admission, so any live ticket (`tokenFor`) comes back at the new one. */
        if (rose) for (const b of bindings.values()) { b.client.disconnect(); b.client.connect(); }
      },
    },
  );
  control.connect();

  renew = rt.setInterval(() => {
    void session?.rejoin().then((r) => {
      if (!r.ok) useHuddleStore.setState({ problem: r.message });
    });
  }, TICKET_RENEW_MS);
}

/**
 * Open one of the Huddle's documents: fetch its PDF, open it locally, and bind its room.
 * ⚠ A failed fetch is recorded against THAT document and nothing is bound — the others
 * are untouched, and opening it again retries (§63.2's per-document rule, from the other
 * side).
 */
export async function openHuddleDocument(docId: string, name: string): Promise<boolean> {
  if (!session || !rt) return false;
  if (bindings.has(docId)) return true;
  const s = session;
  const r = rt;
  useHuddleStore.setState((st) => ({ opening: { ...st.opening, [docId]: { phase: "downloading" } } }));
  /*
   * §63.5 — "a document the user already has … with the same content is used as-is rather
   * than re-downloaded." A copy in hand is OFFERED to the server by its hash; the server
   * answers 304 only if that is the document it holds NOW. See `huddles/localCopy.ts`.
   */
  const summary = s.lastJoin.documents.find((d) => d.docId === docId);
  const hints = [...new Set([summary?.pdfHash, ...(r.knownHashes?.(s.huddleId, docId) ?? [])].filter((h): h is string => !!h))];
  const local = await findLocalCopy(hints, { name, ...(summary ? { size: summary.bytes } : {}) }, heldCopies, r.openCopies?.() ?? [], sha256Hex, diskCopies);
  if (session !== s) return false; // left while a candidate was being hashed
  const got = await s.fetchDocument(docId, local?.sha256, (fraction, loaded, total) => {
    if (session !== s) return;
    useHuddleStore.setState((st) => {
      const cur = st.opening[docId];
      if (!cur || cur.phase !== "downloading") return st;
      return { opening: { ...st.opening, [docId]: { phase: "downloading", fraction, loaded, total } } };
    });
  });
  if (!got.ok || (got.value.status === "unchanged" && !local)) {
    const message = got.ok ? "The server said this document is unchanged, but there is no copy here." : got.message;
    useHuddleStore.setState((st) => ({ opening: { ...st.opening, [docId]: { phase: "failed", message } } }));
    return false;
  }
  /* ⚠ `unchanged` with a copy in hand: the server has confirmed these exact bytes. Anything
     else and the server's document is used — the candidate was a guess and is dropped. */
  const reused = got.value.status === "unchanged" ? local!.from : undefined;
  const pdf = got.value.status === "unchanged" ? local!.pdf : got.value.pdf;
  const sha256 = got.value.status === "unchanged" ? local!.sha256 : got.value.sha256;
  heldCopies.put(sha256, pdf);
  // Kept across restarts too (owner, 2026-10-03). Best effort: never awaited into the open.
  void diskCopies.put(sha256, pdf);
  r.note?.(s.huddleId, { doc: { docId, name, sha256 } });
  const localDocId = await r.openPdf(name, pdf);
  if (session !== s) return false; // left while it was downloading
  if (!localDocId) {
    useHuddleStore.setState((st) => ({ opening: { ...st.opening, [docId]: { phase: "failed", message: `${name} could not be opened.` } } }));
    return false;
  }
  bindRoom(docId, localDocId);
  useHuddleStore.setState((st) => {
    const { [docId]: _done, ...opening } = st.opening;
    const room = st.rooms[docId];
    return { opening, ...(reused && room ? { rooms: { ...st.rooms, [docId]: { ...room, reused } } } : {}) };
  });
  return true;
}

function bindRoom(docId: string, localDocId: string): void {
  const r = rt!;
  const s = session!;
  const clientId = r.newClientId();
  const setRoom = (patch: Partial<HuddleRoomView>) =>
    useHuddleStore.setState((st) => {
      const prev = st.rooms[docId] ?? { localDocId, state: { phase: "idle" } as CollabState, readOnly: false, peers: [] };
      return { rooms: { ...st.rooms, [docId]: { ...prev, ...patch } } };
    });
  setRoom({});

  /* ⚠ The wire's document id is the HUDDLE's docId, never the local per-open id —
     `useCollabSession.ts` records the two-client failure that mixing them caused. */
  /* ⚠ The stamp's author carries the person's Huddle identity (then this client), so §63.15's
     report can say WHO a lost edit lost to; the client id keeps two tabs of one person apart. */
  const queueKey = `huddle:${s.huddleId}:${docId}`;
  const sync = createCollabSync(
    {
      docId: localDocId,
      roomDocId: docId,
      clientId,
      ...(identity ? { author: `${identity}#${clientId}` } : {}),
      onQueueChange: (ops, lamport) => {
        setRoom({ queuedCount: ops.length, queuedOps: ops });
        void saveCollabQueue(queueKey, ops, lamport, client.clock());
      },
    },
    r.bridge,
    r.frames,
    (ops) => client.send({ t: "op", ops }),
  );
  /* §63.15 — the reconnect's bookkeeping. */
  let everJoined = false;
  let downSince: number | null = null;
  let flushAfterFirstFrame = false;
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
    if (sync.flush()) void clearCollabQueue(queueKey);
    setRoom({ queuedCount: sync.queued(), queuedOps: sync.queuedOps() });
  };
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
      room: huddleDocumentRoom(s.huddleId, docId),
      clientId,
      token: s.ticket,
      tokenFor: () => session?.ticket ?? "",
      presence: presenceFor(clientId),
      /* §63.5 — every handshake says where this person is NOW, a reconnect included. */
      presenceFor: () => docPresence(clientId, localDocId, bindings.get(docId)?.last),
      ...(identity ? { identity } : {}),
      pingMs: 20_000,
    },
    r.transport,
    {
      onStateChange: (st) => {
        setRoom({ state: st });
        if (st.phase === "joined") flushAfterFirstFrame = true;
        else if (everJoined && downSince === null && st.phase !== "idle") downSince = Date.now();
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
          const peers = rosterFrom(frame, clientId);
          setRoom({ peers });
          followPresenterCursor(docId, localDocId, peers);
        } else if (frame.t === "roomState") {
          setRoom(frame.readOnly ? { readOnly: true, ...(frame.reason ? { reason: frame.reason } : {}) } : { readOnly: false, reason: undefined });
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
  bindings.set(docId, { clientId, client, sync, stopSync: sync.start(), presence, queueKey });
  void loadCollabQueue(queueKey)
    .then((persisted) => {
      if (bindings.get(docId)?.sync !== sync) return;
      if (persisted?.ops.length) {
        sync.hydrateQueue(persisted.ops, persisted.lamport);
        setRoom({ queuedCount: sync.queued(), queuedOps: sync.queuedOps() });
      }
    })
    .finally(() => {
      hydrationDone = true;
      if (bindings.get(docId)?.sync !== sync) return;
      if (deferredWelcome) {
        const w = deferredWelcome;
        deferredWelcome = null;
        applyWelcomeFrame(w);
      } else if (client.state().phase === "joined" && !flushAfterFirstFrame && sync.queued() > 0) {
        if (sync.flush()) void clearCollabQueue(queueKey);
        setRoom({ queuedCount: sync.queued(), queuedOps: sync.queuedOps() });
      }
    });
  /* ⚠ Markups made in this document are by the person's HUDDLE identity, not their app's
     signature — or the round's report cannot say who said what (`state/authorStore.ts`). */
  if (identity) setDocumentAuthor(localDocId, identity);
  client.connect();
}

/**
 * Why a bound room is read-only NOW, or null — the Huddle's state first (a frozen Huddle's
 * open document is still frozen), then the document's status, then the person's role.
 */
export function roomReadOnly(huddle: HuddleStateFrame | null, room: HuddleRoomView): { reason: string; message: string } | null {
  const host = huddle?.attendees.find((a) => a.role === "host")?.name;
  const reason =
    huddle && (huddle.state === "finishing" || huddle.state === "finished") ? huddle.state
    : room.readOnly ? (room.reason ?? "locked")
    : huddle?.role === "view" ? "view"
    : null;
  return reason ? { reason, message: readOnlyBanner(reason, host) } : null;
}

/* Keep `readOnlyStore` in step with every bound room — it is what the tools and the command
   history consult. ⚠ Cleared when a room closes, or a document stays frozen after leaving. */
let marked = new Set<string>();
useHuddleStore.subscribe((s) => {
  const now = new Set<string>();
  for (const room of Object.values(s.rooms)) {
    const ro = roomReadOnly(s.huddle, room);
    setReadOnly(room.localDocId, ro);
    if (ro) now.add(room.localDocId);
  }
  for (const id of marked) if (!now.has(id)) setReadOnly(id, null);
  marked = now;
});

/** Close one Huddle document's room. ⚠ Presence first, then minting, then the socket —
 *  `disconnectCollab`'s order, for its reason. The local document stays open. */
export function closeHuddleDocument(docId: string): void {
  const b = bindings.get(docId);
  if (!b) return;
  b.presence.flush();
  b.presence.stop();
  b.stopSync();
  b.client.disconnect();
  bindings.delete(docId);
  const local = useHuddleStore.getState().rooms[docId]?.localDocId;
  if (local) setDocumentAuthor(local, null);
  useHuddleStore.setState((st) => {
    const { [docId]: _gone, ...rooms } = st.rooms;
    return { rooms };
  });
}

/** Leave the Huddle: every document room, the control room, and the renewal. */
export function leaveHuddle(): void {
  const was = useHuddleStore.getState().phase === "in";
  /* §63.5 — My Huddles' "when you last looked" is NOW: record who was here as this person leaves. */
  const last = useHuddleStore.getState().huddle;
  if (was && last) rt?.note?.(last.huddleId, { here: { count: othersIn(last.attendees, identity), at: Date.now() } });
  if (postTimer !== null) clearTimeout(postTimer);
  postTimer = null;
  lastPosted = null;
  expected = null;
  for (const docId of [...bindings.keys()]) closeHuddleDocument(docId);
  control?.disconnect();
  control = null;
  if (renew !== null) rt?.clearInterval(renew);
  renew = null;
  session = null;
  lastRole = null;
  chatVisible = false;
  useHuddleStore.setState({ ...EMPTY, phase: was ? "left" : "none" });
}

/**
 * The people in the Huddle room bound to this LOCAL document — for the canvas's cursor
 * layer. ⚠ Keyed by the local id because that is what a canvas knows; empty when the
 * document is not a Huddle document.
 */
export function huddlePeersFor(localDocId: string): Peer[] {
  for (const r of Object.values(useHuddleStore.getState().rooms)) if (r.localDocId === localDocId) return r.peers;
  return [];
}

/**
 * Report presence into the Huddle room bound to this LOCAL document, if there is one —
 * the canvas's pointer and selection, so the others see where this person is (§63.6).
 * ⚠ A no-op for any other document; throttling is the room's presence sender's job.
 */
export function reportPresenceFor(localDocId: string, p: Partial<Presence>): void {
  for (const [docId, r] of Object.entries(useHuddleStore.getState().rooms)) {
    if (r.localDocId === localDocId) { reportHuddlePresence(docId, p); return; }
  }
}

/** Where the pointer is, in one Huddle document — for its presence channel. */
export function reportHuddlePresence(docId: string, p: Partial<Presence>): void {
  const b = bindings.get(docId);
  if (!b) return;
  const prev = b.last;
  const pageChanged = p.page !== undefined && prev?.page !== undefined && p.page !== prev.page;
  /* Preserve active selection on pointer moves, but drop stale cursor on page turn. */
  const merged: Partial<Presence> = {
    ...(pageChanged ? {} : prev?.cursor ? { cursor: prev.cursor } : {}),
    ...(prev?.selection ? { selection: prev.selection } : {}),
    ...p,
  };
  b.last = merged;
  const local = useHuddleStore.getState().rooms[docId]?.localDocId;
  b.presence.update(local ? docPresence(b.clientId, local, merged, true) : ({ ...presenceFor(b.clientId), ...merged } as Presence));
}

/** The session this module is using — for the panel's host actions. `null` when not in one. */
export const currentHuddleSession = (): HuddleSession | null => session;

/**
 * §63.15 — act on one listed edit: RESTORE mine (a fresh local edit, so it is minted with a
 * new stamp and wins — the person asserting intent, like "Add to room"), or just drop it
 * from the list. The report goes when its list is empty and the person dismisses it.
 */
export function resolveLostEdit(docId: string, key: string, action: "restore" | "dismiss" | "keepBoth"): void {
  const room = useHuddleStore.getState().rooms[docId];
  const item = room?.merge?.lost.find((l) => l.key === key);
  if (!room?.merge || !item) return;
  if ((action === "restore" || action === "keepBoth") && rt) {
    const scene = rt.bridge.read(room.localDocId);
    const op = item.mine;
    if (op.kind === "put") {
      const m = op.markup as unknown as Markup;
      if (action === "keepBoth") {
        const copy: Markup = {
          ...m,
          id: newId(),
          comments: `${m.comments ? `${m.comments}\n` : ""}[Conflict copy]`,
        };
        rt.bridge.setMarkups(room.localDocId, [...scene.markups, copy]);
      } else {
        const at = scene.markups.findIndex((x) => x.id === m.id);
        rt.bridge.setMarkups(room.localDocId, at === -1 ? [...scene.markups, m] : scene.markups.map((x, i) => (i === at ? m : x)));
      }
    } else if (op.kind === "delete" && action === "restore") {
      rt.bridge.setMarkups(room.localDocId, scene.markups.filter((x) => x.id !== op.id));
    } else if (op.kind === "layers" && action === "restore") {
      rt.bridge.setLayers(room.localDocId, op.layers as unknown as Layer[]);
    }
  }
  useHuddleStore.setState((st) => {
    const cur = st.rooms[docId];
    if (!cur?.merge) return st;
    return { rooms: { ...st.rooms, [docId]: { ...cur, merge: { ...cur.merge, lost: cur.merge.lost.filter((l) => l.key !== key) } } } };
  });
}

/** Dismiss a document's merge report. */
export function dismissMergeReport(docId: string): void {
  useHuddleStore.setState((st) => {
    const cur = st.rooms[docId];
    if (!cur?.merge) return st;
    const { merge: _gone, ...rest } = cur;
    return { rooms: { ...st.rooms, [docId]: rest } };
  });
}

/* ── §63.14 presenter mode ──────────────────────────────────────────────────────
 * "Follow the presenter is one toggle. Following moves your view when theirs does; any
 * page change of your own stops following and says so, and one click resumes." 0.7.3
 * follows the PAGE; zoom and position are 0.7.5. ⚠ Following is never forced: the server
 * only counts it, and it is this client that moves — and only this person's view. */

type PresenterFact = HuddleStateFrame["presenter"];
/** Where a follow move put us — changes that match it are ours, not the person's. */
let expected: { localDocId: string; page: number; until: number } | null = null;
let postTimer: ReturnType<typeof setTimeout> | null = null;
let lastPosted: string | null = null;
/** ⚠ A follow move is several store writes, and the canvas may re-settle the page just after
 *  it: inside this window a mismatch is RE-APPLIED, never read as the person moving. */
const SETTLE_MS = 1200;

const me = (): string => session?.identity ?? "";
const roomOfLocal = (localDocId: string | null): string | null => {
  if (!localDocId) return null;
  for (const [docId, r] of Object.entries(useHuddleStore.getState().rooms)) if (r.localDocId === localDocId) return docId;
  return null;
};

function onPresenterFrame(was: PresenterFact, now: PresenterFact): void {
  const st = useHuddleStore.getState();
  if (st.following) {
    if (!now) useHuddleStore.setState({ following: false, followNote: `${was?.name ?? "The presenter"} stopped presenting.` });
    else if (was && was.name !== now.name) useHuddleStore.setState({ following: false, followNote: `${now.name} is presenting now — follow them if you want to.` });
    else void goToPresenter();
  }
  /* Just became the presenter: say where I am straight away. */
  if (now && now.name === me() && was?.name !== me()) { lastPosted = null; postPosition(); }
}

let lastCursorFollowAt = 0;
let lastCursorFollowPt: { x: number; y: number } | null = null;

function followPresenterCursor(docId: string, localDocId: string, peers: readonly Peer[], force = false): void {
  const st = useHuddleStore.getState();
  const p = st.huddle?.presenter;
  if (!st.following || moving || !p || p.docId !== docId) return;
  if (useDocumentsStore.getState().activeDocId !== localDocId) return;
  const peer = peers.find((x) => x.name === p.name && x.cursor);
  if (!peer?.cursor) return;
  const targetPage = peer.page ?? p.page ?? 0;
  if (p.page !== undefined && targetPage !== p.page) return;
  const now = Date.now();
  if (!force) {
    if (now - lastCursorFollowAt < 250) return;
    if (
      lastCursorFollowPt &&
      Math.hypot(peer.cursor.x - lastCursorFollowPt.x, peer.cursor.y - lastCursorFollowPt.y) < 24
    ) {
      return;
    }
  }
  lastCursorFollowAt = now;
  lastCursorFollowPt = { ...peer.cursor };
  expected = { localDocId, page: targetPage, until: now + 600 };
  revealOnPage({
    docId: localDocId,
    page: targetPage,
    rect: {
      minX: peer.cursor.x - 40,
      minY: peer.cursor.y - 40,
      maxX: peer.cursor.x + 40,
      maxY: peer.cursor.y + 40,
    },
    mode: "center",
  });
}

/** Force reconnect / flush queued edits across Huddle control and document rooms. */
export function retryHuddleSync(): void {
  control?.retryNow();
  for (const [docId, b] of bindings) {
    if (b.client.state().phase === "joined") {
      if (b.sync.flush() && b.sync.queued() === 0) void clearCollabQueue(b.queueKey);
    } else {
      b.client.retryNow();
    }
    const localDocId = useHuddleStore.getState().rooms[docId]?.localDocId;
    if (localDocId) {
      useHuddleStore.setState((st) => {
        const prev = st.rooms[docId];
        return prev
          ? { rooms: { ...st.rooms, [docId]: { ...prev, queuedCount: b.sync.queued(), queuedOps: b.sync.queuedOps() } } }
          : st;
      });
    }
  }
}

/** Discard a single queued offline op for a Huddle document. */
export function discardHuddleQueuedOp(docId: string, entityKey: string): boolean {
  const b = bindings.get(docId);
  if (!b) return false;
  const ok = b.sync.discardOp(entityKey);
  if (ok && b.sync.queued() === 0) void clearCollabQueue(b.queueKey);
  return ok;
}

/** Clear all queued offline ops for a Huddle document. */
export function clearHuddleQueuedOps(docId: string): void {
  const b = bindings.get(docId);
  if (!b) return;
  b.sync.clearQueue();
  void clearCollabQueue(b.queueKey);
}

/** Snap the active follower back onto the presenter's current sheet & cursor position. */
export async function snapToPresenter(): Promise<void> {
  await goToPresenter();
  const st = useHuddleStore.getState();
  const docId = st.huddle?.presenter?.docId;
  if (!docId) return;
  const room = st.rooms[docId];
  if (room) followPresenterCursor(docId, room.localDocId, room.peers, true);
}

/** Follow the presenter, or stop. Returns the refusal, or null. */
export async function setFollowing(on: boolean): Promise<string | null> {
  const s = session;
  if (!s) return "You are not in a Huddle.";
  const r = await s.follow(on);
  if (!r.ok) return r.message;
  useHuddleStore.setState({ following: on, followNote: null });
  if (on) await goToPresenter();
  return null;
}

function newChatId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return `chat-${crypto.randomUUID().slice(0, 12)}`;
  return `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Post a chat message to the active Huddle, optionally tagging the currently viewed Huddle page. */
export async function sendHuddleChat(
  body: string,
  opts?: { tagCurrentPage?: boolean; replyTo?: string },
): Promise<string | null> {
  const s = session;
  if (!s) return "You are not in a Huddle.";
  const trimmed = body.trim();
  if (!trimmed) return "Message cannot be empty.";
  let docRef: { docId: string; page?: number } | undefined;
  if (opts?.tagCurrentPage) {
    const ds = useDocumentsStore.getState();
    const hDocId = roomOfLocal(ds.activeDocId);
    if (hDocId) {
      const page = ds.documents.find((d) => d.id === ds.activeDocId)?.currentPage;
      docRef = page !== undefined && Number.isInteger(page) && page >= 0 ? { docId: hDocId, page } : { docId: hDocId };
    }
  }
  const r = await s.postChat({
    id: newChatId(),
    body: trimmed,
    ...(opts?.replyTo ? { replyTo: opts.replyTo } : {}),
    ...(docRef ?? {}),
  });
  if (!r.ok) {
    useHuddleStore.setState({ chatError: r.message });
    return r.message;
  }
  useHuddleStore.setState((st) => ({
    chat: mergeChatMessages(st.chat, [r.value]),
    chatSupported: true,
    chatError: null,
  }));
  return null;
}

/** Open and focus the Huddle document/page (and optional markup) referenced by a chat message. */
export async function jumpToHuddleChatRef(docId: string, page?: number, markupId?: string): Promise<void> {
  const st = useHuddleStore.getState();
  let room = st.rooms[docId];
  if (!room) {
    const doc = st.huddle?.documents.find((d) => d.docId === docId);
    if (!doc || !(await openHuddleDocument(docId, doc.name))) return;
    room = useHuddleStore.getState().rooms[docId];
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

export function setHuddleChatVisible(visible: boolean): void {
  chatVisible = visible;
  if (visible && useHuddleStore.getState().chatUnread > 0) {
    useHuddleStore.setState({ chatUnread: 0 });
  }
}

export function markHuddleChatRead(): void {
  if (useHuddleStore.getState().chatUnread > 0) {
    useHuddleStore.setState({ chatUnread: 0 });
  }
}

export async function loadOlderHuddleChat(): Promise<void> {
  const s = session;
  const st = useHuddleStore.getState();
  if (!s || st.chatLoadingMore || !st.chatHasMore || st.chat.length === 0) return;
  const oldestAt = st.chat[0]!.at;
  useHuddleStore.setState({ chatLoadingMore: true, chatError: null });
  const r = await s.listChat({ before: oldestAt, limit: 50 });
  if (session !== s) return;
  if (!r.ok) {
    useHuddleStore.setState({ chatLoadingMore: false, chatError: r.message });
    return;
  }
  useHuddleStore.setState((cur) => ({
    chat: mergeChatMessages(r.value.messages, cur.chat),
    chatLoadingMore: false,
    chatHasMore: r.value.hasMore,
  }));
}

/** ⚠ A follow move in flight — opening the presenter's document makes it active at page 1
 *  BEFORE the move says where it is going; read as the person moving, that stopped following
 *  within 300 ms of pressing Follow (measured). Changes are not judged while this is set. */
let moving = false;

async function goToPresenter(): Promise<void> {
  const st = useHuddleStore.getState();
  const p = st.huddle?.presenter;
  if (!st.following || !p || p.docId === undefined || p.page === undefined) return;
  moving = true;
  try {
    let room = st.rooms[p.docId];
    if (!room) {
      const doc = st.huddle?.documents.find((d) => d.docId === p.docId);
      if (!doc || !(await openHuddleDocument(p.docId, doc.name))) return;
      room = useHuddleStore.getState().rooms[p.docId];
      if (!room) return;
    }
    expected = { localDocId: room.localDocId, page: p.page, until: Date.now() + SETTLE_MS };
    const ds = useDocumentsStore.getState();
    if (ds.activeDocId !== room.localDocId) ds.setActiveDoc(room.localDocId);
    useDocumentsStore.getState().setCurrentPage(room.localDocId, p.page);
    if (p.viewport) {
      bus.emit("viewport:applyPresenter", {
        docId: room.localDocId,
        page: p.page,
        ...p.viewport,
      });
    }
  } finally {
    moving = false;
  }
}

/** The presenter's client: post where I am (page + viewport), a moment after I settle there. */
function postPosition(): void {
  if (postTimer !== null) clearTimeout(postTimer);
  postTimer = setTimeout(() => {
    postTimer = null;
    const s = session;
    const p = useHuddleStore.getState().huddle?.presenter;
    if (!s || !p || p.name !== me()) return;
    const ds = useDocumentsStore.getState();
    const docId = roomOfLocal(ds.activeDocId);
    const page = ds.documents.find((d) => d.id === ds.activeDocId)?.currentPage;
    if (!docId || page === undefined) return;
    const vp = useAppStore.getState().viewport;
    let viewport: PresenterViewport | undefined;
    if (Number.isFinite(vp.scale) && vp.scale > 0 && vp.scale <= 64 && Number.isFinite(vp.offsetX) && Number.isFinite(vp.offsetY)) {
      const zoom = Math.round(vp.scale * 100) / 100;
      const x = Math.max(-1e6, Math.min(1e6, Math.round(vp.offsetX)));
      const y = Math.max(-1e6, Math.min(1e6, Math.round(vp.offsetY)));
      viewport = { zoom, x, y, fit: "custom" };
    }
    const qx = viewport ? Math.round((viewport.x ?? 0) / 8) : 0;
    const qy = viewport ? Math.round((viewport.y ?? 0) / 8) : 0;
    const key = `${docId}#${page}@${viewport?.zoom ?? 0}:${qx},${qy}`;
    if (key === lastPosted) return;
    lastPosted = key;
    void s.presenterAt(docId, page, viewport);
  }, 250);
}

/** When this person last touched the app — what makes a page change "their own" (§63.14). */
let lastUserInput = 0;
const USER_INPUT_MS = 1500;
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  for (const ev of ["wheel", "keydown", "pointerdown", "touchstart"]) {
    window.addEventListener(ev, () => { lastUserInput = Date.now(); }, { capture: true, passive: true });
  }
}

/* One watch on where this person is looking — it drives both halves. */
useDocumentsStore.subscribe((ds, prev) => {
  const active = ds.activeDocId;
  const page = ds.documents.find((d) => d.id === active)?.currentPage;
  const prevPage = prev.documents.find((d) => d.id === prev.activeDocId)?.currentPage;
  if (active === prev.activeDocId && page === prevPage) return;
  const st = useHuddleStore.getState();
  if (st.phase !== "in") return;
  reportLooking();
  if (st.huddle?.presenter?.name === me() && me()) postPosition();
  if (!st.following || moving || !active || page === undefined) return;
  const e = expected;
  if (e && active === e.localDocId && page === e.page) return;
  /* ⚠⚠ Is this the PERSON moving, or the app settling? A document that has just opened
     re-settles its scroll well after a follow move, and the canvas reports the page it lands
     on — measured: that stopped following on its own, and the presenter's count dropped to 0
     before anyone looked. Only a change right after real input (wheel, key, pointer) is
     "your own"; anything else is put back where the presenter is. */
  const settling = e && Date.now() < e.until;
  const byPerson = Date.now() - lastUserInput < USER_INPUT_MS;
  if (settling || !byPerson) {
    if (e) {
      if (active !== e.localDocId) ds.setActiveDoc(e.localDocId);
      else useDocumentsStore.getState().setCurrentPage(e.localDocId, e.page);
    }
    return;
  }
  /* ⚠ The person moved: following stops, and says so (§63.14). */
  const name = st.huddle?.presenter?.name ?? "the presenter";
  expected = null;
  useHuddleStore.setState({ following: false, followNote: `You stopped following ${name} — you moved. Follow again to catch up.` });
  void session?.follow(false);
});

/* Manual pan or wheel-zoom on the followed document also breaks follow mode cleanly. */
bus.on("viewport:userGesture", ({ docId }) => {
  const st = useHuddleStore.getState();
  if (st.phase !== "in" || !st.following || moving) return;
  const pDoc = st.huddle?.presenter?.docId;
  const room = pDoc ? st.rooms[pDoc] : undefined;
  if (!room || room.localDocId !== docId) return;
  const e = expected;
  if (e && Date.now() < e.until) return;
  const name = st.huddle?.presenter?.name ?? "the presenter";
  expected = null;
  useHuddleStore.setState({ following: false, followNote: `You stopped following ${name} — you panned or zoomed. Follow again to catch up.` });
  void session?.follow(false);
});

/* Presenter publishes viewport zoom/pan updates (debounced inside postPosition). */
bus.on("viewport:changed", () => {
  const st = useHuddleStore.getState();
  if (st.phase !== "in") return;
  if (st.huddle?.presenter?.name === me() && me()) postPosition();
});

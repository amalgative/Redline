import { create } from "zustand";
import {
  createCollabClient,
  webSocketTransport,
  type CollabClient,
  type CollabState,
} from "../ipc/collabClient";
import { createCollabSync, animationFrames, sceneStoreBridge, type CollabSync } from "../ipc/collabSync";
import { clearCollabQueue, loadCollabQueue } from "../ipc/collabQueueStore";
import {
  createPresenceSender,
  rosterFrom,
  type Peer,
  type PresenceSender,
} from "../ipc/collabPresence";
import { parseRoomId, type Presence } from "../ipc/collabProtocol";
import type { Markup } from "../engine/scene/markup";
import type { CollabRoom } from "../engine/settings/schema";
import { sessionForServer, tokenForServer } from "../state/serverAuthStore";

/**
 * §H12 — the glue that turns four tested modules into a session.
 *
 * `collabClient` dials, `collabSync` mints and applies, `collabPresence`
 * throttles and rosters. **None of them knew about each other until this file**,
 * and that separation is why each is testable with no socket, no store and no
 * clock. What is here is only the wiring, and it is deliberately thin.
 *
 * ## ⚠⚠ A SESSION IS BOUND TO THE DOCUMENT IT STARTED ON
 *
 * `collabSync` mints ops for ONE `docId` — a room is `doc:<project>/<document>`,
 * so that is the room's own identity, not a convenience. Switching documents in
 * the app therefore does **not** move the session, and the panel says which
 * document it is joined to rather than implying it follows the tab.
 *
 * ⚠ A second room for a second document is a second session. Nothing here
 * prevents that; nothing here builds it either.
 *
 * ## ⚠⚠⚠ WHAT `displaced` IS, AND WHY IT IS KEPT RATHER THAN DROPPED
 *
 * When a `welcome` arrives, the room's snapshot replaces the scene — and any
 * local markup the room has never heard of would go with it. **The wire cannot
 * tell "the room never knew this" from "the room deleted this"**: a snapshot
 * lists live markups and tombstones are not in it, and `ops.ts` stops only an
 * OLDER `put` with a tombstone, so a re-mint carries a new stamp and would
 * RESURRECT deleted work.
 *
 * ▶ **The owner's call (2026-09-10): keep them and show them.** They are handed
 * back here, unsent, for the Markups List to badge — the user asserting intent
 * is the one thing an LWW system cannot infer for itself.
 */

export interface CollabSession {
  state: CollabState;
  peers: Peer[];
  /** Local markups the room has never sent us. ⚠ Kept, never re-minted. */
  displaced: Markup[];
  connected: boolean;
  connect: (room: CollabRoom, docId: string) => void;
  disconnect: () => void;
  /** Where the pointer is, for the presence channel. ⚠ Throttled downstream. */
  report: (p: Partial<Presence>) => void;
  /** The document this session is bound to, or null. */
  docId: string | null;
}

/**
 * A stable colour from a client id.
 *
 * ⚠ Derived rather than stored: a colour saved in settings would be the same on
 * two machines that both took the default, and two peers the same colour is the
 * one thing a presence colour exists to prevent. ⚠ Fixed saturation and
 * lightness so every peer is legible on both themes — a random hex is routinely
 * invisible on one of them.
 */
export function colorForClient(clientId: string): string {
  let h = 0;
  for (let i = 0; i < clientId.length; i += 1) h = (h * 31 + clientId.charCodeAt(i)) >>> 0;
  return `hsl(${h % 360} 70% 45%)`;
}

/** ⚠ Not `crypto.randomUUID()` at module scope — a fresh id per SESSION is what
 *  makes echo suppression work after a reconnect under a new identity. */
const newClientId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? `redline-${crypto.randomUUID().slice(0, 8)}`
    : `redline-${Math.random().toString(36).slice(2, 10)}`;

/**
 * The session's reactive parts.
 *
 * ## ⚠⚠⚠ A STORE, NOT A HOOK — BECAUSE THREE SURFACES NEED ONE SESSION
 *
 * This was `useState` inside the panel. **Calling the hook from the Markups List
 * and the canvas as well would have created three separate sessions**, each with
 * its own socket, each minting the same ops — and the first symptom would have
 * been every markup arriving three times at whoever else was in the room.
 *
 * ⚠ The imperative objects stay in module scope rather than in the store: a
 * zustand value is compared on every write, and a client with a live socket in
 * it is not a value.
 */
interface CollabStoreState {
  state: CollabState;
  peers: Peer[];
  displaced: Markup[];
  docId: string | null;
}

export const useCollabStore = create<CollabStoreState>(() => ({
  state: { phase: "idle" },
  peers: [],
  displaced: [],
  docId: null,
}));

let client: CollabClient | null = null;
let sync: CollabSync | null = null;
let presence: PresenceSender | null = null;
let stopSync: (() => void) | null = null;
let basePresence: Presence = { name: "", color: "" } as Presence;
let lastPresence: Partial<Presence> = {};

/**
 * Leave the room.
 *
 * ⚠⚠ **ORDER MATTERS.** Presence flushes first so the last thing peers see is
 * where we actually were; then minting stops, so nothing is queued against a
 * socket that is closing; then the socket goes. Reversed, a pending op is minted
 * into a dead client and silently lost.
 *
 * ⚠ There is no unmount teardown any more, and that is the point of the lift:
 * closing the Collaboration panel must NOT leave the room. A session outlives
 * the surface that started it, and the tab closing tears down the socket anyway.
 */
export function disconnectCollab(): void {
  presence?.flush();
  presence?.stop();
  presence = null;
  stopSync?.();
  stopSync = null;
  sync = null;
  client?.disconnect();
  client = null;
  useCollabStore.setState({ peers: [], docId: null, state: { phase: "idle" } });
}

export function connectCollab(room: CollabRoom, doc: string): void {
  disconnectCollab();
  const clientId = newClientId();
  basePresence = {
    name: room.identity.trim() === "" ? "Anonymous" : room.identity.trim(),
    color: colorForClient(clientId),
  } as Presence;
  lastPresence = {};

  /**
   * ## ⚠⚠⚠ THE WIRE'S DOCUMENT IDENTITY COMES FROM THE ROOM, NOT FROM THE APP
   *
   * §H12.7, measured at a live two-client socket on 2026-09-10: this line used
   * to hand `collabSync` only `doc` — `documentsStore`'s per-open UUID — which
   * is different on every machine and in every tab. Both clients minted
   * correct ops, the server accepted and broadcast both, and **each dropped
   * the other's as `otherDoc`**. Every layer worked; the binding was wrong.
   *
   * ⚠ `parseRoomId` was already being used, in `collabRoomsModel` (deleted in H1.9), to VALIDATE
   * this string — and its answer was thrown away. The identity was in the room
   * id the whole time.
   */
  const parsed = parseRoomId(room.room.trim());
  const s = createCollabSync(
    { docId: doc, roomDocId: parsed?.docId ?? doc, clientId },
    sceneStoreBridge(),
    animationFrames(),
    (ops) => client?.send({ t: "op", ops }) ?? false,
  );

  const httpServer = room.url.trim().replace(/^ws/i, "http");
  const vouchedIdentity = sessionForServer(httpServer)?.identity ?? "";
  const effectiveIdentity = room.identity.trim() || vouchedIdentity;
  let flushAfterFirstFrame = false;
  let everJoined = false;
  const queueKey = `standalone:${room.url.trim()}:${room.room.trim()}`;
  const afterFirstFrame = () => {
    if (!flushAfterFirstFrame) return;
    flushAfterFirstFrame = false;
    everJoined = true;
    if (s.flush()) void clearCollabQueue(queueKey);
  };

  const c = createCollabClient(
    {
      url: room.url.trim(),
      room: room.room.trim(),
      clientId,
      token: room.code.trim() || tokenForServer(httpServer) || "",
      tokenFor: () => room.code.trim() || tokenForServer(httpServer) || "",
      presence: basePresence,
      ...(effectiveIdentity === "" ? {} : { identity: effectiveIdentity }),
      pingMs: 20_000,
    },
    webSocketTransport(),
    {
      onStateChange: (st) => {
        useCollabStore.setState({ state: st });
        /* Flush queued ops only AFTER the join's first server frame (welcome/delta)
           is applied so local edits never race ahead of server state reconciliation. */
        if (st.phase === "joined") flushAfterFirstFrame = true;
      },
      onFrame: (frame) => {
        if (frame.t === "welcome") {
          const report = s.applyWelcome(frame, everJoined || s.queued() > 0 ? { keepQueue: true } : {});
          useCollabStore.setState({ displaced: report.displaced, peers: rosterFrom(frame, clientId) });
        } else if (frame.t === "op") {
          s.applyOps(frame);
        } else if (frame.t === "presence") {
          useCollabStore.setState({ peers: rosterFrom(frame, clientId) });
        }
        afterFirstFrame();
      },
    },
  );

  client = c;
  sync = s;
  stopSync = s.start();
  presence = createPresenceSender((p) => c.send({ t: "presence", presence: p }), {
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    now: () => Date.now(),
  });
  useCollabStore.setState({ docId: doc, displaced: [] });
  lastPresence = {};
  void loadCollabQueue(queueKey)
    .then((persisted) => {
      if (sync !== s) return;
      if (persisted?.ops.length) {
        s.hydrateQueue(persisted.ops, persisted.lamport);
      }
    })
    .finally(() => {
      if (sync === s) c.connect();
    });
}

/** Where the pointer is, for the presence channel. ⚠ Throttled downstream. */
export function reportPresence(p: Partial<Presence>): void {
  const prev = lastPresence;
  const pageChanged = p.page !== undefined && prev.page !== undefined && p.page !== prev.page;
  // Preserve active selection on pointer moves, but drop stale cursor on page turn.
  const next: Partial<Presence> = {
    ...(pageChanged ? {} : prev.cursor ? { cursor: prev.cursor } : {}),
    ...(prev.selection ? { selection: prev.selection } : {}),
    ...p,
  };
  lastPresence = next;
  presence?.update({ ...basePresence, ...next } as Presence);
}

/**
 * Send these markups to the room, whether or not they have changed.
 *
 * ⚠⚠ **The user asserting intent** — see `collabSync.pushMarkups`. Returns how
 * many were actually queued so a caller can say "2 of 3" rather than all.
 */
export function pushToRoom(ids: readonly string[]): number {
  return sync?.pushMarkups(ids) ?? 0;
}

/** ⚠ Clears the displaced list once the user has dealt with it — the badge must
 *  go away when they act, or it reads as "that did nothing". */
export function forgetDisplaced(ids: readonly string[]): void {
  const drop = new Set(ids);
  useCollabStore.setState((s) => ({ displaced: s.displaced.filter((m) => !drop.has(m.id)) }));
}

export function useCollabSession(): CollabSession {
  const state = useCollabStore((s) => s.state);
  const peers = useCollabStore((s) => s.peers);
  const displaced = useCollabStore((s) => s.displaced);
  const docId = useCollabStore((s) => s.docId);
  return {
    state,
    peers,
    displaced,
    docId,
    connected: state.phase === "joined",
    connect: connectCollab,
    disconnect: disconnectCollab,
    report: reportPresence,
  };
}

/**
 * What the panel says about the connection.
 *
 * ⚠⚠ **Every phase says what is happening, including the ones that look like
 * nothing.** `dialling` and `retrying` are indistinguishable from a hung app
 * unless they are named — and `retrying` carries the wait, because a user who
 * cannot see a countdown assumes it has given up.
 */
export function describeState(state: CollabState): string {
  switch (state.phase) {
    case "idle":
      return "Not connected.";
    case "dialling":
      return state.attempt > 1 ? `Connecting… (attempt ${state.attempt})` : "Connecting…";
    case "handshaking":
      return "Connected — joining the room…";
    case "joined":
      return "In the room.";
    case "retrying":
      /* ⚠ `attempt` counts the tries ALREADY made in this outage (it resets to 0 on a join),
         so the sentence names the NEXT one — it read "attempt 0" after every established
         connection dropped. The first retry names none, as the first dial does. */
      if (state.reason === "server_shutdown") {
        return `Server is restarting. Reconnecting in ${Math.round(state.inMs / 1000)}s${state.attempt + 1 > 1 ? ` (attempt ${state.attempt + 1})` : ""}.`;
      }
      return `Lost the connection. Trying again in ${Math.round(state.inMs / 1000)}s${state.attempt + 1 > 1 ? ` (attempt ${state.attempt + 1})` : ""}.`;
    case "refused":
      /* ⚠⚠ A refusal is an ANSWER, not an outage — `collabClient` stops, and the
         message is the server's own words rather than a code the user cannot
         act on. */
      return `The server refused: ${state.message ?? state.code}.`;
  }
}

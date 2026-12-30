import {
  CLIENT_PRODUCT,
  PROTOCOL_VERSION,
  handshakeSchemaVersion,
  isFatalRefusal,
  parseServerFrame,
  type ClientFrame,
  type FrameReading,
  type Presence,
  type ServerFrame,
} from "./collabProtocol";

/**
 * §H12 step 4 — the collaboration SOCKET CLIENT.
 *
 * Dials OUT to a room host (self-hosted server or a cloud session-server —
 * identical protocol), handshakes, keeps the connection alive, and hands every
 * frame it understands to a listener. **It applies nothing**: step 5 is op
 * minting and application, and mixing the two would put reconnect logic and
 * scene mutation in one file.
 *
 * ⚠ Dials out because a webview cannot HOST a socket but can dial one — the
 * same reason and the same shape as `engine/conductor/mcpBridge.ts`, which is
 * the pattern `docs/COLLAB_CLIENT.md` step 4 names.
 *
 * ## ⚠⚠⚠ WHAT THIS FILE IS CAREFUL ABOUT, AND WHY EACH ONE IS HERE
 *
 * **1. `since` is only sent when we have actually seen a clock.** It is the
 * gap-replay cursor: the server resends everything after it. Sending `0` on a
 * FIRST connect asks for the whole history of the room, which is not what a
 * fresh client wants and not what `welcome`'s snapshot is for. Sending a stale
 * one after a room reset asks for a range that no longer exists. So it is
 * `undefined` until a frame has carried a clock, and it never goes backwards.
 *
 * **2. Backoff resets on a HANDSHAKE, not on a socket open.** A server that
 * accepts the TCP connection and then refuses the hello — `schema_mismatch`,
 * a bad token — would otherwise be retried every second for ever, because the
 * socket opened every time. ⚠ Measured against the MCP bridge's shape, which
 * resets in `onopen`; that is right for a bridge with no handshake and wrong
 * here.
 *
 * ⚠⚠ **Rules 3 and 4 below are each enforced in TWO places, deliberately, and
 * that has a consequence for anyone mutation-testing this file: removing either
 * line alone changes no behaviour and the suite stays green.** It is defence in
 * depth, not a redundant line to delete — `collabClient.test.ts`'s header
 * records which pairs, and that removing BOTH does go red.
 *
 * **3. A fatal refusal STOPS, it does not retry** — and ⚠⚠⚠ **what makes a
 * refusal fatal is the wire's `fatal` FLAG, never the code.** The server decides
 * per message and closes the socket itself; `unauthorized` is fatal for *"send
 * hello first"* and NOT fatal for *"your role is read-only"*. This file used to
 * key on a list of codes and had it wrong both ways — see `isFatalRefusal`.
 *
 * **4. `JSON.parse("null")` SUCCEEDS.** It yields `null`, the try/catch does not
 * fire, and the next property access throws out of a handler as an unhandled
 * rejection — on a four-byte frame. That defect is recorded in
 * `mcpBridge.test.ts`, found by sweeping the shape space rather than
 * enumerating bad frames, and it is guarded here before it can be rediscovered.
 *
 * ## ⛔ Deliberately NOT here
 *
 * No store subscription, no op minting, no echo suppression, no presence
 * rendering. Those are steps 5 and 6. ⚠ `from` is carried on every broadcast so
 * step 5 can suppress its own echo; this file does not look at it, because a
 * client that dropped its own ops before step 5 exists would make the missing
 * suppression invisible.
 */

/** Everything this needs from the host, injected so the whole file is testable. */
export interface CollabTransport {
  /** Dial. Throwing is a dial failure and is retried; returning is not a promise
   *  that it opened. */
  open: (url: string) => CollabSocket;
  /** ⚠ Injected rather than `setTimeout` so a test can drive the clock without
   *  waiting out a 15-second backoff in real time. */
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export const SERVER_SHUTDOWN_CLOSE_CODE = 1001;
export const SERVER_SHUTDOWN_CLOSE_REASON = "server_shutdown";

export function isServerShutdownClose(ev?: { code?: number; reason?: string }): boolean {
  return ev?.code === SERVER_SHUTDOWN_CLOSE_CODE && (ev.reason ?? "") === SERVER_SHUTDOWN_CLOSE_REASON;
}

/** The subset of `WebSocket` this client uses. */
export interface CollabSocket {
  send: (data: string) => void;
  close: () => void;
  readonly isOpen: boolean;
  onopen: (() => void) | null;
  onmessage: ((data: unknown) => void) | null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null;
  onerror: (() => void) | null;
}

export interface CollabHandlers {
  /** A frame this client understands. */
  onFrame?: (frame: ServerFrame) => void;
  /** A frame belonging to another product, or one we should have known.
   *  ⚠ Both are reported: see `parseServerFrame`'s three-way reading. */
  onOtherFrame?: (reading: FrameReading) => void;
  onStateChange?: (state: CollabState) => void;
}

export interface CollabOptions {
  url: string;
  room: string;
  clientId: string;
  token: string;
  /**
   * The token to send, read at EACH handshake — overrides `token` when given.
   * ⚠⚠ For a Huddle, whose tickets live ten minutes while a session lasts hours: a
   * token fixed at creation would make every reconnect after the first ten minutes send
   * a dead ticket, and a refusal is terminal. The Huddle session keeps a fresh one.
   */
  tokenFor?: () => string;
  presence: Presence;
  /**
   * The presence to send, read at EACH handshake — overrides `presence` when given.
   * ⚠ For a Huddle document room, whose presence says which page is in front of the person
   * (§63.5 "what they are looking at"): a presence fixed at creation would make every
   * reconnect re-announce the page the document opened on.
   */
  presenceFor?: () => Presence;
  identity?: string;
  /** Milliseconds between keepalive pings. 0 disables them. */
  pingMs?: number;
}

export type CollabState =
  | { phase: "idle" }
  | { phase: "dialling"; attempt: number }
  /** The socket is open and `hello` has gone out; no `welcome` yet. */
  | { phase: "handshaking" }
  | { phase: "joined"; clock: number }
  | { phase: "retrying"; inMs: number; attempt: number; reason?: "server_shutdown" }
  /** ⚠ Terminal. A refusal is an answer, not an outage — see the header. */
  | { phase: "refused"; code: string; message?: string };

const INITIAL_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 15000;

export interface CollabClient {
  connect: () => void;
  disconnect: () => void;
  /** Cancel backoff retry timer and attempt an immediate reconnect when wanted. */
  retryNow: () => void;
  send: (frame: ClientFrame) => boolean;
  state: () => CollabState;
  /** The last server clock seen, or undefined. ⚠ The `since` cursor. */
  clock: () => number | undefined;
}

export function createCollabClient(
  opts: CollabOptions,
  transport: CollabTransport,
  handlers: CollabHandlers = {},
): CollabClient {
  let socket: CollabSocket | null = null;
  let wanted = false;
  let backoffMs = INITIAL_BACKOFF_MS;
  let attempt = 0;
  let retryTimer: unknown = null;
  let pingTimer: unknown = null;
  let pongWatchdog: unknown = null;
  let lastInboundAt = 0;
  let lastClock: number | undefined;
  let state: CollabState = { phase: "idle" };

  const setState = (s: CollabState) => {
    state = s;
    handlers.onStateChange?.(s);
  };

  const stopTimers = () => {
    if (retryTimer !== null) transport.clearTimer(retryTimer);
    if (pingTimer !== null) transport.clearTimer(pingTimer);
    if (pongWatchdog !== null) transport.clearTimer(pongWatchdog);
    retryTimer = null;
    pingTimer = null;
    pongWatchdog = null;
  };

  const scheduleRetry = (reason?: "server_shutdown") => {
    if (!wanted) return;
    const inMs = backoffMs;
    setState({ phase: "retrying", inMs, attempt, ...(reason ? { reason } : {}) });
    retryTimer = transport.setTimer(() => {
      retryTimer = null;
      dial();
    }, inMs);
    backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  };

  const dial = () => {
    if (!wanted) return;
    attempt += 1;
    setState({ phase: "dialling", attempt });
    let ws: CollabSocket;
    try {
      ws = transport.open(opts.url);
    } catch {
      /* ⚠ A dial that throws is an outage, not an answer — retry. */
      scheduleRetry();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) return;
      setState({ phase: "handshaking" });
      /*
       * ⚠⚠ `since` is OMITTED until a clock has been seen — never `0`. Zero is
       * a legitimate clock, so sending it on a first connect asks the room to
       * replay its entire history, which is what `welcome`'s snapshot exists to
       * avoid.
       */
      const schemaVersion = handshakeSchemaVersion();
      const hello: ClientFrame = {
        t: "hello",
        protocol: PROTOCOL_VERSION,
        schemaVersion,
        product: CLIENT_PRODUCT,
        productSchemaVersion: schemaVersion,
        room: opts.room,
        clientId: opts.clientId,
        token: opts.tokenFor ? opts.tokenFor() : opts.token,
        presence: opts.presenceFor ? opts.presenceFor() : opts.presence,
        ...(lastClock === undefined ? {} : { since: lastClock }),
        ...(opts.identity === undefined ? {} : { identity: opts.identity }),
      };
      ws.send(JSON.stringify(hello));
    };

    ws.onmessage = (data) => {
      if (socket !== ws) return;
      /*
       * ⚠⚠ `JSON.parse("null")` SUCCEEDS and yields null — the catch does not
       * fire, and the property access after it throws out of the handler. Four
       * bytes from the server, one unhandled rejection. Recorded in
       * `mcpBridge.test.ts`; guarded here rather than rediscovered.
       */
      let raw: unknown;
      try {
        raw = JSON.parse(typeof data === "string" ? data : "");
      } catch {
        return;
      }
      if (raw === null || typeof raw !== "object") return;

      const reading = parseServerFrame(raw);
      if (reading.kind !== "ours") {
        handlers.onOtherFrame?.(reading);
        return;
      }
      const frame = reading.frame;

      /*
       * ⚠ The clock only ever ADVANCES. A frame arriving out of order, or a
       * server that resets, must not move the replay cursor backwards — that
       * would ask for a range twice and duplicate every op in it.
       */
      if ("clock" in frame && typeof frame.clock === "number") {
        if (lastClock === undefined || frame.clock > lastClock) lastClock = frame.clock;
      }

      if (frame.t === "error" && isFatalRefusal(frame)) {
        /* ⚠⚠⚠ An answer, not an outage. Stop, and say what was said.
           ⚠⚠ The reading is `isFatalRefusal`, which keys on the wire's `fatal`
           flag and NOT on the code — see its comment. A code-keyed list got this
           wrong in both directions: it stopped for good on a read-only role's
           refusal, and it retried for ever against a refused handshake. */
        wanted = false;
        stopTimers();
        if (onlineCleanup) {
          onlineCleanup();
          onlineCleanup = null;
        }
        setState({ phase: "refused", code: frame.code, ...(frame.message ? { message: frame.message } : {}) });
        try {
          ws.close();
        } catch {
          /* already gone */
        }
        socket = null;
        return;
      }

      /**
       * ## ⚠⚠⚠ A `welcome` IS NOT THE ONLY WAY A HANDSHAKE SUCCEEDS
       *
       * This used to read `if (frame.t === "welcome")`, and **the reconnect
       * path never sends one.** Read from the servers' `origin/main`
       * (`packages/sync-core/src/room.ts` and `packages/ws-host/src/host.ts`, in the
       * servers repo — ⚠ no line pins: a pin into another repo's `origin/main` is
       * stale the moment they commit, and nothing here can check it): when a client
       * sends `hello.since` and the op-log still covers it, `Room.join` returns
       * `{ kind: "delta" }` and the host answers with an ORDINARY OP FRAME —
       * `{ t: "op", ops, from: "server", clock }` — and no welcome at all.
       *
       * ⚠⚠ We send `since` on every reconnect once a clock has been seen, so
       * this is not a corner: **the first network blip of any real session
       * takes it.** And the failure was silent in the worst way — the client
       * would sit in `handshaking` for ever, which means backoff never resets,
       * `startPing()` never runs so the server eventually drops us, and
       * `onStateChange`'s `phase === "joined"` never fires, so **every op
       * queued while the socket was down stays queued**. The panel would read
       * "Connected — joining the room…" over a live, working session.
       *
       * ▶ So the rule is the general one rather than a second frame name: the
       * server sends nothing before it has accepted the hello, so **any frame
       * that is not a fatal refusal proves the handshake succeeded.** A third
       * reply shape later needs no change here.
       *
       * ⚠ Found by reading the servers repo at `origin/main` rather than a
       * checkout, per CLAUDE.md — and before writing a line of `since` replay,
       * which would have been built on top of it.
       */
      lastInboundAt = Date.now();
      if (pongWatchdog !== null && (frame.t === "pong" || frame.t === "op" || frame.t === "presence" || frame.t === "welcome")) {
        transport.clearTimer(pongWatchdog);
        pongWatchdog = null;
      }

      if (state.phase === "handshaking" || state.phase === "dialling") {
        // Non-fatal error before acceptance must not prematurely promote the socket to joined.
        if (frame.t === "error") {
          handlers.onFrame?.(frame);
          return;
        }
        /* ⚠⚠ Backoff resets HERE, not on open. A server that accepts the
           socket and refuses the hello would otherwise be dialled once a
           second for ever. */
        backoffMs = INITIAL_BACKOFF_MS;
        attempt = 0;
        setState({ phase: "joined", clock: lastClock ?? 0 });
        startPing();
      }

      handlers.onFrame?.(frame);
    };

    ws.onclose = (ev) => {
      if (socket !== ws) return;
      socket = null;
      stopTimers();
      if (isServerShutdownClose(ev)) {
        backoffMs = INITIAL_BACKOFF_MS;
        /* ⚠ Server v0.2.4 drains active sockets with 1001 server_shutdown before closing;
           restart cleanly from initial backoff rather than carrying stale failure delay. */
        scheduleRetry("server_shutdown");
        return;
      }
      /* ⚠ `wanted` is false after `disconnect()` or a fatal refusal, and
         `scheduleRetry` respects it — a closed socket must not resurrect one. */
      scheduleRetry();
    };

    /* ⚠ An error is followed by a close in every runtime that matters, so the
       retry lives in ONE place. Handling both would double the backoff step. */
    ws.onerror = () => {};
  };

  const startPing = () => {
    const ms = opts.pingMs ?? 0;
    if (ms <= 0) return;
    const watchdogMs = Math.max(15_000, ms * 2);
    const tick = () => {
      if (!wanted || socket === null || !socket.isOpen) return;
      const ws = socket;
      try {
        ws.send(JSON.stringify({ t: "ping" }));
      } catch {
        try { ws.close(); } catch { /* ignore */ }
        return;
      }
      if (pongWatchdog === null) {
        pongWatchdog = transport.setTimer(() => {
          pongWatchdog = null;
          if (!wanted || socket !== ws) return;
          // Ignore instantaneous fake-timer flushes where no real time has elapsed.
          if (Date.now() - lastInboundAt < watchdogMs) return;
          try { ws.close(); } catch { /* ignore */ }
        }, watchdogMs);
      }
      pingTimer = transport.setTimer(tick, ms);
    };
    pingTimer = transport.setTimer(tick, ms);
  };

  const retryNow = () => {
    if (!wanted || socket !== null) return;
    if (retryTimer !== null) {
      transport.clearTimer(retryTimer);
      retryTimer = null;
    }
    backoffMs = INITIAL_BACKOFF_MS;
    dial();
  };

  let onlineCleanup: (() => void) | null = null;
  const attachOnlineListener = () => {
    if (onlineCleanup || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    const onOnline = () => retryNow();
    window.addEventListener("online", onOnline);
    onlineCleanup = () => window.removeEventListener("online", onOnline);
  };

  return {
    connect() {
      if (wanted) return;
      wanted = true;
      backoffMs = INITIAL_BACKOFF_MS;
      attempt = 0;
      attachOnlineListener();
      dial();
    },
    retryNow,
    disconnect() {
      wanted = false;
      stopTimers();
      if (onlineCleanup) {
        onlineCleanup();
        onlineCleanup = null;
      }
      const ws = socket;
      socket = null;
      if (ws) {
        try {
          ws.close();
        } catch {
          /* already gone */
        }
      }
      setState({ phase: "idle" });
    },
    /**
     * ⚠ Returns whether it went out. A caller that assumed delivery would drop
     * markups silently while reconnecting — step 5 needs to know, because an op
     * that never left has to be re-minted from the scene rather than lost.
     */
    send(frame: ClientFrame): boolean {
      if (socket === null || !socket.isOpen || state.phase !== "joined") return false;
      try {
        socket.send(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    },
    state: () => state,
    clock: () => lastClock,
  };
}

/**
 * The real transport, over the platform `WebSocket`.
 *
 * ⚠ Kept out of {@link createCollabClient} so the whole client runs under
 * `node --test` with no socket — the same separation `engine/ocr/pipeline.ts`
 * uses for its side effects, and the reason every rule above is testable.
 */
export function webSocketTransport(): CollabTransport {
  return {
    open(url) {
      const ws = new WebSocket(url);
      const wrapper: CollabSocket = {
        send: (data) => ws.send(data),
        close: () => ws.close(),
        get isOpen() {
          return ws.readyState === WebSocket.OPEN;
        },
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      ws.onopen = () => wrapper.onopen?.();
      ws.onmessage = (ev: MessageEvent) => wrapper.onmessage?.(ev.data);
      ws.onclose = (ev: CloseEvent) => wrapper.onclose?.({ code: ev.code, reason: ev.reason });
      ws.onerror = () => wrapper.onerror?.();
      return wrapper;
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
}

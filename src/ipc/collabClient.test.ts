import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createCollabClient,
  type CollabSocket,
  type CollabState,
  type CollabTransport,
} from "./collabClient.ts";
import { FATAL_ERROR_CODES, PROTOCOL_VERSION, type ClientFrame } from "./collabProtocol.ts";
import { SCHEMA_VERSION } from "../engine/scene/markup.ts";

/**
 * §H12 step 4 — the socket client, driven with no socket.
 *
 * ⚠ Every side effect is injected (`engine/ocr/pipeline.ts`'s discipline), so
 * the reconnect rules, the handshake and the replay cursor are exercised here
 * rather than against a live server. **What this cannot answer is whether a real
 * host accepts the hello** — that is §H12.7's two-clients-in-one-room gate, and
 * it needs the server product running. Named as owed rather than faked.
 *
 * ## ⚠⚠⚠ TWO OF THESE ARE GUARDED TWICE, AND A SINGLE MUTATION SURVIVES THEM
 *
 * Mutation-proving this file on 2026-09-10, five mutations were tried and **two
 * survived** — which reads exactly like two vacuous assertions. They are not,
 * and the difference is worth knowing before somebody deletes a line on the
 * strength of one experiment:
 *
 * - *"a fatal refusal STOPS"* — the refusal branch sets `wanted = false` **and**
 *   nulls `socket`. Removing either alone changes nothing, because the close
 *   handler's first line is `if (socket !== ws) return`. Removing **both** fails
 *   the test.
 * - *"malformed frames are survived, `null` included"* — the client guards
 *   `raw === null` **and** `parseServerFrame` guards it again. Removing either
 *   alone changes nothing. Removing **both** fails the test.
 *
 * ▶ CLAUDE.md's rule is *"a mutation that misses the path under test proves
 * NOTHING"*; this is its neighbour — **a mutation that REACHES the path and is
 * absorbed by a second guard also proves nothing**, and the way to tell the two
 * apart from a vacuous test is to remove every guard on the property and watch
 * it go red. Both did.
 */

/** A socket stand-in, on `mcpBridge.test.ts`'s pattern. */
class FakeSocket implements CollabSocket {
  static instances: FakeSocket[] = [];
  static failNext = false;
  sent: string[] = [];
  closed = false;
  private open = false;
  onopen: (() => void) | null = null;
  onmessage: ((data: unknown) => void) | null = null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }
  get isOpen() {
    return this.open && !this.closed;
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
    this.open = false;
  }
  /** Drive: the socket connects. */
  accept() {
    this.open = true;
    this.onopen?.();
  }
  /** Drive: the server says something. */
  deliver(frame: unknown) {
    this.onmessage?.(typeof frame === "string" ? frame : JSON.stringify(frame));
  }
  /** Drive: the connection drops. */
  drop(code?: number, reason?: string) {
    this.open = false;
    this.closed = true;
    this.onclose?.(code !== undefined || reason !== undefined ? { code, reason } : undefined);
  }
  get frames(): Record<string, unknown>[] {
    return this.sent.map((s) => JSON.parse(s));
  }
}

/** A clock a test can turn by hand — no real waiting, no flake. */
function harness() {
  FakeSocket.instances = [];
  FakeSocket.failNext = false;
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 1;
  const transport: CollabTransport = {
    open: (url) => {
      if (FakeSocket.failNext) {
        FakeSocket.failNext = false;
        throw new Error("dial failed");
      }
      return new FakeSocket(url);
    },
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  };
  return {
    transport,
    /** Fire every pending timer once, newest last. */
    tick() {
      const due = [...timers.entries()];
      for (const [id, t] of due) {
        timers.delete(id);
        t.fn();
      }
      return due.map(([, t]) => t.ms);
    },
    pending: () => [...timers.values()].map((t) => t.ms),
    last: () => FakeSocket.instances[FakeSocket.instances.length - 1]!,
    count: () => FakeSocket.instances.length,
  };
}

const OPTS = {
  url: "ws://localhost:8787",
  room: "doc:p1/d1",
  clientId: "c-me",
  token: "tok",
  /* ⚠ `name` and `color` are REQUIRED on the wire. This said `{ clientId }`,
     which is not a field the servers' `PresenceSchema` declares at all — see
     `collabProtocol.ts`. A hello built from it would have been refused. */
  presence: { name: "Me", color: "#ff0000" },
};

/**
 * A `welcome` shaped as the SERVER sends one.
 *
 * ⚠⚠ **This was `snapshot: {}` and it passed, because the mirror's snapshot had
 * three optional arrays in it.** The real one is keyed by `docId` and requires
 * `room` and `clock`. A test fixture is a claim about the wire like any other,
 * and an empty object agrees with every schema ever written.
 */
const welcome = (clock = 7) => ({
  t: "welcome",
  clientId: "c-me",
  snapshot: { room: "doc:p1/d1", markups: { d1: [] }, layers: { d1: [] }, clock },
  members: [],
  clock,
});

/* ── the handshake ────────────────────────────────────────────────────────── */

test("⚠⚠ the hello carries the protocol and OUR markup SCHEMA_VERSION", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  const hello = h.last().frames[0]!;
  assert.equal(hello.t, "hello");
  assert.equal(hello.protocol, PROTOCOL_VERSION);
  assert.equal(hello.schemaVersion, SCHEMA_VERSION, "the server compares this major — a copy that drifted is a refusal");
  assert.equal(hello.product, "redline");
  assert.equal(hello.productSchemaVersion, SCHEMA_VERSION);
  assert.equal(hello.room, "doc:p1/d1");
  assert.equal(hello.clientId, "c-me");
});

/**
 * ⚠⚠⚠ **`since` IS OMITTED ON A FIRST CONNECT, AND `0` WOULD NOT DO.** Zero is a
 * legitimate clock, so sending it asks the room to replay its entire history —
 * which is exactly what `welcome`'s snapshot exists to avoid. The field must be
 * absent, not zero.
 */
test("⚠⚠⚠ a first connect sends NO `since`; a reconnect sends the last clock seen", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  assert.ok(!("since" in h.last().frames[0]!), "a fresh client must not ask for a replay");

  h.last().deliver(welcome(42));
  assert.equal(c.clock(), 42);

  h.last().drop();
  h.tick();
  h.last().accept();
  assert.equal(h.last().frames[0]!.since, 42, "the reconnect resumes from the last clock");
});

/**
 * ⚠⚠ **THE CURSOR ONLY ADVANCES.** A frame out of order, or a server that reset
 * its clock, must not move it backwards — that asks for a range twice and
 * duplicates every op in it.
 */
test("⚠⚠ the replay cursor never goes backwards", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver(welcome(50));
  assert.equal(c.clock(), 50);
  h.last().deliver({ t: "op", ops: [], from: "other", clock: 12 });
  assert.equal(c.clock(), 50, "a lower clock is ignored");
  h.last().deliver({ t: "op", ops: [], from: "other", clock: 51 });
  assert.equal(c.clock(), 51);
});

/* ── reconnect ────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **BACKOFF RESETS ON THE HANDSHAKE, NOT ON THE SOCKET OPENING.** A server
 * that accepts the connection and then refuses the hello opens the socket every
 * single time — so resetting in `onopen` (which is what the MCP bridge does, and
 * is right for a bridge with no handshake) would retry it once a second for
 * ever.
 */
test("⚠⚠⚠ backoff grows while the handshake keeps failing, and resets only on `welcome`", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();

  const waits: number[] = [];
  for (let i = 0; i < 4; i++) {
    h.last().accept(); // the socket OPENS every time…
    h.last().drop(); //  …and dies before `welcome`
    waits.push(h.pending()[0]!);
    h.tick();
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000], "an opened-but-unjoined socket must still back off");

  h.last().accept();
  h.last().deliver(welcome());
  assert.equal(c.state().phase, "joined");
  h.last().drop();
  assert.equal(h.pending()[0], 1000, "a successful join resets the backoff");
});

test("⚠ backoff is capped, so a long outage does not become an hour", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  let last = 0;
  for (let i = 0; i < 12; i++) {
    h.last().accept();
    h.last().drop();
    last = h.pending()[0]!;
    h.tick();
  }
  assert.equal(last, 15000);
  assert.equal(c.state().phase, "dialling");
});

test("⚠ a dial that THROWS is an outage, not an answer — it retries", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  FakeSocket.failNext = true;
  c.connect();
  assert.equal(h.count(), 0, "no socket was created");
  assert.equal(c.state().phase, "retrying");
  h.tick();
  assert.equal(h.count(), 1, "…and it dialled again");
});

/* ── ⚠⚠⚠ a refusal is an ANSWER ──────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE CHECK THIS FILE EXISTS FOR.** A refusal is not an outage: the same
 * client will be refused the same way for ever, and a reconnect loop against it
 * is a denial-of-service aimed at the customer's own server. ⚠ `schema_mismatch`
 * is the one THIS repo can cause — bumping the markup major refuses every client
 * at the handshake.
 *
 * ⚠⚠ **The refusal here carries `fatal: true`, which is what the server actually
 * sends** (`ws-host/src/host.ts` decides per message and then closes the socket).
 * The two tests below cover the codes, which are NOT the signal.
 */
test("⚠⚠⚠ a fatal refusal STOPS, and does not reconnect", () => {
  for (const code of FATAL_ERROR_CODES) {
    const h = harness();
    const seen: CollabState[] = [];
    const c = createCollabClient(OPTS, h.transport, { onStateChange: (s) => seen.push(s) });
    c.connect();
    h.last().accept();
    h.last().deliver({ t: "error", code, message: "no", fatal: true });

    /* ⚠ Narrowed through a local, not `c.state().phase === … && c.state().code`:
       two calls give TypeScript two unrelated values and the second is not
       narrowed by the first. */
    const st = c.state();
    assert.equal(st.phase, "refused", `${code} must be terminal`);
    assert.equal(st.phase === "refused" ? st.code : null, code, "…and it must say which");
    assert.deepEqual(h.pending(), [], `${code} scheduled a retry`);
    assert.ok(h.last().closed, "…and the socket is closed");

    /* ⚠ The control: the close handler must not resurrect it either. */
    h.last().drop();
    assert.deepEqual(h.pending(), [], "the close after a refusal must not schedule a retry");
    assert.ok(seen.some((s) => s.phase === "refused"));
  }
});

/**
 * ⚠⚠ **AN UNKNOWN ERROR CODE RETRIES, and that direction is deliberate.** The
 * cost of retrying a fatal error is a loop the user can see and stop; the cost of
 * stopping on a transient one is a client that silently never comes back.
 */
test("⚠⚠ an error code this client does not know is treated as TRANSIENT", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver({ t: "error", code: "someNewServerCode" });
  assert.notEqual(c.state().phase, "refused");
  h.last().drop();
  assert.equal(h.pending().length, 1, "it still reconnects");
});

/**
 * ⚠⚠⚠ **THE TWO DIRECTIONS A CODE-KEYED LIST GOT WRONG, and both were real.**
 *
 * `sendError(conn, code, message, fatal)` decides per MESSAGE, so the same code
 * arrives both ways. This client used to key on the code and therefore:
 *
 * 1. **lost the room for good on a read-only refusal.** `unauthorized` /
 *    *"your role is read-only"* is sent NON-fatal — the server keeps the
 *    connection — and a viewer who tried one stroke stopped receiving everybody
 *    else's work for the rest of the session.
 * 2. **looped for ever against a refused handshake.** `bad_message` /
 *    *"protocol 1 required"* is sent FATAL and was not on the list, so the client
 *    re-dialled a server that had already answered it.
 *
 * ▶ Both are the `fatal` flag, and nothing else. Neither case is expressible in
 * a list of codes, which is why there is no longer one doing this job.
 */
test("⚠⚠⚠ `fatal` decides, not the code — a read-only refusal is survivable", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver(welcome());
  assert.equal(c.state().phase, "joined");

  /* The server's own wording, non-fatal, connection kept. */
  h.last().deliver({ t: "error", code: "unauthorized", message: "your role is read-only", fatal: false });
  assert.notEqual(c.state().phase, "refused", "a read-only refusal must not end the session");
  assert.equal(c.state().phase, "joined", "…and it is still in the room");
});

test("⚠⚠⚠ `fatal` decides, not the code — a fatal `bad_message` STOPS", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  /* ⚠ `bad_message` is not in FATAL_ERROR_CODES and must still be terminal here. */
  h.last().deliver({ t: "error", code: "bad_message", message: "protocol 1 required", fatal: true });
  const st = c.state();
  assert.equal(st.phase, "refused", "a fatal refusal is terminal whatever its code");
  assert.deepEqual(h.pending(), [], "…and it scheduled no retry");
  h.last().drop();
  assert.deepEqual(h.pending(), [], "…nor on the close that follows it");
});

/**
 * ⚠ The fallback, for a server predating the `fatal` field: with no flag at all
 * the CODE is read, and only for the two that a retry can never fix.
 */
test("⚠ with no `fatal` field, the short code list is the fallback", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver({ t: "error", code: "schema_mismatch", message: "server schema 2.0.0" });
  assert.equal(c.state().phase, "refused", "schema_mismatch can never succeed by waiting");

  const h2 = harness();
  const c2 = createCollabClient(OPTS, h2.transport);
  c2.connect();
  h2.last().accept();
  h2.last().deliver({ t: "error", code: "unauthorized", message: "no flag" });
  assert.notEqual(c2.state().phase, "refused", "…and an ambiguous code falls toward retrying");
});

/* ── frames ───────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **`JSON.parse("null")` SUCCEEDS**, the catch does not fire, and the next
 * property access throws out of the handler as an unhandled rejection — on a
 * four-byte frame. Recorded in `mcpBridge.test.ts`, guarded here rather than
 * rediscovered.
 */
test("⚠⚠ malformed frames are survived, `null` included", () => {
  const h = harness();
  const bad: unknown[] = [];
  const c = createCollabClient(OPTS, h.transport, { onOtherFrame: (r) => bad.push(r) });
  c.connect();
  h.last().accept();
  for (const junk of ["null", "", "[", "7", '"a string"', "[1,2]", "{}"]) {
    assert.doesNotThrow(() => h.last().deliver(junk), `threw on ${JSON.stringify(junk)}`);
  }
  assert.equal(c.state().phase, "handshaking", "none of it disturbed the connection");
});

/**
 * ⚠⚠ Another product's frame is CORRECT traffic and must not reach `onFrame`;
 * one we should have understood must not be silently dropped. The client passes
 * `parseServerFrame`'s three-way reading straight through.
 */
test("⚠⚠ a sibling product's frame is reported separately from a frame we should know", () => {
  const h = harness();
  const ours: unknown[] = [];
  const other: { kind: string; t?: string | null }[] = [];
  const c = createCollabClient(OPTS, h.transport, {
    onFrame: (f) => ours.push(f),
    onOtherFrame: (r) => other.push(r),
  });
  c.connect();
  h.last().accept();
  h.last().deliver(welcome());
  h.last().deliver({ t: "sheetOp", ops: [] });
  h.last().deliver({ t: "welcome", clientId: "x" }); // ours, malformed

  assert.equal(ours.length, 1, "only the good welcome reached onFrame");
  assert.deepEqual(
    other.map((o) => o.kind),
    ["other", "unknown"],
    "the sibling's frame and the malformed one are reported as different things",
  );
});

/* ── sending, and the lifecycle ───────────────────────────────────────────── */

/**
 * ⚠⚠ **`send` REPORTS whether it went out.** A caller that assumed delivery
 * would drop markups silently while reconnecting — step 5 has to know, because
 * an op that never left must be re-minted from the scene rather than lost.
 */
test("⚠⚠ send refuses before `welcome` and after a drop, and says so", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  /* ⚠ NOT `as const` — that makes `ops` readonly and the frame stops matching
     `ClientFrame`. Caught by `npm test`'s typecheck, not by `node --test`:
     tsx strips types without checking them, so the suite was green over code
     that does not compile. */
  /* ⚠⚠ `{ op: "add", id: "m1" }` was not an op — the wire's union discriminates
     on `kind` and carries a `docId` and a Lamport stamp. The old mirror accepted
     it, which is how a test fixture came to disagree with every real server. */
  const op: ClientFrame = {
    t: "op",
    ops: [{ kind: "delete", docId: "d1", id: "m1", ts: 1, author: "c-me" }],
  };

  assert.equal(c.send(op), false, "not connected");
  c.connect();
  assert.equal(c.send(op), false, "dialling");
  h.last().accept();
  assert.equal(c.send(op), false, "handshaking — the room has not accepted us yet");
  h.last().deliver(welcome());
  assert.equal(c.send(op), true);
  h.last().drop();
  assert.equal(c.send(op), false, "the socket is gone");
});

test("⚠ disconnect stops everything and does not reconnect", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver(welcome());
  c.disconnect();
  assert.equal(c.state().phase, "idle");
  assert.ok(h.last().closed);
  assert.deepEqual(h.pending(), [], "no retry was left armed");
  h.last().drop();
  assert.deepEqual(h.pending(), [], "…and the close handler did not arm one");
});

test("⚠ keepalive pings only while joined, and stop on disconnect", () => {
  const h = harness();
  const c = createCollabClient({ ...OPTS, pingMs: 5000 }, h.transport);
  c.connect();
  h.last().accept();
  const beforeJoin = h.last().frames.length;
  h.last().deliver(welcome());
  h.tick();
  const pings = h.last().frames.filter((f) => f.t === "ping");
  assert.equal(pings.length, 1, `a ping went out after joining (frames before join: ${beforeJoin})`);
  c.disconnect();
  h.tick();
  assert.equal(h.last().frames.filter((f) => f.t === "ping").length, 1, "no ping after disconnect");
});

test("⚠ connect() twice does not open two sockets — one active connection", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  c.connect();
  assert.equal(h.count(), 1);
});

/* ── the reconnect fast-path ──────────────────────────────────────────────── */

/**
 * ## ⚠⚠⚠ A `welcome` IS NOT THE ONLY WAY A HANDSHAKE SUCCEEDS
 *
 * Read from the servers repo at `origin/main` on 2026-09-10, before writing any
 * `since`-replay: when a client sends `hello.since` and the room's op-log still
 * covers it, `Room.join` (`packages/sync-core/src/room.ts`) returns `{ kind: "delta" }`
 * and the host (`packages/ws-host/src/host.ts`) answers with an **ordinary op frame** —
 * `{ t: "op", ops, from: "server", clock }` — and **no `welcome` at all**.
 *
 * ⚠⚠ This client already sends `since` on every reconnect once a clock has been
 * seen, so it is not a corner case: **the first network blip of any real
 * session takes this path.**
 *
 * ⚠⚠⚠ And the old failure was silent in the worst available way. Waiting for a
 * `welcome` that never comes leaves the client in `handshaking` FOR EVER:
 * backoff never resets, `startPing()` never starts so the server eventually
 * drops us, and `onStateChange`'s `phase === "joined"` never fires — so every
 * op queued while the socket was down **stays queued**, over a live working
 * socket, while the panel reads "Connected — joining the room…".
 */

/** The reconnect answer, shaped as `ws-host` actually sends it. ⚠ `from` is the
 *  literal string "server", not a client id — replayed ops have no author
 *  connection to attribute them to. */
const deltaJoin = (clock = 43) => ({
  t: "op",
  ops: [] as unknown[],
  from: "server",
  clock,
});

test("⚠⚠⚠ a reconnect answered with a DELTA, not a welcome, still reaches `joined`", () => {
  const h = harness();
  const seen: string[] = [];
  const c = createCollabClient(OPTS, h.transport, { onStateChange: (s) => seen.push(s.phase) });
  c.connect();
  h.last().accept();
  h.last().deliver(welcome(42));
  assert.equal(c.state().phase, "joined", "the first connect still needs its welcome");

  h.last().drop();
  h.tick();
  h.last().accept();
  assert.equal(h.last().frames[0]!.since, 42, "…and the reconnect asks for the gap");

  /* ⚠ The server's answer to that ask. No welcome follows it, ever. */
  h.last().deliver(deltaJoin(43));
  assert.equal(
    c.state().phase,
    "joined",
    "the client waited for a welcome the delta path never sends — it would hang in `handshaking` for ever",
  );
  assert.equal(c.clock(), 43, "…and the replay cursor moved with it");
  assert.ok(seen.includes("joined"), "onStateChange must fire — it is what flushes the queued ops");
});

/**
 * ⚠⚠ **THE PING IS THE PART THAT FAILS LATER, AND SO FAILS QUIETLY.** Without a
 * keepalive the server drops the connection after its idle timeout, which
 * reads as an unstable network rather than as a handshake that never completed.
 */
test("⚠⚠ a delta-joined session starts its keepalive, like a welcomed one", () => {
  const h = harness();
  const c = createCollabClient({ ...OPTS, pingMs: 5000 }, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver(welcome(42));
  h.last().drop();
  h.tick();
  h.last().accept();
  h.last().deliver(deltaJoin(43));
  assert.ok(h.pending().includes(5000), `no ping timer after a delta join: ${JSON.stringify(h.pending())}`);
});

/**
 * ⚠⚠⚠ **THE CONTROL, AND IT IS THE ONE THAT KEEPS THE FIX FROM BEING A HOLE.**
 * "Any frame means joined" must NOT swallow a fatal refusal — that is an ANSWER,
 * and treating it as a successful handshake would put the client in a room the
 * server has just told it it cannot enter, silently, for ever.
 */
test("⚠⚠⚠ …but a fatal refusal is still a refusal, not a handshake", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver({ t: "error", code: "schema_mismatch", message: "server schema 2.0.0", fatal: true });
  assert.equal(c.state().phase, "refused");
  assert.notEqual(c.state().phase, "joined");
});

/**
 * ⚠ The other half of the control: a NON-fatal error must not be read as a join
 * either way round — it should neither refuse nor silently promote. A read-only
 * role's rejected op arrives as an error on a perfectly healthy session.
 */
test("⚠ a non-fatal error on an already-joined session changes nothing", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver(welcome(42));
  h.last().deliver({ t: "error", code: "read_only", message: "no", fatal: false });
  assert.equal(c.state().phase, "joined", "a refused op must not tear down the session");
});

test("1001 server_shutdown resets backoff to initial 1s, tags retrying reason, and resumes from since", () => {
  const h = harness();
  const c = createCollabClient(OPTS, h.transport);
  c.connect();
  h.last().accept();
  h.last().deliver(welcome(42));

  h.last().drop(1001, "server_shutdown");
  assert.deepEqual(c.state(), { phase: "retrying", inMs: 1000, attempt: 0, reason: "server_shutdown" });
  assert.equal(h.pending()[0], 1000);

  h.tick();
  h.last().accept();
  assert.equal(h.last().frames[0]!.since, 42);
});

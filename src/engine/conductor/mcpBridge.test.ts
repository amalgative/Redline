import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { conductor } from "./conductor.ts";
import { isMcpBridgeConnected, startMcpBridge, stopMcpBridge } from "./mcpBridge.ts";

/**
 * The MCP bridge — **the entry point every AI client reaches the app through**,
 * and it shipped with no test.
 *
 * ## Why this one matters out of proportion to its 92 lines
 *
 * `conductor.manifest()` is the tool list an MCP client sees, and
 * `conductor.dispatch` is how it acts. Everything an assistant can do to a
 * drawing crosses this file. Its failures are all SILENT by construction: a
 * dropped frame, a mispaired response id, or a reconnect that never fires all
 * look identical to "the model chose not to do anything". There is no error
 * path a user would ever see.
 *
 * ## ⚠⚠ The frames are swept, not listed
 *
 * A malformed-input test that lists three bad frames proves the three its
 * author thought of. The sweep below feeds **every shape the wire can carry**
 * — non-JSON, JSON that is not an object, the wrong `t`, a missing or
 * non-string `id`, a missing `name`, binary data — and asserts the same two
 * things of all of them: nothing is sent back, and nothing throws. A throw
 * inside `onmessage` would kill the socket and take the bridge down until the
 * next reconnect, from one bad byte.
 *
 * ⚠ **`conductor` here has no actions registered** — they live in `./actions`,
 * which this module does not import. That is deliberate isolation, not an
 * oversight: dispatching an unknown name returns `{ok:false}` without touching a
 * document, so these tests cannot mutate app state. The id-correlation and
 * framing behaviour under test is identical either way.
 */

interface Frame {
  t?: string;
  id?: string;
  [k: string]: unknown;
}

/**
 * A WebSocket stand-in.
 *
 * ⚠ `readyState` and the `OPEN` constant are load-bearing: `mcpBridge` gates its
 * reply on `ws.readyState === WebSocket.OPEN`, so a fake that omits them would
 * make every reply silently vanish and the tests would "pass" by never
 * asserting a send.
 */
class FakeWS {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWS[] = [];
  /** Set to throw from the constructor, to exercise the dial-failure path. */
  static failNext = false;

  readyState = FakeWS.CONNECTING;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    if (FakeWS.failNext) {
      FakeWS.failNext = false;
      throw new Error("dial failed");
    }
    FakeWS.instances.push(this);
  }

  send(s: string): void {
    this.sent.push(s);
  }

  close(): void {
    this.closed = true;
    this.readyState = FakeWS.CLOSED;
    this.onclose?.();
  }

  // ── test drivers ──
  open(): void {
    this.readyState = FakeWS.OPEN;
    this.onopen?.();
  }
  recv(data: unknown): void {
    this.onmessage?.({ data });
  }
  frames(): Frame[] {
    return this.sent.map((s) => JSON.parse(s) as Frame);
  }
}

const g = globalThis as unknown as { WebSocket?: unknown };
let savedWS: unknown;

beforeEach(() => {
  savedWS = g.WebSocket;
  g.WebSocket = FakeWS;
  FakeWS.instances = [];
  FakeWS.failNext = false;
});

afterEach(() => {
  // ⚠ Module-level state (socket, currentUrl, backoff, the reconnect timer)
  // outlives a test. Without this, one test's live socket answers the next
  // test's assertions and the failure looks like a logic bug in the module.
  stopMcpBridge();
  g.WebSocket = savedWS;
});

const only = (): FakeWS => {
  assert.equal(FakeWS.instances.length, 1, `expected one socket, got ${FakeWS.instances.length}`);
  return FakeWS.instances[0];
};

test("⚠⚠ on open it publishes the conductor's manifest — that IS the tool list a client sees", () => {
  startMcpBridge("ws://localhost:7000");
  const ws = only();
  assert.equal(ws.url, "ws://localhost:7000");
  assert.deepEqual(ws.sent, [], "nothing may be sent before the socket opens");
  ws.open();
  const [frame] = ws.frames();
  assert.equal(frame.t, "manifest");
  assert.deepEqual(frame.tools, conductor.manifest(), "the published manifest must BE the conductor's, not a copy that can drift");
});

test("⚠⚠ a dispatch is answered on the SAME id — a mispaired reply is an answer to the wrong question", async () => {
  startMcpBridge("ws://x");
  const ws = only();
  ws.open();
  ws.recv(JSON.stringify({ t: "dispatch", id: "req-42", name: "definitely.notAnAction", params: { a: 1 } }));
  await new Promise((r) => setImmediate(r)); // dispatch is async
  const reply = ws.frames().find((f) => f.t === "result");
  assert.ok(reply, "a dispatch must always be answered — a client blocks forever otherwise");
  assert.equal(reply.id, "req-42", "the reply id must match the request id exactly");
  assert.equal(reply.ok, false);
  assert.match(String(reply.error), /Unknown action/, "an unroutable name is reported, not swallowed");
});

test("⚠⚠ FRAME SWEEP: every malformed shape is ignored, and none of them throws", async () => {
  startMcpBridge("ws://x");
  const ws = only();
  ws.open();
  const before = ws.sent.length;

  const BAD: unknown[] = [
    "not json at all",
    "",
    "{",
    "null",
    "123",
    '"a string"',
    "[]",
    JSON.stringify({}), // no t
    JSON.stringify({ t: "manifest" }), // wrong direction
    JSON.stringify({ t: "dispatch" }), // no id, no name
    JSON.stringify({ t: "dispatch", id: "x" }), // no name
    JSON.stringify({ t: "dispatch", name: "a.b" }), // no id
    JSON.stringify({ t: "dispatch", id: 7, name: "a.b" }), // id not a string
    JSON.stringify({ t: "dispatch", id: "x", name: 7 }), // name not a string
    JSON.stringify({ t: "dispatch", id: null, name: "a.b" }),
    new Uint8Array([1, 2, 3]), // binary — `ev.data` is not a string
    { t: "dispatch", id: "x", name: "a.b" }, // an object, not the JSON text
  ];

  for (const data of BAD) {
    // ⚠ A throw here would propagate out of `onmessage` and kill the socket:
    // one bad byte from the server would take the bridge down until a reconnect.
    assert.doesNotThrow(() => ws.recv(data), `threw on: ${String(data).slice(0, 40)}`);
  }
  await new Promise((r) => setImmediate(r));
  assert.equal(ws.sent.length, before, `a malformed frame was answered: ${ws.sent.slice(before).join(" | ")}`);
});

test("⚠ a reply is NOT sent on a socket that has been replaced — a stale answer goes to the wrong peer", async () => {
  startMcpBridge("ws://a");
  const first = only();
  first.open();
  first.recv(JSON.stringify({ t: "dispatch", id: "slow", name: "definitely.notAnAction" }));
  // Retarget before the async dispatch settles: the module's `socket === ws`
  // guard is the only thing stopping the answer going out on a dead socket.
  startMcpBridge("ws://b");
  await new Promise((r) => setImmediate(r));
  assert.ok(!first.frames().some((f) => f.t === "result"), "answered on the replaced socket");
});

test("⚠ startMcpBridge is idempotent for the same url, and retargeting closes the old socket", () => {
  startMcpBridge("ws://same");
  const first = only();
  first.open();
  startMcpBridge("ws://same");
  assert.equal(FakeWS.instances.length, 1, "the same url must not dial a second socket");
  startMcpBridge("ws://other");
  assert.equal(FakeWS.instances.length, 2, "a new url must dial");
  assert.equal(first.closed, true, "the previous socket must be closed, not leaked");
});

test("⚠⚠ isMcpBridgeConnected tracks the socket's real state, not merely 'we called start'", () => {
  assert.equal(isMcpBridgeConnected(), false, "nothing started");
  startMcpBridge("ws://x");
  assert.equal(isMcpBridgeConnected(), false, "dialled but not open yet — a status light must not lie");
  const ws = only();
  ws.open();
  assert.equal(isMcpBridgeConnected(), true);
  ws.close();
  assert.equal(isMcpBridgeConnected(), false, "closed");
  stopMcpBridge();
  assert.equal(isMcpBridgeConnected(), false);
});

test("⚠⚠ BACKOFF SWEEP: reconnect delay doubles from 1s and CAPS at 15s, then resets on a good open", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  startMcpBridge("ws://x");
  const seen: number[] = [];
  let ws = only();

  // Each close schedules the next attempt; tick past it and a new socket dials.
  for (let i = 0; i < 8; i++) {
    const n = FakeWS.instances.length;
    ws.close();
    // Find the delay by ticking until another socket appears.
    let waited = 0;
    while (FakeWS.instances.length === n && waited < 60000) {
      t.mock.timers.tick(250);
      waited += 250;
    }
    seen.push(waited);
    ws = FakeWS.instances[FakeWS.instances.length - 1];
  }

  // Doubling, then pinned at the cap — asserted as a SHAPE, so the exact tick
  // granularity above cannot make it brittle.
  assert.ok(seen[0] <= 1250, `first retry should be ~1s, was ${seen[0]}ms`);
  for (let i = 1; i < seen.length; i++) {
    assert.ok(seen[i] >= seen[i - 1], `backoff went backwards: ${seen.join(",")}`);
    assert.ok(seen[i] <= 15250, `backoff exceeded the 15s cap: ${seen[i]}ms`);
  }
  assert.ok(seen[seen.length - 1] >= 15000, `never reached the cap: ${seen.join(",")}`);

  // A successful open must reset it, or one bad night leaves every later
  // reconnect 15s slow for the rest of the session.
  ws.open();
  const n = FakeWS.instances.length;
  ws.close();
  let waited = 0;
  while (FakeWS.instances.length === n && waited < 60000) {
    t.mock.timers.tick(250);
    waited += 250;
  }
  assert.ok(waited <= 1250, `backoff did not reset after a good open: ${waited}ms`);
});

test("⚠⚠ stopMcpBridge cancels the pending reconnect — a stopped bridge must STAY stopped", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  startMcpBridge("ws://x");
  const ws = only();
  ws.close(); // schedules a reconnect
  stopMcpBridge();
  t.mock.timers.tick(120000);
  assert.equal(FakeWS.instances.length, 1, "the bridge reconnected after being stopped — opt-out must mean opt-out");
});

test("⚠ a socket that fails to DIAL still retries — the server may simply not be up yet", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  FakeWS.failNext = true;
  startMcpBridge("ws://x");
  assert.equal(FakeWS.instances.length, 0, "the constructor threw, so no socket exists");
  t.mock.timers.tick(2000);
  assert.equal(FakeWS.instances.length, 1, "a failed dial must schedule a retry, not give up silently");
});

test("⚠ onerror closes the socket, which is what drives the retry", () => {
  startMcpBridge("ws://x");
  const ws = only();
  ws.open();
  ws.onerror?.();
  assert.equal(ws.closed, true, "an errored socket must be closed so onclose can schedule the retry");
});

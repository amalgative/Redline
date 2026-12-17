import { test } from "node:test";
import assert from "node:assert/strict";
import { createCollabSync, describeQueuedOp, type FrameScheduler, type SceneBridge } from "./collabSync.ts";
import type { MarkupOp, OpBroadcast, Welcome } from "./collabProtocol.ts";
import type { Markup } from "../engine/scene/markup.ts";
import type { Layer } from "../engine/scene/layer.ts";

/**
 * §H12 step 5 — op minting and application, driven with no store and no frames.
 *
 * ⚠ The store and the scheduler are injected (`collabClient.test.ts`'s
 * discipline), so per-frame coalescing is asserted by TURNING a frame rather
 * than by waiting 16ms for one. A coalescing test that sleeps is both slow and
 * flaky, and it would still not say which frame an op landed in.
 *
 * ## ⚠⚠ WHAT THIS FILE CANNOT ANSWER
 *
 * Whether the ops it mints are ones a real room ACCEPTS. That is §H12.7's gate —
 * two clients in one room with the server product running — and it is named as
 * owed rather than faked. What is checked here is that a frame the servers can
 * really emit is applied, and that the shapes minted match the wire's union;
 * `collabProtocolDrift.test.ts` holds the second half of that.
 */

/* ── the doubles ──────────────────────────────────────────────────────────── */

const style = {
  strokeColor: "#ff0000",
  strokeWidth: 2,
  strokeOpacity: 1,
  fillColor: null,
  fillOpacity: 1,
  lineStyle: "solid",
} as const;

/** A rectangle. ⚠ Cast once, here, so no test carries the noise. */
const rect = (id: string, x = 0): Markup =>
  ({
    id,
    type: "rectangle",
    page: 0,
    layerId: null,
    ...style,
    author: "dev",
    createdAt: 1,
    subject: "Rectangle",
    x,
    y: 0,
    width: 10,
    height: 10,
  }) as unknown as Markup;

const layer = (id: string): Layer =>
  ({ id, name: id, visible: true, locked: false, printable: true }) as unknown as Layer;

/**
 * A scene store stand-in.
 *
 * ⚠⚠ It notifies on EVERY write, exactly as zustand does — including a write
 * that changes nothing. That is the property the diff has to survive, and a
 * double that only notified on a real change would test a store nobody has.
 */
function fakeStore(initial: { markups?: Markup[]; layers?: Layer[] } = {}) {
  const docs = new Map<string, { markups: Markup[]; layers: Layer[] }>();
  const listeners = new Set<() => void>();
  docs.set("d1", { markups: initial.markups ?? [], layers: initial.layers ?? [] });
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  const bridge: SceneBridge = {
    read: (docId) => docs.get(docId) ?? { markups: [], layers: [] },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setMarkups: (docId, ms) => {
      const d = docs.get(docId) ?? { markups: [], layers: [] };
      docs.set(docId, { ...d, markups: ms });
      notify();
    },
    setLayers: (docId, ls) => {
      const d = docs.get(docId) ?? { markups: [], layers: [] };
      docs.set(docId, { ...d, layers: ls });
      notify();
    },
  };
  return {
    bridge,
    read: (docId = "d1") => docs.get(docId)!,
    /** A LOCAL edit — what a tool or a command would do. */
    local(fn: (d: { markups: Markup[]; layers: Layer[] }) => { markups: Markup[]; layers: Layer[] }, docId = "d1") {
      docs.set(docId, fn(docs.get(docId)!));
      notify();
    },
    /** ⚠ A write that changes nothing, to prove the diff and not the notify. */
    touch(docId = "d1") {
      docs.set(docId, { ...docs.get(docId)! });
      notify();
    },
  };
}

/** A frame loop a test turns by hand. */
function fakeFrames() {
  const q: (() => void)[] = [];
  const frames: FrameScheduler = { schedule: (fn) => void q.push(fn) };
  return {
    frames,
    pending: () => q.length,
    /** Run every scheduled frame once. */
    turn() {
      const due = q.splice(0, q.length);
      for (const fn of due) fn();
      return due.length;
    },
  };
}

function harness(
  initial?: { markups?: Markup[]; layers?: Layer[] },
  opts?: { accept?: boolean; roomDocId?: string },
) {
  const store = fakeStore(initial);
  const loop = fakeFrames();
  const batches: MarkupOp[][] = [];
  let accept = opts?.accept ?? true;
  const sync = createCollabSync(
    /* ⚠ `roomDocId` defaults to `docId`, so every test written before §H12.7
       keeps its old meaning; the ones that pass it are the ones about the
       split. */
    { docId: "d1", roomDocId: opts?.roomDocId, clientId: "c-me" },
    store.bridge,
    loop.frames,
    (ops) => {
      batches.push(ops);
      return accept;
    },
  );
  return {
    store,
    loop,
    sync,
    batches,
    setAccept: (v: boolean) => {
      accept = v;
    },
    /** Every op sent, flattened. */
    ops: () => batches.flat(),
  };
}

const broadcast = (ops: MarkupOp[], from = "c-them", clock = 1): OpBroadcast =>
  ({ t: "op", ops, from, clock }) as OpBroadcast;

/* ── minting ──────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **THE PROPERTY THE WHOLE DESIGN RESTS ON.** §H12.1 refused minting at the
 * command bus because five scene mutations bypass it — the live drag among them.
 * A diff cannot have that failure mode: it does not know which path wrote.
 */
test("⚠⚠⚠ a markup that appears in the store is minted, whatever wrote it", () => {
  const h = harness();
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  assert.equal(h.loop.pending(), 1, "a frame was scheduled");
  h.loop.turn();
  assert.equal(h.ops().length, 1);
  const op = h.ops()[0]!;
  assert.equal(op.kind, "put");
  assert.equal(op.docId, "d1");
  assert.equal(op.kind === "put" ? op.markup.id : null, "m1");
});

test("⚠ a markup that disappears is minted as a delete", () => {
  const h = harness({ markups: [rect("m1"), rect("m2")] });
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: d.markups.filter((m) => m.id !== "m1") }));
  h.loop.turn();
  assert.deepEqual(
    h.ops().map((o) => [o.kind, o.kind === "delete" ? o.id : null]),
    [["delete", "m1"]],
  );
});

/**
 * ⚠⚠ **A write that changes nothing must mint nothing.** zustand notifies on
 * every `set`, and the tool change and the selection change are two of the most
 * frequent writes in the app. A subscriber that minted on notification would
 * send a full `put` for every markup each time somebody clicked.
 */
test("⚠⚠ a store write that changes no markup mints nothing at all", () => {
  const h = harness({ markups: [rect("m1")] });
  h.sync.start();
  h.store.touch();
  h.store.touch();
  assert.equal(h.sync.queued(), 0, "nothing was minted");
  assert.equal(h.loop.pending(), 0, "…and no frame was even scheduled");
});

/**
 * ⚠⚠⚠ **COALESCE, DO NOT SUPPRESS** — §H12.1. Ten pointer moves inside one
 * frame are ONE op carrying the LAST value, and the next frame sends another.
 * Chatty is the correct trade: the intermediate ops are what make a colleague's
 * drag visible as it happens.
 */
test("⚠⚠⚠ a drag is one op per FRAME, carrying the last value — not one per move", () => {
  const h = harness({ markups: [rect("m1", 0)] });
  h.sync.start();
  for (let x = 1; x <= 10; x += 1) h.store.local((d) => ({ ...d, markups: [rect("m1", x)] }));
  assert.equal(h.loop.pending(), 1, "ten moves scheduled ONE frame");
  h.loop.turn();
  assert.equal(h.batches.length, 1);
  assert.equal(h.batches[0]!.length, 1, "one op for the entity, not ten");
  const op = h.batches[0]![0]!;
  assert.equal(op.kind === "put" ? (op.markup as unknown as Markup & { x: number }).x : null, 10, "the LAST value");

  /* ⚠ And the next frame is a second op — the drag stays live. */
  h.store.local((d) => ({ ...d, markups: [rect("m1", 11)] }));
  h.loop.turn();
  assert.equal(h.batches.length, 2, "the following frame sends again");
});

/**
 * ⚠⚠ **THE KEY IS THE ENTITY, NOT THE OP KIND**, and this is the case that
 * proves it: drawn and deleted inside one frame is a `delete`, alone. Keying on
 * kind would send a `put` and a `delete` for one markup with two stamps, and let
 * their arrival order decide whether it exists.
 */
test("⚠⚠ put-then-delete in ONE frame comes out as a single delete", () => {
  const h = harness();
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  h.store.local((d) => ({ ...d, markups: [] }));
  h.loop.turn();
  assert.equal(h.ops().length, 1);
  assert.equal(h.ops()[0]!.kind, "delete");
});

/** ⚠ Two markups in one frame are two ops — coalescing is per ENTITY. */
test("⚠ two different markups in one frame are two ops, in order", () => {
  const h = harness();
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  h.store.local((d) => ({ ...d, markups: [rect("m1"), rect("m2")] }));
  h.loop.turn();
  assert.deepEqual(
    h.ops().map((o) => (o.kind === "put" ? o.markup.id : o.kind)),
    ["m1", "m2"],
  );
});

/**
 * ⚠ Layers are WHOLE-LIST LWW on the wire, so the resulting list IS the op —
 * there is nothing to diff inside it, and two changes in a frame coalesce to the
 * last for the same reason.
 */
test("⚠ a layer change mints one whole-list op, coalesced to the last", () => {
  const h = harness({ layers: [layer("L0")] });
  h.sync.start();
  h.store.local((d) => ({ ...d, layers: [layer("L0"), layer("L1")] }));
  h.store.local((d) => ({ ...d, layers: [layer("L0"), layer("L1"), layer("L2")] }));
  h.loop.turn();
  assert.equal(h.ops().length, 1);
  const op = h.ops()[0]!;
  assert.equal(op.kind, "layers");
  assert.deepEqual(op.kind === "layers" ? op.layers.map((l) => l.id) : [], ["L0", "L1", "L2"]);
});

/**
 * ⚠ The Lamport stamp advances and carries the author. `ops.ts` breaks ties on
 * `author` for determinism across replicas, so an op without one is an op the
 * room cannot order against a concurrent edit.
 */
test("⚠ every op carries an advancing Lamport stamp and the author", () => {
  const h = harness();
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  h.store.local((d) => ({ ...d, markups: [rect("m1"), rect("m2")] }));
  h.loop.turn();
  const ts = h.ops().map((o) => o.ts);
  assert.deepEqual([...ts].sort((a, b) => a - b), ts, "stamps do not go backwards");
  assert.ok(new Set(ts).size === ts.length, "…and no two ops share one");
  assert.deepEqual(new Set(h.ops().map((o) => o.author)), new Set(["c-me"]));
});

/**
 * ⚠⚠ **A REMOTE STAMP ADVANCES OUR CLOCK.** A Lamport clock is not a counter:
 * `ops.ts` requires it to be *"advanced past any ts the client has seen"*. A
 * client that counted its own ops would mint stamps below a colleague's and lose
 * every race against them, permanently, with no error anywhere.
 */
test("⚠⚠ our clock advances past a remote op's stamp", () => {
  const h = harness();
  h.sync.start();
  h.sync.applyOps(broadcast([{ kind: "delete", docId: "d1", id: "nope", ts: 500, author: "c-them" }]));
  assert.ok(h.sync.lamport() >= 500);
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  h.loop.turn();
  assert.ok(h.ops()[0]!.ts > 500, "the next op we mint beats what we have seen");
});

/* ── echo suppression, both loops ─────────────────────────────────────────── */

/**
 * ⚠⚠⚠ **ECHO LOOP 1 — the one that never terminates.** Applying a remote op
 * writes to the same store the subscriber is watching. Without the `applying`
 * guard the client mints an op for a colleague's markup and sends it back, and
 * two clients each being helpful never stop.
 */
test("⚠⚠⚠ applying a remote op mints NOTHING — the loop that never terminates", () => {
  const h = harness();
  h.sync.start();
  const report = h.sync.applyOps(broadcast([{ kind: "put", docId: "d1", markup: rect("m1") as unknown as { id: string }, ts: 3, author: "c-them" }]));
  assert.equal(report.put, 1, "it WAS applied");
  assert.deepEqual(h.store.read().markups.map((m) => m.id), ["m1"], "…and the store really changed");
  assert.equal(h.sync.queued(), 0, "…and nothing was minted from it");
  assert.equal(h.loop.pending(), 0, "…and no frame was scheduled");
});

/**
 * ⚠⚠⚠ **ECHO LOOP 2 — the one that is invisible until it is not.** The server
 * fans an accepted op back to its author. Re-applying our own `put` looks
 * harmless because the value is the same — until it arrives mid-drag, when it
 * re-asserts a position the hand has already moved past.
 */
test("⚠⚠⚠ our OWN op coming back is dropped on `from`, and counted", () => {
  const h = harness({ markups: [rect("m1", 9)] });
  h.sync.start();
  const stale = { kind: "put", docId: "d1", markup: rect("m1", 0) as unknown as { id: string }, ts: 2, author: "c-me" } as const;
  const report = h.sync.applyOps(broadcast([stale], "c-me"));
  assert.equal(report.echo, 1, "it is reported as an echo, not silently ignored");
  assert.equal(report.put, 0);
  assert.equal(
    (h.store.read().markups[0] as unknown as { x: number }).x,
    9,
    "the local value survived — a stale echo must not drag the markup backwards",
  );
});

/* ── application ──────────────────────────────────────────────────────────── */

test("⚠ a remote delete removes the markup; an unknown id is not counted as one", () => {
  const h = harness({ markups: [rect("m1"), rect("m2")] });
  h.sync.start();
  const report = h.sync.applyOps(
    broadcast([
      { kind: "delete", docId: "d1", id: "m1", ts: 4, author: "c-them" },
      { kind: "delete", docId: "d1", id: "ghost", ts: 5, author: "c-them" },
    ]),
  );
  assert.equal(report.deleted, 1, "one existed, one did not");
  assert.deepEqual(h.store.read().markups.map((m) => m.id), ["m2"]);
});

/**
 * ⚠⚠ **A `pages` op is REFUSED BY NAME, not applied and not silently dropped.**
 * The wire carries the servers' `PageOpSchema` and the editor's page model is not
 * the wire's — applying one by guessing at the mapping reorders somebody's
 * document. `CLAUDE.md`'s rule 1: refuse rather than guess.
 */
test("⚠⚠ a `pages` op is counted as refused and changes nothing", () => {
  const h = harness({ markups: [rect("m1")] });
  h.sync.start();
  const report = h.sync.applyOps(
    broadcast([{ kind: "pages", docId: "d1", order: { kind: "reorder", order: [1, 0] }, ts: 6, author: "c-them" }]),
  );
  assert.equal(report.pagesRefused, 1);
  assert.deepEqual(h.store.read().markups.map((m) => m.id), ["m1"], "the document is untouched");
});

/**
 * ⚠ A project room fans several documents out on one socket, so an op for a
 * document this client does not have open is CORRECT traffic. Counted so that
 * "nothing happened" and "not mine" stay distinguishable.
 */
test("⚠ an op for another document is ignored and counted, never applied here", () => {
  const h = harness({ markups: [rect("m1")] });
  h.sync.start();
  const report = h.sync.applyOps(
    broadcast([{ kind: "delete", docId: "d-other", id: "m1", ts: 7, author: "c-them" }]),
  );
  assert.equal(report.otherDoc, 1);
  assert.equal(report.deleted, 0);
  assert.deepEqual(h.store.read().markups.map((m) => m.id), ["m1"], "our m1 is not their m1");
});

/* ── the welcome ──────────────────────────────────────────────────────────── */

const welcome = (markups: Markup[], layers: Layer[] = [], clock = 20): Welcome =>
  ({
    t: "welcome",
    clientId: "c-me",
    snapshot: { room: "doc:p1/d1", markups: { d1: markups }, layers: { d1: layers }, clock },
    members: [],
    clock,
  }) as unknown as Welcome;

test("⚠ a welcome applies the room's markups and mints nothing", () => {
  const h = harness();
  h.sync.start();
  const report = h.sync.applyWelcome(welcome([rect("r1"), rect("r2")], [layer("L0")]));
  assert.equal(report.markups, 2);
  assert.equal(report.layers, 1);
  assert.deepEqual(h.store.read().markups.map((m) => m.id), ["r1", "r2"]);
  assert.equal(h.sync.queued(), 0, "a snapshot must not be minted back at the room");
  assert.equal(h.loop.pending(), 0);
});

/**
 * ⚠⚠⚠ **DISPLACED WORK IS RETURNED, NOT DROPPED AND NOT RESENT.** Re-minting is
 * wrong: `ops.ts` stops only an OLDER put with a tombstone, so a fresh stamp
 * would RESURRECT what the room has deleted. Dropping loses work. The answer is
 * `since`-replay (step 6), and until it exists the caller is handed the list and
 * told it is theirs.
 */
test("⚠⚠⚠ a welcome that displaces local markups NAMES them", () => {
  const h = harness({ markups: [rect("mine"), rect("shared")] });
  h.sync.start();
  const report = h.sync.applyWelcome(welcome([rect("shared"), rect("theirs")]));
  assert.deepEqual(report.displaced.map((m) => m.id), ["mine"], "the room never had `mine`");
  assert.deepEqual(h.store.read().markups.map((m) => m.id), ["shared", "theirs"]);
  assert.equal(h.sync.queued(), 0, "…and it was not quietly re-minted");
});

/**
 * ⚠ An EMPTY layer list in a snapshot means the room has no layer op yet, NOT
 * that the document has no layers. Replacing them would strip a freshly-opened
 * document's default layer, and the markups on it would have nowhere to live.
 */
test("⚠ an empty snapshot layer list leaves the document's own layers alone", () => {
  const h = harness({ layers: [layer("L0")] });
  h.sync.start();
  h.sync.applyWelcome(welcome([], []));
  assert.deepEqual(h.store.read().layers.map((l) => l.id), ["L0"]);
});

/* ── sending ──────────────────────────────────────────────────────────────── */

/**
 * ⚠⚠ **A FAILED SEND KEEPS THE QUEUE.** `collabClient.send` returns false while
 * reconnecting; a sync that cleared regardless would drop markups silently and
 * the user would find out from a colleague.
 */
test("⚠⚠ ops survive a send that did not go out, and go on the next flush", () => {
  const h = harness(undefined, { accept: false });
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  h.loop.turn();
  assert.equal(h.sync.queued(), 1, "the op is still minted");
  assert.equal(h.loop.pending(), 0, "…and it did NOT reschedule itself — that would spin");

  h.setAccept(true);
  assert.equal(h.sync.flush(), true);
  assert.equal(h.sync.queued(), 0);
  assert.equal(h.ops().filter((o) => o.kind === "put").length, 2, "sent twice: once refused, once accepted");
});

test("⚠ stop() ends minting, and start() twice does not double-subscribe", () => {
  const h = harness();
  const stop = h.sync.start();
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  h.loop.turn();
  assert.equal(h.ops().length, 1, "one subscription, one op");

  stop();
  h.store.local((d) => ({ ...d, markups: [rect("m1"), rect("m2")] }));
  h.loop.turn();
  assert.equal(h.ops().length, 1, "nothing was minted after stop()");
});

/**
 * ⚠⚠ **Nothing is minted before `start()`.** The baseline is empty until then,
 * so a subscriber that ran early would read a whole open document as brand-new
 * work and push all of it into the room.
 */
test("⚠⚠ a scene that existed before start() is the BASELINE, not an upload", () => {
  const h = harness({ markups: [rect("m1"), rect("m2")], layers: [layer("L0")] });
  h.sync.start();
  h.store.touch();
  assert.equal(h.sync.queued(), 0, "opening a document is not fifty ops");
});


/* ── ⚠⚠⚠ pushMarkups — the one send that is not a diff ─────────────────────── */

/**
 * ⚠⚠⚠ **A DISPLACED MARKUP IS INVISIBLE TO MINTING, AND THAT IS WHY THIS
 * EXISTS.** It sits unchanged in the scene, so it is in the baseline and the
 * diff emits nothing — correct, and also why `applyWelcome`'s `displaced` would
 * stay local for ever. The wire cannot tell *"never knew this"* from *"deleted
 * this"*, so a client must never re-mint on its own; a person pressing **Add to
 * room** can.
 */
test("⚠⚠⚠ a markup the diff will never mint is sent when the user asks", () => {
  const h = harness({ markups: [rect("kept"), rect("other")] });
  h.sync.start();

  /* ⚠ The control FIRST: nothing is minted by itself, however long we wait. */
  h.store.touch();
  h.loop.turn();
  assert.equal(h.ops().length, 0, "an unchanged markup is invisible to the diff — that is the premise");

  const queued = h.sync.pushMarkups(["kept"]);
  assert.equal(queued, 1);
  h.loop.turn();
  assert.equal(h.ops().length, 1);
  const op = h.ops()[0]!;
  assert.equal(op.kind, "put");
  assert.equal(op.kind === "put" ? op.markup.id : null, "kept", "…and only the one asked for");
});

test("⚠ pushing several in one tick is ONE batch, not one frame each", () => {
  const h = harness({ markups: [rect("a"), rect("b"), rect("c")] });
  h.sync.start();
  assert.equal(h.sync.pushMarkups(["a", "b", "c"]), 3);
  assert.equal(h.loop.pending(), 1, "one frame scheduled, not three");
  h.loop.turn();
  assert.equal(h.batches.length, 1);
  assert.deepEqual(
    h.batches[0]!.map((o) => (o.kind === "put" ? o.markup.id : o.kind)),
    ["a", "b", "c"],
  );
});

/**
 * ⚠ A stale id — from a list the user has since edited — is not an error, and
 * the COUNT is returned so a caller can say "2 of 3" rather than claiming all.
 */
test("⚠ an id that is no longer in the scene is skipped, and the count says so", () => {
  const h = harness({ markups: [rect("a")] });
  h.sync.start();
  assert.equal(h.sync.pushMarkups(["a", "gone"]), 1, "1 of the 2 asked for");
  assert.equal(h.sync.pushMarkups([]), 0);
  assert.equal(h.sync.pushMarkups(["nothing-here"]), 0);
  assert.equal(h.loop.pending(), 1, "…and an empty push schedules no frame at all");
});

/* ── §H12.7: the two identities ───────────────────────────────────────────── */

/**
 * ## ⚠⚠⚠ THE DEFECT §H12.7 FOUND, AND WHY NO TEST HERE COULD HAVE SEEN IT
 *
 * Measured at a live two-client socket on 2026-09-10. Two browsers, one
 * self-hosted server, one room, both at *"In the room."* A drew a rectangle;
 * nothing appeared on B. B drew one; nothing appeared on A.
 *
 * Every layer under it was correct. A's drag minted a well-formed `put` with
 * the right discriminator and a Lamport stamp, the server accepted it, and B
 * received the **byte-identical frame** — and then dropped it at
 * `if (op.docId !== docId)`, counting it as `otherDoc`.
 *
 * ```
 * A mints ops for docId: 1b32b1c3-50bd-4b1c-b38b-1dc6b0a4319d
 * B mints ops for docId: dcb672c2-2aff-4ace-9b69-a4a317189dc3
 * SAME? false
 * ```
 *
 * Both had opened the same `sample.pdf`. ⚠⚠ **`documentsStore`'s docId is a
 * per-open local UUID** — two machines never agree on one, and neither do two
 * tabs. The filter was right; the BINDING was wrong.
 *
 * ⚠⚠⚠ **Every test in this file used `docId: "d1"` for both ends**, so the two
 * identities were the same string and the bug was invisible by construction.
 * That is the shape worth remembering: a double that collapses two things into
 * one cannot test whether they are the same. These use different strings.
 */

test("⚠⚠⚠ §H12.7: ops are minted with the ROOM's document id, not this machine's", () => {
  const h = harness(undefined, { roomDocId: "diag2" });
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("m1")] }));
  h.loop.turn();

  const op = h.ops()[0];
  assert.equal(op.docId, "diag2", "an op carried the local UUID — this is §H12.7");
  assert.notEqual(op.docId, "d1", "…and the local id must not be what left the machine");
});

test("⚠⚠ …and so are deletes and layer ops, not only puts", () => {
  const h = harness({ markups: [rect("m1")], layers: [layer("L0")] }, { roomDocId: "diag2" });
  h.sync.start();
  h.loop.turn();
  h.batches.length = 0;

  h.store.local(() => ({ markups: [], layers: [layer("L0"), layer("L1")] }));
  h.loop.turn();

  const kinds = h.ops();
  assert.ok(kinds.length >= 2, `expected a delete and a layers op, got ${JSON.stringify(kinds.map((o) => o.kind))}`);
  for (const op of kinds) {
    assert.equal(op.docId, "diag2", `a ${op.kind} op still carried the local id`);
  }
});

/**
 * ⚠⚠⚠ **THE RECIPROCAL, AND IT IS THE ONE THAT WAS ACTUALLY BROKEN.** Minting
 * correctly is half of it: a client also has to RECOGNISE a colleague's op. On
 * 2026-09-10 both halves failed together, and either one alone produces the
 * same symptom — a joined room where nothing crosses.
 */
test("⚠⚠⚠ §H12.7: a peer's op is applied even though our local document id differs", () => {
  const h = harness(undefined, { roomDocId: "diag2" });
  const report = h.sync.applyOps(
    broadcast([
      { kind: "put", docId: "diag2", markup: rect("theirs") as unknown as { id: string }, ts: 9, author: "c-them" },
    ]),
  );
  assert.equal(report.otherDoc, 0, "the room's own op was counted as somebody else's document");
  assert.equal(report.put, 1);
  assert.deepEqual(h.store.read().markups.map((m) => m.id), ["theirs"]);
});

/**
 * ⚠⚠ **THE CONTROL, AND WITHOUT IT THE FIX IS A DELETION.** The `otherDoc`
 * filter is not a mistake — a project room fans out several documents and an op
 * for one this client does not have open is correct traffic. Widening the check
 * to "accept everything" would pass the test above and break that; this is what
 * says the filter still filters.
 */
test("⚠⚠ …while an op for a genuinely different document is still refused", () => {
  const h = harness(undefined, { roomDocId: "diag2" });
  const report = h.sync.applyOps(
    broadcast([
      { kind: "put", docId: "some-other-doc", markup: rect("x") as unknown as { id: string }, ts: 9, author: "c-them" },
    ]),
  );
  assert.equal(report.otherDoc, 1);
  assert.equal(report.put, 0);
  assert.deepEqual(h.store.read().markups, [], "an op for another document reached our scene");

  /* ⚠⚠⚠ And the local id is not a back door. Before the split it was the ONLY
     key that worked; a fix that accepted both would leave §H12.7 half-alive —
     two clients would each still apply only their own traffic. */
  const local = h.sync.applyOps(
    broadcast([
      { kind: "put", docId: "d1", markup: rect("y") as unknown as { id: string }, ts: 10, author: "c-them" },
    ]),
  );
  assert.equal(local.otherDoc, 1, "the LOCAL id was accepted off the wire, which no peer can ever send");
});

/**
 * ⚠⚠⚠ **THE MAPPING §H12.7 ASKED ABOUT, PINNED.** A snapshot is keyed by the
 * document identity the room's clients share, and it must land in the scene
 * under the id THIS machine opened the document as. Read at one key, written at
 * the other — that sentence is the whole fix, and this is where it is checked.
 */
test("⚠⚠⚠ §H12.7: a welcome is read at the ROOM's key and written at the LOCAL one", () => {
  const h = harness(undefined, { roomDocId: "diag2" });
  const snap = {
    t: "welcome",
    clientId: "c-me",
    snapshot: {
      room: "doc:h127/diag2",
      /* ⚠ `d1` is here too, and it is a TRAP on purpose: a client reading at its
         own local id would find these and report a working snapshot. */
      markups: { diag2: [rect("room-1"), rect("room-2")], d1: [rect("local-trap")] },
      layers: { diag2: [layer("L0")] },
      clock: 20,
    },
    members: [],
    clock: 20,
  } as unknown as Welcome;

  const report = h.sync.applyWelcome(snap);
  assert.equal(report.markups, 2, "the snapshot was read at the wrong key");
  assert.deepEqual(
    h.store.read().markups.map((m) => m.id),
    ["room-1", "room-2"],
    "the room's document did not land in the locally open one",
  );
  assert.equal(h.sync.queued(), 0, "a snapshot must not be minted back at the room");
});

/* ── §63.15: a reconnect's queued edits, judged by the room's own order ─────── */

const putOf = (m: Markup, ts: number, author = "c-them"): MarkupOp =>
  ({ kind: "put", docId: "d1", markup: m, ts, author }) as unknown as MarkupOp;

test("⚠⚠⚠ an OLDER remote op does not overwrite my newer unsent edit — the screens would disagree for ever", () => {
  const h = harness({ markups: [rect("a", 0)] }, { accept: false });
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("a", 10)] }));
  h.loop.turn();
  assert.equal(h.sync.queued(), 1, "the edit made while the socket is down is queued");
  const mine = h.sync.lamport();
  const report = h.sync.applyOps(broadcast([putOf(rect("a", 99), mine - 1)]));
  assert.equal(report.keptLocal, 1);
  assert.equal(report.put, 0);
  assert.equal((h.store.read().markups[0] as unknown as { x: number }).x, 10, "⚠⚠⚠ the older remote edit replaced mine locally — the room will keep MINE");
  assert.equal(h.sync.queued(), 1, "mine is still to be sent");
});

test("⚠⚠ a NEWER remote op beats my unsent edit — applied, dropped from the queue, and REPORTED with who", () => {
  const h = harness({ markups: [rect("a", 0)] }, { accept: false });
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("a", 10)] }));
  h.loop.turn();
  const report = h.sync.applyOps(broadcast([putOf(rect("a", 99), h.sync.lamport() + 5, "ann@firm.example#c1")]));
  assert.equal(report.put, 1);
  assert.equal((h.store.read().markups[0] as unknown as { x: number }).x, 99);
  assert.equal(h.sync.queued(), 0, "a lost edit left in the queue would be sent and refused — or worse, re-asserted");
  assert.equal(report.lost.length, 1);
  assert.equal(report.lost[0]!.by, "ann@firm.example#c1");
  assert.equal(report.lost[0]!.why, "later-change");
  assert.equal(((report.lost[0]!.mine as unknown as { markup: { x: number } }).markup).x, 10, "the report carries MY version, so it can be restored");
});

test("the tie-break is the server's: equal clocks → the greater author wins", async () => {
  const { beats } = await import("./collabSync.ts");
  assert.equal(beats({ ts: 5, author: "b" }, { ts: 5, author: "a" }), true);
  assert.equal(beats({ ts: 5, author: "a" }, { ts: 5, author: "b" }), false);
  assert.equal(beats({ ts: 6, author: "a" }, { ts: 5, author: "z" }), true);
  assert.equal(beats({ ts: 5, author: "a" }, { ts: 5, author: "a" }), false, "an equal stamp does not beat itself");
});

test("⚠⚠⚠ a RE-join answered with a SNAPSHOT keeps what it honestly can — and reports the rest, never silently", () => {
  const h = harness({ markups: [rect("a", 0), rect("b"), rect("c")] }, { accept: false });
  h.sync.start();
  /* While down: create `new1`, edit `a`, delete `b` and `c`. */
  h.store.local((d) => ({ ...d, markups: [rect("a", 10), rect("new1")] }));
  h.loop.turn();
  assert.equal(h.sync.queued(), 4);
  const stampOfNew = (h.batches.flat().find((o) => o.kind === "put" && (o as unknown as { markup: Markup }).markup.id === "new1") as { ts: number } | undefined)?.ts;
  /* The room restarted: its snapshot has `a` (its version) and `b`, and no `c`. */
  const report = h.sync.applyWelcome(welcome([rect("a", 99), rect("b")]), { keepQueue: true });
  const ids = h.store.read().markups.map((m) => m.id).sort();
  assert.deepEqual(ids, ["a", "b", "new1"], "⚠⚠⚠ the markup created while down was dropped");
  assert.equal(report.kept, 1);
  assert.deepEqual(report.unresolved.map((u) => `${u.key}:${u.mine.kind}`).sort(), ["a:put", "b:delete"], "the edit and the delete the room still contradicts are LISTED");
  assert.ok(report.unresolved.every((u) => u.why === "room-lost-history" && u.by === null));
  assert.deepEqual(report.displaced, [], "a restored markup is not also 'displaced'");
  assert.equal(h.sync.queued(), 1, "only new1 is still to send");
  h.setAccept(true);
  h.sync.flush();
  const sent = h.batches[h.batches.length - 1]!;
  assert.equal(sent.length, 1);
  assert.equal((sent[0] as unknown as { markup: Markup }).markup.id, "new1");
  if (stampOfNew !== undefined) assert.equal((sent[0] as { ts: number }).ts, stampOfNew, "sent with its ORIGINAL stamp, not a fresh one");
});

test("the FIRST join's snapshot still clears the queue and names what it displaced (unchanged)", () => {
  const h = harness({ markups: [rect("mine")] }, { accept: false });
  h.sync.start();
  h.store.local((d) => ({ ...d, markups: [rect("mine"), rect("new1")] }));
  h.loop.turn();
  const report = h.sync.applyWelcome(welcome([rect("theirs")]));
  assert.equal(h.sync.queued(), 0);
  assert.deepEqual(report.displaced.map((m) => m.id).sort(), ["mine", "new1"]);
  assert.equal(report.kept, 0);
});

test("discardOp, clearQueue, and describeQueuedOp manage offline queued changes cleanly", () => {
  let latestOps: MarkupOp[] = [];
  const h = harness(
    { markups: [rect("m1")] },
    { accept: false },
  );
  // Also test on a direct createCollabSync with onQueueChange listener:
  let state = { markups: [rect("m1")], layers: [] as Layer[] };
  const listeners = new Set<() => void>();
  const q: (() => void)[] = [];
  const direct = createCollabSync(
    { docId: "d", clientId: "c", onQueueChange: (ops) => { latestOps = ops; } },
    {
      read: () => state,
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      setMarkups: (_id, ms) => { state = { ...state, markups: ms }; },
      setLayers: (_id, ls) => { state = { ...state, layers: ls }; },
    },
    { schedule: (fn) => q.push(fn) },
    () => false,
  );
  direct.start();
  state = { ...state, markups: [rect("m1", 5), rect("m2")] };
  listeners.forEach((fn) => fn());
  assert.equal(direct.queued(), 2);
  assert.equal(latestOps.length, 2);

  const summary = describeQueuedOp(latestOps[0]!);
  assert.equal(summary.entityKey, "m1");
  assert.equal(summary.kind, "put");
  assert.match(summary.summary, /p\.1/);

  assert.equal(direct.discardOp("m1"), true);
  assert.equal(direct.discardOp("missing"), false);
  assert.equal(direct.queued(), 1);
  assert.equal(latestOps.length, 1);

  assert.equal(direct.clearQueue(), 1);
  assert.equal(direct.queued(), 0);
  assert.equal(latestOps.length, 0);
  h.sync.stop();
});

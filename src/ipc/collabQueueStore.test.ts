import assert from "node:assert/strict";
import { test } from "node:test";
import type { Markup } from "../engine/scene/markup";
import type { Layer } from "../engine/scene/layer";
import type { MarkupOp } from "./collabProtocol";
import { createCollabSync, type FrameScheduler, type SceneBridge } from "./collabSync";
import {
  clearCollabQueue,
  deserializeQueueEntry,
  loadCollabQueue,
  resetMemoryCollabQueuesForTests,
  saveCollabQueue,
  serializeQueueEntry,
} from "./collabQueueStore";
import { createCollabClient, type CollabSocket, type CollabTransport } from "./collabClient";

const BASE_LAYER: Layer = { id: "layer-1", name: "Default", visible: true, locked: false, printable: true };

function mkMarkup(id: string, x = 10): Markup {
  return {
    id,
    page: 0,
    layerId: "layer-1",
    type: "rectangle",
    x,
    y: 20,
    width: 50,
    height: 30,
    strokeColor: "#ff0000",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
    author: "tester",
    createdAt: 1,
    subject: "Rectangle",
  };
}

test("collabQueueStore persists, loads, and clears offline ops cleanly", async () => {
  resetMemoryCollabQueuesForTests();
  const key = "huddle:h1:doc1";
  const op: MarkupOp = { kind: "put", docId: "doc1", markup: mkMarkup("m1") as never, ts: 4, author: "a" };

  await saveCollabQueue(key, [op], 4, 12);
  const loaded = await loadCollabQueue(key);
  assert.ok(loaded);
  assert.equal(loaded.key, key);
  assert.equal(loaded.lamport, 4);
  assert.equal(loaded.lastClock, 12);
  assert.equal(loaded.ops.length, 1);

  await saveCollabQueue(key, [], 5);
  assert.equal(await loadCollabQueue(key), null);

  const wire = serializeQueueEntry(key, [op], 7, 22);
  const parsed = deserializeQueueEntry(wire);
  assert.deepEqual(parsed?.ops.length, 1);
  assert.equal(deserializeQueueEntry({ bad: true }), null);
  await clearCollabQueue(key);
});

test("createCollabSync persists queued ops via onQueueChange and hydrates + flushes across restart", () => {
  let markups: Markup[] = [];
  const layers = [BASE_LAYER];
  const listeners = new Set<() => void>();
  const bridge: SceneBridge = {
    read: () => ({ markups, layers }),
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setMarkups: (_d, ms) => {
      markups = ms;
    },
    setLayers: () => {},
  };
  const scheduled: (() => void)[] = [];
  const frames: FrameScheduler = { schedule: (fn) => { scheduled.push(fn); } };

  // Session 1 (offline): sends fail -> op persists via onQueueChange.
  let savedOps: MarkupOp[] = [];
  let savedLamport = 0;
  const sync1 = createCollabSync(
    {
      docId: "local-1",
      roomDocId: "doc-1",
      clientId: "c1",
      onQueueChange: (ops, l) => {
        savedOps = ops;
        savedLamport = l;
      },
    },
    bridge,
    frames,
    () => false,
  );
  sync1.start();
  markups = [mkMarkup("m-offline", 42)];
  for (const fn of listeners) fn();
  for (const fn of scheduled.splice(0)) fn();
  assert.equal(sync1.queued(), 1);
  assert.equal(savedOps.length, 1);
  assert.equal(savedLamport, 1);
  sync1.stop();

  // Session 2 (restarted while still offline -> reconnects): hydrates saved queue, keeps across welcome, flushes on join.
  const sent: MarkupOp[] = [];
  const sync2 = createCollabSync(
    {
      docId: "local-1",
      roomDocId: "doc-1",
      clientId: "c2",
    },
    bridge,
    frames,
    (ops) => {
      sent.push(...ops);
      return true;
    },
  );
  sync2.start();
  const added = sync2.hydrateQueue(savedOps, savedLamport);
  assert.equal(added, 1);
  assert.equal(sync2.lamport(), 1);

  const report = sync2.applyWelcome(
    {
      t: "welcome",
      clientId: "c2",
      clock: 5,
      snapshot: { room: "doc:h1/doc-1", clock: 5, markups: {}, layers: {} },
      members: [],
    },
    { keepQueue: true },
  );
  assert.equal(report.kept, 1);
  assert.equal(sync2.flush(), true);
  assert.equal(sync2.queued(), 0);
  assert.equal(sent.length, 1);
  sync2.stop();
});

test("collabClient retryNow cancels backoff timer and dials immediately", () => {
  let opened = 0;
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const sockets: CollabSocket[] = [];
  const transport: CollabTransport = {
    open: () => {
      opened++;
      const s: CollabSocket = {
        isOpen: false,
        send: () => {},
        close: () => {},
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
      };
      sockets.push(s);
      return s;
    },
    setTimer: (fn) => {
      const id = nextTimer++;
      timers.set(id, fn);
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
  };

  const client = createCollabClient(
    { url: "wss://example.test", room: "r", clientId: "c", token: "t", presence: { name: "A", color: "#f00" } },
    transport,
  );
  client.connect();
  assert.equal(opened, 1);
  sockets[0]!.onclose?.();
  assert.equal(client.state().phase, "retrying");
  assert.equal(timers.size, 1);

  client.retryNow();
  assert.equal(opened, 2);
  assert.equal(timers.size, 0);
  client.disconnect();
});

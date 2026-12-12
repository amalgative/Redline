/**
 * `planroomSession.ts` — being in a Plan Room, with every socket, timer and the scene faked so
 * nothing waits and nothing flakes. The properties are the ones its header names: a file opens
 * at its CURRENT version bound to the FILE's room (and an old version opens unbound, marked
 * superseded); a whole-document lock makes the canvas read-only NAMING the holder, from either
 * report of it; and ⚠⚠ the holder's queued markups reach the room — proved by a pong after
 * them — before a check-in is allowed to go.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { CollabSocket, CollabTransport } from "../ipc/collabClient.ts";
import type { FrameScheduler, SceneBridge } from "../ipc/collabSync.ts";
import type { HttpReply, HttpTransport } from "../ipc/huddleClient.ts";
import { sha256Hex } from "../ipc/huddleClient.ts";
import { PlanroomSession } from "../ipc/planroomClient.ts";
import type { JoinPlanroomResponse, PlanroomSummary } from "../ipc/planroomProtocol.ts";
import type { Markup } from "../engine/scene/markup.ts";
import { useReadOnlyStore } from "../state/readOnlyStore.ts";
import { enterPlanroom, flushFileRoom, leavePlanroom, openPlanroomFile, refreshPlanroom, usePlanroomStore, type PlanroomRuntime } from "./planroomSession.ts";

class FakeSocket implements CollabSocket {
  sent: string[] = [];
  closed = false;
  private open = false;
  onopen: (() => void) | null = null;
  onmessage: ((data: unknown) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {}
  get isOpen() { return this.open && !this.closed; }
  send(d: string) { this.sent.push(d); }
  close() { this.closed = true; this.open = false; }
  accept() { this.open = true; this.onopen?.(); }
  deliver(f: unknown) { this.onmessage?.(JSON.stringify(f)); }
  frames(): Record<string, unknown>[] { return this.sent.map((s) => JSON.parse(s) as Record<string, unknown>); }
}

const PID = "pr-abcdefghijklmnop";
const FID = "f-abcdefghijkl";
const V2 = new TextEncoder().encode("%PDF-1.4 v2");
const V1 = new TextEncoder().encode("%PDF-1.4 v1");
const rect = (id: string): Markup => ({ id, type: "rectangle", page: 0, layerId: null, strokeColor: "#f00", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "bo", createdAt: 1, subject: "Rectangle", x: 0, y: 0, width: 10, height: 10 }) as unknown as Markup;

async function world(opts: { checkout?: PlanroomSummary["files"][number]["checkout"]; role?: "view" | "markup" | "host" } = {}) {
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const transport: CollabTransport = {
    open: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
    setTimer: (fn) => { timers.set(++timerId, fn); return timerId; },
    clearTimer: (h) => { timers.delete(h as number); },
  };
  let markups: Markup[] = [];
  const listeners = new Set<() => void>();
  const bridge: SceneBridge = {
    read: () => ({ markups, layers: [] }),
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    setMarkups: (_d, ms) => { markups = ms; },
    setLayers: () => {},
  };
  const frames: FrameScheduler = { schedule: () => {} };
  const hash = { v1: await sha256Hex(V1), v2: await sha256Hex(V2) };
  const summary = (): PlanroomSummary => ({
    planroomId: PID, title: "Tower", state: "open", role: opts.role ?? "markup", mode: "open", lockMode: "drawing",
    retentionDays: null, staleDays: 7, storedAt: { kind: "self-hosted", folder: "/srv/amed" }, folders: [],
    files: [{ fileId: FID, folder: "/", name: "A-101.pdf", position: 0, currentVersion: 2, pdfHash: hash.v2, bytes: V2.length, checkout: state.checkout ?? null }],
  });
  const state: { checkout: PlanroomSummary["files"][number]["checkout"] | undefined; removed: boolean } = { checkout: opts.checkout, removed: false };
  const pdfRequests: string[] = [];
  const http: HttpTransport = {
    async send(req): Promise<HttpReply> {
      const json = (status: number, body: unknown): HttpReply => ({ status, json: body, bytes: new Uint8Array(), header: (n) => (n === "content-type" ? "application/json" : null) });
      if (req.url.endsWith("/planrooms/join")) return json(200, joined("t2"));
      if (req.url.endsWith(`/planrooms/${PID}`)) return state.removed ? json(403, { reason: "you are no longer in this Plan Room" }) : json(200, summary());
      if (req.url.includes("/pdf")) {
        pdfRequests.push(req.url);
        const v1 = req.url.includes("version=1");
        const bytes = v1 ? V1 : V2;
        return { status: 200, json: null, bytes, header: (n) => (n === "etag" ? `"${v1 ? hash.v1 : hash.v2}"` : n === "x-planroom-version" ? (v1 ? "1" : "2") : null) };
      }
      return json(404, {});
    },
  };
  const opened: string[] = [];
  let ids = 0;
  const runtime: PlanroomRuntime = {
    transport, bridge, frames,
    openPdf: async (name) => { opened.push(name); return `local-${opened.length}`; },
    setInterval: () => 1,
    clearInterval: () => {},
    newClientId: () => `c${++ids}`,
  };
  const session = new PlanroomSession("http://srv:8788", { code: "C", identity: "bo@x" }, joined("t1", { role: opts.role ?? "markup" }), http);
  await enterPlanroom(session, runtime);
  return {
    sockets, opened, pdfRequests, state,
    draw: (m: Markup) => { markups = [...markups, m]; for (const l of listeners) l(); },
    fireTimers: () => { const due = [...timers.values()]; timers.clear(); for (const fn of due) fn(); },
  };
}

const joined = (ticket: string, extra: Partial<JoinPlanroomResponse> = {}): JoinPlanroomResponse => ({
  planroomId: PID, ticket, role: "markup", verified: false, title: "Tower", state: "open", lockMode: "drawing", storedAt: { kind: "self-hosted", folder: "/srv/amed" }, ...extra,
});
const welcome = { t: "welcome", clientId: "x", snapshot: { room: `doc:${PID}/${FID}`, markups: {}, layers: {}, clock: 0 }, members: [], clock: 0 };
const flushMicrotasks = () => new Promise((r) => setImmediate(r));

test("the tree is read on entry, and a file opens at its CURRENT version bound to the FILE's room", async () => {
  const w = await world();
  assert.equal(usePlanroomStore.getState().summary?.files.length, 1, "the tree was not read on entry");
  assert.ok(await openPlanroomFile(FID));
  const s = w.sockets[0]!;
  s.accept();
  assert.equal(JSON.parse(s.sent[0]!).room, `doc:${PID}/${FID}`, "⚠ the room is not keyed by the file id — markups would not survive a new version");
  assert.equal(JSON.parse(s.sent[0]!).token, "t1");
  assert.equal(usePlanroomStore.getState().rooms[FID]?.version, 2);
  /* A second open of an already-bound file downloads nothing. */
  const before = w.pdfRequests.length;
  assert.ok(await openPlanroomFile(FID));
  assert.equal(w.pdfRequests.length, before);
  leavePlanroom();
  assert.ok(s.closed, "leaving did not close the file's room");
});

test("⚠⚠ an OLD version opens UNBOUND, read-only, and says it is superseded", async () => {
  const w = await world();
  assert.ok(await openPlanroomFile(FID, 1));
  assert.equal(w.sockets.length, 0, "⚠⚠ a superseded version was bound to the file's markup room");
  assert.match(w.opened[0]!, /\(v1\)/);
  const ro = useReadOnlyStore.getState().docs["local-1"];
  assert.equal(ro?.reason, "superseded");
  assert.match(ro?.message ?? "", /v1 of A-101\.pdf — SUPERSEDED by v2/);
  leavePlanroom();
  assert.equal(useReadOnlyStore.getState().docs["local-1"], undefined, "a copy stayed read-only after leaving");
});

test("⚠⚠ a whole-document lock held by SOMEONE ELSE makes the canvas read-only, naming the holder", async () => {
  const w = await world({ checkout: { holder: "sam@x", since: Date.UTC(2026, 8, 20), mode: "document", stale: false } });
  await openPlanroomFile(FID);
  const ro = useReadOnlyStore.getState().docs["local-1"];
  assert.equal(ro?.reason, "locked");
  assert.match(ro?.message ?? "", /Checked out by sam@x since 20 September 2026 \(whole-document lock\) — you can look, not mark up/);
  /* The lock goes: the canvas is writable again at the next read of the tree. */
  w.state.checkout = null;
  await refreshPlanroom();
  assert.equal(useReadOnlyStore.getState().docs["local-1"], undefined, "the canvas stayed read-only after the lock went");
  /* A DRAWING lock leaves markups open. */
  w.state.checkout = { holder: "sam@x", since: 1, mode: "drawing", stale: false };
  await refreshPlanroom();
  assert.equal(useReadOnlyStore.getState().docs["local-1"], undefined, "a drawing lock froze the markups");
  /* The ROOM's report alone is enough, before the tree catches up. */
  w.sockets[0]!.accept();
  w.sockets[0]!.deliver({ t: "roomState", readOnly: true, reason: "locked" });
  assert.equal(useReadOnlyStore.getState().docs["local-1"]?.reason, "locked", "the server's roomState was ignored");
  leavePlanroom();
});

test("the HOLDER of a whole-document lock is not read-only; a View member always is", async () => {
  await world({ checkout: { holder: "BO@x", since: 1, mode: "document", stale: false } });
  await openPlanroomFile(FID);
  assert.equal(useReadOnlyStore.getState().docs["local-1"], undefined, "the holder was locked out of their own file (identity compared case-sensitively?)");
  leavePlanroom();
  await world({ role: "view" });
  await openPlanroomFile(FID);
  assert.equal(useReadOnlyStore.getState().docs["local-1"]?.reason, "view");
  leavePlanroom();
});

test("⚠⚠⚠ before a check-in, the holder's queued markups are SENT, and only a pong after them says the server has them", async () => {
  const w = await world({ checkout: { holder: "bo@x", since: 1, mode: "document", stale: false } });
  await openPlanroomFile(FID);
  const s = w.sockets[0]!;
  s.accept();
  s.deliver(welcome);
  /* Drawn while the frame scheduler never turned — queued, not sent (an offline edit). */
  w.draw(rect("m1"));
  assert.equal(s.frames().filter((f) => f.t === "op").length, 0, "the op left before the flush — the test would prove nothing");
  let settled: unknown = null;
  const pending = flushFileRoom(FID).then((r) => { settled = r; });
  await flushMicrotasks();
  const ops = s.frames().filter((f) => f.t === "op");
  assert.equal(ops.length, 1, "the queued markup was not sent");
  assert.ok(s.frames().some((f) => f.t === "ping"), "no ping followed the ops");
  assert.equal(settled, null, "⚠⚠ the flush claimed delivery before the server answered");
  s.deliver({ t: "pong" });
  await pending;
  const n = (ops[0]!.ops as unknown[]).length;
  assert.ok(n >= 1);
  assert.deepEqual(settled, { ok: true, sent: n }, "the flush did not report what it sent");
  leavePlanroom();
});

test("⚠⚠ a refusal of the flushed markups is reported — and a room that is down refuses the flush", async () => {
  const w = await world({ checkout: { holder: "bo@x", since: 1, mode: "document", stale: false } });
  await openPlanroomFile(FID);
  const s = w.sockets[0]!;
  s.accept();
  s.deliver(welcome);
  w.draw(rect("m2"));
  const pending = flushFileRoom(FID);
  await flushMicrotasks();
  s.deliver({ t: "error", code: "document_locked", message: "Checked out by sam@x since 2026-09-20 (whole-document lock) — only they can change its markups", fatal: false });
  s.deliver({ t: "pong" });
  const r = await pending;
  assert.ok(!r.ok && /Checked out by sam@x/.test(r.message), "a refused flush was reported as delivered");
  leavePlanroom();

  const w2 = await world({ checkout: { holder: "bo@x", since: 1, mode: "document", stale: false } });
  await openPlanroomFile(FID);
  const down = await flushFileRoom(FID, 0);
  assert.ok(!down.ok && /connection is down/.test(down.message), "a flush with no connection claimed success");
  void w2;
  leavePlanroom();
});

test("a file not open here owes nothing — the flush is a no-op", async () => {
  await world();
  assert.deepEqual(await flushFileRoom(FID), { ok: true, sent: 0 });
  leavePlanroom();
});

test("⚠⚠ a room the server closes FOR GOOD makes the panel ask why — and leave, saying so, with no click", async () => {
  const w = await world();
  await openPlanroomFile(FID);
  const s = w.sockets[0]!;
  s.accept();
  s.deliver(welcome);
  /* Taken off the list: the server drops the room fatally, and the tree now answers 403. */
  w.state.removed = true;
  s.deliver({ t: "error", code: "unauthorized", message: "you are no longer in this Plan Room", fatal: true });
  for (let i = 0; i < 5 && usePlanroomStore.getState().phase === "in"; i++) await flushMicrotasks();
  const st = usePlanroomStore.getState();
  assert.equal(st.phase, "left", "a room the server closed left the panel IN a Plan Room it can no longer read");
  assert.match(st.problem ?? "", /no longer in this Plan Room — you were taken off its list/);
});

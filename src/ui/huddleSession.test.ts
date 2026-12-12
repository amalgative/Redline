/**
 * `huddleSession.ts` — being in a Huddle, with every socket, timer and the scene faked so
 * nothing waits and nothing flakes. The properties are the three its header names: a
 * reconnect after the ticket was renewed carries the NEW ticket; a role that RISES
 * reconnects the document rooms; and N rooms live in one store, each told when it goes
 * read-only.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import type { CollabSocket, CollabTransport } from "../ipc/collabClient.ts";
import type { FrameScheduler, SceneBridge } from "../ipc/collabSync.ts";
import { HuddleSession, sha256Hex, type HttpReply, type HttpTransport } from "../ipc/huddleClient.ts";
import type { JoinHuddleResponse } from "../ipc/huddleProtocol.ts";
import { heldCopies } from "./huddles/localCopy.ts";
import { diskCopies } from "./huddles/diskCopies.ts";
import { memoryCopyBackend } from "../engine/testing/memoryCopyBackend.ts";
import { TICKET_RENEW_MS, enterHuddle, leaveHuddle, openHuddleDocument, reportPresenceFor, socketUrl, useHuddleStore, type HuddleRuntime } from "./huddleSession.ts";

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
  get hello(): Record<string, unknown> { return JSON.parse(this.sent[0]!); }
}

const HID = "h-abcdefghijklmnop";
/** The newest socket — the test tsconfig's lib predates `Array.prototype.at`. */
const last = <T,>(xs: readonly T[]): T => xs[xs.length - 1]!;
const PDF = new TextEncoder().encode("%PDF-1.4 drawing");

function world() {
  const sockets: FakeSocket[] = [];
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const transport: CollabTransport = {
    open: (url) => { const s = new FakeSocket(url); sockets.push(s); return s; },
    setTimer: (fn) => { timers.set(++timerId, fn); return timerId; },
    clearTimer: (h) => { timers.delete(h as number); },
  };
  const written: { docId: string; ids: string[] }[] = [];
  const bridge: SceneBridge = {
    read: () => ({ markups: [], layers: [] }), subscribe: () => () => {},
    setMarkups: (docId, ms) => { written.push({ docId, ids: ms.map((m) => m.id) }); },
    setLayers: () => {},
  };
  const frames: FrameScheduler = { schedule: () => {} };
  let tick: (() => void) | null = null;
  let tickets = 0;
  let pdfHash = "";
  /** The PDF the fake server holds — a test can swap it for a different drawing. */
  let served: Uint8Array = PDF;
  /** Every document request, with the `If-None-Match` it carried (or null). */
  const pdfRequests: { url: string; ifNoneMatch: string | null; status: number }[] = [];
  let failDownload = false;
  let refuseJoin = false;
  const http: HttpTransport = {
    async send(req): Promise<HttpReply> {
      const json = (status: number, body: unknown): HttpReply => ({ status, json: body, bytes: new Uint8Array(), header: (n) => (n === "content-type" ? "application/json" : null) });
      if (req.url.endsWith("/huddles/join")) return refuseJoin ? json(401, { reason: "not-invited" }) : json(200, joined(`t${++tickets}`));
      if (req.url.includes("/documents/") && req.url.endsWith("/pdf")) {
        if (failDownload) return json(404, { reason: "no such document" });
        /* ⚠ As the real server: `If-None-Match` equal to the ETag answers 304 with NO body. */
        const inm = req.headers?.["if-none-match"] ?? null;
        if (inm !== null && inm === `"${pdfHash}"`) {
          pdfRequests.push({ url: req.url, ifNoneMatch: inm, status: 304 });
          return { status: 304, json: null, bytes: new Uint8Array(), header: () => null };
        }
        pdfRequests.push({ url: req.url, ifNoneMatch: inm, status: 200 });
        return { status: 200, json: null, bytes: served, header: (n) => (n === "etag" ? `"${pdfHash}"` : null) };
      }
      return json(404, {});
    },
  };
  const opened: { name: string; bytes: Uint8Array }[] = [];
  let ids = 0;
  const runtime: HuddleRuntime = {
    transport, bridge, frames,
    openPdf: async (name, bytes) => { opened.push({ name, bytes }); return `local-${opened.length}`; },
    setInterval: (fn) => { tick = fn; return 1; },
    clearInterval: () => { tick = null; },
    newClientId: () => `c${++ids}`,
  };
  return {
    sockets, runtime, opened, http, written,
    /** Fire every pending socket timer once — the backoff that redials a dropped socket. */
    fireTimers: () => { const due = [...timers.values()]; timers.clear(); for (const fn of due) fn(); },
    setHash: (h: string) => { pdfHash = h; },
    serve: async (bytes: Uint8Array) => { served = bytes; pdfHash = await sha256Hex(bytes); },
    pdfRequests,
    failNext: () => { failDownload = true; },
    refuseJoins: () => { refuseJoin = true; },
    renew: async () => { tick?.(); await new Promise((r) => setImmediate(r)); },
    hasTimer: () => tick !== null,
  };
}

const joined = (ticket: string, extra: Partial<JoinHuddleResponse> = {}): JoinHuddleResponse => ({
  huddleId: HID, ticket, role: "view", verified: false, title: "Level 3", state: "open", round: 1, documents: [], ...extra,
});
const stateFrame = (role: string, extra: Record<string, unknown> = {}) => ({
  t: "huddleState", huddleId: HID, title: "Level 3", state: "open", round: 1, role, mode: "invite",
  documents: [{ docId: "A-101", name: "A-101.pdf", status: "open", position: 0 }], attendees: [], ...extra,
});
const welcome = { t: "welcome", clientId: "x", snapshot: { room: `doc:${HID}/A-101`, markups: {}, layers: {}, clock: 0 }, members: [], clock: 0 };

test("the control room opens at once, on the Huddle's own socket URL, and its frame becomes the store", async () => {
  const w = world();
  const s = new HuddleSession("http://review.firm.example:8788", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  const ctl = w.sockets[0]!;
  assert.equal(ctl.url, "ws://review.firm.example:8788");
  ctl.accept();
  assert.equal(ctl.hello.room, `project:${HID}`);
  assert.equal(ctl.hello.token, "t0");
  ctl.deliver(stateFrame("view"));
  assert.equal(useHuddleStore.getState().huddle?.title, "Level 3");
  assert.equal(useHuddleStore.getState().phase, "in");
  leaveHuddle();
  assert.equal(useHuddleStore.getState().phase, "left");
  assert.ok(ctl.closed, "leaving did not close the control room");
  assert.equal(w.hasTimer(), false, "⚠ leaving left the ticket renewal running");
});

test("⚠⚠⚠ a reconnect AFTER the ticket was renewed carries the NEW ticket — never the dead one", async () => {
  const w = world();
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  w.sockets[0]!.accept();
  assert.equal(w.sockets[0]!.hello.token, "t0");
  assert.ok(TICKET_RENEW_MS < 10 * 60_000, "the renewal must come inside the ticket's ten minutes");
  w.sockets[0]!.deliver(stateFrame("view"));
  await w.renew();
  assert.equal(s.ticket, "t1");
  /* The network drops. The SAME client redials on its backoff — no re-entering. */
  const ctl = w.sockets[0]!;
  ctl.close();
  ctl.onclose?.();
  const count = w.sockets.length;
  w.fireTimers();
  assert.equal(w.sockets.length, count + 1, "the dropped control room never redialled");
  const again = last(w.sockets);
  again.accept();
  assert.equal(again.hello.token, "t1", "⚠⚠⚠ a reconnect sent the ticket the server has already expired");
  leaveHuddle();
});

test("⚠⚠ opening a document fetches it, opens it locally, binds ITS room — and a failure is that document's alone", async () => {
  const w = world();
  w.setHash(await sha256Hex(PDF));
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  assert.equal(w.opened[0]!.name, "A-101.pdf");
  assert.deepEqual(w.opened[0]!.bytes, PDF);
  const room = last(w.sockets);
  room.accept();
  assert.equal(room.hello.room, `doc:${HID}/A-101`, "the room is not the Huddle document's");
  assert.equal(useHuddleStore.getState().rooms["A-101"]!.localDocId, "local-1");

  room.deliver(welcome);
  room.deliver({ t: "roomState", readOnly: true, reason: "locked" });
  assert.deepEqual([useHuddleStore.getState().rooms["A-101"]!.readOnly, useHuddleStore.getState().rooms["A-101"]!.reason], [true, "locked"]);
  room.deliver({ t: "roomState", readOnly: false });
  assert.equal(useHuddleStore.getState().rooms["A-101"]!.readOnly, false);
  assert.equal(useHuddleStore.getState().rooms["A-101"]!.reason, undefined, "the old reason outlived the unlock");

  w.failNext();
  assert.equal(await openHuddleDocument("B-2", "B-2.pdf"), false);
  const failed = useHuddleStore.getState().opening["B-2"];
  assert.ok(failed && failed.phase === "failed" && /no such document/.test(failed.message));
  assert.ok(useHuddleStore.getState().rooms["A-101"], "⚠ one document's failure touched another's room");
  assert.equal(useHuddleStore.getState().rooms["B-2"], undefined, "a room was bound for a document that never opened");
  leaveHuddle();
  assert.ok(room.closed, "leaving left a document room open");
});

test("⚠⚠⚠ when the person's role RISES, the document rooms reconnect — a DEMOTION does not", async () => {
  const w = world();
  w.setHash(await sha256Hex(PDF));
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0", { role: "view" }), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  const ctl = w.sockets[0]!;
  ctl.accept();
  await openHuddleDocument("A-101", "A-101.pdf");
  const first = last(w.sockets);
  first.accept();
  const before = w.sockets.length;

  ctl.deliver(stateFrame("view"));
  assert.equal(w.sockets.length, before, "the same role reconnected the rooms");
  ctl.deliver(stateFrame("markup"));
  assert.ok(first.closed, "⚠⚠⚠ a promoted attendee's room kept its handshake-time read-only flag");
  assert.equal(w.sockets.length, before + 1, "the room did not dial again after the promotion");
  const next = w.sockets.length;
  ctl.deliver(stateFrame("view"));
  assert.equal(w.sockets.length, next, "a demotion reconnected the rooms — the server already refuses the writes");
  leaveHuddle();
});

test("the socket URL follows the server's scheme", () => {
  assert.equal(socketUrl("http://a:8788"), "ws://a:8788");
  assert.equal(socketUrl("https://a.example"), "wss://a.example");
});

test("⚠⚠⚠ an op for the Huddle's document lands in the LOCAL document it is bound to", async () => {
  const w = world();
  w.setHash(await sha256Hex(PDF));
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  await openHuddleDocument("A-101", "A-101.pdf");
  const room = last(w.sockets);
  room.accept();
  room.deliver(welcome);
  const ts = Date.now();
  room.deliver({
    t: "op", from: "someone-else", clock: 1,
    ops: [{ kind: "put", docId: "A-101", ts, author: "cy@x", markup: {
      id: "m-remote", type: "rectangle", page: 0, layerId: null, strokeColor: "#000", strokeWidth: 1, strokeOpacity: 1,
      fillColor: null, fillOpacity: 1, lineStyle: "solid", author: "cy@x", createdAt: ts, subject: "Rect", x: 0, y: 0, width: 5, height: 5,
    } }],
  });
  /* ⚠ The wire says "A-101" (the Huddle's id); the scene store knows "local-1" (this open). */
  assert.ok(
    w.written.some((x) => x.docId === "local-1" && x.ids.includes("m-remote")),
    `⚠⚠⚠ a colleague's markup never reached the open document — wrote ${JSON.stringify(w.written)}`,
  );
  leaveHuddle();
});

const settle = () => new Promise((r) => setImmediate(r));
const kicked = { t: "error", code: "unauthorized", message: "removed by host", fatal: true };

test("⚠⚠ REMOVED from the Huddle (a kick, then the server refuses a re-join): leave, and SAY why", async () => {
  const w = world();
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  w.sockets[0]!.accept();
  w.sockets[0]!.deliver(stateFrame("markup"));
  w.refuseJoins();
  w.sockets[0]!.deliver(kicked);
  await settle(); await settle();
  const st = useHuddleStore.getState();
  assert.equal(st.phase, "left", "⚠⚠ a removed person was left on a dead panel");
  assert.match(st.problem ?? "", /no longer in this Huddle.*not on the list/, "the reason must be the SERVER's, in words");
});

test("⚠⚠ a fatal refusal whose re-join SUCCEEDS reconnects — and a server refusing every time is not a loop", async () => {
  const w = world();
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  w.sockets[0]!.accept();
  w.sockets[0]!.deliver(stateFrame("markup"));
  for (let i = 0; i < 2; i++) {
    const n = w.sockets.length;
    last(w.sockets).deliver(kicked);
    await settle(); await settle();
    assert.equal(useHuddleStore.getState().phase, "in", "an admitted re-join threw the person out");
    assert.equal(w.sockets.length, n + 1, "the control room did not reconnect after an admitted re-join");
    last(w.sockets).accept();
  }
  last(w.sockets).deliver(kicked);
  await settle(); await settle();
  assert.equal(useHuddleStore.getState().phase, "left", "⚠ a third refusal with no huddleState between became a reconnect loop");
  assert.match(useHuddleStore.getState().problem ?? "", /refused this computer/);
});

/* ── §63.5: what this person is looking at, and who else is here ─────────────── */

test("⚠⚠ §63.5 a document room is told the page ONLY while its document is in front — and every handshake says where I am NOW", async () => {
  const { useDocumentsStore } = await import("../state/documentsStore.ts");
  const w = world();
  w.setHash(await sha256Hex(PDF));
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  const doc = (id: string, currentPage: number) => ({ id, path: null, amedPath: null, name: `${id}.pdf`, pageCount: 9, currentPage, schemaVersion: null });
  /* The fake `openPdf` answers "local-1"; the app makes an opened document active, as here. */
  useDocumentsStore.setState({ documents: [doc("local-1", 3), doc("other", 0)], activeDocId: "local-1" });
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  const room = last(w.sockets);
  room.accept();
  assert.equal((room.hello.presence as { page?: number }).page, 3, "the hello did not say which page is in front");
  room.deliver(welcome);
  const presences = () => room.sent.slice(1).map((x) => JSON.parse(x) as { t: string; presence?: { page?: number } }).filter((f) => f.t === "presence");

  useDocumentsStore.getState().setCurrentPage("local-1", 5);
  assert.equal(last(presences())?.presence?.page, 5, "a page turn was not told to the document's room");

  /* Another document comes to the front: this one is open but NOT looked at — no page. */
  const before = presences().length;
  useDocumentsStore.getState().setActiveDoc("other");
  w.fireTimers();
  const now = presences();
  assert.ok(now.length > before, "moving to another document told the room nothing");
  assert.equal(last(now)?.presence?.page, undefined, "⚠⚠ a document in a background tab still claims to be looked at");

  /* ⚠ A reconnect's hello says where I am now — not the page the room opened on. */
  useDocumentsStore.getState().setActiveDoc("local-1");
  w.fireTimers();
  room.close();
  room.onclose?.();
  w.fireTimers();
  const again = last(w.sockets);
  again.accept();
  assert.equal((again.hello.presence as { page?: number }).page, 5, "⚠ a reconnect re-announced a stale page");
  leaveHuddle();
  useDocumentsStore.setState({ documents: [], activeDocId: null });
});

test("⚠ §63.5 My Huddles learns who ELSE is here — on a change only, never counting me, and once more as I leave", async () => {
  const w = world();
  const notes: { here?: { count: number; at: number } }[] = [];
  const s = new HuddleSession("http://s", { code: "c", identity: "Bo@X" }, joined("t0"), w.http);
  enterHuddle(s, "Bo@X", { ...w.runtime, note: (_id, p) => { notes.push(p); } });
  const ctl = w.sockets[0]!;
  ctl.accept();
  const people = (...names: string[]) => names.map((name) => ({ name, role: "markup", verified: false }));
  ctl.deliver(stateFrame("markup", { attendees: people("bo@x", "ann@x") }));
  ctl.deliver(stateFrame("markup", { attendees: people("bo@x", "ann@x") }));
  ctl.deliver(stateFrame("markup", { attendees: people("bo@x", "ann@x", "cy@x") }));
  const counted = notes.filter((n) => n.here).map((n) => n.here!.count);
  assert.deepEqual(counted, [1, 2], "⚠ either I counted myself (the server lower-cases names), or an unchanged count was written again");
  /* ⚠ A NEW note on leaving — the last frame's note already said 2, so checking the value
     alone would pass with no leave note at all (measured: that mutation survived). */
  const before = notes.length;
  leaveHuddle();
  assert.equal(notes.length, before + 1, "leaving did not record who was here as I left");
  assert.equal(last(notes).here?.count, 2);
});

test("⚠⚠ §63.5 ONE builder for every presence — a pointer keeps its sheet, a page turn drops a stale pointer, a background document says nothing", async () => {
  const { useDocumentsStore } = await import("../state/documentsStore.ts");
  const w = world();
  w.setHash(await sha256Hex(PDF));
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), w.http);
  enterHuddle(s, "bo@x", w.runtime);
  const doc = (id: string, currentPage: number) => ({ id, path: null, amedPath: null, name: `${id}.pdf`, pageCount: 9, currentPage, schemaVersion: null });
  useDocumentsStore.setState({ documents: [doc("local-1", 4), doc("other", 0)], activeDocId: "local-1" });
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  const room = last(w.sockets);
  room.accept();
  room.deliver(welcome);
  const sent = () => room.sent.slice(1).map((x) => JSON.parse(x) as { t: string; presence?: { page?: number; cursor?: unknown } }).filter((f) => f.t === "presence");

  /* A pointer over sheet 5 of a document whose current page is 4 (continuous scroll): the
     cursor is drawn against the sheet it is ON, so the pointer's page is the one sent. */
  reportPresenceFor("local-1", { page: 5, cursor: { x: 10, y: 20 } });
  w.fireTimers();
  assert.deepEqual([last(sent()).presence?.page, last(sent()).presence?.cursor], [5, { x: 10, y: 20 }], "⚠ a cursor was sent against a sheet it is not on");
  /* The document turns to page 6 with no pointer move: its page, and no stale pointer. */
  useDocumentsStore.getState().setCurrentPage("local-1", 6);
  w.fireTimers();
  assert.deepEqual([last(sent()).presence?.page, last(sent()).presence?.cursor], [6, undefined], "a page turn sent a pointer left on another sheet");
  /* Behind another document: neither a page nor a pointer — even if the canvas reports one. */
  useDocumentsStore.getState().setActiveDoc("other");
  w.fireTimers();
  reportPresenceFor("local-1", { page: 6, cursor: { x: 1, y: 1 } });
  w.fireTimers();
  assert.equal(last(sent()).presence?.page, undefined, "⚠⚠ a pointer report made a background document \"looked at\"");
  assert.equal(last(sent()).presence?.cursor, undefined, "a ghost cursor was left on a document nobody is looking at");
  leaveHuddle();
  useDocumentsStore.setState({ documents: [], activeDocId: null });
});

/* ── §63.5: a copy already in hand is used INSTEAD of a download — when the server agrees ── */

const OTHER = new TextEncoder().encode("%PDF-1.4 a DIFFERENT drawing, revised");
const summaryOf = async (bytes: Uint8Array) => ({ docId: "A-101", name: "A-101.pdf", status: "open" as const, position: 0, pdfHash: await sha256Hex(bytes), bytes: bytes.byteLength });
const openCopy = (name: string, bytes: Uint8Array) => ({ name, size: bytes.byteLength, bytes: () => bytes });

test("⛔⛔ a document already OPEN with the same content is used as-is — the server confirms, nothing is downloaded", async () => {
  heldCopies.clear();
  const w = world();
  await w.serve(PDF);
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0", { documents: [await summaryOf(PDF)] }), w.http);
  enterHuddle(s, "bo@x", { ...w.runtime, openCopies: () => [openCopy("emailed set.pdf", PDF)] });
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  assert.equal(w.pdfRequests.length, 1);
  assert.equal(w.pdfRequests[0]!.ifNoneMatch, `"${await sha256Hex(PDF)}"`, "the copy in hand was not OFFERED to the server by its hash");
  assert.equal(w.pdfRequests[0]!.status, 304, "the control: the server answered 'you have it' — no body was sent");
  assert.deepEqual(w.opened[0]!.bytes, PDF, "the document opened is not the copy that was in hand");
  assert.equal(useHuddleStore.getState().rooms["A-101"]!.reused, "open", "the row cannot say it was not downloaded");
  assert.equal(useHuddleStore.getState().opening["A-101"], undefined);
  leaveHuddle();
});

test("⛔⛔⛔ the SERVER decides: a copy that is NOT what the Huddle holds now is ignored, and the server's is opened", async () => {
  heldCopies.clear();
  const w = world();
  // The host REPLACED the drawing since this person joined: the join reply still says the old hash.
  await w.serve(OTHER);
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0", { documents: [await summaryOf(PDF)] }), w.http);
  enterHuddle(s, "bo@x", { ...w.runtime, openCopies: () => [openCopy("A-101.pdf", PDF)] });
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  assert.equal(w.pdfRequests[0]!.ifNoneMatch, `"${await sha256Hex(PDF)}"`, "the control: the stale copy WAS offered");
  assert.equal(w.pdfRequests[0]!.status, 200, "…and the server sent its own document instead");
  assert.deepEqual(w.opened[0]!.bytes, OTHER, "⛔ the stale local copy was opened as the Huddle's document — everyone else is marking up a different drawing");
  assert.equal(useHuddleStore.getState().rooms["A-101"]!.reused, undefined, "a downloaded document was reported as reused");
  leaveHuddle();
});

test("⚠ with NO copy in hand, no hash is offered — a 304 with nothing to open must be impossible", async () => {
  heldCopies.clear();
  const w = world();
  await w.serve(PDF);
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0", { documents: [await summaryOf(PDF)] }), w.http);
  // The hash is KNOWN (the join reply and My Huddles both carry it), but no bytes are held.
  const known = await sha256Hex(PDF);
  enterHuddle(s, "bo@x", { ...w.runtime, openCopies: () => [], knownHashes: () => [known] });
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  assert.equal(w.pdfRequests[0]!.ifNoneMatch, null, "a REMEMBERED hash was sent without the bytes it describes");
  assert.equal(w.pdfRequests[0]!.status, 200);
  assert.deepEqual(w.opened[0]!.bytes, PDF);
  leaveHuddle();
});

test("⛔ downloaded once, KEPT: opening it again in the same session does not download it again", async () => {
  heldCopies.clear();
  const w = world();
  await w.serve(PDF);
  const doc = await summaryOf(PDF);
  const first = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0", { documents: [doc] }), w.http);
  enterHuddle(first, "bo@x", w.runtime);
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  assert.equal(w.pdfRequests[0]!.status, 200, "the control: the first open downloads");
  assert.equal(useHuddleStore.getState().rooms["A-101"]!.reused, undefined);
  leaveHuddle();
  // Back in — the tab was closed, or the Huddle was left and rejoined.
  const again = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t1", { documents: [doc] }), w.http);
  enterHuddle(again, "bo@x", w.runtime);
  assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
  assert.equal(w.pdfRequests.length, 2);
  assert.equal(w.pdfRequests[1]!.status, 304, "the second open downloaded the same document again");
  assert.equal(useHuddleStore.getState().rooms["A-101"]!.reused, "held");
  assert.deepEqual(w.opened[1]!.bytes, PDF);
  leaveHuddle();
  heldCopies.clear();
});

test("⛔ KEPT ACROSS A RESTART: the disk copy is offered, the server confirms it, nothing is downloaded", async () => {
  // Owner, 2026-10-03: "Disk cache, also in the web build". A restart is simulated by
  // clearing the in-memory held copies between the two opens — only the disk store survives.
  heldCopies.clear();
  const store = memoryCopyBackend();
  diskCopies.useBackend(store);
  try {
    const w = world();
    await w.serve(PDF);
    const doc = await summaryOf(PDF);
    const first = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0", { documents: [doc] }), w.http);
    enterHuddle(first, "bo@x", w.runtime);
    assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
    assert.equal(w.pdfRequests[0]!.status, 200, "the control: the first open downloads");
    leaveHuddle();
    for (let i = 0; i < 5; i++) await settle(); // the disk write is not awaited by the open
    assert.equal(store.pdfs.size, 1, "the download was kept on disk");

    heldCopies.clear(); // ← the restart
    const again = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t1", { documents: [doc] }), w.http);
    enterHuddle(again, "bo@x", w.runtime);
    assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
    assert.equal(w.pdfRequests[1]!.status, 304, "after the restart it was downloaded again");
    assert.equal(useHuddleStore.getState().rooms["A-101"]!.reused, "disk");
    assert.deepEqual(w.opened[1]!.bytes, PDF);
    leaveHuddle();

    // ⛔ And a copy damaged on disk is NOT offered: the open downloads the real one.
    heldCopies.clear();
    const [key] = [...store.pdfs.keys()];
    store.pdfs.get(key!)![10] ^= 0xff;
    const third = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t2", { documents: [doc] }), w.http);
    enterHuddle(third, "bo@x", w.runtime);
    assert.equal(await openHuddleDocument("A-101", "A-101.pdf"), true);
    assert.equal(w.pdfRequests[2]!.status, 200, "a damaged copy was offered and the server confirmed its KEY");
    assert.equal(useHuddleStore.getState().rooms["A-101"]!.reused, undefined);
    assert.deepEqual(w.opened[2]!.bytes, PDF);
    leaveHuddle();
  } finally {
    diskCopies.useBackend(null);
    heldCopies.clear();
  }
});

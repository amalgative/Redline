import { test } from "node:test";
import assert from "node:assert/strict";
import { HuddleSession, type HttpReply, type HttpTransport } from "./huddleClient.ts";
import type { CollabSocket, CollabTransport } from "./collabClient.ts";
import type { ChatMessage, JoinHuddleResponse } from "./huddleProtocol.ts";
import { parseServerFrame } from "./collabProtocol.ts";
import {
  enterHuddle,
  jumpToHuddleChatRef,
  leaveHuddle,
  loadOlderHuddleChat,
  sendHuddleChat,
  setHuddleChatVisible,
  useHuddleStore,
  type HuddleRuntime,
} from "../ui/huddleSession.ts";

const HID = "h-abcdefghijklmnop";

function reply(status: number, json?: unknown): HttpReply {
  return {
    status,
    json: json ?? null,
    bytes: json !== undefined ? new TextEncoder().encode(JSON.stringify(json)) : new Uint8Array(),
    header: () => "application/json",
  };
}

function joined(ticket = "t1"): JoinHuddleResponse {
  return {
    huddleId: HID,
    ticket,
    role: "markup",
    verified: false,
    title: "Sheet Review",
    state: "open",
    round: 1,
    documents: [{ docId: "a-101", name: "A-101.pdf", pdfHash: "h1", bytes: 10, status: "open", position: 0 }],
  };
}

function fakeSocketTransport(): { transport: CollabTransport; sockets: CollabSocket[] } {
  const sockets: CollabSocket[] = [];
  return {
    sockets,
    transport: {
      open: () => {
        const sock: CollabSocket = {
          isOpen: true,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: () => {},
          close: () => {
            (sock as { isOpen: boolean }).isOpen = false;
            sock.onclose?.();
          },
        };
        sockets.push(sock);
        queueMicrotask(() => sock.onopen?.());
        return sock;
      },
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    },
  };
}

function testRuntime(transport: CollabTransport): HuddleRuntime {
  return {
    transport,
    bridge: {
      read: () => ({ markups: [], layers: [] }),
      subscribe: () => () => {},
      setMarkups: () => {},
      setLayers: () => {},
    } as never,
    frames: { schedule: (fn) => queueMicrotask(fn) },
    openPdf: async () => "local-doc-1",
    setInterval: () => 0,
    clearInterval: () => {},
    newClientId: () => "c1",
  };
}

test("collabProtocol parses chatMessage and chatHistory frames", () => {
  const msg: ChatMessage = {
    id: "m1",
    room: `project:${HID}`,
    sender: "ann@x.example",
    senderName: "Ann",
    body: "Check grid B-4",
    at: 1000,
    docId: "a-101",
    page: 2,
  };
  const r1 = parseServerFrame({ t: "chatMessage", message: msg });
  assert.equal(r1.kind, "ours");
  const r2 = parseServerFrame({ t: "chatHistory", messages: [msg], hasMore: false });
  assert.equal(r2.kind, "ours");
});

test("HuddleSession listChat & postChat validate responses (both bare & { message }) and handle 404 / 409", async () => {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const http: HttpTransport = {
    async send(req) {
      calls.push({ method: req.method, url: req.url, body: req.body });
      if (req.method === "GET" && req.url.includes("before=50")) {
        return reply(200, {
          messages: [{ id: "m1", room: `project:${HID}`, sender: "a@x", senderName: "A", body: "Hi", at: 40 }],
          hasMore: true,
        });
      }
      if (req.method === "GET") return reply(404, { reason: "not-found" });
      if (req.method === "POST" && String(req.body).includes("late")) {
        return reply(409, { reason: "huddle-finished" });
      }
      // Server wraps live postChat reply inside `{ message }`
      return reply(201, {
        message: { id: "m2", room: `project:${HID}`, sender: "b@x", senderName: "B", body: "Hello", at: 60 },
      });
    },
  };
  const s = new HuddleSession("http://srv", { code: "ABCD", identity: "B" }, joined(), http);
  const res1 = await s.listChat({ before: 50, limit: 25 });
  assert.ok(res1.ok && res1.value.hasMore && res1.value.messages[0]?.id === "m1");
  assert.ok(calls[0]?.url.endsWith(`/huddles/${HID}/chat?before=50&limit=25`));

  const res404 = await s.listChat();
  assert.ok(!res404.ok && res404.status === 404);

  const postOk = await s.postChat({ id: "m2", body: "Hello", replyTo: "m1" });
  assert.ok(postOk.ok && postOk.value.id === "m2");

  const postLocked = await s.postChat({ id: "m3", body: "late" });
  assert.ok(!postLocked.ok && postLocked.status === 409);
});

test("enterHuddle loads chat, handles 404, dedupes live chatMessage, tracks unread, and loads older pagination", async () => {
  {
    const { transport } = fakeSocketTransport();
    const http404: HttpTransport = { async send() { return reply(404, { reason: "not-found" }); } };
    const sess = new HuddleSession("http://srv", { code: "C1", identity: "Ann" }, joined(), http404);
    enterHuddle(sess, "Ann", testRuntime(transport));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(useHuddleStore.getState().chatSupported, false);
    assert.deepEqual(useHuddleStore.getState().chat, []);
    leaveHuddle();
  }

  {
    const { transport, sockets } = fakeSocketTransport();
    const m0: ChatMessage = { id: "m0", room: `project:${HID}`, sender: "a@x", senderName: "Ann", body: "Older note", at: 50 };
    const m1: ChatMessage = { id: "m1", room: `project:${HID}`, sender: "a@x", senderName: "Ann", body: "First", at: 100 };
    const m2: ChatMessage = { id: "m2", room: `project:${HID}`, sender: "Bob", senderName: "Bob", body: "Second", at: 200, docId: "a-101", page: 1 };
    const http: HttpTransport = {
      async send(req) {
        if (req.method === "GET" && req.url.includes("before=200")) {
          return reply(200, { messages: [m0], hasMore: false });
        }
        if (req.method === "GET") return reply(200, { messages: [m2], hasMore: true });
        const parsed = JSON.parse(String(req.body)) as { id: string; body: string; replyTo?: string; docId?: string; page?: number };
        return reply(201, {
          message: {
            id: parsed.id,
            room: `project:${HID}`,
            sender: "Bob",
            senderName: "Bob",
            body: parsed.body,
            at: 300,
            ...(parsed.replyTo ? { replyTo: parsed.replyTo } : {}),
            ...(parsed.docId ? { docId: parsed.docId } : {}),
            ...(parsed.page !== undefined ? { page: parsed.page } : {}),
          },
        });
      },
    };
    const sess = new HuddleSession("http://srv", { code: "C2", identity: "Bob" }, joined(), http);
    enterHuddle(sess, "Bob", testRuntime(transport));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(useHuddleStore.getState().chatSupported, true);
    assert.equal(useHuddleStore.getState().chatHasMore, true);
    assert.equal(useHuddleStore.getState().chat.length, 1);

    // Chat is closed -> remote peer message m1 increments unread! Duplicate m2 does not.
    const controlSock = sockets[0]!;
    controlSock.onmessage?.(JSON.stringify({ t: "chatMessage", message: m1 }));
    controlSock.onmessage?.(JSON.stringify({ t: "chatMessage", message: m2 }));
    assert.equal(useHuddleStore.getState().chatUnread, 1);
    assert.deepEqual(useHuddleStore.getState().chat.map((m) => m.id), ["m1", "m2"]);

    // Opening chat clears unread.
    setHuddleChatVisible(true);
    assert.equal(useHuddleStore.getState().chatUnread, 0);

    // Send a threaded reply.
    const err = await sendHuddleChat("Third note", { replyTo: "m1" });
    assert.equal(err, null);
    assert.equal(useHuddleStore.getState().chat[2]?.replyTo, "m1");

    // Load older page (request uses before=200 on initial boundary OR oldest[0].at).
    await loadOlderHuddleChat();
    assert.equal(useHuddleStore.getState().chatLoadingMore, false);

    // Empty body refused locally.
    const emptyErr = await sendHuddleChat("   ");
    assert.ok(emptyErr !== null);

    await jumpToHuddleChatRef("missing-doc", 0);
    leaveHuddle();
  }
});

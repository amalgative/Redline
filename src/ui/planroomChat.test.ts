import { test } from "node:test";
import assert from "node:assert/strict";
import type { CollabSocket, CollabTransport } from "../ipc/collabClient.ts";
import type { FrameScheduler, SceneBridge } from "../ipc/collabSync.ts";
import type { HttpReply, HttpTransport } from "../ipc/huddleClient.ts";
import type { ChatMessage } from "../ipc/huddleProtocol.ts";
import { PlanroomSession } from "../ipc/planroomClient.ts";
import type { JoinPlanroomResponse, PlanroomSummary } from "../ipc/planroomProtocol.ts";
import {
  enterPlanroom,
  jumpToPlanroomChatRef,
  leavePlanroom,
  loadOlderPlanroomChat,
  sendPlanroomChat,
  setPlanroomChatVisible,
  usePlanroomStore,
  type PlanroomRuntime,
} from "./planroomSession.ts";

const PID = "pr-abcdefghijklmnop";
const FID = "f-abcdefghijkl";

function reply(status: number, json?: unknown): HttpReply {
  return {
    status,
    json: json ?? null,
    bytes: json !== undefined ? new TextEncoder().encode(JSON.stringify(json)) : new Uint8Array(),
    header: () => "application/json",
  };
}

function joined(): JoinPlanroomResponse {
  return {
    planroomId: PID,
    ticket: "pt1",
    role: "markup",
    verified: false,
    title: "Tower",
    state: "open",
    lockMode: "drawing",
    storedAt: { kind: "self-hosted", folder: "/srv/amed" },
  };
}

function summary(): PlanroomSummary {
  return {
    planroomId: PID,
    title: "Tower",
    state: "open",
    role: "markup",
    mode: "open",
    lockMode: "drawing",
    retentionDays: null,
    staleDays: 7,
    storedAt: { kind: "self-hosted", folder: "/srv/amed" },
    folders: [],
    files: [{ fileId: FID, folder: "/", name: "A-101.pdf", position: 0, currentVersion: 1, pdfHash: "h", bytes: 10, checkout: null }],
  };
}

test("Plan Room chat loads history, opens control WS, tracks unread, supports replyTo + pagination", async () => {
  const sockets: CollabSocket[] = [];
  const transport: CollabTransport = {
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
  };

  const oldest: ChatMessage = { id: "p0", room: `project:${PID}`, sender: "ann@x", senderName: "ann@x", body: "Earlier", at: 50 };
  const initial: ChatMessage = { id: "p1", room: `project:${PID}`, sender: "ann@x", senderName: "ann@x", body: "Initial", at: 100 };
  const incoming: ChatMessage = { id: "p2", room: `project:${PID}`, sender: "sam@x", senderName: "sam@x", body: "Please check v2", at: 200, docId: FID, page: 0 };

  const http: HttpTransport = {
    async send(req) {
      if (req.url.endsWith(`/planrooms/${PID}`)) return reply(200, summary());
      if (req.method === "GET" && req.url.includes("/chat?before=100")) {
        return reply(200, { messages: [oldest], hasMore: false });
      }
      if (req.method === "GET" && req.url.includes("/chat")) {
        return reply(200, { messages: [initial], hasMore: true });
      }
      if (req.method === "POST" && req.url.endsWith("/chat")) {
        const body = JSON.parse(String(req.body)) as { id: string; body: string; replyTo?: string };
        return reply(201, {
          message: {
            id: body.id,
            room: `project:${PID}`,
            sender: "bo@x",
            senderName: "bo@x",
            body: body.body,
            at: 300,
            ...(body.replyTo ? { replyTo: body.replyTo } : {}),
          },
        });
      }
      return reply(404, {});
    },
  };

  const runtime: PlanroomRuntime = {
    transport,
    bridge: { read: () => ({ markups: [], layers: [] }), subscribe: () => () => {}, setMarkups: () => {}, setLayers: () => {} } as unknown as SceneBridge,
    frames: { schedule: () => {} } as FrameScheduler,
    openPdf: async () => "local-doc-1",
    setInterval: () => 1,
    clearInterval: () => {},
    newClientId: () => "c-planroom",
  };

  const sess = new PlanroomSession("http://srv:8788", { code: "C", identity: "bo@x" }, joined(), http);
  await enterPlanroom(sess, runtime);
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(usePlanroomStore.getState().chatSupported, true);
  assert.equal(usePlanroomStore.getState().chatHasMore, true);
  assert.equal(usePlanroomStore.getState().chat.length, 1);
  assert.equal(sockets.length, 1, "control socket opens when Plan Room /chat is supported");

  // Remote message while panel chat is hidden bumps unread.
  sockets[0]!.onmessage?.(JSON.stringify({ t: "chatMessage", message: incoming }));
  assert.equal(usePlanroomStore.getState().chatUnread, 1);
  assert.deepEqual(usePlanroomStore.getState().chat.map((m) => m.id), ["p1", "p2"]);

  // Visible clears unread.
  setPlanroomChatVisible(true);
  assert.equal(usePlanroomStore.getState().chatUnread, 0);

  // Send threaded reply.
  const err = await sendPlanroomChat("Checking now", { replyTo: "p2" });
  assert.equal(err, null);
  assert.equal(usePlanroomStore.getState().chat[2]?.replyTo, "p2");

  // Load older page (oldest at is 100 -> returns p0 & hasMore=false).
  await loadOlderPlanroomChat();
  assert.equal(usePlanroomStore.getState().chatHasMore, false);
  assert.deepEqual(usePlanroomStore.getState().chat.map((m) => m.id), ["p0", "p1", "p2", usePlanroomStore.getState().chat[3]!.id]);

  // Missing file jump returns gracefully without throwing.
  await jumpToPlanroomChatRef("f-missing", 0);
  leavePlanroom();
  assert.equal(sockets[0]!.isOpen, false);
});

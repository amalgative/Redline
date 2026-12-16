/**
 * Two-client live end-to-end test against the REAL self-hosted server:
 * boots the sibling Amalgative Server, drives two concurrent clients across:
 *   1. Huddle creation, document upload, join, WS document markup op sync
 *   2. Live Huddle chat with docId/page ref, threaded replyTo, pagination, & finish lock
 *   3. Plan Room creation, join, and live control-room chat with replyTo broadcast
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { HuddleSession, createHuddle, joinHuddle } from "./huddleClient.ts";
import { huddleControlRoom, huddleDocumentRoom } from "./huddleProtocol.ts";
import { PlanroomSession, createPlanroom, joinPlanroom } from "./planroomClient.ts";
import { planroomControlRoom } from "./planroomProtocol.ts";
import { PROTOCOL_VERSION, parseServerFrame } from "./collabProtocol.ts";
import { fetchServerInfo } from "./serverAuthClient.ts";
import { pkiRelayEndpoint } from "../engine/sign/webPkiRelay.ts";
import { SCHEMA_VERSION } from "../engine/scene/markup.ts";
import { devDir, siblingRepo } from "../engine/testing/devDir.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..", "..");
const SERVER_NAMES = ["amalgative_editor_servers", "amalgative_servers", "Amalgative Server", "amalgative-editor-servers"] as const;
const SIBLING = process.env.AMED_SERVERS || siblingRepo(devDir(resolve(ROOT, "..")), SERVER_NAMES);

function why(): string | null {
  if (!SIBLING) return "no servers checkout beside this repo";
  if (!existsSync(join(SIBLING, "apps/self-hosted/src/huddles.ts"))) return "servers checkout lacks huddles.ts";
  if (!existsSync(join(SIBLING, "node_modules/ws/package.json"))) return "servers checkout lacks node_modules/ws";
  return null;
}
const SKIP = why();
const ADMIN = "admin-token-two-client-e2e";
const PDF = new TextEncoder().encode("%PDF-1.4\n% two-client live e2e\n%%EOF\n");

async function boot(): Promise<{ base: string; stop: () => Promise<void> }> {
  const dir = mkdtempSync(join(tmpdir(), "redline-two-client-live-"));
  const script = join(dir, "boot.mjs");
  writeFileSync(script, `
import { startSelfHostedServer } from ${JSON.stringify(pathToFileURL(join(SIBLING!, "apps/self-hosted/src/server.ts")).href)};
const s = await startSelfHostedServer({
  host: "127.0.0.1", port: 0, dataDir: ${JSON.stringify(join(dir, "data"))}, licenseKey: undefined, licensePubKey: undefined,
  dev: true, joinCode: "", adminToken: ${JSON.stringify(ADMIN)}, maxRooms: 0, maxMembersPerRoom: 50,
  tlsCertPath: undefined, tlsKeyPath: undefined, allowlistOnly: false, workspaceId: "wsp_e2e", hostCode: "",
  pkiRelay: true,
});
process.stdout.write("URL " + s.url + "\\n");
process.stdin.on("end", async () => { await s.close(); process.exit(0); });
process.stdin.resume();
`);
  const child: ChildProcess = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { cwd: SIBLING!, stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  child.stderr!.on("data", (d) => { err += String(d); });
  const url = await new Promise<string>((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`server did not start in 20s: ${err.slice(-400)}`)), 20_000);
    child.stdout!.on("data", (d) => {
      const m = /URL (\S+)/.exec(String(d));
      if (m) { clearTimeout(timer); res(m[1]!); }
    });
    child.once("exit", (code) => { clearTimeout(timer); rej(new Error(`server exited ${code}: ${err.slice(-400)}`)); });
  });
  return {
    base: url.replace(/^ws/, "http"),
    stop: async () => {
      try { child.stdin!.end(); } catch { /* closing */ }
      await new Promise<void>((res) => {
        const t = setTimeout(() => { child.kill("SIGKILL"); res(); }, 4000);
        child.once("exit", () => { clearTimeout(t); res(); });
      });
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

interface WsLike {
  on(event: "open" | "message" | "error" | "close", fn: (...args: unknown[]) => void): void;
  send(data: string): void;
  close(): void;
}

function connectWs(wsUrl: string, room: string, clientId: string, token: string, name: string) {
  const req = createRequire(join(SIBLING!, "package.json"));
  const { WebSocket } = req("ws") as { WebSocket: new (url: string) => WsLike };
  const frames: Record<string, unknown>[] = [];
  const listeners = new Set<() => void>();
  const ws = new WebSocket(wsUrl);
  ws.on("message", (d: unknown) => {
    const raw = JSON.parse(String(d)) as Record<string, unknown>;
    const reading = parseServerFrame(raw);
    assert.equal(reading.kind, "ours", `unexpected frame: ${JSON.stringify(raw)}`);
    frames.push(raw);
    for (const fn of [...listeners]) fn();
  });
  const ready = new Promise<void>((res, rej) => {
    ws.on("open", () => {
      ws.send(JSON.stringify({
        t: "hello",
        protocol: PROTOCOL_VERSION,
        schemaVersion: SCHEMA_VERSION,
        product: "redline",
        productSchemaVersion: SCHEMA_VERSION,
        room,
        clientId,
        token,
        presence: { name, color: "#cc3333" },
      }));
    });
    ws.on("error", rej);
    const check = () => { if (frames.some((f) => f.t === "welcome")) { listeners.delete(check); res(); } };
    listeners.add(check);
  });
  const waitFor = (pred: (f: Record<string, unknown>) => boolean, ms = 4000) =>
    new Promise<Record<string, unknown>>((res, rej) => {
      const hit = frames.find(pred);
      if (hit) return res(hit);
      const timer = setTimeout(() => { listeners.delete(check); rej(new Error(`timeout waiting for frame`)); }, ms);
      const check = () => {
        const hitNow = frames.find(pred);
        if (hitNow) { clearTimeout(timer); listeners.delete(check); res(hitNow); }
      };
      listeners.add(check);
    });
  return { ws, ready, waitFor, frames };
}

test("two live clients collaborate across Huddle markups + threaded/page-tagged chat and Plan Room chat", { skip: SKIP ?? false }, async () => {
  const srv = await boot();
  const wsUrl = srv.base.replace(/^http/, "ws");
  const sockets: { close: () => void }[] = [];
  let stopped = false;
  try {
    // ── 1) Huddle two-client sync + chat ──
    const created = await createHuddle(srv.base, {
      title: "Two-Client Coordination",
      identity: "alice@firm.example",
      mode: "open",
      openRole: "markup",
    }, { adminToken: ADMIN });
    assert.ok(created.ok);

    const h1Creds = { code: created.value.code, identity: "alice@firm.example", hostKey: created.value.hostKey };
    const h2Creds = { code: created.value.code, identity: "bob@firm.example" };
    const j1 = await joinHuddle(srv.base, h1Creds);
    const j2 = await joinHuddle(srv.base, h2Creds);
    assert.ok(j1.ok && j1.value.kind === "joined");
    assert.ok(j2.ok && j2.value.kind === "joined");
    const h1 = new HuddleSession(srv.base, h1Creds, j1.value.join);
    const h2 = new HuddleSession(srv.base, h2Creds, j2.value.join);

    const up = await h1.uploadDocument("a-101", "A-101.pdf", PDF, undefined, 2);
    assert.ok(up.ok);

    const ctrl1 = connectWs(wsUrl, huddleControlRoom(h1.huddleId), "c-alice", h1.ticket, "Alice");
    const ctrl2 = connectWs(wsUrl, huddleControlRoom(h2.huddleId), "c-bob", h2.ticket, "Bob");
    const doc1 = connectWs(wsUrl, huddleDocumentRoom(h1.huddleId, "a-101"), "c-alice-d", h1.ticket, "Alice");
    const doc2 = connectWs(wsUrl, huddleDocumentRoom(h2.huddleId, "a-101"), "c-bob-d", h2.ticket, "Bob");
    sockets.push(ctrl1.ws, ctrl2.ws, doc1.ws, doc2.ws);
    await Promise.all([ctrl1.ready, ctrl2.ready, doc1.ready, doc2.ready]);

    // Real markup op from Client 1 arrives at Client 2 over document room WS.
    doc1.ws.send(JSON.stringify({
      t: "op",
      ops: [{
        kind: "put",
        docId: "a-101",
        ts: 1,
        author: "alice@firm.example",
        markup: {
          id: "mk-1", type: "rectangle", page: 0, layerId: null,
          strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1,
          fillColor: null, fillOpacity: 1, lineStyle: "solid",
          author: "alice@firm.example", createdAt: 1, subject: "Rectangle",
          x: 20, y: 20, width: 80, height: 40,
        },
      }],
    }));
    const opFrame = await doc2.waitFor((f) => f.t === "op");
    assert.equal((opFrame.ops as { markup?: { id: string } }[])[0]?.markup?.id, "mk-1");

    // Client 1 posts page-tagged chat -> Client 2 receives via control WS.
    const post1 = await h1.postChat({ id: "hc-1", body: "Check beam clearance", docId: "a-101", page: 1 });
    assert.ok(post1.ok && post1.value.id === "hc-1");
    const recv1 = await ctrl2.waitFor((f) => f.t === "chatMessage" && (f.message as { id: string }).id === "hc-1");
    assert.equal((recv1.message as { page?: number }).page, 1);

    await new Promise((r) => setTimeout(r, 5));

    // Client 2 replies with replyTo -> Client 1 receives via control WS.
    const post2 = await h2.postChat({ id: "hc-2", body: "Updated callout on p.2", replyTo: "hc-1" });
    assert.ok(post2.ok && post2.value.replyTo === "hc-1");
    const recv2 = await ctrl1.waitFor((f) => f.t === "chatMessage" && (f.message as { id: string }).id === "hc-2");
    assert.equal((recv2.message as { replyTo?: string }).replyTo, "hc-1");

    // Pagination check (limit=1 + before cursor).
    const page1 = await h2.listChat({ limit: 1 });
    assert.ok(page1.ok && page1.value.hasMore && page1.value.messages[0]?.id === "hc-2");
    const page2 = await h2.listChat({ before: page1.value.messages[0]!.at, limit: 10 });
    assert.ok(page2.ok && page2.value.messages[0]?.id === "hc-1");

    // Presenter viewport follow round-trip over Server 0.3.0.
    assert.ok((await h1.setPresenter("alice@firm.example")).ok);
    const vpRes = await h1.presenterAt("a-101", 1, { zoom: 1.75, x: 120, y: 240, fit: "custom" });
    assert.ok(vpRes.ok);
    const vpFrame = await ctrl2.waitFor(
      (f) => f.t === "huddleState" && (f.presenter as { viewport?: { zoom?: number } } | undefined)?.viewport?.zoom === 1.75,
    );
    assert.deepEqual((vpFrame.presenter as { viewport?: unknown }).viewport, { zoom: 1.75, x: 120, y: 240, fit: "custom" });

    // Finishing locks posting (409) while history remains readable (200).
    assert.ok((await h1.finish()).ok);
    const blocked = await h2.postChat({ id: "hc-3", body: "after finish" });
    assert.ok(!blocked.ok && blocked.status === 409);
    const archived = await h2.listChat();
    assert.ok(archived.ok && archived.value.messages.length === 2);

    // ── 2) Plan Room two-client live chat ──
    const prCreated = await createPlanroom(srv.base, {
      title: "Project Plan Room",
      identity: "alice@firm.example",
      mode: "open",
      openRole: "markup",
      lockMode: "drawing",
    }, { adminToken: ADMIN });
    assert.ok(prCreated.ok);

    const p1Creds = { code: prCreated.value.code, identity: "alice@firm.example", hostKey: prCreated.value.hostKey };
    const p2Creds = { code: prCreated.value.code, identity: "bob@firm.example" };
    const pj1 = await joinPlanroom(srv.base, p1Creds);
    const pj2 = await joinPlanroom(srv.base, p2Creds);
    assert.ok(pj1.ok && pj2.ok);
    const p1 = new PlanroomSession(srv.base, p1Creds, pj1.value);
    const p2 = new PlanroomSession(srv.base, p2Creds, pj2.value);

    const pCtrl1 = connectWs(wsUrl, planroomControlRoom(p1.planroomId), "pc-alice", p1.ticket, "Alice");
    const pCtrl2 = connectWs(wsUrl, planroomControlRoom(p2.planroomId), "pc-bob", p2.ticket, "Bob");
    sockets.push(pCtrl1.ws, pCtrl2.ws);
    await Promise.all([pCtrl1.ready, pCtrl2.ready]);

    const prPost1 = await p1.postChat({ id: "prc-1", body: "Uploading structural addenda" });
    assert.ok(prPost1.ok && prPost1.value.id === "prc-1");
    await pCtrl2.waitFor((f) => f.t === "chatMessage" && (f.message as { id: string }).id === "prc-1");

    const prPost2 = await p2.postChat({ id: "prc-2", body: "Got it, reviewing now", replyTo: "prc-1" });
    assert.ok(prPost2.ok && prPost2.value.replyTo === "prc-1");
    await pCtrl1.waitFor((f) => f.t === "chatMessage" && (f.message as { id: string }).id === "prc-2");

    // Plan Room folder creation pushes live `planroomState` over control WS + invite accepts join code.
    assert.ok((await p1.createFolder("/Structural")).ok);
    const prState = await pCtrl2.waitFor(
      (f) => f.t === "planroomState" && Array.isArray(f.folders) && (f.folders as string[]).includes("/Structural"),
    );
    assert.equal(prState.planroomId, p1.planroomId);
    const inv = await p1.invite({ email: "carol@firm.example", role: "markup", code: p1.joinCode });
    assert.ok(inv.ok && inv.value.email === "carol@firm.example");

    // ── 3) GET /info capabilities & Web PKI CORS Relay route ──
    const info = await fetchServerInfo(srv.base);
    assert.ok(info.ok);
    assert.equal(info.value.pkiRelay?.enabled, true);
    assert.equal(info.value.auth?.mode, "off");
    assert.equal(info.value.schemas?.redline, SCHEMA_VERSION);

    const relayReqUrl = pkiRelayEndpoint(`${srv.base}/pki`, "crl", "https://crl.example.com/root.crl");
    assert.equal(relayReqUrl, `${srv.base}/pki/crl?target=${encodeURIComponent("https://crl.example.com/root.crl")}`);
    const ssrfRes = await fetch(`${srv.base}/pki/crl?target=${encodeURIComponent("http://127.0.0.1/blocked")}`);
    assert.equal(ssrfRes.status, 400);
    assert.match(await ssrfRes.text(), /Blocked private or local target host/);

    // ── 4) Server v0.2.4 /login handoff, /auth/sessions guard, and 1001 server_shutdown drain ──
    const loginPage = await fetch(`${srv.base}/login`);
    assert.equal(loginPage.status, 200);
    assert.match(await loginPage.text(), /app_redirect/);

    const ownSessionsUnauth = await fetch(`${srv.base}/auth/sessions`);
    assert.equal(ownSessionsUnauth.status, 401);

    const closed = new Promise<{ code: unknown; reason: string }>((res) => {
      pCtrl1.ws.on("close", (code, reason) => res({ code, reason: String(reason ?? "") }));
    });
    stopped = true;
    await srv.stop();
    const closeInfo = await closed;
    assert.equal(closeInfo.code, 1001);
    assert.equal(closeInfo.reason, "server_shutdown");
  } finally {
    for (const s of sockets) try { s.close(); } catch { /* closing */ }
    if (!stopped) await srv.stop();
  }
});

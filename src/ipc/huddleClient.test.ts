/**
 * `huddleClient.ts` against a scripted transport — the routes and replies are the
 * servers' (`CLIENT_INTEGRATION.md` §5); what is under test is what THIS client does with
 * them: the words a refusal becomes, the one retry an expired ticket earns (and no other),
 * and that a downloaded drawing is checked against its hash before anyone renders it.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HuddleSession,
  createHuddle,
  defaultTransport,
  docIdFor,
  joinHuddle,
  joinRefusalMessage,
  serverBase,
  sha256Hex,
  type HttpReply,
  type HttpTransport,
} from "./huddleClient.ts";
import type { JoinHuddleResponse } from "./huddleProtocol.ts";

type Sent = { method: string; url: string; headers: Record<string, string>; body?: string | Uint8Array; progress: boolean };

function reply(status: number, json?: unknown, extra: { bytes?: Uint8Array; headers?: Record<string, string> } = {}): HttpReply {
  const headers: Record<string, string> = { ...(json !== undefined ? { "content-type": "application/json" } : {}), ...(extra.headers ?? {}) };
  return {
    status,
    json: json ?? null,
    bytes: extra.bytes ?? (json !== undefined ? new TextEncoder().encode(JSON.stringify(json)) : new Uint8Array()),
    header: (n) => headers[n.toLowerCase()] ?? null,
  };
}

function fake(handler: (req: Sent) => HttpReply): { http: HttpTransport; sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    http: {
      async send(req) {
        const s: Sent = { method: req.method, url: req.url, headers: req.headers ?? {}, ...(req.body !== undefined ? { body: req.body } : {}), progress: !!req.onProgress };
        sent.push(s);
        return handler(s);
      },
    },
  };
}

const HID = "h-abcdefghijklmnop";
const joined = (ticket: string, extra: Partial<JoinHuddleResponse> = {}): JoinHuddleResponse => ({
  huddleId: HID, ticket, role: "markup", verified: false, title: "Level 3", state: "open", round: 1, documents: [], ...extra,
});

test("a server address becomes an HTTP base — typed, saved, or the socket's", () => {
  assert.equal(serverBase("review.firm.example:8788"), "http://review.firm.example:8788", "no scheme is plain http — a LAN server");
  assert.equal(serverBase("https://review.firm.example/"), "https://review.firm.example");
  assert.equal(serverBase("ws://10.0.0.5:8788"), "http://10.0.0.5:8788");
  assert.equal(serverBase("wss://r.example"), "https://r.example");
});

test("a document id is the server's shape, from the file name, and never collides", () => {
  const re = /^[A-Za-z0-9_-]{1,64}$/;
  assert.equal(docIdFor("A-101 Floor Plan.pdf", []), "A-101-Floor-Plan");
  assert.equal(docIdFor("A-101 Floor Plan.pdf", ["A-101-Floor-Plan"]), "A-101-Floor-Plan-2");
  assert.equal(docIdFor("A-101 Floor Plan.PDF", ["A-101-Floor-Plan", "A-101-Floor-Plan-2"]), "A-101-Floor-Plan-3");
  for (const n of ["???.pdf", "Ünïcødé plan.pdf", `${"x".repeat(200)}.pdf`, ".pdf"]) assert.match(docIdFor(n, []), re, n);
});

test("create: the admin token rides in a header, a refused host code says so, and the host key comes back", async () => {
  const f = fake((r) => (r.headers.authorization === "Bearer admin-tok"
    ? reply(201, { huddleId: HID, code: "ABCD-EFGH-JKMN", hostKey: "k".repeat(43), state: "open", round: 1 })
    : reply(403, { reason: "not-a-host" })));
  const ok = await createHuddle("http://s", { title: "L3", identity: "ann@x" }, { adminToken: "admin-tok", http: f.http });
  assert.ok(ok.ok && ok.value.hostKey.length === 43);
  const no = await createHuddle("http://s", { title: "L3", identity: "ann@x", hostCode: "WRONG" }, { http: f.http });
  assert.ok(!no.ok && /host code does not allow/.test(no.message));
  assert.ok(!JSON.stringify(f.sent[1]!.body).includes("admin"), "the admin token must never travel in the body");
  const before = f.sent.length;
  await assert.rejects(createHuddle("http://s", { title: "t", identity: "a", surprise: 1 } as never, { http: f.http }), "a stray field is caught before it is sent");
  assert.equal(f.sent.length, before, "a malformed request still went out");
});

test("⚠⚠ join: every refusal becomes words a person can act on — and a wrong code says the same as no Huddle", async () => {
  for (const [reason, want] of [
    ["bad-code", /not a Huddle on this server/],
    ["password-required", /needs a password/],
    ["password-wrong", /password is not right/],
    ["not-invited", /bo@x is not on the list/],
    ["purged", /deleted/],
    ["verification-required", /confirm your email/],
    ["verification-failed", /not right, or it has expired/],
    ["verification-unavailable", /cannot send email/],
  ] as const) {
    const f = fake(() => reply(401, { reason }));
    const r = await joinHuddle("http://s", { code: "c", identity: "bo@x" }, f.http);
    assert.ok(!r.ok);
    assert.equal(r.reason, reason);
    assert.match(r.message, want, reason);
  }
  const retry = await joinHuddle("http://s", { code: "c", identity: "bo@x", sendVerificationCode: true }, fake(() => reply(429, { reason: "try-later", retryAt: Date.now() + 30_000 })).http);
  assert.ok(!retry.ok && /ask again in 3\d seconds/.test(retry.message));
  const flood = await joinHuddle("http://s", { code: "c", identity: "bo@x" }, fake(() => reply(429, { reason: "rate-limited" })).http);
  assert.ok(!flood.ok && flood.reason === "rate-limited");
  const sent = await joinHuddle("http://s", { code: "c", identity: "bo@x", sendVerificationCode: true }, fake(() => reply(202, { codeSent: true })).http);
  assert.deepEqual(sent, { ok: true, value: { kind: "codeSent" } });
  assert.equal(joinRefusalMessage("bad-code"), "That code is not a Huddle on this server.");
});

test("⚠⚠⚠ an EXPIRED ticket re-joins once and retries once — any other refusal is an answer, never retried", async () => {
  let tickets = 0;
  let calls = 0;
  const f = fake((r) => {
    if (r.url.endsWith("/huddles/join")) return reply(200, joined(`t${++tickets}`));
    calls++;
    return r.headers.authorization === "Bearer t0" ? reply(401, { reason: "huddle ticket expired — join again" }) : reply(200, { state: "finishing", round: 1 });
  });
  const s = new HuddleSession("http://s", { code: "c", identity: "ann@x", hostKey: "k" }, joined("t0"), f.http);
  const r = await s.finish();
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(tickets, 1, "renewed exactly once");
  assert.equal(calls, 2, "retried exactly once");
  assert.equal(s.ticket, "t1", "the session carries the NEW ticket for the sockets");

  /* A refusal that is not expiry: returned as-is, no re-join. */
  let joins = 0;
  const g = fake((r) => (r.url.endsWith("/huddles/join") ? (joins++, reply(200, joined("x"))) : reply(403, { reason: "your role in this Huddle cannot do that" })));
  const s2 = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), g.http);
  const denied = await s2.finish();
  assert.ok(!denied.ok && denied.status === 403 && /cannot do that/.test(denied.message));
  assert.equal(joins, 0, "⚠⚠ a refusal was treated as an outage and the client re-joined");

  /* Still expired after renewing: ONE retry, then the failure comes back — no loop. */
  let loops = 0;
  const h = fake((r) => (r.url.endsWith("/huddles/join") ? (loops++, reply(200, joined("t9"))) : reply(401, { reason: "huddle ticket expired — join again" })));
  const s3 = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t0"), h.http);
  const stuck = await s3.finish();
  assert.ok(!stuck.ok);
  assert.equal(loops, 1, "⚠⚠ an expiry loop — the client kept re-joining");
});

test("⚠ re-joining never re-sends a spent one-time code — it uses the device token the code earned", async () => {
  const f = fake((r) => (r.url.endsWith("/huddles/join") ? reply(200, joined("t1", { verified: true })) : reply(401, { reason: "huddle ticket expired — join again" })));
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x", verificationCode: "123456" }, joined("t0", { verified: true, deviceToken: "dev-tok" }), f.http);
  await s.finish();
  const rejoin = JSON.parse(f.sent.find((x) => x.url.endsWith("/huddles/join"))!.body as string) as Record<string, unknown>;
  assert.equal(rejoin.verificationCode, undefined, "⚠⚠ a spent one-time code was sent again");
  assert.equal(rejoin.verification, "dev-tok");
  assert.equal(s.lastJoin.deviceToken, "dev-tok", "the device token was dropped on renewal");
});

test("⚠⚠⚠ a downloaded drawing is HASHED against the server's ETag — and an unchanged one is not downloaded", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.4 a drawing");
  const hash = await sha256Hex(pdf);
  const f = fake((r) => (r.headers["if-none-match"] === `"${hash}"` ? reply(304) : reply(200, undefined, { bytes: pdf, headers: { etag: `"${hash}"`, "content-type": "application/pdf" } })));
  const s = new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t"), f.http);
  const got = await s.fetchDocument("a-101");
  assert.ok(got.ok && got.value.status === "downloaded" && got.value.sha256 === hash);
  const same = await s.fetchDocument("a-101", hash);
  assert.ok(same.ok && same.value.status === "unchanged", "a file already on hand was downloaded again");

  const bad = fake(() => reply(200, undefined, { bytes: new TextEncoder().encode("%PDF-1.4 truncat"), headers: { etag: `"${hash}"` } }));
  const damaged = await new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t"), bad.http).fetchDocument("a-101");
  assert.ok(!damaged.ok && damaged.reason === "content-mismatch", "⚠⚠⚠ a damaged download was accepted as the drawing");

  // Non-SHA256 ETags (e.g., S3/R2 MD5 or multipart ETags after a 302/307 presigned redirect) are allowed cleanly.
  const s3Redirect = fake(() => reply(200, undefined, { bytes: pdf, headers: { etag: '"d41d8cd98f00b204e9800998ecf8427e-2"' } }));
  const fromS3 = await new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t"), s3Redirect.http).fetchDocument("a-101");
  assert.ok(fromS3.ok && fromS3.value.status === "downloaded" && fromS3.value.sha256 === hash);

  let attempt = 0;
  const flaky = fake(() => {
    attempt++;
    return attempt === 1
      ? reply(503, { reason: "edge-unavailable" })
      : reply(200, undefined, { bytes: pdf, headers: { etag: `"${hash}"` } });
  });
  const recovered = await new HuddleSession("http://s", { code: "c", identity: "bo@x" }, joined("t"), flaky.http).fetchDocument("a-101");
  assert.ok(recovered.ok && recovered.value.status === "downloaded" && attempt === 2);
});

test("an upload goes to the document's own path, reports progress, and a failure NAMES the document", async () => {
  const f = fake((r) => (r.url.includes("/documents/A-101?") ? reply(201, { docId: "A-101", name: "A-101 plan.pdf", pdfHash: "a".repeat(64), bytes: 3 }) : reply(415, { reason: "that is not a PDF" })));
  const s = new HuddleSession("http://s", { code: "c", identity: "ann@x", hostKey: "k" }, joined("t", { role: "host" }), f.http);
  const ok = await s.uploadDocument("A-101", "A-101 plan.pdf", new Uint8Array([1, 2, 3]), () => {});
  assert.ok(ok.ok);
  assert.equal(f.sent[0]!.method, "PUT");
  assert.match(f.sent[0]!.url, /\/huddles\/h-abcdefghijklmnop\/documents\/A-101\?name=A-101%20plan\.pdf$/);
  assert.equal(f.sent[0]!.progress, true, "progress was asked for and not passed to the transport");
  assert.ok(f.sent[0]!.body instanceof Uint8Array);
  /* §63.5 — a page count this computer knows travels with the upload; a nonsense one does not. */
  await s.uploadDocument("A-101", "A-101 plan.pdf", new Uint8Array([1, 2, 3]), undefined, 12);
  assert.match(f.sent[1]!.url, /\/documents\/A-101\?name=A-101%20plan\.pdf&pages=12$/);
  await s.uploadDocument("A-101", "A-101 plan.pdf", new Uint8Array([1, 2, 3]), undefined, 0);
  assert.match(f.sent[2]!.url, /\?name=A-101%20plan\.pdf$/, "a page count of 0 was sent — the server refuses the whole upload for it");
  const no = await s.uploadDocument("B-2", "notes.txt", new Uint8Array([1]));
  assert.ok(!no.ok && no.message.startsWith("notes.txt:"), "a failed upload must name the document it was");
});

test("every authorised call carries the ticket, and a mode switch passes the server's 409 back untouched", async () => {
  const f = fake((r) => (r.url.endsWith("/mode") && !JSON.parse(r.body as string).confirm
    ? reply(409, { reason: "this would disconnect people who are not on the invite list", wouldDisconnect: ["wes@x"] })
    : reply(200, { mode: "invite", openRole: "markup", disconnected: ["wes@x"] })));
  const s = new HuddleSession("http://s", { code: "c", identity: "ann@x", hostKey: "k" }, joined("tk", { role: "host" }), f.http);
  const ask = await s.setMode({ mode: "invite" });
  assert.ok(!ask.ok && ask.status === 409);
  assert.deepEqual((ask.body as { wouldDisconnect: string[] }).wouldDisconnect, ["wes@x"], "the names the host must see before confirming were lost");
  const done = await s.setMode({ mode: "invite", confirm: true });
  assert.ok(done.ok);
  assert.ok(f.sent.every((x) => x.headers.authorization === "Bearer tk"));
});

test("joinHuddle and HuddleSession.rejoin forward bearer auth token and fetchDocument reports GET download progress", async () => {
  const f = fake((r) => {
    if (r.url.endsWith("/huddles/join")) return reply(200, joined("tk-fresh"));
    if (r.url.includes("/documents/A-101/pdf")) return reply(200, undefined, { bytes: new Uint8Array([1, 2, 3, 4]), headers: { etag: `"${"a".repeat(64)}"` } });
    return reply(200, {});
  });
  const j = await joinHuddle("http://s", { code: "c", identity: "ann@x" }, f.http, "ams_tok_1");
  assert.ok(j.ok && j.value.kind === "joined");
  assert.equal(f.sent[0]!.headers.authorization, "Bearer ams_tok_1");

  const s = new HuddleSession("http://s", { code: "c", identity: "ann@x" }, j.value.join, f.http, "ams_tok_1");
  await s.rejoin();
  assert.equal(f.sent[1]!.headers.authorization, "Bearer ams_tok_1");

  const doc = await s.fetchDocument("A-101", undefined, () => {});
  assert.equal(f.sent[2]!.progress, true);
  assert.equal(doc.ok, false); // sha256 intentionally mismatched here, verifies progress wiring
});

test("defaultTransport streams GET response chunks to onProgress with content-length", async () => {
  const prevFetch = globalThis.fetch;
  const events: Array<{ f: number; loaded?: number; total?: number | null }> = [];
  globalThis.fetch = (async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        ctrl.enqueue(new Uint8Array([10, 20]));
        ctrl.enqueue(new Uint8Array([30, 40, 50]));
        ctrl.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-length": "5" } });
  }) as typeof fetch;
  try {
    const r = await defaultTransport.send({
      method: "GET",
      url: "http://example.invalid/file.pdf",
      onProgress: (f, loaded, total) => events.push({ f, loaded, total }),
    });
    assert.equal(r.status, 200);
    assert.deepEqual([...r.bytes], [10, 20, 30, 40, 50]);
    assert.ok(events.length >= 2);
    assert.equal(events[events.length - 1]!.f, 1);
    assert.equal(events[events.length - 1]!.loaded, 5);
    assert.equal(events[events.length - 1]!.total, 5);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("HuddleSession fails fast without retry on Server v0.2.17 503 service disabled", async () => {
  let calls = 0;
  const http: HttpTransport = {
    async send() {
      calls++;
      return {
        status: 503,
        json: { error: "service disabled", service: "redline" },
        bytes: new Uint8Array(),
        header: () => null,
      };
    },
  };
  const s = new HuddleSession("http://example.invalid", { code: "HUD1", identity: "bo@x" } as never, { ticket: "t", huddleId: "h1", name: "H", role: "member" } as never, http);
  const docRes = await s.fetchDocument("doc-1");
  assert.equal(calls, 1, "must not retry fetchDocument on 503 service disabled");
  assert.equal(docRes.ok, false);
  if (!docRes.ok) {
    assert.equal(docRes.reason, "service_disabled");
    assert.match(docRes.message, /Service disabled on server \(redline\)/);
  }
  const updRes = await s.updateDocument("doc-1", { name: "Renamed" });
  assert.equal(updRes.ok, false);
  if (!updRes.ok) {
    assert.equal(updRes.reason, "service_disabled");
    assert.match(updRes.message, /Service disabled on server \(redline\)/);
  }
});

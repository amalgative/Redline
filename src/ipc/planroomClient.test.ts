/**
 * `planroomClient.ts` against a scripted transport — the routes and replies are the servers'
 * (`CLIENT_INTEGRATION.md` §6); what is under test is what THIS client does with them: the
 * words a refusal becomes, the one retry an expired ticket earns (and no other), the hash
 * every upload carries, the hash every download is checked against, and the two-step break.
 * `planroomLive.test.ts` is the second instrument — the same client on the REAL server.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { PlanroomSession, classifyUploadFailure, createPlanroom, formatUploadBytes, joinPlanroom, planroomJoinRefusalMessage, shareUrl } from "./planroomClient.ts";
import { sha256Hex, type HttpReply, type HttpTransport } from "./huddleClient.ts";
import type { JoinPlanroomResponse } from "./planroomProtocol.ts";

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

const PID = "pr-abcdefghijklmnop";
const FID = "f-abcdefghijkl";
const BASE = "http://srv:8788";
const joined = (ticket: string, extra: Partial<JoinPlanroomResponse> = {}): JoinPlanroomResponse => ({
  planroomId: PID, ticket, role: "markup", verified: false, title: "Tower", state: "open", lockMode: "drawing",
  storedAt: { kind: "self-hosted", folder: "/srv/amed" }, ...extra,
});
const session = (http: HttpTransport, first = joined("t1")) => new PlanroomSession(BASE, { code: "C0DE", identity: "bo@x" }, first, http);

test("a refused join says why in words — and a wrong code reads exactly like no Plan Room at all", async () => {
  const { http } = fake(() => reply(401, { reason: "bad-code" }));
  const r = await joinPlanroom(BASE, { code: "nope", identity: "bo@x" }, http);
  assert.ok(!r.ok);
  assert.equal(r.message, planroomJoinRefusalMessage("bad-code"));
  assert.match(planroomJoinRefusalMessage("not-invited", { identity: "bo@x" }), /bo@x is not on the list/);
  assert.equal(planroomJoinRefusalMessage("deleted"), "This Plan Room was deleted.");
  const limited = await joinPlanroom(BASE, { code: "c", identity: "bo@x" }, fake(() => reply(429, { reason: "rate-limited" })).http);
  assert.ok(!limited.ok && /Too many attempts/.test(limited.message));
});

test("create sends the admin token as a bearer when given — and a refused host code is said plainly", async () => {
  const { http, sent } = fake(() => reply(201, { planroomId: PID, code: "C0DE", hostKey: "HK" }));
  const r = await createPlanroom(BASE, { title: "Tower", identity: "ann@x", lockMode: "document" }, { adminToken: "ADM", http });
  assert.ok(r.ok && r.value.hostKey === "HK");
  assert.equal(sent[0]!.headers.authorization, "Bearer ADM");
  assert.equal(JSON.parse(String(sent[0]!.body)).lockMode, "document");
  const no = await createPlanroom(BASE, { title: "T", identity: "a", hostCode: "x" }, { http: fake(() => reply(403, { reason: "not-a-host" })).http });
  assert.ok(!no.ok && /host code does not allow creating a Plan Room/.test(no.message));
});

test("⚠⚠ an EXPIRED ticket re-joins once and retries once — and nothing else is retried", async () => {
  let calls = 0;
  const { http, sent } = fake((s) => {
    if (s.url.endsWith("/planrooms/join")) return reply(200, joined("t2"));
    calls++;
    return s.headers.authorization === "Bearer t1" ? reply(401, { reason: "Plan Room ticket expired — join again" }) : reply(200, { released: true });
  });
  const s = session(http);
  const r = await s.undoCheckout(FID);
  assert.ok(r.ok, "the retry after the rejoin did not land");
  assert.equal(calls, 2);
  assert.equal(s.ticket, "t2");
  assert.equal(sent.filter((x) => x.url.endsWith("/join")).length, 1);

  /* A 403 is an ANSWER: no rejoin, no retry. */
  const other = fake(() => reply(403, { reason: "your role in this Plan Room (view) cannot do that" }));
  const r2 = await session(other.http).undoCheckout(FID);
  assert.ok(!r2.ok && /\(view\) cannot do that/.test(r2.message));
  assert.equal(other.sent.length, 1, "a refusal that is not an expiry was retried");

  /* An expiry whose rejoin is refused is not retried again. */
  const dead = fake((s2) => (s2.url.endsWith("/join") ? reply(410, { reason: "deleted" }) : reply(401, { reason: "Plan Room ticket expired — join again" })));
  const r3 = await session(dead.http).summary();
  assert.ok(!r3.ok);
  assert.equal(dead.sent.length, 2, "an expired ticket earned more than one rejoin");
});

test("⚠⚠ a lock refusal carries the server's sentence — it NAMES THE HOLDER and since when", async () => {
  const sentence = "Checked out by sam@x since 2026-09-20 (drawing lock)";
  const { http } = fake(() => reply(409, { reason: sentence, checkout: { holder: "sam@x", since: 1, mode: "drawing", stale: false } }));
  const r = await session(http).checkout(FID, { mode: "document" });
  assert.ok(!r.ok);
  assert.equal(r.message, sentence);
});

test("⚠⚠ every upload carries the sha256 of exactly the bytes sent, and reports progress", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.4 a drawing");
  const want = await sha256Hex(pdf);
  const { http, sent } = fake((s) => (s.method === "PUT" && s.url.includes("/files?") ? reply(201, { fileId: FID, folder: "/A", name: "A-101.pdf", version: 1, pdfHash: want, bytes: pdf.length }) : reply(200, { version: 2, unchanged: false, file: {} })));
  const s = session(http);
  const added = await s.addFile("/A", "A-101.pdf", pdf, { note: "first issue", onProgress: () => {} });
  assert.ok(added.ok);
  const u = new URL(sent[0]!.url);
  assert.equal(u.pathname, `/planrooms/${PID}/files`);
  assert.equal(u.searchParams.get("sha256"), want);
  assert.equal(u.searchParams.get("folder"), "/A");
  assert.equal(u.searchParams.get("name"), "A-101.pdf");
  assert.equal(u.searchParams.get("note"), "first issue");
  assert.equal(sent[0]!.progress, true, "no progress was asked of the transport");
  await s.checkin(FID, pdf, { note: "rev" });
  assert.equal(new URL(sent[1]!.url).searchParams.get("sha256"), want, "a check-in went without its hash");
  assert.equal(new URL(sent[1]!.url).pathname, `/planrooms/${PID}/files/${FID}/checkin`);
});

test("⚠⚠ a download is checked against its hash; If-None-Match skips one we already have", async () => {
  const pdf = new TextEncoder().encode("%PDF-1.4 v3");
  const hash = await sha256Hex(pdf);
  const { http, sent } = fake((s) => {
    if (s.headers["if-none-match"] === `"${hash}"`) return reply(304, undefined, { headers: { etag: `"${hash}"`, "x-planroom-version": "3" } });
    return reply(200, undefined, { bytes: pdf, headers: { etag: `"${hash}"`, "x-planroom-version": "3" } });
  });
  const s = session(http);
  const got = await s.fetchPdf(FID);
  assert.ok(got.ok && got.value.status === "downloaded" && got.value.sha256 === hash && got.value.version === 3);
  const again = await s.fetchPdf(FID, { haveHash: hash });
  assert.ok(again.ok && again.value.status === "unchanged");
  assert.equal(sent[1]!.headers["if-none-match"], `"${hash}"`);
  await s.fetchPdf(FID, { version: 2 });
  assert.equal(new URL(sent[2]!.url).searchParams.get("version"), "2");

  const damaged = fake(() => reply(200, undefined, { bytes: pdf.slice(0, 5), headers: { etag: `"${hash}"` } }));
  const bad = await session(damaged.http).fetchPdf(FID);
  assert.ok(!bad.ok && bad.reason === "content-mismatch", "a truncated drawing was accepted");

  // Non-SHA256 ETags (e.g., S3/R2 presigned redirect MD5/multipart ETags) do not falsely fail content-mismatch.
  const s3Redirect = fake(() => reply(200, undefined, { bytes: pdf, headers: { etag: '"9b2cf535f27731c974343645a3985328"' } }));
  const fromS3 = await session(s3Redirect.http).fetchPdf(FID, { version: 4 });
  assert.ok(fromS3.ok && fromS3.value.status === "downloaded" && fromS3.value.sha256 === hash && fromS3.value.version === 4);

  let prAttempt = 0;
  const flaky = fake(() => {
    prAttempt++;
    return prAttempt === 1
      ? reply(502, { reason: "bad-gateway" })
      : reply(200, undefined, { bytes: pdf, headers: { etag: `"${hash}"` } });
  });
  const recovered = await session(flaky.http).fetchPdf(FID);
  assert.ok(recovered.ok && recovered.value.status === "downloaded" && prAttempt === 2);
});

test("a version retention removed says so, with the date — never a bare 'not found'", async () => {
  const at = Date.UTC(2026, 2, 3);
  const { http } = fake(() => reply(410, { reason: "removed-by-retention", removedAt: at }));
  const r = await session(http).fetchPdf(FID, { version: 1 });
  assert.ok(!r.ok);
  assert.match(r.message, /removed by the Plan Room's retention rule on 2026-03-03/);
});

test("⚠⚠ breaking a lock is TWO steps: the warning first, then a confirm that NAMES the holder", async () => {
  const warning = "Breaking this check-out discards sam@x's unpublished work on this file";
  const { http, sent } = fake((s) => {
    const body = s.body ? JSON.parse(String(s.body)) : {};
    if (!body.confirm) return reply(409, { reason: "confirm", checkout: { holder: "sam@x", since: 5, mode: "document", stale: true }, warning });
    return reply(200, { broken: { holder: body.holder, since: 5, mode: "document", stale: true } });
  });
  const s = session(http, joined("t1", { role: "host" }));
  const preview = await s.breakPreview(FID);
  assert.ok(preview.ok && preview.value.warning === warning && preview.value.checkout.stale);
  assert.deepEqual(JSON.parse(String(sent[0]!.body)), {}, "the preview sent a confirm");
  const done = await s.breakCheckout(FID, "sam@x");
  assert.ok(done.ok);
  assert.deepEqual(JSON.parse(String(sent[1]!.body)), { confirm: true, holder: "sam@x" });
  /* A 409 that is not the preview is a refusal, not a warning. */
  const moved = fake(() => reply(409, { reason: "the check-out changed hands: Checked out by cy@x since 2026-09-22 (drawing lock) — confirm again for this one" }));
  const r = await session(moved.http).breakPreview(FID);
  assert.ok(!r.ok && /changed hands/.test(r.message));
});

test("a share link opens at the server's public URL when it has one, else at the address used here", () => {
  assert.equal(shareUrl(BASE, { path: "/s/tok" }), "http://srv:8788/s/tok");
  assert.equal(shareUrl(BASE, { path: "/s/tok", url: "https://plans.firm.example/s/tok" }), "https://plans.firm.example/s/tok");
});

test("the history reply is read strictly where it matters — an unknown lock mode is not rendered as a guess", async () => {
  const good = { fileId: FID, name: "A.pdf", currentVersion: 2, checkout: null, versions: [{ version: 2, author: "a", at: 2, bytes: 1, pdfHash: "x", current: true }, { version: 1, author: "a", at: 1, bytes: 1, pdfHash: "y", current: false, removedAt: 9 }], markupSets: [], reviews: [] };
  const r = await session(fake(() => reply(200, good)).http).history(FID);
  assert.ok(r.ok && r.value.versions.length === 2 && r.value.versions[1]!.removedAt === 9);
  const bad = await session(fake(() => reply(200, { ...good, checkout: { holder: "s", since: 1, mode: "page", stale: false } })).http).history(FID);
  assert.ok(!bad.ok);
});

test("⚠ a body the server would refuse is refused HERE, in words, and never sent", async () => {
  const { http, sent } = fake(() => reply(200, { ok: true, folders: [] }));
  const s = session(http);
  const bad = await s.createFolder("/A/../B");
  assert.ok(!bad.ok && /not a folder path/.test(bad.message));
  const stray = await s.checkout(FID, { mode: "page" } as never);
  assert.ok(!stray.ok, "an unknown lock mode left the client");
  assert.equal(sent.length, 0, "a refused body was sent anyway");
  assert.ok((await s.createFolder("/A/B")).ok);
  assert.equal(sent.length, 1);
});

test("joinPlanroom and PlanroomSession.rejoin forward bearer auth token and fetchPdf accepts onProgress", async () => {
  const { http, sent } = fake((r) => {
    if (r.url.endsWith("/planrooms/join")) return reply(200, joined("tk-pr"));
    if (r.url.includes(`/files/${FID}/pdf`)) return reply(304);
    return reply(200, {});
  });
  const j = await joinPlanroom(BASE, { code: "C0DE", identity: "bo@x" }, http, "ams_tok_pr");
  assert.ok(j.ok);
  assert.equal(sent[0]!.headers.authorization, "Bearer ams_tok_pr");

  const s = new PlanroomSession(BASE, { code: "C0DE", identity: "bo@x" }, j.value, http, "ams_tok_pr");
  await s.rejoin();
  assert.equal(sent[1]!.headers.authorization, "Bearer ams_tok_pr");

  const dl = await s.fetchPdf(FID, { haveHash: "a".repeat(64), onProgress: () => {} });
  assert.ok(dl.ok && dl.value.status === "unchanged");
  assert.equal(sent[2]!.progress, true);
});

test("classifyUploadFailure & formatUploadBytes distinguish 413 quota, 409 conflicts, and transient network errors", () => {
  const quota = classifyUploadFailure(413, "Payload Too Large");
  assert.equal(quota.kind, "quota");
  assert.equal(quota.retryable, false);

  const conflict = classifyUploadFailure(409, "A file with this name already exists");
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.retryable, false);

  const net = classifyUploadFailure(0, "network");
  assert.equal(net.kind, "network");
  assert.equal(net.retryable, true);

  assert.equal(formatUploadBytes(1024 * 1024, 4 * 1024 * 1024), "1.0 MB / 4.0 MB");
  assert.equal(formatUploadBytes(512 * 1024, null), "512 KB");
});

test("fetchPdf and classifyUploadFailure fail fast on Server v0.2.17 503 service disabled", async () => {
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
  const s = new PlanroomSession(BASE, { code: "C0DE", identity: "bo@x" }, { ticket: "t", role: "member", summary: { code: "C0DE", name: "R", files: [], members: [], chat: [] } } as never, http);
  const res = await s.fetchPdf(FID);
  assert.equal(calls, 1, "must not retry on deliberate 503 service disabled");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.equal(res.reason, "service_disabled");
    assert.match(res.message, /Service disabled on server \(redline\)/);
  }
  const classified = classifyUploadFailure(503, "Service disabled on server (redline).");
  assert.equal(classified.retryable, false);
  assert.match(classified.hint, /admin\/services/);
});

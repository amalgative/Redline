/**
 * Huddle over HTTP — `docs/COLLAB_PLAN.md` H1.2, `spec.md` §63.2–§63.3, §63.7–§63.8.
 * The routes are the servers' (`amalgative_editor_servers` `docs/CLIENT_INTEGRATION.md`
 * §5); the shapes are `huddleProtocol.ts` (coupling 11).
 *
 * ⚠ **Everything that is not a live markup goes over HTTP, not the socket.** Create,
 * join, documents, finish, invites, links. The socket carries markups and the two Huddle
 * frames; this file never opens one.
 *
 * ⚠⚠ **A refusal is an ANSWER, never retried** (`collabClient.ts`'s rule, §63.3). The ONE
 * exception is an expired ticket: tickets live ten minutes and a Huddle lasts hours, so
 * a `401 "… expired — join again"` re-joins with the credentials already given and
 * retries that request ONCE. Anything else comes back to the caller as it came.
 *
 * ⚠ The transport is injected. The default uses `fetch`, and `XMLHttpRequest` for an
 * upload that reports progress (§63.2: "progress is per document") — `fetch` has no
 * upload progress in any engine this app runs in.
 */

import { RESUMABLE_THRESHOLD_BYTES, resumableUpload } from "./resumableUpload";

function serviceDisabledName(r: { status: number; json?: unknown }): string | null {
  if (r.status !== 503 || !r.json || typeof r.json !== "object") return null;
  const body = r.json as { error?: unknown; service?: unknown };
  if (body.error !== "service disabled") return null;
  return typeof body.service === "string" && body.service.trim() ? body.service.trim() : "";
}
import {
  CreateHuddleRequestSchema,
  CreateHuddleResponseSchema,
  HuddleChatListResponseSchema,
  JoinHuddleRequestSchema,
  JoinHuddleResponseSchema,
  JoinRefusalSchema,
  ChatMessageSchema,
  type ChatMessage,
  type CreateHuddleRequest,
  type CreateHuddleResponse,
  type DocumentStatus,
  type HuddleArtifactManifest,
  type HuddleChatListResponse,
  type HuddleChatPostRequest,
  type HuddleInviteRequest,
  type HuddleModeRequest,
  type JoinHuddleRequest,
  type JoinHuddleResponse,
  type JoinRefusal,
  type MintHuddleLinksRequest,
  type ReopenHuddleRequest,
  type SetPresenterRequest,
  type PresenterViewport,
  type PresenterAtRequest,
  type FollowRequest,
} from "./huddleProtocol";

/* ── transport ─────────────────────────────────────────────────────────────── */

export interface HttpReply {
  status: number;
  /** The body as JSON, or `null` when it is not JSON (or empty). */
  json: unknown;
  /** The raw body — for a PDF or a final snapshot. */
  bytes: Uint8Array;
  header(name: string): string | null;
}

export interface HttpTransport {
  send(req: {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    url: string;
    headers?: Record<string, string>;
    body?: string | Uint8Array;
    /** Transfer progress, 0..1 (upload via XHR; GET download when streaming). */
    onProgress?: (fraction: number, loaded?: number, total?: number | null) => void;
  }): Promise<HttpReply>;
}

function readReply(status: number, bytes: Uint8Array, header: (n: string) => string | null): HttpReply {
  let json: unknown = null;
  const type = header("content-type") ?? "";
  if (type.includes("json") && bytes.length) {
    try {
      json = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      json = null;
    }
  }
  return { status, json, bytes, header };
}

/** `fetch` for everything; `XMLHttpRequest` when upload progress was asked for. */
export const defaultTransport: HttpTransport = {
  async send(req) {
    if (req.onProgress && req.body instanceof Uint8Array && typeof XMLHttpRequest !== "undefined") {
      return new Promise<HttpReply>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open(req.method, req.url);
        xhr.responseType = "arraybuffer";
        for (const [k, v] of Object.entries(req.headers ?? {})) xhr.setRequestHeader(k, v);
        xhr.upload.onprogress = (e) => {
          if (e.lengthComputable && e.total > 0) req.onProgress!(e.loaded / e.total, e.loaded, e.total);
        };
        xhr.onload = () => resolve(readReply(xhr.status, new Uint8Array(xhr.response as ArrayBuffer), (n) => xhr.getResponseHeader(n)));
        xhr.onerror = () => reject(new Error("network"));
        xhr.ontimeout = () => reject(new Error("timeout"));
        xhr.send(req.body as Uint8Array<ArrayBuffer>);
      });
    }
    const r = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body as BodyInit | undefined,
      redirect: "follow",
    });
    let bytes: Uint8Array;
    if (req.method === "GET" && req.onProgress && r.body) {
      const lenHdr = r.headers.get("content-length");
      const parsedLen = lenHdr ? Number.parseInt(lenHdr, 10) : Number.NaN;
      const total = Number.isFinite(parsedLen) && parsedLen > 0 ? parsedLen : null;
      const reader = r.body.getReader();
      const chunks: Uint8Array[] = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          loaded += value.byteLength;
          req.onProgress(total ? Math.min(1, loaded / total) : 0, loaded, total);
        }
      }
      bytes = new Uint8Array(loaded);
      let off = 0;
      for (const c of chunks) {
        bytes.set(c, off);
        off += c.byteLength;
      }
      req.onProgress(1, loaded, total ?? loaded);
    } else {
      bytes = new Uint8Array(await r.arrayBuffer());
    }
    return readReply(r.status, bytes, (n) => r.headers.get(n));
  },
};

/* ── addresses and ids ─────────────────────────────────────────────────────── */

/**
 * The HTTP base for a server address as a person types or saves it: `host:8788`,
 * `http://host:8788/`, or the socket form `ws://host:8788`. ⚠ No scheme means `http`:
 * a self-hosted server on a LAN is usually plain HTTP, and guessing `https` for it fails
 * with a certificate error that names nothing the person can fix.
 */
export function serverBase(address: string): string {
  let a = address.trim().replace(/\/+$/, "");
  if (/^wss:\/\//i.test(a)) a = `https://${a.slice(6)}`;
  else if (/^ws:\/\//i.test(a)) a = `http://${a.slice(5)}`;
  else if (!/^https?:\/\//i.test(a)) a = `http://${a}`;
  return a;
}

/**
 * A document id for a file name, unique within `taken`: the server's `[A-Za-z0-9_-]{1,64}`.
 * "A-101 Floor Plan.pdf" → "A-101-Floor-Plan"; a second one → "A-101-Floor-Plan-2".
 */
export function docIdFor(fileName: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const stem = fileName.replace(/\.pdf$/i, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 56) || "document";
  if (!used.has(stem)) return stem;
  for (let n = 2; ; n++) {
    const id = `${stem}-${n}`;
    if (!used.has(id)) return id;
  }
}

/** sha256 hex of some bytes — what the server's `ETag` and `pdfHash` are. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** True when a trimmed ETag is a 64-char SHA-256 hex digest (vs S3/R2 MD5 or multipart ETag). */
export function isSha256Hex(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

/* ── results ───────────────────────────────────────────────────────────────── */

/** Every call answers with this: the value, or a refusal a person can read. */
export type Result<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; reason: string; message: string; body?: unknown };

/** The refusal's reason — `reason`, else `error` — or "". Shared with `planroomClient.ts`. */
export const reasonOf = (json: unknown): string =>
  typeof json === "object" && json !== null && typeof (json as { reason?: unknown }).reason === "string"
    ? (json as { reason: string }).reason
    : typeof json === "object" && json !== null && typeof (json as { error?: unknown }).error === "string"
      ? (json as { error: string }).error
      : "";

/**
 * What a person is told when a join is refused — §63.3, "in the words a person can act
 * on". ⚠ `bad-code` covers "no such Huddle" too, and says so identically: telling the two
 * apart would make the join screen a way to find Huddles.
 */
export function joinRefusalMessage(reason: JoinRefusal | string, ctx: { identity?: string; retryAt?: number } = {}): string {
  switch (reason) {
    case "bad-code": return "That code is not a Huddle on this server.";
    case "password-required": return "This Huddle needs a password.";
    case "password-wrong": return "That password is not right.";
    case "not-invited": return `This Huddle is invitation-only, and ${ctx.identity ?? "that address"} is not on the list.`;
    case "purged": return "This Huddle was deleted.";
    case "verification-required": return "This Huddle needs you to confirm your email address. Ask for a code.";
    case "verification-failed": return "That code is not right, or it has expired. Ask for a new one.";
    case "try-later": {
      const secs = ctx.retryAt ? Math.max(1, Math.ceil((ctx.retryAt - Date.now()) / 1000)) : 60;
      return `A code was sent a moment ago. You can ask again in ${secs} second${secs === 1 ? "" : "s"}.`;
    }
    case "verification-unavailable": return "This server cannot send email, so it cannot confirm your address.";
    default: return "The server refused to join this Huddle.";
  }
}

const isExpired = (r: HttpReply): boolean => r.status === 401 && /expired/i.test(reasonOf(r.json));

/* ── create and join (no ticket yet) ───────────────────────────────────────── */

/**
 * Start a Huddle (§63.2). `admin` is the server's admin token, when the person creating
 * is its administrator; otherwise `req.hostCode` proves they may. ⚠ The reply's `code` and
 * `hostKey` are shown ONCE — the caller must keep the host key (it is the host role).
 */
export async function createHuddle(base: string, req: CreateHuddleRequest, opts: { adminToken?: string; http?: HttpTransport } = {}): Promise<Result<CreateHuddleResponse>> {
  const body = CreateHuddleRequestSchema.parse(req);
  const r = await (opts.http ?? defaultTransport).send({
    method: "POST", url: `${base}/huddles`, body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(opts.adminToken ? { authorization: `Bearer ${opts.adminToken}` } : {}) },
  });
  if (r.status === 201) {
    const v = CreateHuddleResponseSchema.safeParse(r.json);
    if (v.success) return { ok: true, value: v.data };
    return { ok: false, status: r.status, reason: "bad-reply", message: "The server's reply was not a Huddle." };
  }
  const reason = reasonOf(r.json);
  return {
    ok: false, status: r.status, reason: reason || "refused", body: r.json,
    message: reason === "not-a-host" ? "That host code does not allow starting a Huddle on this server." : `The server refused to start the Huddle${reason ? `: ${reason}` : ""}.`,
  };
}

/** The reply to a join that did not produce a ticket but is not a refusal: a code was mailed. */
export type JoinOutcome = { kind: "joined"; join: JoinHuddleResponse } | { kind: "codeSent" };

/** Join (§63.3). A refusal carries the person-readable message; nothing is retried. */
export async function joinHuddle(
  base: string,
  req: JoinHuddleRequest,
  http: HttpTransport = defaultTransport,
  token?: string,
): Promise<Result<JoinOutcome>> {
  const body = JoinHuddleRequestSchema.parse(req);
  const bearer = token?.trim();
  const r = await http.send({
    method: "POST",
    url: `${base}/huddles/join`,
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (r.status === 200) {
    const v = JoinHuddleResponseSchema.safeParse(r.json);
    if (v.success) return { ok: true, value: { kind: "joined", join: v.data } };
    return { ok: false, status: r.status, reason: "bad-reply", message: "The server's reply was not a Huddle." };
  }
  if (r.status === 202) return { ok: true, value: { kind: "codeSent" } };
  if (r.status === 429 && reasonOf(r.json) !== "try-later") {
    return { ok: false, status: 429, reason: "rate-limited", message: "Too many attempts from this computer. Wait a minute and try again." };
  }
  const refusal = JoinRefusalSchema.safeParse(r.json);
  if (refusal.success) {
    const { reason, retryAt } = refusal.data;
    return { ok: false, status: r.status, reason, body: r.json, message: joinRefusalMessage(reason, { identity: req.identity, ...(retryAt ? { retryAt } : {}) }) };
  }
  return { ok: false, status: r.status, reason: reasonOf(r.json) || "refused", message: joinRefusalMessage("") };
}

/* ── a joined Huddle ───────────────────────────────────────────────────────── */

/**
 * One person's hold on one Huddle: the server, the credentials they joined with, and the
 * current ticket. Every authorised call goes through {@link HuddleSession.call}, which is
 * where an expired ticket is renewed.
 *
 * ⚠ The credentials are kept IN MEMORY for renewal only — the code, password and host key
 * are never written anywhere by this class. Persisting the host key is the caller's
 * decision (§63.2: the app stores it; the settings layer owns where).
 */
export class HuddleSession {
  private join: JoinHuddleResponse;
  private readonly http: HttpTransport;

  constructor(
    readonly base: string,
    private readonly credentials: JoinHuddleRequest,
    first: JoinHuddleResponse,
    http: HttpTransport = defaultTransport,
    private readonly authToken?: string,
  ) {
    this.join = first;
    this.http = http;
  }

  get huddleId(): string { return this.join.huddleId; }
  /** For `hello.token` in every room of this Huddle. ⚠ Read it at connect time, not once. */
  get ticket(): string { return this.join.ticket; }
  get lastJoin(): JoinHuddleResponse { return this.join; }
  /** The code this session joined with — what an invite mail needs (the server keeps only its hash). */
  get joinCode(): string { return this.credentials.code; }
  get identity(): string { return this.credentials.identity; }

  /** Join again with the same credentials — a fresh ticket, and the Huddle as it is now. */
  async rejoin(): Promise<Result<JoinHuddleResponse>> {
    /* ⚠ Never re-send a one-time code: it is spent. A device token, if one was issued, is
       what proves the address from here on. */
    const { verificationCode: _spent, sendVerificationCode: _ask, ...again } = this.credentials;
    const creds: JoinHuddleRequest = this.join.deviceToken ? { ...again, verification: this.join.deviceToken } : again;
    const r = await joinHuddle(this.base, creds, this.http, this.authToken);
    if (!r.ok) return r;
    if (r.value.kind !== "joined") return { ok: false, status: 202, reason: "verification-required", message: joinRefusalMessage("verification-required") };
    this.join = { ...r.value.join, ...(this.join.deviceToken && !r.value.join.deviceToken ? { deviceToken: this.join.deviceToken } : {}) };
    return { ok: true, value: this.join };
  }

  /**
   * An authorised request. ⚠ On `401 … expired`, re-join ONCE and retry ONCE — never on
   * any other refusal, and never twice.
   */
  async call(req: { method: "GET" | "POST" | "PUT"; path: string; json?: unknown; bytes?: Uint8Array; onProgress?: (f: number, loaded?: number, total?: number | null) => void; headers?: Record<string, string> }): Promise<HttpReply> {
    const send = () => this.http.send({
      method: req.method,
      url: `${this.base}${req.path}`,
      headers: {
        authorization: `Bearer ${this.join.ticket}`,
        ...(req.json !== undefined ? { "content-type": "application/json" } : {}),
        ...(req.headers ?? {}),
      },
      ...(req.json !== undefined ? { body: JSON.stringify(req.json) } : req.bytes ? { body: req.bytes } : {}),
      ...(req.onProgress ? { onProgress: req.onProgress } : {}),
    });
    const first = await send();
    if (!isExpired(first)) return first;
    const renewed = await this.rejoin();
    return renewed.ok ? send() : first;
  }

  private async jsonCall<T>(method: "GET" | "POST", path: string, json?: unknown, ok: number[] = [200, 201]): Promise<Result<T>> {
    const r = await this.call({ method, path, ...(json !== undefined ? { json } : method === "POST" ? { json: {} } : {}) });
    if (ok.includes(r.status)) return { ok: true, value: r.json as T };
    const disabledSvc = serviceDisabledName(r);
    if (disabledSvc !== null) {
      return {
        ok: false,
        status: 503,
        reason: "service_disabled",
        message: disabledSvc ? `Service disabled on server (${disabledSvc}).` : "Service disabled on server.",
        body: r.json,
      };
    }
    const reason = reasonOf(r.json);
    return { ok: false, status: r.status, reason: reason || `http ${r.status}`, message: reason || `The server answered ${r.status}.`, body: r.json };
  }

  private h(path = ""): string { return `/huddles/${this.huddleId}${path}`; }

  /* ── documents (§A6) ── */

  /**
   * Add a PDF (§63.2 step 4). Progress is per document; a failure names the document
   * and can be retried by calling this again — the server refuses a SECOND upload to an
   * id that already landed (409), which the caller reads as "already there", not a fault.
   */
  /**
   * ⚠ `pages` — §63.5's page count, as THIS computer knows it (a document it has open). The
   * server keeps it as a claim for display and never parses the PDF; omitted when unknown,
   * and the panel then says "—" rather than guess.
   */
  async uploadDocument(docId: string, name: string, pdf: Uint8Array, onProgress?: (f: number) => void, pages?: number): Promise<Result<{ docId: string; name: string; pdfHash: string; bytes: number }>> {
    if (pdf.byteLength >= RESUMABLE_THRESHOLD_BYTES) {
      const sha256 = await sha256Hex(pdf);
      const up = await resumableUpload({
        baseUrl: this.base,
        bearerToken: this.join.ticket,
        target: "huddle",
        targetId: this.huddleId,
        docId,
        name,
        bytes: pdf,
        sha256,
        ...(pages !== undefined && Number.isInteger(pages) && pages >= 1 && pages <= 100_000 ? { pages } : {}),
        ...(onProgress ? { onProgress: (f) => onProgress(f) } : {}),
        transport: this.http,
      });
      if (up.kind === "completed") {
        return { ok: true, value: up.reply.json as { docId: string; name: string; pdfHash: string; bytes: number } };
      }
      if (up.kind === "failed") {
        const reason = up.reply ? reasonOf(up.reply.json) : up.message;
        return {
          ok: false,
          status: up.reply?.status ?? 0,
          reason: reason || "upload-failed",
          message: `${name}: ${reason || `the server answered ${up.reply?.status ?? 0}`}`,
          body: up.reply?.json,
        };
      }
    }
    const q = `name=${encodeURIComponent(name)}${pages !== undefined && Number.isInteger(pages) && pages >= 1 && pages <= 100_000 ? `&pages=${pages}` : ""}`;
    const r = await this.call({ method: "PUT", path: this.h(`/documents/${encodeURIComponent(docId)}?${q}`), bytes: pdf, ...(onProgress ? { onProgress } : {}) });
    if (r.status === 201) return { ok: true, value: r.json as { docId: string; name: string; pdfHash: string; bytes: number } };
    const reason = reasonOf(r.json);
    return { ok: false, status: r.status, reason: reason || `http ${r.status}`, message: `${name}: ${reason || `the server answered ${r.status}`}`, body: r.json };
  }

  /**
   * Fetch a document's PDF, skipping the download when the copy on hand is already it
   * (§63.3, "fetch with content match"). ⚠ The downloaded bytes are HASHED and compared
   * with the server's `ETag` — a truncated or substituted file is refused here rather than
   * rendered as the drawing everyone else is marking up.
   */
  async fetchDocument(
    docId: string,
    haveHash?: string,
    onProgress?: (fraction: number, loaded?: number, total?: number | null) => void,
  ): Promise<Result<{ status: "unchanged" } | { status: "downloaded"; pdf: Uint8Array; sha256: string }>> {
    const req = {
      method: "GET" as const,
      path: this.h(`/documents/${encodeURIComponent(docId)}/pdf`),
      ...(haveHash ? { headers: { "if-none-match": `"${haveHash}"` } } : {}),
      ...(onProgress ? { onProgress } : {}),
    };
    let r = await this.call(req);
    if (serviceDisabledName(r) === null && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      await new Promise((res) => setTimeout(res, 25));
      r = await this.call(req);
    }
    if (r.status === 304) return { ok: true, value: { status: "unchanged" } };
    if (r.status !== 200) {
      const disabledSvc = serviceDisabledName(r);
      if (disabledSvc !== null) {
        return {
          ok: false,
          status: 503,
          reason: "service_disabled",
          message: disabledSvc ? `Service disabled on server (${disabledSvc}).` : "Service disabled on server.",
          body: r.json,
        };
      }
      const reason = reasonOf(r.json);
      return { ok: false, status: r.status, reason: reason || `http ${r.status}`, message: reason || `The server answered ${r.status}.` };
    }
    const got = await sha256Hex(r.bytes);
    const etag = (r.header("etag") ?? "").replace(/^W\//i, "").replace(/"/g, "");
    if (etag && isSha256Hex(etag) && got !== etag.toLowerCase()) {
      return { ok: false, status: 200, reason: "content-mismatch", message: "The document arrived damaged. Try opening it again." };
    }
    return { ok: true, value: { status: "downloaded", pdf: r.bytes, sha256: got } };
  }

  updateDocument(docId: string, patch: { status?: DocumentStatus; name?: string; position?: number }) {
    return this.jsonCall<{ docId: string; name: string; status: DocumentStatus; position: number }>("POST", this.h(`/documents/${encodeURIComponent(docId)}/update`), patch);
  }

  /** A round's frozen snapshot of one document (§63.7, §63.10's carry-back reads this). */
  async finalSnapshot(docId: string, round: number): Promise<Result<unknown>> {
    const r = await this.call({ method: "GET", path: this.h(`/documents/${encodeURIComponent(docId)}/final?round=${round}`) });
    if (r.status === 200) return { ok: true, value: r.json };
    const disabledSvc = serviceDisabledName(r);
    if (disabledSvc !== null) {
      return {
        ok: false,
        status: 503,
        reason: "service_disabled",
        message: disabledSvc ? `Service disabled on server (${disabledSvc}).` : "Service disabled on server.",
        body: r.json,
      };
    }
    const reason = reasonOf(r.json);
    return { ok: false, status: r.status, reason: reason || `http ${r.status}`, message: reason || `The server answered ${r.status}.` };
  }

  /* ── the state machine (§A5) — host only; the server refuses anyone else ── */

  finish() { return this.jsonCall<{ state: string; round: number }>("POST", this.h("/finish")); }
  cancelFinish() { return this.jsonCall<{ state: string; round: number }>("POST", this.h("/cancel")); }
  async putArtifact(round: number, name: string, bytes: Uint8Array, onProgress?: (f: number) => void): Promise<Result<{ name: string; sha256: string; bytes: number }>> {
    const r = await this.call({ method: "PUT", path: this.h(`/rounds/${round}/artifacts/${encodeURIComponent(name)}`), bytes, ...(onProgress ? { onProgress } : {}) });
    if (r.status === 201) return { ok: true, value: r.json as { name: string; sha256: string; bytes: number } };
    const reason = reasonOf(r.json);
    return { ok: false, status: r.status, reason: reason || `http ${r.status}`, message: `${name}: ${reason || `the server answered ${r.status}`}`, body: r.json };
  }
  complete(manifest: HuddleArtifactManifest) { return this.jsonCall<{ state: string; round: number; purgeAt?: number }>("POST", this.h("/complete"), manifest); }
  reopen(req: ReopenHuddleRequest = {}) { return this.jsonCall<{ state: string; round: number; mail?: unknown[] }>("POST", this.h("/reopen"), req); }
  remove() { return this.jsonCall<{ purged: true }>("POST", this.h("/delete")); }
  setRetention(days: number | null) { return this.jsonCall<{ retentionDays: number | null; purgeAt?: number }>("POST", this.h("/retention"), { days }); }
  setVerification(required: boolean) { return this.jsonCall<{ requireVerification: boolean }>("POST", this.h("/verification"), { required }); }

  /* ── invites and mode (§A3.1, §A4) ── */

  /** ⚠ `requireVerification` is absent from a server older than servers@f97fb82 — unknown, not off. */
  listInvites() { return this.jsonCall<{ mode: string; openRole: string; requireVerification?: boolean; invites: { email: string; role: string; invitedAt: number; verified: boolean }[] }>("GET", this.h("/invites")); }
  invite(req: HuddleInviteRequest) { return this.jsonCall<{ email: string; role: string; mail: unknown }>("POST", this.h("/invites"), req); }
  uninvite(email: string) { return this.jsonCall<{ removed: string; disconnected: string[] }>("POST", this.h("/invites/remove"), { email }); }
  /** ⚠ Open → Invite answers 409 `{ wouldDisconnect }` until sent again with `confirm: true`. */
  setMode(req: HuddleModeRequest) { return this.jsonCall<{ mode: string; openRole: string; disconnected: string[] }>("POST", this.h("/mode"), req); }

  /* ── §63.14 presenter mode ── */

  /** Manage and the host: choose who presents (someone in the Huddle now), or `null` to stop. */
  setPresenter(identity: string | null) { return this.jsonCall<{ presenter: string | null }>("POST", this.h("/presenter"), { identity } satisfies SetPresenterRequest); }
  /** The presenter only: where they are (including optional viewport zoom/pan). */
  presenterAt(docId: string, page: number, viewport?: PresenterViewport) {
    const body: PresenterAtRequest = viewport ? { docId, page, viewport } : { docId, page };
    return this.jsonCall<{ docId: string; page: number; viewport?: PresenterViewport }>("POST", this.h("/presenter/at"), body);
  }
  /** Anyone: follow the presenter, or stop. Counted by the server; the following itself is this client's. */
  follow(following: boolean) { return this.jsonCall<{ followers: number }>("POST", this.h("/follow"), { following } satisfies FollowRequest); }

  /* ── download links (§A9.2) ── */

  mintLinks(req: MintHuddleLinksRequest) { return this.jsonCall<{ round: number; links: { id: string; recipient: string; artifact: string; path: string; url?: string }[]; mail?: unknown[] }>("POST", this.h("/links"), req); }
  listLinks() { return this.jsonCall<{ links: { id: string; recipient: string | null; round: number | null; artifact: string | null; accessCount: number; revokedAt: number | null }[] }>("GET", this.h("/links")); }
  revokeLink(id: string) { return this.jsonCall<{ ok: true }>("POST", this.h("/links/revoke"), { id }); }

  /* ── live room/huddle chat ── */

  async listChat(opts?: { before?: number; limit?: number }): Promise<Result<HuddleChatListResponse>> {
    const params = new URLSearchParams();
    if (opts?.before !== undefined) params.set("before", String(opts.before));
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const q = params.toString();
    const res = await this.jsonCall<unknown>("GET", this.h(`/chat${q ? `?${q}` : ""}`));
    if (!res.ok) return res;
    const parsed = HuddleChatListResponseSchema.safeParse(res.value);
    if (!parsed.success) return { ok: false, status: 500, reason: "bad-chat-response", message: "The server returned an unexpected chat list." };
    return { ok: true, value: parsed.data };
  }

  async postChat(req: HuddleChatPostRequest): Promise<Result<ChatMessage>> {
    const res = await this.jsonCall<unknown>("POST", this.h("/chat"), req);
    if (!res.ok) return res;
    const raw = res.value && typeof res.value === "object" && "message" in res.value
      ? (res.value as { message: unknown }).message
      : res.value;
    const parsed = ChatMessageSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, status: 500, reason: "bad-chat-response", message: "The server returned an unexpected chat message." };
    return { ok: true, value: parsed.data };
  }
}

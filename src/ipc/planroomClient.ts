/**
 * The Plan Room over HTTP — `spec.md` §64, `docs/COLLAB_PLAN.md` Phase P1. The routes are the
 * servers' (`amalgative_editor_servers` `docs/CLIENT_INTEGRATION.md` §6); the shapes are
 * `planroomProtocol.ts` (coupling 12). Built on `huddleClient.ts`'s transport and rules.
 *
 * ⚠ **Everything that is not a live markup goes over HTTP.** The tree, versions, check-out,
 * check-in, shares, starting a Huddle. A file's markups go over its room's socket (the
 * Plan Room session in `src/ui/`); this file never opens one.
 *
 * ⚠⚠ **A refusal is an ANSWER, never retried** — `huddleClient.ts`'s rule. The ONE exception
 * is an expired ticket (they live ten minutes; a Plan Room is open for days): a `401 "…
 * expired — join again"` re-joins with the credentials already given and retries that request
 * ONCE. Anything else comes back to the caller with the server's own sentence — which, for a
 * lock, NAMES THE HOLDER (§64.3: a refusal that does not generates a phone call every time).
 *
 * ⚠⚠ **Every upload carries the sha256 of the bytes it meant to send**, and the server stores
 * nothing on a mismatch (PLANROOM.md §4.3). Every download is hashed and compared with the
 * server's `ETag` before anyone renders it.
 */

import type { ZodType } from "zod";
import {
  BreakCheckoutRequestSchema,
  CheckoutRequestSchema,
  CreateFolderRequestSchema,
  CreateShareRequestSchema,
  DeleteFolderRequestSchema,
  FilePatchRequestSchema,
  MoveFolderRequestSchema,
  PlanroomInviteRemoveSchema,
  PlanroomInviteRequestSchema,
  PlanroomModeRequestSchema,
  PlanroomSettingsRequestSchema,
  RevokeShareRequestSchema,
  StartHuddleRequestSchema,
  CreatePlanroomRequestSchema,
  CreatePlanroomResponseSchema,
  JoinPlanroomRequestSchema,
  JoinPlanroomResponseSchema,
  MarkupSetSummarySchema,
  PlanroomFileSummarySchema,
  PlanroomJoinRefusalSchema,
  PlanroomSummarySchema,
  PlanroomVersionSummarySchema,
  CheckoutSummarySchema,
  type CheckoutRequest,
  type CheckoutSummary,
  type CreatePlanroomRequest,
  type CreatePlanroomResponse,
  type CreateShareRequest,
  type FilePatchRequest,
  type JoinPlanroomRequest,
  type JoinPlanroomResponse,
  type MarkupSetSummary,
  type PlanroomFileSummary,
  type PlanroomInviteRequest,
  type PlanroomJoinRefusal,
  type PlanroomModeRequest,
  type PlanroomSettingsRequest,
  type PlanroomSummary,
  type PlanroomVersionSummary,
  type StartHuddleRequest,
} from "./planroomProtocol";
import {
  ChatMessageSchema,
  HuddleChatListResponseSchema,
  type ChatMessage,
  type HuddleChatListResponse,
  type HuddleChatPostRequest,
} from "./huddleProtocol";
import { defaultTransport, isSha256Hex, reasonOf, sha256Hex, type HttpReply, type HttpTransport, type Result } from "./huddleClient";
import { RESUMABLE_THRESHOLD_BYTES, resumableUpload, type UploadTransferDiagnostics } from "./resumableUpload";

/* ── words ─────────────────────────────────────────────────────────────────── */

/**
 * What a person is told when a join is refused — §63.3's rule applied to §64.2. ⚠ `bad-code`
 * covers "no such Plan Room" too, and says so identically: telling the two apart would make
 * the join screen a way to find Plan Rooms.
 */
export function planroomJoinRefusalMessage(reason: PlanroomJoinRefusal | string, ctx: { identity?: string } = {}): string {
  switch (reason) {
    case "bad-code": return "That code is not a Plan Room on this server.";
    case "password-required": return "This Plan Room needs a password.";
    case "password-wrong": return "That password is not right.";
    case "not-invited": return `This Plan Room is invitation-only, and ${ctx.identity ?? "that address"} is not on the list.`;
    case "deleted": return "This Plan Room was deleted.";
    default: return "The server refused to join this Plan Room.";
  }
}

const isExpired = (r: HttpReply): boolean => r.status === 401 && /expired/i.test(reasonOf(r.json));

export type UploadProgressFn = (fraction: number, loaded?: number, total?: number | null) => void;

export type UploadFailureKind = "quota" | "conflict" | "network" | "other";

export interface UploadFailureInfo {
  readonly kind: UploadFailureKind;
  readonly hint: string;
  readonly retryable: boolean;
}

/** Classify a Plan Room upload failure into actionable quota/conflict/network recovery guidance. */
function serviceDisabledName(r: { status: number; json?: unknown }): string | null {
  if (r.status !== 503 || !r.json || typeof r.json !== "object") return null;
  const body = r.json as { error?: unknown; service?: unknown };
  if (body.error !== "service disabled") return null;
  return typeof body.service === "string" && body.service.trim() ? body.service.trim() : "";
}

export function classifyUploadFailure(status: number, message: string): UploadFailureInfo {
  const m = message.toLowerCase();
  if ((status === 503 && /service disabled/i.test(m)) || /service disabled on server/i.test(m)) {
    return {
      kind: "other",
      hint: "This service is currently disabled by the server administrator. Ask an admin to re-enable it in /admin/services.",
      retryable: false,
    };
  }
  if (status === 413 || /413|too large|payload|quota|storage limit|exceeds/i.test(m)) {
    const isStorageCap = /storage quota|amed_max_storage_mb|disk|room storage/i.test(m);
    return {
      kind: "quota",
      hint: isStorageCap
        ? "Server-wide storage quota reached (AMED_MAX_STORAGE_MB). Ask your server admin to run orphan blob GC (/admin/blobs/gc) or raise the storage cap."
        : "File exceeds the server single-file upload limit (AMED_MAX_PDF_MB). Split large drawings or lower resolution before uploading.",
      retryable: false,
    };
  }
  if (status === 409 || /already exists|checked out|conflict|409/i.test(m)) {
    return {
      kind: "conflict",
      hint: "A naming or lock conflict prevented this upload. Rename the file or verify check-out status, then retry.",
      retryable: false,
    };
  }
  if (status === 0 || status === 502 || status === 503 || status === 504 || /network|timeout|failed to fetch|econn/i.test(m)) {
    return {
      kind: "network",
      hint: "Connection interrupted during upload. Check your network/server connection and use Retry.",
      retryable: true,
    };
  }
  return {
    kind: "other",
    hint: "Upload refused by the server. Review the message above before retrying.",
    retryable: true,
  };
}

/** Format byte progress cleanly for Plan Room upload bars. */
export function formatUploadBytes(loaded?: number, total?: number | null): string {
  if (loaded === undefined || !Number.isFinite(loaded)) return "";
  const fmt = (b: number) => (b >= 1024 * 1024 ? `${(b / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  if (total !== undefined && total !== null && Number.isFinite(total) && total > 0) {
    return `${fmt(loaded)} / ${fmt(total)}`;
  }
  return fmt(loaded);
}

/** A refusal in the server's own words. ⚠ The server's `reason` IS the sentence for a lock. */
function refusal<T>(r: HttpReply, prefix = ""): Result<T> {
  const disabledSvc = serviceDisabledName(r);
  if (disabledSvc !== null) {
    return {
      ok: false,
      status: 503,
      reason: "service_disabled",
      message: disabledSvc ? `${prefix}Service disabled on server (${disabledSvc}).` : `${prefix}Service disabled on server.`,
      body: r.json,
    };
  }
  const reason = reasonOf(r.json);
  return { ok: false, status: r.status, reason: reason || `http ${r.status}`, message: `${prefix}${reason || `the server answered ${r.status}`}`, body: r.json };
}

/* ── create and join (no ticket yet) ───────────────────────────────────────── */

/**
 * Create a Plan Room (§64.2). ⚠ Who may: Huddle's rule, the SAME list — the server's admin
 * token (`adminToken`), or a host code in the body. The reply's `code` and `hostKey` are
 * shown ONCE; the caller keeps the host key (it is the host role).
 */
export async function createPlanroom(base: string, req: CreatePlanroomRequest, opts: { adminToken?: string; http?: HttpTransport } = {}): Promise<Result<CreatePlanroomResponse>> {
  const body = CreatePlanroomRequestSchema.parse(req);
  const r = await (opts.http ?? defaultTransport).send({
    method: "POST", url: `${base}/planrooms`, body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(opts.adminToken ? { authorization: `Bearer ${opts.adminToken}` } : {}) },
  });
  if (r.status === 201) {
    const v = CreatePlanroomResponseSchema.safeParse(r.json);
    if (v.success) return { ok: true, value: v.data };
    return { ok: false, status: r.status, reason: "bad-reply", message: "The server's reply was not a Plan Room." };
  }
  const reason = reasonOf(r.json);
  return {
    ok: false, status: r.status, reason: reason || "refused", body: r.json,
    message: reason === "not-a-host" ? "That host code does not allow creating a Plan Room on this server." : `The server refused to create the Plan Room${reason ? `: ${reason}` : ""}.`,
  };
}

/** Join (§64.2). A refusal carries the person-readable message; nothing is retried. */
export async function joinPlanroom(
  base: string,
  req: JoinPlanroomRequest,
  http: HttpTransport = defaultTransport,
  token?: string,
): Promise<Result<JoinPlanroomResponse>> {
  const body = JoinPlanroomRequestSchema.parse(req);
  const bearer = token?.trim();
  const r = await http.send({
    method: "POST",
    url: `${base}/planrooms/join`,
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  });
  if (r.status === 200) {
    const v = JoinPlanroomResponseSchema.safeParse(r.json);
    if (v.success) return { ok: true, value: v.data };
    return { ok: false, status: r.status, reason: "bad-reply", message: "The server's reply was not a Plan Room." };
  }
  if (r.status === 429) return { ok: false, status: 429, reason: "rate-limited", message: "Too many attempts from this computer. Wait a minute and try again." };
  const known = PlanroomJoinRefusalSchema.safeParse(r.json);
  if (known.success) return { ok: false, status: r.status, reason: known.data.reason, body: r.json, message: planroomJoinRefusalMessage(known.data.reason, { identity: req.identity }) };
  return { ok: false, status: r.status, reason: reasonOf(r.json) || "refused", message: planroomJoinRefusalMessage("") };
}

/* ── replies this file reads (lenient, like the schemas) ───────────────────── */

export interface PlanroomReview { version: number; huddleId: string; docId: string; at: number; by: string }
export interface PlanroomHistory {
  fileId: string;
  name: string;
  currentVersion: number;
  checkout: CheckoutSummary | null;
  /** Newest first (§64.5). */
  versions: PlanroomVersionSummary[];
  markupSets: MarkupSetSummary[];
  reviews: PlanroomReview[];
}
export interface ShareMinted { id: string; fileId: string; version: number; path: string; url?: string; expiresAt: number | null; noDownload: boolean; hasPassword: boolean }
export interface ShareRow { id: string; fileId: string | null; version: number | null; createdAt: number; createdBy: string; expiresAt: number | null; noDownload: boolean; hasPassword: boolean; accessCount: number; revokedAt: number | null }
export interface HuddleFromPlanroom {
  huddleId: string; code: string; hostKey: string; state: string; round: number;
  documents: { docId: string; fileId: string; version: number; name: string }[];
  failed?: { fileId: string; version: number; reason: string }[];
}
/** A break-lock preview: the holder, since when, and the warning to show BEFORE anything is broken. */
export interface BreakPreview { checkout: CheckoutSummary; warning: string }

/* ── a joined Plan Room ────────────────────────────────────────────────────── */

/**
 * One person's hold on one Plan Room: the server, the credentials they joined with, and the
 * current ticket. Every authorised call goes through {@link PlanroomSession.call}, which is
 * where an expired ticket is renewed. ⚠ The credentials live IN MEMORY for renewal only.
 */
export class PlanroomSession {
  private join: JoinPlanroomResponse;
  private readonly http: HttpTransport;

  constructor(
    readonly base: string,
    private readonly credentials: JoinPlanroomRequest,
    first: JoinPlanroomResponse,
    http: HttpTransport = defaultTransport,
    private readonly authToken?: string,
  ) {
    this.join = first;
    this.http = http;
  }

  get planroomId(): string { return this.join.planroomId; }
  /** For `Authorization` and `hello.token`. ⚠ Read it at use, not once — it is renewed. */
  get ticket(): string { return this.join.ticket; }
  get lastJoin(): JoinPlanroomResponse { return this.join; }
  get identity(): string { return this.credentials.identity; }
  get joinCode(): string { return this.credentials.code; }

  /** Join again with the same credentials — a fresh ticket, and the role as it is now. */
  async rejoin(): Promise<Result<JoinPlanroomResponse>> {
    const r = await joinPlanroom(this.base, this.credentials, this.http, this.authToken);
    if (r.ok) this.join = r.value;
    return r;
  }

  /** An authorised request. ⚠ On `401 … expired`, re-join ONCE and retry ONCE — never otherwise. */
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

  /**
   * ⚠ Every body this client SENDS is checked against the mirrored STRICT schema first: a
   * malformed folder path or a stray field is refused HERE, in words, rather than leaving as
   * a request the server would answer 400 — the drift test keeps these schemas the server's.
   */
  private sendChecked<T>(schema: ZodType, path: string, body: unknown): Promise<Result<T>> {
    const v = schema.safeParse(body);
    if (!v.success) {
      const why = v.error.issues[0]?.message ?? "not a request the server accepts";
      return Promise.resolve({ ok: false, status: 0, reason: "invalid", message: why });
    }
    return this.jsonCall<T>("POST", path, v.data);
  }

  private async jsonCall<T>(method: "GET" | "POST", path: string, json?: unknown, ok: number[] = [200, 201]): Promise<Result<T>> {
    const r = await this.call({ method, path, ...(json !== undefined ? { json } : method === "POST" ? { json: {} } : {}) });
    if (ok.includes(r.status)) return { ok: true, value: r.json as T };
    return refusal<T>(r);
  }

  private p(path = ""): string { return `/planrooms/${this.planroomId}${path}`; }
  private f(fileId: string, path: string): string { return this.p(`/files/${encodeURIComponent(fileId)}${path}`); }

  /* ── reading (View) ── */

  /** The whole tree — folders, files, each file's current version and check-out (§64.1). */
  async summary(): Promise<Result<PlanroomSummary>> {
    const r = await this.call({ method: "GET", path: this.p() });
    if (r.status !== 200) return refusal(r);
    const v = PlanroomSummarySchema.safeParse(r.json);
    return v.success ? { ok: true, value: v.data } : { ok: false, status: 200, reason: "bad-reply", message: "The server's reply was not a Plan Room." };
  }

  /** One file's history, newest first, with its markup sets and the Huddles that reviewed it (§64.5). */
  async history(fileId: string): Promise<Result<PlanroomHistory>> {
    const r = await this.call({ method: "GET", path: this.f(fileId, "/versions") });
    if (r.status !== 200) return refusal(r);
    const j = r.json as Record<string, unknown> | null;
    const versions = Array.isArray(j?.versions) ? j!.versions.map((x) => PlanroomVersionSummarySchema.safeParse(x)) : [];
    const sets = Array.isArray(j?.markupSets) ? j!.markupSets.map((x) => MarkupSetSummarySchema.safeParse(x)) : [];
    const checkout = j?.checkout ? CheckoutSummarySchema.safeParse(j.checkout) : null;
    if (!j || versions.some((v) => !v.success) || sets.some((s) => !s.success) || (checkout && !checkout.success)) {
      return { ok: false, status: 200, reason: "bad-reply", message: "The server's history reply could not be read." };
    }
    return {
      ok: true,
      value: {
        fileId: String(j.fileId), name: String(j.name), currentVersion: Number(j.currentVersion),
        checkout: checkout && checkout.success ? checkout.data : null,
        versions: versions.map((v) => v.data!), markupSets: sets.map((s) => s.data!),
        reviews: Array.isArray(j.reviews) ? (j.reviews as PlanroomReview[]) : [],
      },
    };
  }

  /**
   * Fetch a version's PDF (default: the current one), skipping the download when the copy on
   * hand is already it — `If-None-Match` with its hash (§64.2, PLANROOM.md §10). ⚠ The bytes
   * that DO arrive are hashed and compared with the `ETag`: a truncated or substituted file is
   * refused here rather than rendered as the drawing everyone else is marking up.
   * ⚠ A version retention removed answers 410 with the DATE — said, never a bare "not found".
   */
  async fetchPdf(
    fileId: string,
    opts: { version?: number; haveHash?: string; onProgress?: (fraction: number, loaded?: number, total?: number | null) => void } = {},
  ): Promise<Result<{ status: "unchanged"; version: number | null } | { status: "downloaded"; pdf: Uint8Array; sha256: string; version: number | null }>> {
    const q = opts.version !== undefined ? `?version=${opts.version}` : "";
    const req = {
      method: "GET" as const,
      path: this.f(fileId, `/pdf${q}`),
      ...(opts.haveHash ? { headers: { "if-none-match": `"${opts.haveHash}"` } } : {}),
      ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
    };
    let r = await this.call(req);
    if (serviceDisabledName(r) === null && (r.status === 0 || r.status === 502 || r.status === 503 || r.status === 504)) {
      await new Promise((res) => setTimeout(res, 25));
      r = await this.call(req);
    }
    const v = Number.parseInt(r.header("x-planroom-version") ?? "", 10);
    const version = Number.isFinite(v) ? v : (opts.version ?? null);
    if (r.status === 304) return { ok: true, value: { status: "unchanged", version } };
    if (r.status === 410 && reasonOf(r.json) === "removed-by-retention") {
      const at = (r.json as { removedAt?: number }).removedAt;
      return { ok: false, status: 410, reason: "removed-by-retention", body: r.json, message: `This version was removed by the Plan Room's retention rule${at ? ` on ${new Date(at).toISOString().slice(0, 10)}` : ""}. Its history row is kept; its file is not.` };
    }
    if (r.status !== 200) return refusal(r);
    const got = await sha256Hex(r.bytes);
    const etag = (r.header("etag") ?? "").replace(/^W\//i, "").replace(/"/g, "");
    if (etag && isSha256Hex(etag) && got !== etag.toLowerCase()) {
      return { ok: false, status: 200, reason: "content-mismatch", message: "The drawing arrived damaged. Try opening it again." };
    }
    return { ok: true, value: { status: "downloaded", pdf: r.bytes, sha256: got, version } };
  }

  /** A markup set — a finished Huddle round's frozen snapshot of that document (a `RoomSnapshot`). */
  async markupSet(setId: string): Promise<Result<unknown>> {
    const r = await this.call({ method: "GET", path: this.p(`/markup-sets/${encodeURIComponent(setId)}`) });
    return r.status === 200 ? { ok: true, value: r.json } : refusal(r);
  }

  /* ── adding files and the tree (Manage) ── */

  /**
   * Add a PDF as a new file, version 1 (§64.1). ⚠ The sha256 goes with it; a mismatch is 422 and
   * nothing is stored. The server mints the file id; a name already in the folder is 409.
   */
  async addFile(
    folder: string,
    name: string,
    pdf: Uint8Array,
    opts: { note?: string; onProgress?: UploadProgressFn; resumable?: boolean; signal?: AbortSignal; onDiagnostics?: (diag: UploadTransferDiagnostics) => void } = {},
  ): Promise<Result<{ fileId: string; folder: string; name: string; version: number; pdfHash: string; bytes: number }>> {
    const sha256 = await sha256Hex(pdf);
    if (opts.resumable || pdf.byteLength >= RESUMABLE_THRESHOLD_BYTES) {
      const up = await resumableUpload({
        baseUrl: this.base,
        bearerToken: this.join.ticket,
        target: "planroom",
        targetId: this.planroomId,
        bytes: pdf,
        sha256,
        folder,
        name,
        ...(opts.note ? { note: opts.note } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
        transport: this.http,
      });
      if (up.kind === "completed") {
        opts.onDiagnostics?.(up.diagnostics);
        const f = PlanroomFileSummarySchema.pick({ fileId: true, folder: true, name: true }).passthrough().safeParse(up.reply.json);
        if (f.success) return { ok: true, value: up.reply.json as { fileId: string; folder: string; name: string; version: number; pdfHash: string; bytes: number } };
        return { ok: false, status: up.reply.status, reason: "bad-reply", message: `${name}: the server's reply could not be read.` };
      }
      if (up.kind === "failed") {
        if (up.diagnostics) opts.onDiagnostics?.(up.diagnostics);
        if (up.reply) return refusal(up.reply, `${name}: `);
        return { ok: false, status: 0, reason: "network", message: `${name}: ${up.message}` };
      }
    }
    const q = new URLSearchParams({ folder, name, sha256, ...(opts.note ? { note: opts.note } : {}) });
    const r = await this.call({ method: "PUT", path: this.p(`/files?${q.toString()}`), bytes: pdf, ...(opts.onProgress ? { onProgress: opts.onProgress } : {}) });
    if (r.status === 201) {
      const f = PlanroomFileSummarySchema.pick({ fileId: true, folder: true, name: true }).passthrough().safeParse(r.json);
      if (f.success) return { ok: true, value: r.json as { fileId: string; folder: string; name: string; version: number; pdfHash: string; bytes: number } };
      return { ok: false, status: 201, reason: "bad-reply", message: `${name}: the server's reply could not be read.` };
    }
    return refusal(r, `${name}: `);
  }

  createFolder(path: string) { return this.sendChecked<{ ok: true; folders: string[] }>(CreateFolderRequestSchema, this.p("/folders"), { path }); }
  /** Rename IS move — the subtree moves with it. */
  moveFolder(from: string, to: string) { return this.sendChecked<{ ok: true; folders: string[] }>(MoveFolderRequestSchema, this.p("/folders/move"), { from, to }); }
  /** ⚠ Only an EMPTY folder can be deleted. */
  deleteFolder(path: string) { return this.sendChecked<{ ok: true; folders: string[] }>(DeleteFolderRequestSchema, this.p("/folders/delete"), { path }); }
  /** Rename, move or reorder. The id — and the markups — never change. */
  patchFile(fileId: string, patch: FilePatchRequest) { return this.sendChecked<PlanroomFileSummary>(FilePatchRequestSchema, this.f(fileId, "/update"), patch); }
  /** ⚠ Refused while it is checked out, naming the holder. */
  deleteFile(fileId: string) { return this.jsonCall<{ ok: true }>("POST", this.f(fileId, "/delete")); }

  /* ── check-out and check-in (§64.3) ── */

  /** Take the lock. 409 names the holder and since when — in `message`, as the server said it. */
  checkout(fileId: string, req: CheckoutRequest = {}) { return this.sendChecked<PlanroomFileSummary>(CheckoutRequestSchema, this.f(fileId, "/checkout"), req); }

  /**
   * Check in new bytes — the next version and the lock released, in one transaction. Identical
   * bytes make NO version (`unchanged: true`, lock released): a version means the drawing changed.
   */
  async checkin(
    fileId: string,
    pdf: Uint8Array,
    opts: { note?: string; onProgress?: UploadProgressFn; resumable?: boolean; signal?: AbortSignal } = {},
  ): Promise<Result<{ version: number | null; unchanged: boolean; file: PlanroomFileSummary }>> {
    const sha256 = await sha256Hex(pdf);
    if (opts.resumable || pdf.byteLength >= RESUMABLE_THRESHOLD_BYTES) {
      const up = await resumableUpload({
        baseUrl: this.base,
        bearerToken: this.join.ticket,
        target: "planroom-checkin",
        targetId: this.planroomId,
        fileId,
        bytes: pdf,
        sha256,
        ...(opts.note ? { note: opts.note } : {}),
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
        transport: this.http,
      });
      if (up.kind === "completed") {
        return { ok: true, value: up.reply.json as { version: number | null; unchanged: boolean; file: PlanroomFileSummary } };
      }
      if (up.kind === "failed") {
        if (up.reply) return refusal(up.reply);
        return { ok: false, status: 0, reason: "network", message: up.message };
      }
    }
    const q = new URLSearchParams({ sha256, ...(opts.note ? { note: opts.note } : {}) });
    const r = await this.call({ method: "PUT", path: this.f(fileId, `/checkin?${q.toString()}`), bytes: pdf, ...(opts.onProgress ? { onProgress: opts.onProgress } : {}) });
    return r.status === 200 ? { ok: true, value: r.json as { version: number | null; unchanged: boolean; file: PlanroomFileSummary } } : refusal(r);
  }

  /** Abandon one's own check-out — nothing is published. */
  undoCheckout(fileId: string) { return this.jsonCall<{ released: true }>("POST", this.f(fileId, "/undo-checkout")); }

  /**
   * Break someone else's check-out (host), in TWO steps. ⚠⚠ The preview asks the server, which
   * answers with the holder, since when, whether it is stale — and the WARNING, shown before
   * anything is broken. The confirm then NAMES the holder the host was shown: a lock that
   * changed hands meanwhile is refused (409), never broken blind.
   */
  async breakPreview(fileId: string): Promise<Result<BreakPreview>> {
    const r = await this.call({ method: "POST", path: this.f(fileId, "/break-checkout"), json: {} });
    const j = r.json as { reason?: string; checkout?: unknown; warning?: string } | null;
    if (r.status === 409 && j?.reason === "confirm") {
      const c = CheckoutSummarySchema.safeParse(j.checkout);
      if (c.success && typeof j.warning === "string") return { ok: true, value: { checkout: c.data, warning: j.warning } };
      return { ok: false, status: 409, reason: "bad-reply", message: "The server's warning could not be read — nothing was broken." };
    }
    return refusal(r);
  }
  breakCheckout(fileId: string, holder: string) { return this.sendChecked<{ broken: CheckoutSummary }>(BreakCheckoutRequestSchema, this.f(fileId, "/break-checkout"), { confirm: true, holder }); }

  /* ── share links (§64.12) — Manage ── */

  /** ⚠ The token is in `path` and in THIS reply only. `version` defaults to the current one AT MINT. */
  createShare(req: CreateShareRequest) { return this.sendChecked<ShareMinted>(CreateShareRequestSchema, this.p("/shares"), req); }
  listShares() { return this.jsonCall<{ shares: ShareRow[] }>("GET", this.p("/shares")); }
  revokeShare(id: string) { return this.sendChecked<{ ok: true }>(RevokeShareRequestSchema, this.p("/shares/revoke"), { id }); }

  /* ── Huddles from here (§64.4) — Manage AND a host code ── */

  /** ⚠ `hostCode` is required in practice: this call's bearer is the ticket, so no admin token rides with it. */
  startHuddle(req: StartHuddleRequest) { return this.sendChecked<HuddleFromPlanroom>(StartHuddleRequestSchema, this.p("/huddles"), req); }
  removeMarkupSet(setId: string) { return this.jsonCall<{ ok: true }>("POST", this.p(`/markup-sets/${encodeURIComponent(setId)}/delete`)); }
  /** Attach finished rounds again (idempotent) — for one whose automatic attach failed. */
  reattach() { return this.jsonCall<{ attached: unknown[] }>("POST", this.p("/markup-sets/attach")); }

  /* ── people and settings ── */

  listInvites() { return this.jsonCall<{ mode: string; openRole: string; invites: { email: string; role: string; invitedAt: number }[] }>("GET", this.p("/invites")); }
  invite(req: PlanroomInviteRequest) { return this.sendChecked<{ email: string; role: string; mailed?: false; mail?: { sent?: boolean; text?: string; reason?: string } }>(PlanroomInviteRequestSchema, this.p("/invites"), req); }
  uninvite(email: string) { return this.sendChecked<{ removed: string; disconnected: string[] }>(PlanroomInviteRemoveSchema, this.p("/invites/remove"), { email }); }
  setMode(req: PlanroomModeRequest) { return this.sendChecked<{ mode: string; openRole: string; disconnected: string[] }>(PlanroomModeRequestSchema, this.p("/mode"), req); }
  settings(req: PlanroomSettingsRequest) { return this.sendChecked<{ title: string; lockMode: string; retentionDays: number | null; staleDays: number; hasPassword: boolean }>(PlanroomSettingsRequestSchema, this.p("/settings"), req); }
  events() { return this.jsonCall<{ events: { at: number; who: string; what: string; detail: string }[] }>("GET", this.p("/events")); }
  remove() { return this.jsonCall<{ deleted: true; released: number }>("POST", this.p("/delete")); }

  async listChat(opts?: { before?: number; limit?: number }): Promise<Result<HuddleChatListResponse>> {
    const params = new URLSearchParams();
    if (opts?.before !== undefined) params.set("before", String(opts.before));
    if (opts?.limit !== undefined) params.set("limit", String(opts.limit));
    const q = params.toString();
    const res = await this.jsonCall<unknown>("GET", this.p(`/chat${q ? `?${q}` : ""}`));
    if (!res.ok) return res;
    const parsed = HuddleChatListResponseSchema.safeParse(res.value);
    if (!parsed.success) return { ok: false, status: 500, reason: "bad-chat-response", message: "The server returned an unexpected chat list." };
    return { ok: true, value: parsed.data };
  }

  async postChat(req: HuddleChatPostRequest): Promise<Result<ChatMessage>> {
    const res = await this.jsonCall<unknown>("POST", this.p("/chat"), req);
    if (!res.ok) return res;
    const raw = res.value && typeof res.value === "object" && "message" in res.value
      ? (res.value as { message: unknown }).message
      : res.value;
    const parsed = ChatMessageSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, status: 500, reason: "bad-chat-response", message: "The server returned an unexpected chat message." };
    return { ok: true, value: parsed.data };
  }
}

/** The address a share link opens at: the server's public URL when it has one, else the address used here. */
export const shareUrl = (base: string, minted: Pick<ShareMinted, "path" | "url">): string => minted.url ?? `${base}${minted.path}`;

/**
 * Resumable chunked upload client for Amalgative Server v0.2.11+ (`/uploads`).
 * Transparently falls back to direct single-shot `PUT` when the server returns 404/405.
 */

import { defaultTransport, type HttpReply, type HttpTransport } from "./huddleClient";

export const RESUMABLE_THRESHOLD_BYTES = 4 * 1024 * 1024;
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;
const MAX_OFFSET_RETRIES = 4;

export interface ResumableUploadInit {
  baseUrl: string;
  bearerToken?: string;
  target: "planroom" | "planroom-checkin" | "huddle" | "draft-asset" | "mail-share";
  targetId?: string;
  bytes: Uint8Array;
  sha256: string;
  folder?: string;
  name?: string;
  note?: string;
  fileId?: string;
  docId?: string;
  pages?: number;
  contentType?: string;
  chunkSizeBytes?: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number, loaded?: number, total?: number | null) => void;
  transport?: HttpTransport;
}

export interface UploadTransferDiagnostics {
  mode: "resumable" | "direct";
  bytesTotal: number;
  chunkCount: number;
  chunkSizeBytes: number;
  offsetRecoveries: number;
  retryCount: number;
  elapsedMs: number;
  throughputBps: number;
  sha256Prefix: string;
  presignedOffloadDetected: boolean;
}

export type ResumableUploadOutcome =
  | { kind: "fallback-direct" }
  | { kind: "completed"; reply: HttpReply; diagnostics: UploadTransferDiagnostics }
  | { kind: "failed"; reply: HttpReply | null; message: string; diagnostics?: UploadTransferDiagnostics };

async function abortUpload(transport: HttpTransport, baseUrl: string, uploadId: string, headers: Record<string, string>): Promise<void> {
  try {
    await transport.send({
      method: "DELETE",
      url: `${baseUrl}/uploads/${encodeURIComponent(uploadId)}`,
      headers,
    });
  } catch {
    /* best-effort cleanup */
  }
}

function extractServerError(reply: HttpReply): string {
  const body = (reply.json && typeof reply.json === "object" ? reply.json : {}) as {
    reason?: unknown;
    error?: unknown;
    service?: unknown;
  };
  if (reply.status === 503 && body.error === "service disabled") {
    const svc = typeof body.service === "string" && body.service.trim() ? body.service.trim() : "";
    return svc ? `Service disabled on server (${svc}).` : "Service disabled on server.";
  }
  const raw =
    typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim()
      : typeof body.error === "string" && body.error.trim()
        ? body.error.trim()
        : `HTTP ${reply.status}`;
  if ((reply.status === 402 || reply.status === 413) && /quota|storage|seat|limit/i.test(raw) && !/^quota exceeded:/i.test(raw)) {
    return `Quota exceeded: ${raw}`;
  }
  return raw;
}

export async function resumableUpload(opts: ResumableUploadInit): Promise<ResumableUploadOutcome> {
  const transport = opts.transport ?? defaultTransport;
  const totalBytes = opts.bytes.byteLength;
  const auth: Record<string, string> = opts.bearerToken ? { authorization: `Bearer ${opts.bearerToken}` } : {};

  let initReply: HttpReply;
  try {
    initReply = await transport.send({
      method: "POST",
      url: `${opts.baseUrl}/uploads`,
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({
        target: opts.target,
        ...(opts.targetId !== undefined ? { targetId: opts.targetId } : {}),
        sha256: opts.sha256,
        totalBytes,
        ...(opts.folder !== undefined ? { folder: opts.folder } : {}),
        ...(opts.name ? { name: opts.name } : {}),
        ...(opts.note ? { note: opts.note } : {}),
        ...(opts.fileId ? { fileId: opts.fileId } : {}),
        ...(opts.docId ? { docId: opts.docId } : {}),
        ...(opts.pages !== undefined ? { pages: opts.pages } : {}),
        contentType: opts.contentType ?? "application/pdf",
      }),
    });
  } catch (e) {
    return { kind: "failed", reply: null, message: e instanceof Error ? e.message : "network" };
  }

  if (initReply.status === 404 || initReply.status === 405) {
    return { kind: "fallback-direct" };
  }
  if (initReply.status < 200 || initReply.status >= 300 || !initReply.json || typeof initReply.json !== "object") {
    return { kind: "failed", reply: initReply, message: extractServerError(initReply) };
  }

  const initBody = initReply.json as {
    uploadId?: string;
    chunkSize?: number;
    maxChunkBytes?: number;
    offset?: number;
    storage?: string;
    presigned?: boolean;
  };
  const uploadId = initBody.uploadId;
  if (!uploadId) return { kind: "fallback-direct" };

  const startedAt = Date.now();
  let chunkCount = 0;
  let offsetRecoveries = 0;
  let totalRetries = 0;
  const presignedOffloadDetected = Boolean(initBody.presigned || (initBody.storage && /s3|r2|blob|presign/i.test(initBody.storage)));

  const buildDiag = (): UploadTransferDiagnostics => {
    const elapsedMs = Math.max(1, Date.now() - startedAt);
    return {
      mode: "resumable",
      bytesTotal: totalBytes,
      chunkCount,
      chunkSizeBytes: chunkSize,
      offsetRecoveries,
      retryCount: totalRetries,
      elapsedMs,
      throughputBps: Math.round((totalBytes / elapsedMs) * 1000),
      sha256Prefix: opts.sha256.slice(0, 12),
      presignedOffloadDetected,
    };
  };

  const chunkSize = Math.max(
    64 * 1024,
    Math.min(
      opts.chunkSizeBytes ?? initBody.chunkSize ?? DEFAULT_CHUNK_BYTES,
      initBody.maxChunkBytes ?? DEFAULT_CHUNK_BYTES,
    ),
  );
  let offset = Math.max(0, Math.min(totalBytes, initBody.offset ?? 0));
  let retries = 0;

  while (offset < totalBytes) {
    if (opts.signal?.aborted) {
      await abortUpload(transport, opts.baseUrl, uploadId, auth);
      return { kind: "failed", reply: null, message: "Upload cancelled." };
    }
    const end = Math.min(totalBytes, offset + chunkSize);
    const slice = opts.bytes.subarray(offset, end);
    const contentRange = `bytes ${offset}-${end - 1}/${totalBytes}`;
    try {
      const patchReply = await transport.send({
        method: "PATCH",
        url: `${opts.baseUrl}/uploads/${encodeURIComponent(uploadId)}`,
        headers: {
          "content-type": "application/octet-stream",
          "x-upload-offset": String(offset),
          "content-range": contentRange,
          ...auth,
        },
        body: slice,
      });
      if (patchReply.status >= 200 && patchReply.status < 300) {
        const pb = (patchReply.json && typeof patchReply.json === "object" ? patchReply.json : {}) as { offset?: number };
        offset = typeof pb.offset === "number" ? pb.offset : end;
        retries = 0;
        chunkCount += 1;
        opts.onProgress?.(totalBytes > 0 ? offset / totalBytes : 1, offset, totalBytes);
        continue;
      }
      if (patchReply.status === 409) {
        const pb = (patchReply.json && typeof patchReply.json === "object" ? patchReply.json : {}) as { expectedOffset?: number };
        const hdr = patchReply.header("x-upload-offset");
        const nextOff =
          typeof pb.expectedOffset === "number"
            ? pb.expectedOffset
            : hdr && /^\d+$/.test(hdr)
              ? Number(hdr)
              : null;
        if (nextOff !== null && retries < MAX_OFFSET_RETRIES) {
          offset = Math.max(0, Math.min(totalBytes, nextOff));
          retries += 1;
          totalRetries += 1;
          offsetRecoveries += 1;
          continue;
        }
      }
      if (patchReply.status >= 500 && retries < MAX_OFFSET_RETRIES) {
        retries += 1;
        totalRetries += 1;
        const probe = await transport.send({
          method: "GET",
          url: `${opts.baseUrl}/uploads/${encodeURIComponent(uploadId)}`,
          headers: auth,
        });
        if (probe.status >= 200 && probe.status < 300) {
          const pr = (probe.json && typeof probe.json === "object" ? probe.json : {}) as { offset?: number };
          if (typeof pr.offset === "number") offset = Math.max(0, Math.min(totalBytes, pr.offset));
        }
        continue;
      }
      return { kind: "failed", reply: patchReply, message: extractServerError(patchReply) };
    } catch (e) {
      if (retries < MAX_OFFSET_RETRIES) {
        retries += 1;
        try {
          const probe = await transport.send({
            method: "GET",
            url: `${opts.baseUrl}/uploads/${encodeURIComponent(uploadId)}`,
            headers: auth,
          });
          if (probe.status >= 200 && probe.status < 300) {
            const pr = (probe.json && typeof probe.json === "object" ? probe.json : {}) as { offset?: number };
            if (typeof pr.offset === "number") offset = Math.max(0, Math.min(totalBytes, pr.offset));
          }
        } catch {
          /* retry from last offset */
        }
        continue;
      }
      return { kind: "failed", reply: null, message: e instanceof Error ? e.message : "network" };
    }
  }

  try {
    const commitReply = await transport.send({
      method: "POST",
      url: `${opts.baseUrl}/uploads/${encodeURIComponent(uploadId)}/commit`,
      headers: { "content-type": "application/json", ...auth },
      body: JSON.stringify({ sha256: opts.sha256 }),
    });
    if (commitReply.status >= 200 && commitReply.status < 300) {
      opts.onProgress?.(1, totalBytes, totalBytes);
      return { kind: "completed", reply: commitReply, diagnostics: buildDiag() };
    }
    return { kind: "failed", reply: commitReply, message: extractServerError(commitReply), diagnostics: buildDiag() };
  } catch (e) {
    return { kind: "failed", reply: null, message: e instanceof Error ? e.message : "network", diagnostics: buildDiag() };
  }
}

export interface MailShareUploadResult {
  shareId: string;
  name: string;
  sha256: string;
  sizeBytes: number;
  contentType: string;
  downloadUrl: string;
  openUrl?: string;
  expiresAt: number;
}

/**
 * Upload a file as a 14-day expiring `mail-share` link via Server v0.2.14+ resumable `/uploads`.
 */
export async function uploadMailShare(opts: {
  baseUrl: string;
  bearerToken: string;
  name: string;
  bytes: Uint8Array;
  sha256: string;
  contentType?: string;
  onProgress?: (fraction: number, loaded?: number, total?: number | null) => void;
  transport?: HttpTransport;
}): Promise<
  | { ok: true; value: MailShareUploadResult; diagnostics: UploadTransferDiagnostics }
  | { ok: false; message: string }
> {
  const res = await resumableUpload({
    baseUrl: opts.baseUrl.trim().replace(/\/+$/, ""),
    bearerToken: opts.bearerToken,
    target: "mail-share",
    name: opts.name,
    bytes: opts.bytes,
    sha256: opts.sha256,
    contentType: opts.contentType ?? "application/pdf",
    onProgress: opts.onProgress,
    transport: opts.transport,
  });
  if (res.kind === "completed" && res.reply.json && typeof res.reply.json === "object") {
    const obj = res.reply.json as Partial<MailShareUploadResult>;
    if (obj.shareId && obj.downloadUrl) {
      return {
        ok: true,
        value: {
          shareId: obj.shareId,
          name: obj.name ?? opts.name,
          sha256: obj.sha256 ?? opts.sha256,
          sizeBytes: obj.sizeBytes ?? opts.bytes.byteLength,
          contentType: obj.contentType ?? opts.contentType ?? "application/pdf",
          downloadUrl: obj.downloadUrl,
          ...(obj.openUrl ? { openUrl: obj.openUrl } : {}),
          expiresAt: obj.expiresAt ?? Date.now() + 14 * 24 * 60 * 60 * 1000,
        },
        diagnostics: res.diagnostics,
      };
    }
    return { ok: false, message: "Server did not return share link metadata." };
  }
  if (res.kind === "fallback-direct") {
    return { ok: false, message: "This server does not support 14-day Mail Share uploads." };
  }
  return { ok: false, message: res.kind === "failed" ? res.message : "Server did not return share link metadata." };
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { resumableUpload, uploadMailShare } from "./resumableUpload.ts";
import { classifyUploadFailure } from "./planroomClient.ts";
import type { HttpReply, HttpTransport } from "./huddleClient.ts";

function jsonReply(status: number, body: unknown, hdrs: Record<string, string> = {}): HttpReply {
  return {
    status,
    json: body,
    bytes: new TextEncoder().encode(JSON.stringify(body)),
    header: (n) => hdrs[n.toLowerCase()] ?? (n.toLowerCase() === "content-type" ? "application/json" : null),
  };
}

test("resumableUpload falls back on 404 and recovers from 409 expectedOffset", async () => {
  const bytes = new Uint8Array(200 * 1024);
  const fallbackTransport: HttpTransport = {
    async send() {
      return jsonReply(404, { reason: "not found" });
    },
  };
  const fb = await resumableUpload({
    baseUrl: "https://s.example",
    target: "planroom",
    targetId: "pr1",
    bytes,
    sha256: "a".repeat(64),
    transport: fallbackTransport,
  });
  assert.equal(fb.kind, "fallback-direct");

  let patchCount = 0;
  let committed = false;
  const transport: HttpTransport = {
    async send(req) {
      if (req.method === "POST" && req.url.endsWith("/uploads")) {
        return jsonReply(201, { uploadId: "u1", chunkSize: 100 * 1024, maxChunkBytes: 100 * 1024, offset: 0 });
      }
      if (req.method === "PATCH") {
        patchCount += 1;
        if (patchCount === 2) {
          return jsonReply(409, { reason: "offset mismatch", expectedOffset: 64 * 1024 }, { "x-upload-offset": String(64 * 1024) });
        }
        const off = Number(req.headers?.["x-upload-offset"] ?? 0);
        const len = req.body instanceof Uint8Array ? req.body.byteLength : 0;
        return jsonReply(200, { uploadId: "u1", offset: off + len, totalBytes: bytes.byteLength });
      }
      if (req.method === "POST" && req.url.endsWith("/commit")) {
        committed = true;
        return jsonReply(201, { fileId: "f1", folder: "", name: "a.pdf", version: 1, pdfHash: "a".repeat(64), bytes: bytes.byteLength });
      }
      return jsonReply(404, {});
    },
  };

  const out = await resumableUpload({
    baseUrl: "https://s.example",
    target: "planroom",
    targetId: "pr1",
    bytes,
    sha256: "a".repeat(64),
    chunkSizeBytes: 100 * 1024,
    transport,
  });
  assert.equal(out.kind, "completed");
  assert.equal(committed, true);
  assert.ok(patchCount >= 3);
});

test("classifyUploadFailure distinguishes AMED_MAX_STORAGE_MB quota from single-file limit", () => {
  const cap = classifyUploadFailure(413, "server storage quota exceeded (500 MB cap)");
  assert.equal(cap.kind, "quota");
  assert.match(cap.hint, /AMED_MAX_STORAGE_MB/);

  const single = classifyUploadFailure(413, "larger than this server accepts (250 MB)");
  assert.equal(single.kind, "quota");
  assert.match(single.hint, /AMED_MAX_PDF_MB/);
});

test("uploadMailShare sends target mail-share without targetId and parses 14-day link metadata", async () => {
  const seen: { method: string; url: string; body?: string; auth?: string }[] = [];
  const transport: HttpTransport = {
    send: async (req) => {
      seen.push({ method: req.method, url: req.url, body: typeof req.body === "string" ? req.body : undefined, auth: req.headers?.authorization });
      if (req.method === "POST" && req.url.endsWith("/uploads")) {
        return jsonReply(201, { uploadId: "u-mail-1", chunkSize: 1024, offset: 0 });
      }
      if (req.method === "PATCH") {
        return jsonReply(200, { offset: 4 });
      }
      if (req.method === "POST" && req.url.endsWith("/commit")) {
        return jsonReply(201, {
          shareId: "ms-1",
          name: "rfi.pdf",
          sha256: "abc",
          sizeBytes: 4,
          contentType: "application/pdf",
          downloadUrl: "https://srv.example/mail-shares/ms-1",
          expiresAt: 1700000000000,
        });
      }
      return jsonReply(404, {});
    },
  };
  const res = await uploadMailShare({
    baseUrl: "https://srv.example/",
    bearerToken: "ams_tok",
    name: "rfi.pdf",
    bytes: new Uint8Array([1, 2, 3, 4]),
    sha256: "abc",
    transport,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.value.shareId, "ms-1");
    assert.equal(res.value.downloadUrl, "https://srv.example/mail-shares/ms-1");
  }
  const initPayload = JSON.parse(seen[0]!.body ?? "{}") as Record<string, unknown>;
  assert.equal(initPayload.target, "mail-share");
  assert.equal("targetId" in initPayload, false);
  assert.equal(seen[0]?.auth, "Bearer ams_tok");
});

test("resumableUpload formats Cloud v0.2.1 402 seat and 413 storage quota responses", async () => {
  const bytes = new Uint8Array(1024);
  const seatTransport: HttpTransport = {
    send: async () => jsonReply(402, { error: "seat quota exceeded (10/10)", current: 10, max: 10 }),
  };
  const seatOut = await resumableUpload({
    baseUrl: "https://cloud.example",
    target: "planroom",
    targetId: "pr1",
    bytes,
    sha256: "b".repeat(64),
    transport: seatTransport,
  });
  assert.equal(seatOut.kind, "failed");
  if (seatOut.kind === "failed") {
    assert.match(seatOut.message, /Quota exceeded: seat quota exceeded \(10\/10\)/);
  }

  const storTransport: HttpTransport = {
    send: async () => jsonReply(413, { reason: "organization storage quota exceeded (1024/512 bytes)" }),
  };
  const storOut = await resumableUpload({
    baseUrl: "https://cloud.example",
    target: "planroom",
    targetId: "pr1",
    bytes,
    sha256: "c".repeat(64),
    transport: storTransport,
  });
  assert.equal(storOut.kind, "failed");
  if (storOut.kind === "failed") {
    assert.match(storOut.message, /Quota exceeded: organization storage quota exceeded/);
  }
});

test("resumableUpload surfaces Server v0.2.17 503 service disabled clearly", async () => {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  const transport: HttpTransport = {
    send: async () => jsonReply(503, { error: "service disabled", service: "mailShares" }),
  };
  const out = await resumableUpload({
    baseUrl: "https://srv.example",
    target: "mail-share",
    bytes,
    sha256: "d".repeat(64),
    transport,
  });
  assert.equal(out.kind, "failed");
  if (out.kind === "failed") {
    assert.match(out.message, /Service disabled on server \(mailShares\)/);
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { resumableUpload } from "./resumableUpload.ts";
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

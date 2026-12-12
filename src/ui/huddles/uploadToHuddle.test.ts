/**
 * `uploadToHuddle.ts` — ⚠⚠ a 409 is NOT always "your earlier attempt landed": it is only
 * success when the server holds THESE bytes under that id. Found by mutating the Add
 * dialog's id allocation: the clash was reported "added" and nothing was.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { uploadToHuddle, type UploadSource } from "./uploadToHuddle.ts";
import type { UploadRow } from "./huddlesModel.ts";

const src: UploadSource = { key: "k", name: "A-101.pdf", bytes: async () => new Uint8Array([1, 2, 3]), sidecar: async () => null };

function session(upload: { ok: boolean; status: number }, fetched: "unchanged" | "downloaded") {
  const asked: (string | undefined)[] = [];
  return {
    asked,
    s: {
      huddleId: "h-abcdefghijklmnop", base: "http://s",
      uploadDocument: async () => (upload.ok ? { ok: true as const, value: { docId: "a", name: "A-101.pdf", pdfHash: "x", bytes: 3 } } : { ok: false as const, status: upload.status, reason: "taken", message: "taken" }),
      fetchDocument: async (_id: string, have?: string) => { asked.push(have); return { ok: true as const, value: fetched === "unchanged" ? { status: "unchanged" as const } : { status: "downloaded" as const, pdf: new Uint8Array([9]), sha256: "z" } }; },
    } as never,
  };
}

async function run(upload: { ok: boolean; status: number }, fetched: "unchanged" | "downloaded") {
  const w = session(upload, fetched);
  const seen: Partial<UploadRow>[] = [];
  await uploadToHuddle(w.s, { docId: "a", name: "A-101.pdf" }, src, "L3", (p) => seen.push(p));
  return { last: seen[seen.length - 1]!, phases: seen.map((p) => p.phase).filter(Boolean), asked: w.asked };
}

test("⚠⚠ a 409 for a DIFFERENT document under that id is a failure, named — never \"added\"", async () => {
  const r = await run({ ok: false, status: 409 }, "downloaded");
  assert.equal(r.last.phase, "failed");
  assert.match(r.last.message ?? "", /different document already has the id "a"/);
  assert.ok(!r.phases.includes("done"), "⚠⚠ reported done for a document that never landed");
  assert.match(r.asked[0] ?? "", /^[0-9a-f]{64}$/, "the check must offer THESE bytes' hash");
});

test("a 409 whose document IS these bytes (a retry that landed after all) is done", async () => {
  assert.equal((await run({ ok: false, status: 409 }, "unchanged")).last.phase, "done");
});

test("a plain success is done without asking; any other refusal fails", async () => {
  const ok = await run({ ok: true, status: 201 }, "downloaded");
  assert.ok(ok.phases.includes("done"));
  assert.deepEqual(ok.asked, []);
  assert.equal((await run({ ok: false, status: 413 }, "unchanged")).last.phase, "failed");
});

test("an uploaded document is KEPT ON DISK too — the uploader need not download it after a restart", async () => {
  // Owner, 2026-10-03. Found missing by mutation: removing the disk write left every other
  // test green, because only the session's open path was tested for it.
  const { diskCopies } = await import("./diskCopies.ts");
  const { memoryCopyBackend } = await import("../../engine/testing/memoryCopyBackend.ts");
  const { sha256Hex } = await import("../../ipc/huddleClient.ts");
  const store = memoryCopyBackend();
  diskCopies.useBackend(store);
  try {
    assert.equal((await run({ ok: true, status: 201 }, "downloaded")).last.phase, "done");
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    const key = await sha256Hex(new Uint8Array([1, 2, 3]));
    assert.deepEqual([...store.pdfs.keys()], [key], "the uploaded bytes, under their own hash");
  } finally {
    diskCopies.useBackend(null);
  }
});

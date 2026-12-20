import test from "node:test";
import assert from "node:assert/strict";
import { clearOfflineFieldPacks } from "./offlineFieldPack.ts";
import { clearOfflineModels } from "./offlineModelCache.ts";
import { getJobsiteOfflinePackSummary, saveJobsiteOfflinePack } from "./jobsiteOfflinePack.ts";

test("saveJobsiteOfflinePack stores PDF, markups metadata, and optional 3D model", async () => {
  await clearOfflineFieldPacks();
  await clearOfflineModels();

  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
  const modelBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);

  const saved = await saveJobsiteOfflinePack({
    id: "doc-1",
    name: "Permit Set.pdf",
    pageCount: 12,
    pdfBytes,
    markupsJson: JSON.stringify([{ id: "m1" }]),
    punchCount: 3,
    model: {
      id: "model-1",
      name: "Tower.ambd",
      kind: "ambd",
      bytes: modelBytes,
    },
  });

  assert.equal(saved.fieldPack.name, "Permit Set.pdf");
  assert.equal(saved.fieldPack.punchCount, 3);
  assert.ok(saved.model);
  assert.equal(saved.model?.name, "Tower.ambd");
  assert.equal(saved.totalBytes, pdfBytes.byteLength + modelBytes.byteLength);

  const summary = await getJobsiteOfflinePackSummary();
  assert.equal(summary.pdfCount, 1);
  assert.equal(summary.modelCount, 1);
  assert.equal(summary.totalBytes, pdfBytes.byteLength + modelBytes.byteLength);
  assert.ok(summary.latestSavedAt !== null);

  await clearOfflineFieldPacks();
  await clearOfflineModels();
});

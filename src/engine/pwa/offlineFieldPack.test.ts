import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clearOfflineFieldPacks,
  deleteOfflineFieldPack,
  listOfflineFieldPacks,
  loadOfflineFieldPackBytes,
  loadOfflineFieldPackMarkups,
  saveOfflineFieldPack,
} from "./offlineFieldPack.ts";

describe("offlineFieldPack", () => {
  it("pins, lists, reloads bytes, deletes, and clears offline PDF packs", async () => {
    await clearOfflineFieldPacks();
    const bytesA = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
    const bytesB = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x32, 0x30]);

    const a = await saveOfflineFieldPack({
      id: "pack-a",
      name: "Level 1 Set.pdf",
      pageCount: 12,
      bytes: bytesA,
      markupsJson: '[{"id":"p1","punch":{"number":"P-01"}}]',
      punchCount: 1,
    });
    const b = await saveOfflineFieldPack({ id: "pack-b", name: "MEP Specs.pdf", pageCount: 4, bytes: bytesB });
    assert.equal(a.byteLength, 6);
    assert.equal(a.punchCount, 1);
    assert.equal(b.byteLength, 7);

    const list = await listOfflineFieldPacks();
    assert.equal(list.length, 2);

    const loaded = await loadOfflineFieldPackBytes("pack-a");
    assert.ok(loaded && loaded.byteLength === 6);
    assert.equal(await loadOfflineFieldPackMarkups("pack-a"), '[{"id":"p1","punch":{"number":"P-01"}}]');

    await deleteOfflineFieldPack("pack-a");
    assert.equal(await loadOfflineFieldPackBytes("pack-a"), null);
    assert.equal((await listOfflineFieldPacks()).length, 1);

    await clearOfflineFieldPacks();
    assert.equal((await listOfflineFieldPacks()).length, 0);
  });
});

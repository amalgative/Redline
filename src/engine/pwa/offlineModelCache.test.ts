import test from "node:test";
import assert from "node:assert/strict";
import {
  clearOfflineModels,
  deleteOfflineModel,
  evictOfflineModelsToBudget,
  listOfflineModels,
  loadOfflineModelBytes,
  saveOfflineModel,
} from "./offlineModelCache";

test("offlineModelCache saves, lists, loads, evicts LRU, deletes, and clears 3D models", async () => {
  await clearOfflineModels();
  await saveOfflineModel({ id: "m1", name: "Level1.ambd", kind: "ambd", bytes: new Uint8Array(100), savedAt: 1000 });
  await saveOfflineModel({ id: "m2", name: "Level2.ambd", kind: "ambd", bytes: new Uint8Array(200), savedAt: 2000 });
  await saveOfflineModel({ id: "m3", name: "Lobby.glb", kind: "gltf", bytes: new Uint8Array(150), savedAt: 3000 });

  const list = await listOfflineModels();
  assert.equal(list.length, 3);
  assert.equal(list[0]?.id, "m3");

  const loaded = await loadOfflineModelBytes("m2");
  assert.equal(loaded?.byteLength, 200);

  const evicted = await evictOfflineModelsToBudget(350);
  assert.equal(evicted.removed, 1);
  assert.equal(evicted.freedBytes, 100);
  const afterEvict = await listOfflineModels();
  assert.equal(afterEvict.some((m) => m.id === "m1"), false);

  await deleteOfflineModel("m2");
  assert.equal((await listOfflineModels()).length, 1);

  await clearOfflineModels();
  assert.equal((await listOfflineModels()).length, 0);
});

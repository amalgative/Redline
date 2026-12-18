import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CRITICAL_LOCAL_KEYS,
  clearHuddleCache,
  clearNonCriticalLocalData,
  clearShellCache,
  formatBytes,
  inspectStorageUsage,
  requestPersistentStorage,
} from "./storageManager";

function createMemoryStorage(initial: Record<string, string>) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key(i: number) {
      return [...map.keys()][i] ?? null;
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    keys() {
      return [...map.keys()];
    },
  };
}

describe("PWA storageManager", () => {
  it("formats byte counts cleanly across B, KB, MB, GB", () => {
    assert.equal(formatBytes(0), "0 B");
    assert.equal(formatBytes(512), "512 B");
    assert.equal(formatBytes(1536), "1.5 KB");
    assert.equal(formatBytes(5 * 1024 * 1024), "5.0 MB");
  });

  it("inspects storage estimates, caches, huddle usage, and protected keys cleanly", async () => {
    const ls = createMemoryStorage({
      "amalgative-editor-license": "{\"ok\":true}",
      "amalgative-web-digital-ids": "[]",
      "ui-temp-setting": "123",
    });
    const deletedCaches: string[] = [];
    let huddleCleared = false;

    const info = await inspectStorageUsage({
      storage: {
        estimate: async () => ({ usage: 4096, quota: 1024 * 1024 }),
        persisted: async () => false,
        persist: async () => true,
      },
      caches: {
        keys: async () => ["redline-shell-v2", "other-cache"],
        delete: async (k) => {
          deletedCaches.push(k);
          return k === "redline-shell-v2";
        },
      },
      localStorage: ls,
      huddleUsage: async () => ({ count: 3, bytes: 2048 }),
      huddleClear: async () => {
        huddleCleared = true;
      },
    });

    assert.equal(info.supported, true);
    assert.equal(info.usageBytes, 4096);
    assert.equal(info.quotaBytes, 1024 * 1024);
    assert.equal(info.persisted, false);
    assert.equal(info.huddleCopiesCount, 3);
    assert.equal(info.huddleCopiesBytes, 2048);
    assert.equal(info.preservedKeyCount, 2);
    assert.deepEqual(info.cacheKeys, ["redline-shell-v2", "other-cache"]);

    assert.equal(await requestPersistentStorage({ persist: async () => true }), true);
    await clearHuddleCache({
      huddleClear: async () => {
        huddleCleared = true;
      },
    });
    assert.equal(huddleCleared, true);

    const deletedCount = await clearShellCache({
      keys: async () => ["redline-shell-v2", "other-cache"],
      delete: async (k) => {
        deletedCaches.push(k);
        return k.startsWith("redline-shell");
      },
    });
    assert.equal(deletedCount, 1);
    assert.deepEqual(deletedCaches, ["redline-shell-v2"]);
  });

  it("clears non-critical localStorage keys while strictly preserving critical license and identity keys", () => {
    const ls = createMemoryStorage({
      "amalgative-editor-license": "LIC",
      "amalgative-web-digital-ids": "IDS",
      "amalgative-web-trusted-certs": "CERTS",
      "recent-ui-hint": "x",
      "panel-temp": "y",
    });
    const res = clearNonCriticalLocalData(ls);
    assert.equal(res.removedCount, 2);
    assert.equal(res.keptKeys.length, CRITICAL_LOCAL_KEYS.length);
    for (const key of CRITICAL_LOCAL_KEYS) {
      assert.ok(ls.getItem(key) !== null, `critical key ${key} must survive clear`);
    }
    assert.equal(ls.getItem("recent-ui-hint"), null);
  });
});

import test from "node:test";
import assert from "node:assert/strict";
import { ThumbnailCache } from "./ThumbnailCache.ts";

test("ThumbnailCache enforces maxEntries LRU cap, revokes evicted object URLs, and prunes offscreen queue", async () => {
  const revoked: string[] = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  let seq = 0;
  URL.createObjectURL = () => `blob:thumb-${++seq}`;
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };

  try {
    const rendered: number[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const cache = new ThumbnailCache(
      async (index) => {
        if (index === 0) await firstGate;
        rendered.push(index);
        return new Blob([String(index)]);
      },
      { maxEntries: 8 },
    );

    // Queue 1..5 while 0 is in flight, then prune everything except {0, 4, 5}.
    cache.request(0, 120);
    cache.request(1, 120);
    cache.request(2, 120);
    cache.request(3, 120);
    cache.request(4, 120);
    cache.request(5, 120);
    cache.prunePending(new Set([0, 4, 5]));
    releaseFirst();

    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(rendered.sort((a, b) => a - b), [0, 4, 5]);
    assert.ok(cache.get(0));
    assert.equal(cache.get(1), undefined);

    // Fill beyond maxEntries=8 and verify LRU eviction revokes oldest URLs.
    for (let i = 10; i < 18; i += 1) cache.request(i, 120);
    await new Promise((r) => setTimeout(r, 40));

    assert.ok(revoked.length >= 2, `expected evicted URLs to be revoked, got ${revoked.length}`);
    assert.ok(cache.get(17));
    cache.dispose();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

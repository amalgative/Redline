import { test } from "node:test";
import assert from "node:assert/strict";
import { ThumbnailCache } from "./ThumbnailCache.ts";

test("ThumbnailCache.clear discards stale in-flight renders and re-renders clean frames", async () => {
  const prevCreate = URL.createObjectURL;
  const prevRevoke = URL.revokeObjectURL;
  let seq = 0;
  URL.createObjectURL = () => `blob:thumb-${++seq}`;
  URL.revokeObjectURL = () => {};

  try {
    let resolveStale!: (b: Blob) => void;
    let calls = 0;
    const cache = new ThumbnailCache(async (_idx, _w) => {
      calls++;
      if (calls === 1) {
        return await new Promise<Blob>((r) => {
          resolveStale = r;
        });
      }
      return new Blob(["fresh"]);
    });

    cache.request(0, 120);
    // Mutation happens while page 0's first render is still in flight
    cache.clear();
    // Re-requesting page 0 immediately queues the fresh generation
    cache.request(0, 120);

    // Stale render completes first — must NOT populate cache with stale URL
    resolveStale(new Blob(["stale"]));
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(cache.get(0), "blob:thumb-1", "only the post-clear fresh render should be stored");
    assert.equal(calls, 2);
  } finally {
    URL.createObjectURL = prevCreate;
    URL.revokeObjectURL = prevRevoke;
  }
});

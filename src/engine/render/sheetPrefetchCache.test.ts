import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SheetPrefetchCache } from "./sheetPrefetchCache";

function fakeBitmap(id: string): HTMLCanvasElement {
  return { id } as unknown as HTMLCanvasElement;
}

describe("SheetPrefetchCache (Track 4)", () => {
  it("evicts least-recently-used sheets when exceeding entry or byte limits", () => {
    const cache = new SheetPrefetchCache(3, 10 * 1024 * 1024);
    const k0 = SheetPrefetchCache.key("d1", 0);
    const k1 = SheetPrefetchCache.key("d1", 1);
    const k2 = SheetPrefetchCache.key("d1", 2);
    const k3 = SheetPrefetchCache.key("d1", 3);

    cache.set(k0, { bitmap: fakeBitmap("p0"), width: 612, height: 792, bytes: 2 * 1024 * 1024 });
    cache.set(k1, { bitmap: fakeBitmap("p1"), width: 612, height: 792, bytes: 2 * 1024 * 1024 });
    cache.set(k2, { bitmap: fakeBitmap("p2"), width: 612, height: 792, bytes: 2 * 1024 * 1024 });
    // Touch k0 so k1 becomes oldest
    assert.ok(cache.get(k0));

    cache.set(k3, { bitmap: fakeBitmap("p3"), width: 612, height: 792, bytes: 2 * 1024 * 1024 });
    assert.equal(cache.stats().entries, 3);
    assert.equal(cache.get(k1), null);
    assert.ok(cache.get(k0));
    assert.ok(cache.get(k3));
  });

  it("evicts all cached pages for a closed or replaced document", () => {
    const cache = new SheetPrefetchCache(8, 32 * 1024 * 1024);
    cache.set(SheetPrefetchCache.key("docA", 0), { bitmap: fakeBitmap("a0"), width: 100, height: 100, bytes: 100_000 });
    cache.set(SheetPrefetchCache.key("docA", 1), { bitmap: fakeBitmap("a1"), width: 100, height: 100, bytes: 100_000 });
    cache.set(SheetPrefetchCache.key("docB", 0), { bitmap: fakeBitmap("b0"), width: 100, height: 100, bytes: 100_000 });

    const removed = cache.evictDoc("docA");
    assert.equal(removed, 2);
    assert.equal(cache.stats().entries, 1);
    assert.ok(cache.get(SheetPrefetchCache.key("docB", 0)));
  });
});

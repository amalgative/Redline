import { test } from "node:test";
import assert from "node:assert/strict";
import { DiskCopies, evictionFor, type CopyBackend } from "./diskCopies.ts";
import { memoryCopyBackend } from "../../engine/testing/memoryCopyBackend.ts";
import { findLocalCopy, HeldCopies } from "./localCopy.ts";
import { reusedNote } from "./huddlesModel.ts";
import { sha256Hex } from "../../ipc/huddleClient.ts";

/**
 * Huddle documents kept across restarts (owner, 2026-10-03) — the policy, against an in-memory
 * backend. The IndexedDB backend itself runs only in a browser: `probe-huddlecache.mjs`.
 */

const bytes = (n: number, fill = 1) => new Uint8Array(n).fill(fill);
let clock = 0;
const disk = (max = 1000, b: CopyBackend = memoryCopyBackend()) => new DiskCopies(b, max, sha256Hex, () => ++clock);

test("a kept copy comes back — the same bytes, by its hash", async () => {
  const d = disk();
  const pdf = bytes(100, 7);
  const h = await sha256Hex(pdf);
  assert.equal(await d.put(h, pdf), true);
  assert.deepEqual(await d.get(h), pdf);
  assert.deepEqual(await d.usage(), { count: 1, bytes: 100 });
  assert.equal(await d.get("0".repeat(64)), undefined, "an unknown hash is simply absent");
});

test("⛔⛔ a copy DAMAGED on disk is never offered — and is removed", async () => {
  // A copy offered under its KEY would be confirmed by the server's 304 for that key, and the
  // damaged bytes would open as the Huddle's document. `get` re-hashes what it read.
  const b = memoryCopyBackend();
  const d = disk(1000, b);
  const pdf = bytes(100, 7);
  const h = await sha256Hex(pdf);
  await d.put(h, pdf);
  b.pdfs.get(h)![50] = 0; // one byte flipped in storage
  assert.equal(await d.get(h), undefined);
  assert.equal(b.pdfs.has(h), false, "dropped, so it is not re-read every time");
  assert.equal(b.metas.has(h), false);
});

test("the least RECENTLY USED goes first, and no more than needed", async () => {
  const b = memoryCopyBackend();
  const d = disk(300, b);
  const [p1, p2, p3, p4] = [bytes(100, 1), bytes(100, 2), bytes(100, 3), bytes(100, 4)];
  const [h1, h2, h3, h4] = await Promise.all([p1, p2, p3, p4].map(sha256Hex));
  await d.put(h1, p1);
  await d.put(h2, p2);
  await d.put(h3, p3);
  await d.get(h1); // h1 used last — h2 is now the oldest
  await d.put(h4, p4);
  assert.deepEqual([...b.pdfs.keys()].sort(), [h1, h3, h4].sort());
  assert.deepEqual(await d.usage(), { count: 3, bytes: 300 });
});

test("eviction arithmetic: oldest first, stops as soon as it fits", () => {
  const m = (sha256: string, bytes: number, used: number) => ({ sha256, bytes, used });
  assert.deepEqual(evictionFor([m("a", 100, 3), m("b", 100, 1), m("c", 100, 2)], 100, 300), ["b"]);
  assert.deepEqual(evictionFor([m("a", 100, 3), m("b", 100, 1), m("c", 100, 2)], 250, 300), ["b", "c", "a"]);
  assert.deepEqual(evictionFor([m("a", 100, 3)], 100, 300), []);
});

test("a copy bigger than the whole budget is not kept, and evicts nothing", async () => {
  const b = memoryCopyBackend();
  const d = disk(150, b);
  const small = bytes(100, 1);
  const hs = await sha256Hex(small);
  await d.put(hs, small);
  const big = bytes(200, 2);
  assert.equal(await d.put(await sha256Hex(big), big), false);
  assert.deepEqual([...b.pdfs.keys()], [hs]);
});

test("⚠ a failing store never throws into the open — it costs one download, nothing more", async () => {
  const broken: CopyBackend = {
    list: async () => { throw new Error("quota"); },
    read: async () => { throw new Error("gone"); },
    write: async () => { throw new Error("quota"); },
    touch: async () => { throw new Error("x"); },
    remove: async () => { throw new Error("x"); },
    clear: async () => { throw new Error("denied"); },
  };
  const d = disk(1000, broken);
  const pdf = bytes(10);
  assert.equal(await d.put(await sha256Hex(pdf), pdf), false);
  assert.equal(await d.get(await sha256Hex(pdf)), undefined);
  assert.deepEqual(await d.usage(), { count: 0, bytes: 0 });
  // …except Clear, which the person pressed and is owed the answer to.
  await assert.rejects(d.clear(), /denied/);
  // And no store at all (Node, a private window) is a quiet no-op.
  const none = new DiskCopies(null, 1000, sha256Hex);
  assert.equal(await none.put(await sha256Hex(pdf), pdf), false);
  assert.equal(await none.get("a".repeat(64)), undefined);
});

test("a write is refused for anything that is not a SHA-256 key", async () => {
  const d = disk();
  assert.equal(await d.put("not-a-hash", bytes(10)), false);
});

test("Clear forgets every copy", async () => {
  const d = disk();
  const pdf = bytes(10, 3);
  const h = await sha256Hex(pdf);
  await d.put(h, pdf);
  await d.clear();
  assert.deepEqual(await d.usage(), { count: 0, bytes: 0 });
  assert.equal(await d.get(h), undefined);
});

test("findLocalCopy: memory first, then DISK, then open documents — and says which", async () => {
  const pdf = bytes(64, 9);
  const h = await sha256Hex(pdf);
  const d = disk();
  await d.put(h, pdf);
  const fromDisk = await findLocalCopy([h], { name: "A.pdf" }, new HeldCopies(1000), [], sha256Hex, d);
  assert.equal(fromDisk?.from, "disk");
  assert.deepEqual(fromDisk?.pdf, pdf);

  const held = new HeldCopies(1000);
  held.put(h, pdf);
  assert.equal((await findLocalCopy([h], { name: "A.pdf" }, held, [], sha256Hex, d))?.from, "held", "memory wins — no disk read");

  // Not on disk under a DIFFERENT hint: the disk is never searched by name.
  assert.equal(await findLocalCopy(["f".repeat(64)], { name: "A.pdf" }, new HeldCopies(1000), [], sha256Hex, d), null);
  assert.match(reusedNote("disk"), /kept from an earlier session, not downloaded again/);
});

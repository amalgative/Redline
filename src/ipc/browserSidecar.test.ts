import { test } from "node:test";
import assert from "node:assert/strict";
import { migrateSidecars, SIDECAR_PREFIXES, type SidecarKv, type StorageLike } from "./browserSidecar.ts";

/**
 * The move out of `localStorage` — the part of browserSidecar.ts that decides
 * whether somebody's markups survive. The IndexedDB half is driven in a real
 * browser by `tools/canvas-drive/probe-browsersidecar.mjs`.
 */

function fakeStorage(entries: Record<string, string>): StorageLike & { data: Map<string, string> } {
  const data = new Map(Object.entries(entries));
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null,
    removeItem: (k) => void data.delete(k),
  };
}

function fakeKv(entries: Record<string, string> = {}, failOn?: string): SidecarKv & { data: Map<string, string> } {
  const data = new Map(Object.entries(entries));
  return {
    data,
    get: async (k) => data.get(k) ?? null,
    set: async (k, v) => {
      if (k === failOn) throw new Error("QuotaExceededError");
      data.set(k, v);
    },
  };
}

test("⚠⚠⚠ every sidecar entry MOVES — and only sidecar entries leave localStorage", async () => {
  const ls = fakeStorage({
    "amed-pdf:/a.pdf": "PDFBASE64",
    "amed-doc:/a.amed": "{markups}",
    "amed-pdf:/b.pdf": "PDF2",
    "amalgative-settings": "{settings}",
    "amalgative-recent": "[]",
  });
  const kv = fakeKv();
  const r = await migrateSidecars(ls, kv);
  /* SIZE FIRST — three to move; a migration that moved nothing would pass the rest. */
  assert.equal(r.moved, 3);
  assert.deepEqual([...kv.data.keys()].sort(), ["amed-doc:/a.amed", "amed-pdf:/a.pdf", "amed-pdf:/b.pdf"]);
  assert.equal(kv.data.get("amed-pdf:/a.pdf"), "PDFBASE64", "the value must arrive intact");
  assert.deepEqual([...ls.data.keys()].sort(), ["amalgative-recent", "amalgative-settings"], "settings must stay; sidecars must be freed");
});

test("⚠⚠ an entry ALREADY in IndexedDB wins — the localStorage copy is older", async () => {
  const ls = fakeStorage({ "amed-doc:/a.amed": "OLD" });
  const kv = fakeKv({ "amed-doc:/a.amed": "NEW" });
  const r = await migrateSidecars(ls, kv);
  assert.deepEqual(r, { moved: 0, kept: 1 });
  assert.equal(kv.data.get("amed-doc:/a.amed"), "NEW", "a newer IndexedDB entry was overwritten by the stale localStorage copy");
  assert.equal(ls.data.size, 0);
});

test("⚠⚠⚠ a FAILED write leaves the localStorage copy in place — markups are never dropped", async () => {
  const ls = fakeStorage({ "amed-doc:/ok.amed": "A", "amed-doc:/full.amed": "B" });
  const kv = fakeKv({}, "amed-doc:/full.amed");
  await assert.rejects(() => migrateSidecars(ls, kv), /Quota/);
  assert.equal(ls.data.get("amed-doc:/full.amed"), "B", "the entry whose move failed was deleted anyway — that is data loss");
});

test("⚠ removal while walking does not skip entries — keys are collected first", async () => {
  const entries: Record<string, string> = {};
  for (let i = 0; i < 6; i++) entries[`amed-pdf:/${i}.pdf`] = String(i);
  const ls = fakeStorage(entries);
  const kv = fakeKv();
  assert.equal((await migrateSidecars(ls, kv)).moved, 6, "every other entry was skipped");
  assert.equal(ls.data.size, 0);
});

test("the prefixes are exactly the two commands.ts writes", () => {
  assert.deepEqual([...SIDECAR_PREFIXES], ["amed-doc:", "amed-pdf:"]);
});

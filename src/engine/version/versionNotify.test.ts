import { test } from "node:test";
import assert from "node:assert/strict";
import { forgetVersionStore, versionStoreFor } from "./amedStore.ts";
import { commitMarkups } from "./repo.ts";
import { bus } from "../../ipc/bus.ts";
import type { Markup } from "../scene/markup.ts";

/**
 * A document's version history lives in its `.amed`, not in a store React
 * watches — so writing a commit re-renders nothing on its own.
 *
 * ⚠⚠ **Measured in the browser on `BB_test.pdf`, 2026-07-29:**
 * `version.commit` dispatched from the conductor wrote `v0.00.001` with 74
 * markups — `version.list` returned it, head and all — while the Version
 * Control panel went on showing *"No versions yet — commit to create a restore
 * point you can come back to."*
 *
 * This is the fourth instance of the shape `editOutline` fixed for bookmarks and
 * `replaceDocumentBytes` fixed for File Properties / Attachments / Forms, and it
 * is the worst of them: a user who believes the commit failed **commits again**,
 * so the stale panel manufactures the duplicate history it appears to be
 * missing.
 *
 * ⚠ The wrapper goes on in `versionStoreFor`, the one door the panel and all
 * five `version.*` actions come through, so an action added later cannot forget
 * to announce its write.
 */

const PATH = "/probe/notify.amed";
const markup = (id: string): Markup =>
  ({
    id, page: 0, layerId: null, type: "rectangle", x: 0, y: 0, width: 10, height: 10,
    strokeColor: "#ff0000", strokeWidth: 1, strokeOpacity: 1, fillColor: null, fillOpacity: 0,
    lineStyle: "solid", author: "t", createdAt: 0, subject: "S",
  }) as unknown as Markup;

function commit(store: ReturnType<typeof versionStoreFor>, message: string, ids: string[]) {
  return commitMarkups(store, {
    markups: ids.map(markup),
    pdfHash: "sheet-hash",
    message,
    author: "t",
    timestamp: 1,
  });
}

test("⚠⚠ a commit EMITS version:changed — nothing else tells the panel to re-read", async () => {
  forgetVersionStore(PATH);
  const store = versionStoreFor(PATH);
  const seen: string[] = [];
  const off = bus.on("version:changed", ({ amedPath }) => seen.push(amedPath));
  try {
    await commit(store, "first", ["a"]);
    assert.deepEqual(seen, [PATH], "no notification — the panel keeps reading 'No versions yet'");
  } finally {
    off();
    forgetVersionStore(PATH);
  }
});

test("⚠ the notification names the .amed PATH — history belongs to the FILE, not the tab", async () => {
  forgetVersionStore(PATH);
  forgetVersionStore("/other.amed");
  const seen: string[] = [];
  const off = bus.on("version:changed", (e) => seen.push(e.amedPath));
  try {
    await commit(versionStoreFor("/other.amed"), "elsewhere", ["a"]);
    assert.deepEqual(seen, ["/other.amed"], "a panel showing another document would refresh on this");
  } finally {
    off();
    forgetVersionStore(PATH);
    forgetVersionStore("/other.amed");
  }
});

test("⚠⚠ a subscriber that re-reads the history sees the NEW commit — order is the point", async () => {
  // Emitting BEFORE the write resolves would hand the panel the list it already
  // had: a fix that passes a "was it notified?" test and changes nothing on
  // screen. That exact mutant survived the equivalent test for
  // `replaceDocumentBytes` until it was rewritten to read in the handler.
  forgetVersionStore(PATH);
  const store = versionStoreFor(PATH);
  let seenCount: number | null = null;
  const off = bus.on("version:changed", () => { void store.listCommits().then((c) => { seenCount = c.length; }); });
  try {
    await commit(store, "first", ["a"]);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(seenCount, 1, "the panel was told to re-read BEFORE the commit was in the store");
  } finally {
    off();
    forgetVersionStore(PATH);
  }
});

test("⚠ a TAG emits too — it changes what the panel shows just as a commit does", async () => {
  forgetVersionStore(PATH);
  const store = versionStoreFor(PATH);
  const res = await commit(store, "first", ["a"]);
  const seen: string[] = [];
  const off = bus.on("version:changed", ({ amedPath }) => seen.push(amedPath));
  try {
    await store.putTag("Issued for Construction", res.commit.hash);
    assert.deepEqual(seen, [PATH]);
  } finally {
    off();
    forgetVersionStore(PATH);
  }
});

test("⚠⚠ READS do not emit — the panel's own refresh calls listCommits and would loop", async () => {
  forgetVersionStore(PATH);
  const store = versionStoreFor(PATH);
  await commit(store, "first", ["a"]);
  const seen: string[] = [];
  const off = bus.on("version:changed", ({ amedPath }) => seen.push(amedPath));
  try {
    await store.listCommits();
    await store.listTags();
    await store.getEntries((await store.listCommits())[0].hash);
    assert.deepEqual(seen, [], "a read announced itself — the refresh it triggers would announce again");
  } finally {
    off();
    forgetVersionStore(PATH);
  }
});

test("⚠ the wrapper is TRANSPARENT — every read still returns what the store holds", async () => {
  // A wrapper that forgot to delegate a method would break version history in a
  // way no notification test would notice.
  forgetVersionStore(PATH);
  const store = versionStoreFor(PATH);
  const res = await commit(store, "first", ["a", "b"]);
  const commits = await store.listCommits();
  assert.equal(commits.length, 1);
  assert.equal(commits[0].hash, res.commit.hash);
  assert.equal((await store.getCommit(res.commit.hash))?.message, "first");
  assert.equal((await store.getEntries(res.commit.hash)).length, 2);
  assert.equal((await store.existingBlobHashes([])).length, 0);
  assert.ok((await store.getBlobs([])) instanceof Map);
  await store.putTag("t1", res.commit.hash);
  assert.deepEqual(await store.listTags(), [{ name: "t1", commitHash: res.commit.hash }]);
  forgetVersionStore(PATH);
});

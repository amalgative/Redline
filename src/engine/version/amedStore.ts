import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import { MemoryVersionStore, type Blob, type Commit, type CommitEntry, type VersionStore } from "./repo";
import { bus } from "../../ipc/bus";

/**
 * A {@link VersionStore} backed by the `.amed` SQLite file
 * (`src-tauri/src/db/version.rs`).
 *
 * The Rust side stores and returns rows; every rule — versioning, content
 * addressing, the `pdf_hash` refusal, ordering — stays in `repo.ts`. ⚠ In
 * particular `listCommits` here returns rows in whatever order SQLite hands
 * them over, deliberately: `repo.ts`'s `listCommits()` sorts them numerically,
 * because `ORDER BY version` would sort `v0.10.001` before `v0.9.001`.
 */
export class AmedVersionStore implements VersionStore {
  constructor(private readonly path: string) {}

  listCommits(): Promise<Commit[]> {
    return invoke<Commit[]>("version_list_commits", { path: this.path });
  }

  async getCommit(hash: string): Promise<Commit | null> {
    // ⚠ No `version_get_commit` command: one round trip that returns the whole
    // history is cheaper than a second Rust command plus its tests, and a local
    // history is small by construction (§H2.5 — commits are explicit, so there
    // are tens of them, not the thousands an autosave-driven history would have).
    const all = await this.listCommits();
    return all.find((c) => c.hash === hash) ?? null;
  }

  async putCommit(commit: Commit, entries: CommitEntry[], newBlobs: Blob[]): Promise<void> {
    await invoke("version_put_commit", { path: this.path, commit, entries, newBlobs });
  }

  getEntries(commitHash: string): Promise<CommitEntry[]> {
    return invoke<CommitEntry[]>("version_get_entries", { path: this.path, commitHash });
  }

  existingBlobHashes(hashes: string[]): Promise<string[]> {
    return invoke<string[]>("version_existing_blobs", { path: this.path, hashes });
  }

  async getBlobs(hashes: string[]): Promise<Map<string, string>> {
    const rows = await invoke<Blob[]>("version_get_blobs", { path: this.path, hashes });
    return new Map(rows.map((r) => [r.hash, r.json]));
  }

  listTags(): Promise<{ name: string; commitHash: string }[]> {
    return invoke<{ name: string; commitHash: string }[]>("version_list_tags", { path: this.path });
  }

  async putTag(name: string, commitHash: string): Promise<void> {
    await invoke("version_put_tag", { path: this.path, name, commitHash });
  }
}

/**
 * One store per `.amed` path, cached so two callers share a history.
 *
 * ⚠ Outside Tauri (the browser dev server, and every headless test) there is no
 * SQLite, so this hands back an in-memory store. That is a real limitation and
 * not a fallback that hides one: **history written in the browser is lost on
 * reload.** It exists so the conductor actions are drivable and testable
 * without the desktop shell — the same reason the rest of `ipc/commands.ts`
 * degrades to `localStorage`. The persistence itself is proven by the Rust
 * tests, which run the real SQLite.
 */
const stores = new Map<string, VersionStore>();

/**
 * Wrap a store so every WRITE announces itself.
 *
 * ⚠⚠ **The Version Control panel loads its commit list once and refreshed only
 * when IT was the one committing.** `version.commit` dispatched from the
 * conductor — the AI, the MCP bridge, an Action Wizard macro — therefore wrote a
 * real commit and left the panel reading *"No versions yet — commit to create a
 * restore point you can come back to."* Measured in the browser on
 * `BB_test.pdf`: `v0.00.001` with 74 markups, `version.list` agreeing, panel
 * unchanged. It is the `bookmarks:changed` / `document:bytesChanged` shape a
 * third time, and worse than a stale list — a user who believes the commit
 * failed commits again.
 *
 * ⚠ Wrapped HERE rather than at each call site, because `versionStoreFor` is the
 * one door: the panel and all five `version.*` actions come through it, so an
 * action added later cannot forget to announce its write.
 *
 * ⚠ Only the two MUTATORS are wrapped. `listCommits`/`getBlobs`/… are reads, and
 * announcing those would loop: the panel's refresh calls `listCommits`.
 *
 * ⚠ Announced AFTER the write resolves. A subscriber re-reads the history in its
 * handler, so emitting first would hand the panel the list it already had —
 * exactly the fix that looks right and changes nothing on screen.
 */
function announcing(store: VersionStore, amedPath: string): VersionStore {
  return {
    listCommits: () => store.listCommits(),
    getCommit: (hash) => store.getCommit(hash),
    getEntries: (commitHash) => store.getEntries(commitHash),
    existingBlobHashes: (hashes) => store.existingBlobHashes(hashes),
    getBlobs: (hashes) => store.getBlobs(hashes),
    listTags: () => store.listTags(),
    async putCommit(commit, entries, newBlobs) {
      await store.putCommit(commit, entries, newBlobs);
      bus.emit("version:changed", { amedPath });
    },
    async putTag(name, commitHash) {
      await store.putTag(name, commitHash);
      bus.emit("version:changed", { amedPath });
    },
  };
}

export function versionStoreFor(amedPath: string): VersionStore {
  let store = stores.get(amedPath);
  if (!store) {
    // ⚠ The wrapper goes on ONCE, around the cached instance, and the CACHE
    // holds the wrapped one. Wrapping on every call would be harmless here but
    // would make `forgetVersionStore` the only thing keeping identity stable.
    store = announcing(hasTauri() ? new AmedVersionStore(amedPath) : new MemoryVersionStore(), amedPath);
    stores.set(amedPath, store);
  }
  return store;
}

/**
 * How many stores are cached.
 *
 * ⚠ Exists so a test can prove the cache is PRUNED on close. The map is module
 * state; without this there is nothing to assert against, and the leak it
 * guards was invisible for exactly that reason — `forgetVersionStore` had no
 * caller at all, while `App.tsx`'s close handler dropped thirteen other kinds
 * of per-document state.
 */
export function cachedVersionStoreCountForTest(): number {
  return stores.size;
}

/** Drop cached stores. For tests, and for closing a document. */
export function forgetVersionStore(amedPath?: string): void {
  if (amedPath === undefined) stores.clear();
  else stores.delete(amedPath);
}

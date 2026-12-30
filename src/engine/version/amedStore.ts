import { invoke } from "@tauri-apps/api/core";
import { hasTauri } from "../../ipc/commands";
import { MemoryVersionStore, type Blob, type Commit, type CommitEntry, type VersionStore } from "./repo";
import { versionStores } from "./storeCache";
import { bus } from "../../ipc/bus";

export { cachedVersionStoreCountForTest, forgetVersionStore } from "./storeCache";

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
  let store = versionStores.get(amedPath);
  if (!store) {
    // ⚠ The wrapper goes on ONCE, around the cached instance, and the CACHE
    // holds the wrapped one. Wrapping on every call would be harmless here but
    // would make `forgetVersionStore` the only thing keeping identity stable.
    store = announcing(hasTauri() ? new AmedVersionStore(amedPath) : new MemoryVersionStore(), amedPath);
    versionStores.set(amedPath, store);
  }
  return store;
}

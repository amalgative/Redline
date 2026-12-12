/**
 * An in-memory stand-in for the Huddle copy store (`ui/huddles/diskCopies.ts`'s `CopyBackend`)
 * — so the cache's policy, the session's restart path and the upload's write can be tested in
 * Node, with no browser, no server and no fixture.
 *
 * ⚠ It lives HERE, not beside the code it stands in for, on `doorCensus`'s rule: a symbol
 * product code exports and only tests call is a capability with no door. It was first written
 * as an export of `diskCopies.ts`, and the census went 65 → 66 on both hosts.
 * ⚠ The type is STRUCTURAL — nothing is imported from `ui/` — and it cannot drift quietly:
 * every test hands this to `DiskCopies`, so `tsc` checks it against `CopyBackend` there.
 * ⚠ `pdfs` and `metas` are exposed on purpose: a test damages a stored copy through them,
 * which is the one thing the real store's API (rightly) cannot do.
 */

interface Meta {
  sha256: string;
  bytes: number;
  used: number;
}

export function memoryCopyBackend() {
  const pdfs = new Map<string, Uint8Array>();
  const metas = new Map<string, Meta>();
  return {
    pdfs,
    metas,
    async list(): Promise<Meta[]> {
      return [...metas.values()].map((m) => ({ ...m }));
    },
    async read(sha: string): Promise<Uint8Array | undefined> {
      return pdfs.get(sha);
    },
    async write(meta: Meta, pdf: Uint8Array): Promise<void> {
      pdfs.set(meta.sha256, pdf.slice());
      metas.set(meta.sha256, { ...meta });
    },
    async touch(sha: string, used: number): Promise<void> {
      const m = metas.get(sha);
      if (m) metas.set(sha, { ...m, used });
    },
    async remove(shas: readonly string[]): Promise<void> {
      for (const s of shas) {
        pdfs.delete(s);
        metas.delete(s);
      }
    },
    async clear(): Promise<void> {
      pdfs.clear();
      metas.clear();
    },
  };
}

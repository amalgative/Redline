/**
 * A Huddle document this computer ALREADY HOLDS — `spec.md` §63.5:
 *
 * > Opening a Huddle document downloads it once and keeps it; a document the user already
 * > has on disk with the same content is used as-is rather than re-downloaded.
 *
 * Until 2026-10-02 every open downloaded, every time (`docs/COLLAB_PLAN.md` said so), and
 * the client's own message for the server's "you already have this" answer was *"…but there
 * is no copy here"* — a placeholder for this file.
 *
 * ## ⛔⛔ THE SERVER DECIDES IT IS THE SAME DOCUMENT, NOT THIS FILE
 *
 * This module only FINDS candidate bytes and computes their SHA-256. The caller then asks
 * the server for the document with that hash as `If-None-Match`, and uses the local bytes
 * only on a `304`. So a stale remembered hash, a document the host has since replaced, or a
 * same-named different drawing all end the same way: the server sends the real one and the
 * candidate is ignored. **Nothing here is ever trusted over the server's answer.**
 * ⚠ The hash sent is always one COMPUTED from the bytes in hand — never a remembered hash
 * on its own. Sending a remembered hash without the bytes gets a 304 and nothing to open.
 *
 * ## Where a copy can come from
 *
 * 1. **Held this session** ({@link HeldCopies}): a document downloaded or uploaded since
 *    the app started. Bounded by total bytes — drawing sets run to tens of megabytes.
 * 2. **Kept on disk from an earlier session** (`diskCopies.ts`, owner 2026-10-03): the same,
 *    across restarts — re-hashed on the way out, because bytes read from storage are not
 *    the bytes that were hashed.
 * 3. **Open in the app**: any open document whose PDF is these exact bytes — the person
 *    who was emailed the set and has it open, or the host opening their own upload.
 *
 * ⚠ Until 2026-10-03 this said *"nothing is kept across a restart … this build has no app
 * cache directory command"*. Both true then; the disk copies now live in IndexedDB, which
 * both builds have, rather than in a cache folder this build cannot name.
 */

/** PDFs held by content hash, newest kept, bounded by total size. */
export class HeldCopies {
  private readonly byHash = new Map<string, Uint8Array>();
  private total = 0;
  constructor(private readonly maxBytes: number) {}

  get(sha256: string): Uint8Array | undefined {
    const b = this.byHash.get(sha256);
    if (b) {
      // Re-inserted, so the most recently USED is the last to be dropped.
      this.byHash.delete(sha256);
      this.byHash.set(sha256, b);
    }
    return b;
  }

  put(sha256: string, bytes: Uint8Array): void {
    // ⚠ A document bigger than the whole budget is not held at all, rather than evicting
    // everything else to hold one that will be evicted by the next put.
    if (bytes.byteLength > this.maxBytes) return;
    const had = this.byHash.get(sha256);
    if (had) { this.total -= had.byteLength; this.byHash.delete(sha256); }
    this.byHash.set(sha256, bytes);
    this.total += bytes.byteLength;
    for (const [k, v] of this.byHash) {
      if (this.total <= this.maxBytes) break;
      this.byHash.delete(k);
      this.total -= v.byteLength;
    }
  }

  get size(): number { return this.byHash.size; }
  get bytes(): number { return this.total; }
  clear(): void { this.byHash.clear(); this.total = 0; }
}

/** An open document that MIGHT be the same drawing: its name, its size, and its bytes on demand. */
export interface OpenCandidate {
  name: string;
  size: number;
  bytes: () => Uint8Array | null;
}

export interface LocalCopy {
  sha256: string;
  pdf: Uint8Array;
  /** Where it was found — said to the user, because "not downloaded" needs a reason. */
  from: "held" | "disk" | "open";
}

/** How many open documents are hashed looking for a match. Hashing a 60 MB set is not free. */
export const MAX_OPEN_HASHED = 4;

const bare = (name: string) => name.trim().toLowerCase().replace(/\.pdf$/, "");

/**
 * Bytes already in hand whose SHA-256 is one of `hints`, or null.
 *
 * @param hints  hashes the Huddle's document is KNOWN or REMEMBERED to have — the join
 *               reply's `pdfHash`, and what My Huddles recorded when it was last seen.
 * @param want   the Huddle document's name, and its size when the join reply stated one.
 *
 * ⚠ Open documents are narrowed BEFORE anything is hashed: by exact size when the size is
 * known (a different size cannot be the same bytes), else by name. Without that, opening
 * one Huddle document would hash every open drawing.
 * ⚠ With no hints there is nothing to match against, and nothing is hashed at all.
 */
export async function findLocalCopy(
  hints: readonly string[],
  want: { name: string; size?: number },
  held: HeldCopies,
  open: readonly OpenCandidate[],
  sha256Of: (bytes: Uint8Array) => Promise<string>,
  /** Copies kept across restarts. ⚠ Its `get` returns only bytes it has re-hashed to the key. */
  disk?: { get(sha256: string): Promise<Uint8Array | undefined> },
): Promise<LocalCopy | null> {
  const wanted = new Set(hints.filter((h) => /^[0-9a-f]{64}$/.test(h)));
  if (!wanted.size) return null;
  for (const h of wanted) {
    const pdf = held.get(h);
    if (pdf) return { sha256: h, pdf, from: "held" };
  }
  if (disk) {
    for (const h of wanted) {
      const pdf = await disk.get(h);
      if (pdf) return { sha256: h, pdf, from: "disk" };
    }
  }
  const likely = open
    .filter((c) => (want.size !== undefined ? c.size === want.size : bare(c.name) === bare(want.name)))
    .slice(0, MAX_OPEN_HASHED);
  for (const c of likely) {
    const pdf = c.bytes();
    if (!pdf) continue;
    const sha256 = await sha256Of(pdf);
    if (wanted.has(sha256)) return { sha256, pdf, from: "open" };
  }
  return null;
}

/** 256 MB — a handful of full drawing sets, and a ceiling a long session cannot creep past. */
export const HELD_BUDGET_BYTES = 256 * 1024 * 1024;

/** This session's held copies. One per app, because a document is the same bytes in any Huddle. */
export const heldCopies = new HeldCopies(HELD_BUDGET_BYTES);

import type { BatchInput } from "./batch";

/**
 * Thin host registry extracted out of `batchMacro.ts` so `App.tsx` can install
 * the document opener/baker without statically pulling `batchMacro.ts` or
 * `macro.ts` into the cold-boot entry chunk (and so `useBatchOperations.ts` can
 * lazily import `batchMacro.ts` without emitting a synthetic namespace object).
 */
export interface MacroBatchHost {
  /**
   * Open `input` and make it the document conductor actions will target.
   * Resolves with its document id.
   */
  open(input: BatchInput): Promise<string>;
  /** The bytes to write for `docId`, with the macro's work in them. */
  bake(docId: string): Promise<Uint8Array>;
  /** Discard `docId` and everything hanging off it. */
  close(docId: string): Promise<void>;
}

let host: MacroBatchHost | null = null;

/** Install the host. Pass `null` on teardown. */
export function setMacroBatchHost(h: MacroBatchHost | null): void {
  host = h;
}

/** The installed host, or null where documents cannot be opened. */
export function macroBatchHost(): MacroBatchHost | null {
  return host;
}

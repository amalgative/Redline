import { diffRasters, type DiffOptions, type DiffResult } from "./pixelDiff.ts";
import type { Gray } from "../search/visualMatch.ts";

/**
 * The compare diff, off the main thread.
 *
 * Diffing is a tight numeric loop with no I/O and no DOM: it cannot yield, so on
 * the main thread it freezes the app for its whole duration — and on a real
 * 26M-pixel ARCH-E sheet that is a second or two per page, across however many
 * pages the comparison covers.
 *
 * Deliberately thin, exactly like `visualMatch.worker.ts`: every decision lives
 * in `pixelDiff.ts`, which stays synchronous, pure and unit-tested. Nothing here
 * should acquire logic worth testing, because a worker is the most awkward place
 * in the codebase to test.
 */

export interface DiffRequest {
  id: number;
  a: Gray;
  b: Gray;
  opts: Partial<DiffOptions>;
}

export type DiffResponse =
  | { id: number; result: DiffResult }
  | { id: number; error: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<DiffRequest>) => void) | null;
  postMessage: (m: DiffResponse) => void;
};

ctx.onmessage = (e) => {
  const { id, a, b, opts } = e.data;
  try {
    ctx.postMessage({ id, result: diffRasters(a, b, opts) });
  } catch (err) {
    // A failure here must not leave the caller waiting forever; it falls back to
    // diffing on the main thread, which is slow but correct.
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};

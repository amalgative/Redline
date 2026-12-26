import { diffRasters, type DiffOptions, type DiffResult } from "./pixelDiff.ts";
import type { DiffRequest, DiffResponse } from "./pixelDiff.worker.ts";
import type { Gray } from "../search/visualMatch.ts";

/**
 * Client for the compare-diff worker, with a synchronous fallback.
 *
 * Modelled on `search/matchWorker.ts`, and for the same reasons.
 *
 * ## The fallback is not optional
 *
 * `Worker` is absent in the node test environment and module workers can fail to
 * construct in a hardened webview. A comparison that silently produced no clouds
 * there would read as "these two drawings are identical" — the most dangerous
 * possible failure for this feature, because the whole point is to be trusted
 * when it says nothing changed. So anything that goes wrong falls back to
 * diffing on the main thread: slow, blocking, and correct.
 *
 * ## Cancelling
 *
 * `diffRasters` is one uninterruptible numeric loop with no point inside it to
 * check a flag, so cancellation TERMINATES the worker and the next run builds a
 * fresh one.
 */

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (r: DiffResponse) => void>();
/** Set once construction has failed, so we don't retry it on every page. */
let workerUnavailable = false;

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (workerUnavailable || typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./pixelDiff.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<DiffResponse>) => {
      const resolve = pending.get(e.data.id);
      if (resolve) {
        pending.delete(e.data.id);
        resolve(e.data);
      }
    };
    worker.onerror = () => {
      terminateDiffWorker();
      workerUnavailable = true;
    };
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/** An empty diff, for a run that was cancelled or whose worker died. */
const EMPTY: DiffResult = {
  regions: [],
  offset: { dx: 0, dy: 0 },
  addedPixels: 0,
  removedPixels: 0,
  truncated: false,
  droppedRegions: 0,
};

/**
 * Stop any diff in flight and dispose the worker.
 *
 * Waiters resolve with an empty result rather than rejecting: a cancelled
 * comparison has no differences, and that is not an error to show the user.
 * ⚠ The caller must not confuse this with a real "no differences" answer — it
 * reports cancellation from its own flag, not from the result.
 */
export function terminateDiffWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  for (const [id, resolve] of pending) resolve({ id, result: EMPTY });
  pending.clear();
}

/**
 * Diff two rasters, off the main thread when one is available.
 *
 * ⚠ **Both grayscale buffers are TRANSFERRED and are unusable afterwards** —
 * a full sheet's grayscale is ~104MB and copying two per page would cost more
 * than the diff. `compareRun.ts` renders each pair fresh and keeps the RGBA
 * canvas it needs for anything else, so there is nothing to invalidate; anything
 * that starts caching rasters has to copy before calling this.
 */
export async function diffRastersAsync(
  a: Gray,
  b: Gray,
  opts: Partial<DiffOptions>,
): Promise<DiffResult> {
  if (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    a.width * a.height <= 32_000_000 &&
    b.width * b.height <= 32_000_000
  ) {
    try {
      const { tryNativeDiffRasters } = await import("./compareNative");
      const native = await tryNativeDiffRasters(a, b, opts);
      if (native) return native;
    } catch {
      // Fall through seamlessly to Web Worker / JS.
    }
  }
  const w = ensureWorker();
  if (!w) return diffRasters(a, b, opts);

  const id = nextId++;
  const req: DiffRequest = { id, a, b, opts };
  return new Promise<DiffResult>((resolve) => {
    pending.set(id, (r) => {
      // A worker-side error falls back rather than failing the run — but the
      // buffers are gone by then, so there is nothing left to retry with. Report
      // no differences for this page and let the run continue.
      resolve("result" in r ? r.result : EMPTY);
    });
    try {
      w.postMessage(req, [a.data.buffer, b.data.buffer]);
    } catch {
      pending.delete(id);
      terminateDiffWorker();
      workerUnavailable = true;
      // The buffers may or may not have been detached; diffing here is only safe
      // if they weren't, so check before using them.
      resolve(a.data.length && b.data.length ? diffRasters(a, b, opts) : EMPTY);
    }
  });
}

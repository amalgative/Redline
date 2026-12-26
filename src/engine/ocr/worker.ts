import { calculateSkewAngle, rotateBilinear, type Bitmap } from "./deskew";
import { removeSpeckles, type DespeckleResult } from "./despeckle";
import type { PreprocessRequest, PreprocessResponse } from "./preprocess.worker";

/**
 * Client for §H4a's preprocessing worker, with a synchronous fallback.
 *
 * ## The fallback is not optional
 *
 * `Worker` is absent in the node test environment and module workers can fail to
 * construct in a hardened webview. Mirrors `search/matchWorker.ts`, for the same
 * reason and with a sharper consequence: a deskew that silently did nothing
 * leaves the scan crooked, and §H4a exists because **Tesseract's accuracy
 * collapses on skewed input**. Failing quietly here degrades a later subsystem,
 * not this one — the hardest kind of failure to trace.
 *
 * ## ⚠⚠ THE INPUT BUFFER IS *NOT* TRANSFERRED, AND THAT IS A DELIBERATE
 * DIVERGENCE FROM `matchWorker`
 *
 * `matchTemplateAsync` transfers its image because visual search renders each
 * page fresh and never looks at it again. **Here the caller must keep the
 * original**: §H4a requires despeckle to be *"an explicit document operation
 * with undo"*, and undo restores the image the operation started from. Transfer
 * detaches that buffer, so transferring the input would destroy the very thing
 * undo needs — silently, and only for users who press Ctrl-Z.
 *
 * The RESULT is transferred back, which is free: the worker has no further use
 * for it.
 */

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (r: PreprocessResponse) => void>();
/** Set once construction has failed, so it is not retried per page. */
let workerUnavailable = false;

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (workerUnavailable || typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./preprocess.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<PreprocessResponse>) => {
      const resolve = pending.get(e.data.id);
      if (resolve) {
        pending.delete(e.data.id);
        resolve(e.data);
      }
    };
    worker.onerror = () => {
      terminatePreprocessWorker();
      workerUnavailable = true;
    };
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/**
 * Stop any preprocessing in flight and dispose the worker.
 *
 * ⚠ Waiters are REJECTED rather than resolved with a neutral value. A cancelled
 * visual search legitimately has no matches; a cancelled deskew has no angle,
 * and resolving it with `0` would tell the caller the page is straight.
 *
 * ⚠⚠ **UNTESTED, AND LABELLED RATHER THAN COVERED BY A TEST THAT CANNOT FAIL.**
 * `pending` is only ever populated when a real `Worker` exists, and there is
 * none under `node --test` — so this function's body is unreachable from the
 * suite and a mutant here kills nothing. `worker.test.ts` asserts the absence of
 * `Worker` explicitly, which is what makes that statement checkable rather than
 * an excuse. The same family as the `/FT` and `/Subtype` labels elsewhere.
 */
export function terminatePreprocessWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  for (const [id, resolve] of pending) resolve({ id, error: "cancelled" });
  pending.clear();
}

/** Post `req` and await its reply, or run `fallback` when there is no worker. */
function run<T>(
  build: (id: number) => PreprocessRequest,
  read: (r: PreprocessResponse) => T | undefined,
  fallback: () => T,
): Promise<T> {
  const w = ensureWorker();
  if (!w) return Promise.resolve(fallback());
  const id = nextId++;
  return new Promise<T>((resolve) => {
    pending.set(id, (r) => {
      const value = read(r);
      // ⚠ An error in the worker falls back to the main thread rather than
      // failing the operation. Unlike `matchWorker`, that retry is POSSIBLE
      // here precisely because the input was not transferred.
      resolve(value === undefined ? fallback() : value);
    });
    try {
      w.postMessage(build(id));
    } catch {
      pending.delete(id);
      resolve(fallback());
    }
  });
}

/** Detected skew in degrees; rotate by `-angle` to correct. */
export async function detectSkewAsync(image: Bitmap): Promise<number> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && image.width * image.height <= 32_000_000) {
    try {
      const { tryNativeDetectSkew } = await import("./ocrPreprocessNative");
      const angle = await tryNativeDetectSkew(image);
      if (angle !== null) return angle;
    } catch {
      // Fall through cleanly to worker / JS.
    }
  }
  return run(
    (id) => ({ id, op: "detectSkew", image }),
    (r) => ("angle" in r ? r.angle : undefined),
    () => calculateSkewAngle(image),
  );
}

/** Rotate by `angle` degrees about the centre, bilinear. */
export async function deskewAsync(image: Bitmap, angle: number): Promise<Bitmap> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && image.width * image.height <= 32_000_000) {
    try {
      const { tryNativeDeskew } = await import("./ocrPreprocessNative");
      const out = await tryNativeDeskew(image, angle);
      if (out) return out;
    } catch {
      // Fall through cleanly to worker / JS.
    }
  }
  return run(
    (id) => ({ id, op: "deskew", image, angle }),
    (r) => ("op" in r && r.op === "deskew" ? r.image : undefined),
    () => rotateBilinear(image, angle),
  );
}

/**
 * Remove dark components of `maxSize` pixels or fewer.
 *
 * ⚠ `maxSize` is left undefined here rather than defaulted, so the ONE default
 * (1, per §H4a) lives in `removeSpeckles` and cannot drift between the worker
 * path and the fallback.
 */
export async function despeckleAsync(image: Bitmap, maxSize?: number): Promise<DespeckleResult> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && image.width * image.height <= 32_000_000) {
    try {
      const { tryNativeDespeckle } = await import("./ocrPreprocessNative");
      const out = await tryNativeDespeckle(image, maxSize);
      if (out) return out;
    } catch {
      // Fall through cleanly to worker / JS.
    }
  }
  return run(
    (id) => ({ id, op: "despeckle", image, maxSize }),
    (r) =>
      "op" in r && r.op === "despeckle"
        ? { image: r.image, removed: r.removed, pixelsErased: r.pixelsErased }
        : undefined,
    () => removeSpeckles(image, maxSize),
  );
}

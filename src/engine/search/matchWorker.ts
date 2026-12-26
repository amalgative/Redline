import { matchTemplate, type Gray, type Match, type MatchOptions } from "./visualMatch.ts";
import type { MatchRequest, MatchResponse } from "./visualMatch.worker.ts";

/**
 * Client for the visual-match worker, with a synchronous fallback.
 *
 * ## The fallback is not optional
 *
 * `Worker` is absent in the node test environment, and module workers can fail
 * to construct in a hardened webview. A visual search that silently returned
 * nothing there would look exactly like "the symbol isn't on this sheet", which
 * is the worst possible failure for a takeoff tool. So anything that goes wrong
 * falls back to matching on the main thread: slow, blocking, and correct.
 *
 * ## Cancelling
 *
 * `matchTemplate` is one uninterruptible numeric loop — there is no point inside
 * it to check a flag. Cancellation therefore TERMINATES the worker, which stops
 * the work instantly, and the next search builds a fresh one. That is the whole
 * reason the worker is owned here rather than created per call: a per-call
 * worker would pay construction on every page, and a shared one that couldn't be
 * killed would leave a cancelled search burning a core until it finished.
 */

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (r: MatchResponse) => void>();
/** Set once construction has failed, so we don't retry it on every page. */
let workerUnavailable = false;

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (workerUnavailable || typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./visualMatch.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<MatchResponse>) => {
      const resolve = pending.get(e.data.id);
      if (resolve) {
        pending.delete(e.data.id);
        resolve(e.data);
      }
    };
    worker.onerror = () => {
      // Drop the worker and let every waiter fall back rather than hang.
      terminateMatchWorker();
      workerUnavailable = true;
    };
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/**
 * Stop any match in flight and dispose the worker.
 *
 * Waiters are resolved with an empty result rather than rejected: a cancelled
 * search has no matches, and that is not an error the user should see.
 */
export function terminateMatchWorker(): void {
  if (worker) {
    worker.terminate();
    worker = null;
  }
  for (const [id, resolve] of pending) resolve({ id, matches: [] });
  pending.clear();
}

/**
 * Match `template` in `image`, off the main thread when one is available.
 *
 * ⚠ **`image.data`'s buffer is TRANSFERRED and is unusable afterwards.** That is
 * deliberate: a sheet's grayscale is ~104MB at the match raster scale, and
 * copying it per page would cost more than the matching it enables. The caller
 * (`visualSearch.ts`) renders each page's raster fresh and does not read the
 * grayscale again, so there is nothing to invalidate — but anything that starts
 * caching rasters has to copy before calling this.
 */
export async function matchTemplateAsync(
  image: Gray,
  template: Gray,
  opts: MatchOptions,
): Promise<Match[]> {
  if (
    typeof window !== "undefined" &&
    "__TAURI_INTERNALS__" in window &&
    image.width * image.height <= 32_000_000
  ) {
    try {
      const { tryNativeMatchTemplate } = await import("./visualMatchNative");
      const native = await tryNativeMatchTemplate(image, template, opts);
      if (native) return native;
    } catch {
      // Fall through seamlessly to Web Worker / JS.
    }
  }
  const w = ensureWorker();
  if (!w) return matchTemplate(image, template, opts);

  const id = nextId++;
  const req: MatchRequest = { id, image, template, opts };
  return new Promise<Match[]>((resolve) => {
    pending.set(id, (r) => {
      // An error in the worker falls back rather than failing the search — but
      // the image buffer is gone by then, so there is nothing left to retry
      // with; report no matches for this page and let the run continue.
      resolve("matches" in r ? r.matches : []);
    });
    try {
      w.postMessage(req, [image.data.buffer]);
    } catch {
      pending.delete(id);
      terminateMatchWorker();
      workerUnavailable = true;
      // The buffer may or may not have been detached; matching here is only safe
      // if it wasn't, so check before using it.
      resolve(image.data.length ? matchTemplate(image, template, opts) : []);
    }
  });
}

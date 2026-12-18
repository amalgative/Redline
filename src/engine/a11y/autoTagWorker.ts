import { saveTaggedCopy, type TagOptions, type TagRefusal, type TaggedCopy } from "./tagDocument.ts";
import type { AutoTagRequest, AutoTagResponse } from "./autoTag.worker.ts";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (res: AutoTagResponse) => void>();
let workerUnavailable = false;

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (workerUnavailable || typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./autoTag.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<AutoTagResponse>) => {
      const resolve = pending.get(e.data.id);
      if (resolve) {
        pending.delete(e.data.id);
        resolve(e.data);
      }
    };
    worker.onerror = () => {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      workerUnavailable = true;
      for (const [id, resolve] of pending) {
        resolve({ id, error: "worker error" });
      }
      pending.clear();
    };
    return worker;
  } catch {
    workerUnavailable = true;
    return null;
  }
}

/**
 * Tag a PDF copy for accessibility off the main thread in a Web Worker when available,
 * with direct async fallback in Node tests or restricted environments.
 */
export async function saveTaggedCopyAsync(
  bytes: ArrayBuffer,
  opts: TagOptions,
): Promise<{ ok: true; copy: TaggedCopy } | { ok: false; refusal: TagRefusal }> {
  const w = ensureWorker();
  if (!w) return await saveTaggedCopy(bytes, opts);
  const id = nextId++;
  const resp = await new Promise<AutoTagResponse>((resolve) => {
    pending.set(id, resolve);
    const req: AutoTagRequest = { id, bytes: bytes.slice(0), opts };
    w.postMessage(req);
  });
  if ("error" in resp) return await saveTaggedCopy(bytes, opts);
  return resp.result;
}

import { extractIfcMeshes, type IfcGeometryResult } from "./ifcGeometry.ts";
import type { IfcGeometryRequest, IfcGeometryResponse } from "./ifcGeometry.worker.ts";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (res: IfcGeometryResponse) => void>();
let workerUnavailable = false;

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (workerUnavailable || typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./ifcGeometry.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<IfcGeometryResponse>) => {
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
 * Off-main-thread IFC tessellation via a dedicated Web Worker, falling back
 * synchronously on the caller thread in headless/Node test environments.
 */
export async function extractIfcMeshesAsync(bytes: Uint8Array): Promise<IfcGeometryResult> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    try {
      const { tryNativeExtractIfcMeshes } = await import("./ifcGeometryNative");
      const native = await tryNativeExtractIfcMeshes(bytes);
      if (native) return native;
    } catch {
      // Fall through cleanly to Web Worker / pure-TS.
    }
  }
  const w = ensureWorker();
  if (!w) return extractIfcMeshes(bytes);
  const id = nextId++;
  const resp = await new Promise<IfcGeometryResponse>((resolve) => {
    pending.set(id, resolve);
    const req: IfcGeometryRequest = { id, bytes: bytes.slice() };
    w.postMessage(req);
  });
  if ("error" in resp) return extractIfcMeshes(bytes);
  return resp.result;
}

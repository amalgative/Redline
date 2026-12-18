import { extractSchedulesFromPage, type ExtractedSchedule } from "./extractSchedules.ts";
import type { ScheduleExtractRequest, ScheduleExtractResponse } from "./schedule.worker.ts";

type ExtractArgs = Parameters<typeof extractSchedulesFromPage>;

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (res: ScheduleExtractResponse) => void>();
let workerUnavailable = false;

function ensureWorker(): Worker | null {
  if (worker) return worker;
  if (workerUnavailable || typeof Worker === "undefined") return null;
  try {
    worker = new Worker(new URL("./schedule.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<ScheduleExtractResponse>) => {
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
 * Extract ruled/aligned schedules off the main thread when Web Workers are available,
 * with synchronous fallback in Node/restricted environments.
 */
export async function extractSchedulesFromPageAsync(
  runs: ExtractArgs[0],
  subpaths: ExtractArgs[1],
  pageIndex: ExtractArgs[2],
  opts?: ExtractArgs[3],
): Promise<ExtractedSchedule[]> {
  const w = ensureWorker();
  if (!w) return extractSchedulesFromPage(runs, subpaths, pageIndex, opts);
  const id = nextId++;
  const resp = await new Promise<ScheduleExtractResponse>((resolve) => {
    pending.set(id, resolve);
    const req: ScheduleExtractRequest = { id, runs, subpaths, pageIndex, opts };
    w.postMessage(req);
  });
  if ("error" in resp) return extractSchedulesFromPage(runs, subpaths, pageIndex, opts);
  return resp.result;
}

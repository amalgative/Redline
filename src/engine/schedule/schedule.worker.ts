import { extractSchedulesFromPage, type ExtractedSchedule } from "./extractSchedules.ts";

type ExtractArgs = Parameters<typeof extractSchedulesFromPage>;

export interface ScheduleExtractRequest {
  id: number;
  runs: ExtractArgs[0];
  subpaths: ExtractArgs[1];
  pageIndex: ExtractArgs[2];
  opts?: ExtractArgs[3];
}

export type ScheduleExtractResponse =
  | { id: number; result: ExtractedSchedule[] }
  | { id: number; error: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<ScheduleExtractRequest>) => void) | null;
  postMessage: (m: ScheduleExtractResponse) => void;
};

ctx.onmessage = (e) => {
  const { id, runs, subpaths, pageIndex, opts } = e.data;
  try {
    const result = extractSchedulesFromPage(runs, subpaths, pageIndex, opts);
    ctx.postMessage({ id, result });
  } catch (err) {
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};

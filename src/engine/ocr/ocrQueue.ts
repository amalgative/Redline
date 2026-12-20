import { runOcr, type OcrDeps, type OcrOptions, type OcrRunResult, type PageOutcome } from "./pipeline";

export interface OcrQueueController {
  pause(): void;
  resume(): void;
  cancelKeepingCompleted(): void;
  isPaused(): boolean;
  isCancelled(): boolean;
}

export interface OcrQueueProgress {
  done: number;
  total: number;
  completedPages: number[];
  paused: boolean;
}

export interface OcrQueueResult extends OcrRunResult {
  completedPages: number[];
  status: "done" | "cancelled" | "failed";
}

export interface OcrQueueOptions extends OcrOptions {
  /** Number of newly-recognized pages between incremental PDF text-layer flushes (default 5). */
  chunkSize?: number;
  onChunkCommit?: (completedPages: number[], wordsPlaced: number) => void;
  onStateChange?: (progress: OcrQueueProgress) => void;
}

/**
 * Create a pause/resume/cancel-keeping-completed controller for `runOcrQueue`.
 */
export function createOcrQueueController(onChange?: () => void): OcrQueueController {
  let paused = false;
  let cancelled = false;
  return {
    pause() {
      paused = true;
      onChange?.();
    },
    resume() {
      paused = false;
      onChange?.();
    },
    cancelKeepingCompleted() {
      cancelled = true;
      paused = false;
      onChange?.();
    },
    isPaused: () => paused,
    isCancelled: () => cancelled,
  };
}

function waitTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 60));
}

/**
 * Incremental multi-page OCR runner. Processes `pages` in chunks of `chunkSize`
 * (default 5), flushing recognized text layers to the document after each chunk
 * as well as on pause or cancel-keeping-completed so completed pages are never lost.
 */
export async function runOcrQueue(
  pages: readonly number[],
  lang: string,
  deps: OcrDeps,
  controller: OcrQueueController,
  opts: OcrQueueOptions = {},
): Promise<OcrQueueResult> {
  const chunkSize = Math.max(1, Math.floor(opts.chunkSize ?? 5));
  const total = pages.length;
  const completedPages: number[] = [];
  const outcomes: PageOutcome[] = [];
  let wordsPlaced = 0;
  let changed = false;
  let done = 0;

  const notify = () => {
    opts.onStateChange?.({
      done,
      total,
      completedPages: [...completedPages],
      paused: controller.isPaused(),
    });
  };

  notify();

  let cursor = 0;
  try {
    while (cursor < total) {
      if (controller.isCancelled()) break;
      while (controller.isPaused() && !controller.isCancelled()) {
        notify();
        await waitTick();
      }
      if (controller.isCancelled()) break;

      const chunk = pages.slice(cursor, cursor + chunkSize);
      const chunkRes = await runOcr(
        [...chunk],
        lang,
        {
          ...deps,
          onProgress: (chunkDone) => {
            const overall = done + chunkDone;
            deps.onProgress?.(overall, total);
            opts.onStateChange?.({
              done: overall,
              total,
              completedPages: [...completedPages],
              paused: controller.isPaused(),
            });
          },
        },
        opts,
      );

      outcomes.push(...chunkRes.pages);
      wordsPlaced += chunkRes.wordsPlaced;
      if (chunkRes.changed) changed = true;

      for (const po of chunkRes.pages) {
        if (!po.refused) completedPages.push(po.page);
      }

      done += chunk.length;
      cursor += chunk.length;
      if (chunkRes.changed) {
        opts.onChunkCommit?.([...completedPages], wordsPlaced);
      }
      notify();
    }

    return {
      pages: outcomes,
      wordsPlaced,
      changed,
      completedPages,
      status: controller.isCancelled() ? "cancelled" : "done",
    };
  } catch (e) {
    outcomes.push({
      page: pages[cursor] ?? -1,
      words: 0,
      refused: e instanceof Error ? e.message : String(e),
    });
    return {
      pages: outcomes,
      wordsPlaced,
      changed,
      completedPages,
      status: "failed",
    };
  }
}

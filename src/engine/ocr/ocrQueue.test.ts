import test from "node:test";
import assert from "node:assert/strict";
import { createOcrQueueController, runOcrQueue } from "./ocrQueue.ts";
import { useOcrQueueStore } from "../../state/ocrQueueStore.ts";
import type { OcrDeps } from "./pipeline.ts";

function makeDeps(opts?: { onWrite?: () => void }): OcrDeps & { writes: number } {
  const state = { writes: 0 };
  return {
    get writes() {
      return state.writes;
    },
    pageSize: () => ({ width: 612, height: 792 }),
    existingText: async () => "",
    raster: async () => "data:image/png;base64,iVBORw0KGgo=",
    recognise: async () => ({
      language: "eng",
      imageDimensions: { width: 612, height: 792 },
      dpi: 72,
      pageRotation: 0,
      lines: [
        {
          bounds: { left: 10, top: 10, width: 40, height: 12 },
          words: [{ text: "SHEET", confidence: 95, bounds: { left: 10, top: 10, width: 40, height: 12 } }],
        },
      ],
    }),
    source: () => new Uint8Array([1, 2, 3]),
    append: async (src, byPage) => ({ bytes: src, wordsPlaced: byPage.size }),
    write: async () => {
      state.writes++;
      opts?.onWrite?.();
    },
  };
}

test("runOcrQueue commits in chunks and tracks completed pages", async () => {
  const commits: number[][] = [];
  const deps = makeDeps();
  const ctl = createOcrQueueController();
  const res = await runOcrQueue(
    [0, 1, 2, 3, 4, 5, 6],
    "eng",
    deps,
    ctl,
    {
      chunkSize: 3,
      onChunkCommit: (done) => commits.push([...done]),
    },
  );
  assert.equal(res.status, "done");
  assert.deepEqual(res.completedPages, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(commits.length, 3);
  assert.equal(deps.writes, 3);
});

test("runOcrQueue cancelKeepingCompleted stops after current chunk and preserves completed", async () => {
  const ctl = createOcrQueueController();
  const deps = makeDeps({
    onWrite: () => {
      ctl.cancelKeepingCompleted();
    },
  });
  const res = await runOcrQueue([0, 1, 2, 3, 4, 5], "eng", deps, ctl, { chunkSize: 2 });
  assert.equal(res.status, "cancelled");
  assert.deepEqual(res.completedPages, [0, 1]);
  assert.equal(deps.writes, 1);
});

test("ocrQueueStore returns stable frozen empty slice for unknown doc", () => {
  const a = useOcrQueueStore.getState().completedPagesByDoc["missing"];
  assert.equal(a, undefined);
  useOcrQueueStore.getState().markPagesCompleted("doc-n", [2, 0, 2]);
  assert.deepEqual(useOcrQueueStore.getState().completedPagesByDoc["doc-n"], [0, 2]);
});

import { calculateSkewAngle, rotateBilinear, type Bitmap } from "./deskew.ts";
import { removeSpeckles, type DespeckleResult } from "./despeckle.ts";

/**
 * `spec_hard.md` §H4a's preprocessing, off the main thread.
 *
 * Skew detection is a Hough accumulator over 301 θ steps across every edge
 * pixel, and rotation resamples the whole raster — both are tight numeric loops
 * with no I/O and no DOM, so they cannot yield. On the main thread a 3024×2160
 * sheet freezes the window for over a second each, and §H4b will run this per
 * page across an 86-sheet set.
 *
 * ⚠ Deliberately thin, exactly like `search/visualMatch.worker.ts`. Every
 * decision lives in `deskew.ts` and `despeckle.ts`, which stay synchronous, pure
 * and unit-tested; this file only moves data across the boundary. **Nothing here
 * should acquire logic worth testing** — a worker is the most awkward place in
 * the codebase to test.
 */

export type PreprocessRequest =
  | { id: number; op: "detectSkew"; image: Bitmap }
  | { id: number; op: "deskew"; image: Bitmap; angle: number }
  | { id: number; op: "despeckle"; image: Bitmap; maxSize?: number };

export type PreprocessResponse =
  | { id: number; op: "detectSkew"; angle: number }
  | { id: number; op: "deskew"; image: Bitmap }
  | { id: number; op: "despeckle"; image: Bitmap; removed: number; pixelsErased: number }
  | { id: number; error: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<PreprocessRequest>) => void) | null;
  postMessage: (m: PreprocessResponse, transfer?: Transferable[]) => void;
};

ctx.onmessage = (e: MessageEvent<PreprocessRequest>) => {
  const req = e.data;
  try {
    switch (req.op) {
      case "detectSkew":
        // ⚠ No image comes back: the caller still owns its own copy, and
        // returning a 26 MB raster it already has would be pure cost.
        ctx.postMessage({ id: req.id, op: "detectSkew", angle: calculateSkewAngle(req.image) });
        return;
      case "deskew": {
        const image = rotateBilinear(req.image, req.angle);
        ctx.postMessage({ id: req.id, op: "deskew", image }, [image.data.buffer]);
        return;
      }
      case "despeckle": {
        const r: DespeckleResult = removeSpeckles(req.image, req.maxSize);
        ctx.postMessage(
          { id: req.id, op: "despeckle", image: r.image, removed: r.removed, pixelsErased: r.pixelsErased },
          [r.image.data.buffer],
        );
        return;
      }
    }
  } catch (err) {
    ctx.postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
};

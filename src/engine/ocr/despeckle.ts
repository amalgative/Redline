import type { Bitmap } from "./deskew";

/**
 * `spec_hard.md` §H4a — despeckle by connected-component labelling.
 *
 * ⚠⚠ **DESTRUCTIVE AND VIEW-AFFECTING.** §H4a: *"It must be an explicit document
 * operation with undo, never an automatic display filter."* Nothing here decides
 * that — but a caller that runs it on every render has broken the rule, and the
 * reason is the next paragraph.
 *
 * ⚠⚠ **`maxSize` DEFAULTS TO 1, NOT 2, AND THAT IS THE WHOLE SAFETY MARGIN.**
 * §H4a: *"A dimension's decimal point and a dust speck are both small dark
 * blobs."* At 1 only genuinely isolated single pixels go; at 2 a decimal point
 * on a small dimension label is a candidate, and losing one turns 4.5 into 45.
 */

/** Dark-pixel test on RGBA. A scan's "ink" is dark; the page is light. */
const isDark = (d: Uint8ClampedArray, i: number, threshold: number): boolean =>
  0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2] < threshold;

export interface DespeckleResult {
  image: Bitmap;
  /** How many components were removed — for the caller to report honestly. */
  removed: number;
  /** How many dark pixels were erased in total. */
  pixelsErased: number;
}

/**
 * Remove dark connected components of `maxSize` pixels or fewer.
 *
 * ⚠ **8-connectivity**, deliberately. Under 4-connectivity a two-pixel diagonal
 * speck is two separate size-1 components and both are erased at the default —
 * so the "single stray pixels only" promise would silently remove pairs. With
 * 8-connectivity that speck is one component of size 2 and survives.
 *
 * ⚠ Returns a NEW image; the input is untouched. The caller owns undo.
 */
export function removeSpeckles(bin: Bitmap, maxSize = 1, darkThreshold = 128): DespeckleResult {
  const { width: w, height: h, data } = bin;
  const out = new Uint8ClampedArray(data);
  const labels = new Int32Array(w * h).fill(-1);
  // Reused across components so a page of noise does not allocate per speck.
  const stack: number[] = [];
  const member: number[] = [];
  let removed = 0;
  let pixelsErased = 0;

  for (let p = 0; p < w * h; p++) {
    if (labels[p] !== -1 || !isDark(data, p * 4, darkThreshold)) continue;
    // Flood-fill this component, 8-connected.
    stack.length = 0;
    member.length = 0;
    stack.push(p);
    labels[p] = p;
    let size = 0;
    // ⚠⚠ **THE FLOOD MUST RUN TO COMPLETION EVEN ONCE THE COMPONENT IS TOO
    // BIG.** An earlier version broke out of this loop as soon as `size`
    // exceeded `maxSize`, to avoid walking a title block. That is WRONG and the
    // failure is silent: the unexplored remainder stays unlabelled, and a later
    // seed landing on a pixel whose neighbours are all already labelled finds a
    // component of size 1 — **a pixel from the middle of solid ink, erased as a
    // speck.** Labelling every pixel of a component exactly once is what makes
    // "component" mean anything, and it is O(dark pixels) overall regardless.
    while (stack.length) {
      const q = stack.pop()!;
      size++;
      // Members are only RETAINED while the component could still be erased, so
      // a page-sized component costs a counter rather than a million entries.
      if (size <= maxSize) member.push(q);
      const qx = q % w;
      const qy = (q / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = qx + dx;
          const ny = qy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const n = ny * w + nx;
          if (labels[n] !== -1 || !isDark(data, n * 4, darkThreshold)) continue;
          labels[n] = p;
          stack.push(n);
        }
      }
    }
    if (size > maxSize) continue;
    for (const q of member) {
      const o = q * 4;
      out[o] = out[o + 1] = out[o + 2] = 255;
      out[o + 3] = 255;
      pixelsErased++;
    }
    removed++;
  }

  return { image: { data: out, width: w, height: h }, removed, pixelsErased };
}

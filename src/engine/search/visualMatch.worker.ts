import { matchTemplate, type Gray, type Match, type MatchOptions } from "./visualMatch.ts";

/**
 * The visual-search matcher, off the main thread.
 *
 * Template matching is a tight numeric loop with no I/O and no DOM: it cannot
 * yield, so on the main thread it freezes the app for its whole duration — and
 * on a real 26M-pixel ARCH-E sheet that is seconds per page across an 86-sheet
 * set. Moving it here is what keeps the window responsive and the Cancel button
 * clickable while a search runs.
 *
 * Deliberately thin. Every decision lives in `visualMatch.ts`, which stays
 * synchronous, pure and unit-tested; this file only moves data across the
 * boundary. Nothing here should acquire logic worth testing, because a worker is
 * the most awkward place in the codebase to test.
 */

export interface MatchRequest {
  id: number;
  image: Gray;
  template: Gray;
  opts: MatchOptions;
}

export type MatchResponse =
  | { id: number; matches: Match[] }
  | { id: number; error: string };

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<MatchRequest>) => void) | null;
  postMessage: (m: MatchResponse) => void;
};

ctx.onmessage = (e) => {
  const { id, image, template, opts } = e.data;
  try {
    ctx.postMessage({ id, matches: matchTemplate(image, template, opts) });
  } catch (err) {
    // A failure here must not leave the caller waiting forever; it falls back to
    // matching on the main thread, which is slow but correct.
    ctx.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};

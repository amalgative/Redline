/**
 * Decoded-image cache for image markups. Data-URL `src` → a decoded
 * HTMLImageElement, so the renderer can draw synchronously once it's ready.
 * Decoding is async; the renderer draws a placeholder until then and repaints
 * when {@link onImageLoaded} fires.
 */
const cache = new Map<string, HTMLImageElement>();
const pending = new Set<string>();
const listeners = new Set<() => void>();

/** The decoded image for `src`, or null if it isn't ready yet (kicks off a
 *  decode on first request; listeners fire when it finishes). */
export function imageFor(src: string): HTMLImageElement | null {
  const hit = cache.get(src);
  if (hit) return hit;
  if (!pending.has(src)) {
    pending.add(src);
    const img = new Image();
    img.onload = () => {
      cache.set(src, img);
      pending.delete(src);
      listeners.forEach((l) => l());
    };
    img.onerror = () => pending.delete(src);
    img.src = src;
  }
  return null;
}

/** Subscribe to "an image finished decoding" so a canvas can repaint. */
export function onImageLoaded(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * Theme-driven colors/sizes used by the Canvas 2D markup renderer (which can't
 * read CSS variables in its hot path). The app sets these when the theme changes.
 */
let selectionColor = "#10b981";
let gripColor = "#10b981";
let gripSize = 4;

export function setSelectionColor(color: string): void {
  selectionColor = color;
}
export function getSelectionColor(): string {
  return selectionColor;
}

/** Grab-point (grip) outline color + half-size in screen px (hollow inside). */
export function setGrip(color: string, size: number): void {
  gripColor = color;
  gripSize = size;
}
export function getGripColor(): string {
  return gripColor;
}
export function getGripSize(): number {
  return gripSize;
}

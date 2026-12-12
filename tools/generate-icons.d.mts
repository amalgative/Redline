/** Types for `generate-icons.mjs`, so `src/appIcons.test.ts` checks the generator's OWN rule. */
export const SMALL_MARK_MAX_PX: number;
export function markFor(px: number): "full" | "small";
/** The pixel size an `.icns` chunk type holds, or null for a chunk that is not an image. */
export function icnsPixels(type: string): number | null;

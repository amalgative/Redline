export type BookletBinding = "left" | "right";

export interface BookletSheetPair {
  sheetIndex: number;
  side: "front" | "back";
  /** 0-based page index placed on the left half, or `null` for a padded blank page. */
  leftPage: number | null;
  /** 0-based page index placed on the right half, or `null` for a padded blank page. */
  rightPage: number | null;
}

/**
 * Plan 2-up saddle-stitch booklet signatures for `pageCount` source pages.
 * Pads up to the next multiple of 4 (`null` = blank) and mirrors ordering for
 * right-edge (RTL) binding.
 */
export function planBookletSignatures(
  pageCount: number,
  binding: BookletBinding = "left",
): BookletSheetPair[] {
  const n = Math.max(0, Math.floor(pageCount));
  if (n === 0) return [];
  const totalSlots = Math.ceil(n / 4) * 4;
  const slot = (i: number): number | null => (i < n ? i : null);
  const sheetCount = totalSlots / 4;
  const pairs: BookletSheetPair[] = [];

  for (let s = 0; s < sheetCount; s++) {
    const outerLast = totalSlots - 1 - s * 2;
    const outerFirst = s * 2;
    const innerFirst = outerFirst + 1;
    const innerLast = outerLast - 1;

    if (binding === "left") {
      pairs.push({
        sheetIndex: s,
        side: "front",
        leftPage: slot(outerLast),
        rightPage: slot(outerFirst),
      });
      pairs.push({
        sheetIndex: s,
        side: "back",
        leftPage: slot(innerFirst),
        rightPage: slot(innerLast),
      });
    } else {
      pairs.push({
        sheetIndex: s,
        side: "front",
        leftPage: slot(outerFirst),
        rightPage: slot(outerLast),
      });
      pairs.push({
        sheetIndex: s,
        side: "back",
        leftPage: slot(innerLast),
        rightPage: slot(innerFirst),
      });
    }
  }
  return pairs;
}

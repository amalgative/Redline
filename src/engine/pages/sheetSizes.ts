/**
 * Standard sheet sizes — the ONE list.
 *
 * ⚠⚠ **This existed twice, in two shapes, and the two had diverged.**
 * `export/newPdf.ts`'s `PAGE_TEMPLATES` is `{id, label, width, height}` and
 * `print/job.ts`'s `MEDIA` is `{name, widthPt, heightPt}`, so a grep for either
 * name never finds the other — rule 7 exactly, and the same class as the
 * `LINE_STYLES` sweep that turned out to be six places in four shapes.
 *
 * What the divergence cost, measured before this file existed:
 *
 * - **ARCH A, ARCH B and ANSI E** could be authored in New PDF and then could
 *   not be chosen as print media. ARCH B is an ordinary check-print size, so
 *   this is not a theoretical gap.
 * - **A1 and A0** could be printed to but not created.
 *
 * ⚠ Where the two overlapped the numbers agreed, which is the luckier half: a
 * divergence in the SIZES would have printed drawings at the wrong scale and
 * nothing would have reported it.
 *
 * Both lists now derive from here, and Page Setup is the third consumer rather
 * than a third copy. ⚠ Adding a size means adding it once, in this file.
 */

/** Points per inch. */
export const IN = 72;
/** Points per millimetre. */
export const MM = 72 / 25.4;

export interface SheetSize {
  /** Stable key, e.g. "arch-d". */
  id: string;
  /** Short display name, e.g. "ARCH D" — what a print dialog lists. */
  name: string;
  /**
   * Full label stating the size in its own units, e.g. `ARCH D — 24 × 36"`.
   *
   * ⚠ The dimensions appear here AND in `width`/`height`, deliberately.
   * `newPdf.test.ts` parses this label and checks it against the numbers, so the
   * prose and the constant are each other's oracle — a typo in either fails.
   * That is B3's "label as oracle" and it is why the redundancy is kept.
   */
  label: string;
  /** Portrait width in points (the SHORTER side). */
  width: number;
  /** Portrait height in points (the LONGER side). */
  height: number;
}

/**
 * Office → ISO → ARCH → ANSI. ⚠ Letter stays FIRST: `print/job.ts` exports
 * `LETTER = MEDIA[0]` as the fallback media.
 */
export const SHEET_SIZES: readonly SheetSize[] = [
  { id: "letter", name: "Letter", label: 'Letter — 8.5 × 11"', width: 8.5 * IN, height: 11 * IN },
  { id: "legal", name: "Legal", label: 'Legal — 8.5 × 14"', width: 8.5 * IN, height: 14 * IN },
  { id: "tabloid", name: "Tabloid", label: 'Tabloid / Ledger — 11 × 17"', width: 11 * IN, height: 17 * IN },
  { id: "a4", name: "A4", label: "A4 — 210 × 297 mm", width: 210 * MM, height: 297 * MM },
  { id: "a3", name: "A3", label: "A3 — 297 × 420 mm", width: 297 * MM, height: 420 * MM },
  // ⚠ A1/A0 were print-only. Expressed in mm like their siblings rather than as
  // the rounded point values `MEDIA` carried, so the whole ISO run is derived
  // the same way and the label oracle can check them.
  { id: "a1", name: "A1", label: "A1 — 594 × 841 mm", width: 594 * MM, height: 841 * MM },
  { id: "a0", name: "A0", label: "A0 — 841 × 1189 mm", width: 841 * MM, height: 1189 * MM },
  // ⚠ ARCH A/B were New-PDF-only.
  { id: "arch-a", name: "ARCH A", label: 'ARCH A — 9 × 12"', width: 9 * IN, height: 12 * IN },
  { id: "arch-b", name: "ARCH B", label: 'ARCH B — 12 × 18"', width: 12 * IN, height: 18 * IN },
  { id: "arch-c", name: "ARCH C", label: 'ARCH C — 18 × 24"', width: 18 * IN, height: 24 * IN },
  { id: "arch-d", name: "ARCH D", label: 'ARCH D — 24 × 36"', width: 24 * IN, height: 36 * IN },
  { id: "arch-e", name: "ARCH E", label: 'ARCH E — 36 × 48"', width: 36 * IN, height: 48 * IN },
  { id: "ansi-d", name: "ANSI D", label: 'ANSI D — 22 × 34"', width: 22 * IN, height: 34 * IN },
  // ⚠ ANSI E was New-PDF-only.
  { id: "ansi-e", name: "ANSI E", label: 'ANSI E — 34 × 44"', width: 34 * IN, height: 44 * IN },
];

export const sheetSizeById = (id: string): SheetSize | undefined =>
  SHEET_SIZES.find((s) => s.id === id);

/**
 * The closest standard size to a page, or null if nothing is within `tolPt`.
 *
 * ⚠ Orientation-insensitive: a landscape ARCH D is an ARCH D. Compared on the
 * sorted pair so a 2592 × 1728 sheet is not reported as "no standard size".
 */
export function matchSheetSize(
  widthPt: number,
  heightPt: number,
  tolPt = 2,
): SheetSize | null {
  const a = Math.min(widthPt, heightPt);
  const b = Math.max(widthPt, heightPt);
  let best: SheetSize | null = null;
  let bestErr = Infinity;
  for (const s of SHEET_SIZES) {
    const err = Math.abs(s.width - a) + Math.abs(s.height - b);
    if (err < bestErr) {
      bestErr = err;
      best = s;
    }
  }
  return best && bestErr <= tolPt * 2 ? best : null;
}

/** A size in points as a readable string, in the units it is closest to round in. */
export function describeSize(widthPt: number, heightPt: number): string {
  const match = matchSheetSize(widthPt, heightPt);
  const inches = `${round2(widthPt / IN)} × ${round2(heightPt / IN)}"`;
  return match ? `${match.name} — ${inches}` : inches;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

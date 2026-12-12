/**
 * The one owner of a bookmark colour's two representations (§1516).
 *
 * Our model holds `#rrggbb`; PDF 32000-1 §12.3.3's outline-item `/C` is three
 * components in 0..1; pdf.js hands `/C` back as 0..255 bytes. Three encodings
 * of one value, and a round trip crosses all three.
 *
 * ⚠⚠ **They live together because the round trip is the requirement.** When
 * the writer's hex→components and the reader's components→hex sat in
 * `exportPdf.ts` and `PdfJsRenderer.ts` respectively, neither could be tested
 * against the other — and the reader's half was inside a method that needs a
 * pdf.js worker to reach at all. `outlineColor.test.ts` asserts they are
 * inverses, which is the property a save-then-open actually depends on.
 *
 * ⚠ Both directions return `null` / `undefined` rather than a black default.
 * An absent `/C` means *"the viewer's default"*, which is not black: writing
 * `[0 0 0]` onto every bookmark would repaint the outline of any document that
 * never had colours, on an ordinary Save.
 */

/** `#rrggbb` → PDF's three 0..1 components, or null if there is no usable colour. */
export function hexToComponents(hex?: string): [number, number, number] | null {
  if (!hex) return null;
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  // ⚠ Rounded to 4 places: full precision writes 17 digits into the file for a
  // value no reader can tell apart.
  const c = (v: number) => Math.round((v / 255) * 10000) / 10000;
  return [c((n >> 16) & 255), c((n >> 8) & 255), c(n & 255)];
}

/**
 * pdf.js's `/C` (three 0..255 components) → `#rrggbb`.
 *
 * ⚠⚠ Black reads back as **undefined**. pdf.js defaults a missing `/C` to
 * black in some builds, so an explicit black is indistinguishable from absent
 * here. Treating it as absent loses a deliberate black; the reverse would paint
 * a colour onto every bookmark in every document this app opens, so this is the
 * conservative direction rather than the lossless one.
 */
export function componentsToHex(c?: Uint8ClampedArray | number[] | null): string | undefined {
  if (!c || c.length < 3) return undefined;
  const [r, g, b] = [c[0], c[1], c[2]];
  if (r === 0 && g === 0 && b === 0) return undefined;
  return `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}

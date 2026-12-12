/**
 * SPIKE (Edit page text, 0.8.0 B) — a font's `/ToUnicode` CMap, both directions.
 *
 * `docs/NEXT_THREE.md` §3 names this as step 2 of content editing and the reason
 * the first attempt stopped: CAD sheets are subset-embedded TrueType with arbitrary
 * per-subset codes, so the bytes in a content stream are not text until this map
 * is read — and a replacement cannot be WRITTEN until it is read backwards.
 *
 * ⚠⚠ The reverse direction answers "is there a code for this character in this
 * font?" and the answer for a character the map does not list is ABSENT, never a
 * guess. A subset contains only the glyphs its producer used; writing a code that
 * maps to nothing draws a missing glyph, or a different one.
 */

export interface ToUnicodeMap {
  /** Byte length of each code, from `begincodespacerange` (1 when absent). */
  codeBytes: number;
  /** code → Unicode text (usually one character, sometimes a ligature). */
  toText: Map<number, string>;
  /** Unicode text → code, for characters that map to exactly one code or the first seen. */
  toCode: Map<string, number>;
}

const hexBytes = (h: string) => h.replace(/\s+/g, "");
const hexToNumber = (h: string) => parseInt(hexBytes(h) || "0", 16);
function hexToText(h: string): string {
  const s = hexBytes(h);
  let out = "";
  for (let i = 0; i + 3 < s.length + 0; i += 4) out += String.fromCharCode(parseInt(s.slice(i, i + 4), 16));
  // A single-byte destination (rare, non-conforming) — read as Latin-1.
  if (!out && s.length === 2) out = String.fromCharCode(parseInt(s, 16));
  return out;
}

/**
 * Parse a CMap program's text. Understands `begincodespacerange`, `beginbfchar` and
 * `beginbfrange` (both the incrementing and the array forms); ignores the rest.
 */
export function parseToUnicode(text: string): ToUnicodeMap {
  const toText = new Map<number, string>();
  let codeBytes = 1;
  const space = /begincodespacerange([\s\S]*?)endcodespacerange/g;
  for (let m; (m = space.exec(text)); ) {
    const first = /<([0-9A-Fa-f\s]+)>/.exec(m[1]);
    if (first) codeBytes = Math.max(1, Math.ceil(hexBytes(first[1]).length / 2));
  }
  const chars = /beginbfchar([\s\S]*?)endbfchar/g;
  for (let m; (m = chars.exec(text)); ) {
    const pairs = /<([0-9A-Fa-f\s]*)>\s*<([0-9A-Fa-f\s]*)>/g;
    for (let p; (p = pairs.exec(m[1])); ) toText.set(hexToNumber(p[1]), hexToText(p[2]));
  }
  const ranges = /beginbfrange([\s\S]*?)endbfrange/g;
  for (let m; (m = ranges.exec(text)); ) {
    const body = m[1];
    const entry = /<([0-9A-Fa-f\s]*)>\s*<([0-9A-Fa-f\s]*)>\s*(?:<([0-9A-Fa-f\s]*)>|\[([^\]]*)\])/g;
    for (let e; (e = entry.exec(body)); ) {
      const lo = hexToNumber(e[1]);
      const hi = hexToNumber(e[2]);
      if (hi < lo || hi - lo > 0xffff) continue;
      if (e[3] !== undefined) {
        const base = hexToText(e[3]);
        const head = base.slice(0, -1);
        const last = base.charCodeAt(base.length - 1);
        for (let c = lo; c <= hi; c++) toText.set(c, head + String.fromCharCode(last + (c - lo)));
      } else {
        const items = [...(e[4] ?? "").matchAll(/<([0-9A-Fa-f\s]*)>/g)].map((x) => hexToText(x[1]));
        items.forEach((t, i) => lo + i <= hi && toText.set(lo + i, t));
      }
    }
  }
  const toCode = new Map<string, number>();
  for (const [code, t] of toText) if (!toCode.has(t)) toCode.set(t, code);
  return { codeBytes, toText, toCode };
}

/**
 * Split a show-string's bytes into codes of the map's width.
 *
 * ⚠⚠⚠ **IT DISCARDS A TRAILING PARTIAL CODE, AND A CALLER THAT DOES NOT ASK
 * CANNOT TELL.** The dropped byte never becomes a code, so `codes.length` and anything
 * derived from it agree perfectly while a character has already gone — which is why
 * the census could lose characters silently and why the FHES Block A dump, on its
 * first run, reported the defect it had been handed as something else
 * (`docs/FHES_BLOCK_A.md` §1(B)).
 * ▶ **Every caller that DECIDES anything must know whether the string divided.**
 * ✅ **The EDIT path already did, and not here — measured 2026-09-17, after this
 * comment first claimed otherwise.** `redaction/textWalker.ts` (its `unmeasurable` reason on the show) refuses such a
 * string outright ("a 2-byte-code string has 3 bytes, so its codes cannot be split"),
 * for the same reason and since redaction; `pageTextRuns` and `replaceTextRun` both
 * walk through it, so neither can reach a short decode. ⚠ Its refusal is PAGE-wide,
 * not run-wide: one malformed string makes a whole sheet uneditable.
 * ⚠⚠ **`textCensus.ts` does NOT use the walker** — it decodes these bytes directly —
 * so it WAS losing characters silently, and `partialCodeBytes` is what it now asks.
 */
export function codesOf(bytes: readonly number[], codeBytes: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + codeBytes <= bytes.length; i += codeBytes) {
    let c = 0;
    for (let k = 0; k < codeBytes; k++) c = (c << 8) | bytes[i + k];
    out.push(c);
  }
  return out;
}

/**
 * Bytes left over after the last whole code — 0 when the string divides evenly.
 * ⚠ Non-zero means the producer wrote a string that ends mid-character. §45.1 refuses
 * such a run rather than editing it, because rewriting it would drop that byte from
 * the drawing, and the run reads as consistent while it happens.
 */
export function partialCodeBytes(bytes: readonly number[] | Uint8Array, codeBytes: number): number {
  return codeBytes <= 1 ? 0 : bytes.length % codeBytes;
}

/**
 * ⚠⚠ Encode `text` into this font's codes — or report the characters it has no code
 * for. Never a partial result: a replacement with one missing character is refused
 * whole, naming the character.
 */
export function encodeText(map: ToUnicodeMap, text: string): { ok: true; bytes: number[] } | { ok: false; missing: string[] } {
  const bytes: number[] = [];
  const missing = new Set<string>();
  for (const ch of text) {
    const code = map.toCode.get(ch);
    if (code === undefined) {
      missing.add(ch);
      continue;
    }
    for (let k = map.codeBytes - 1; k >= 0; k--) bytes.push((code >> (8 * k)) & 0xff);
  }
  return missing.size ? { ok: false, missing: [...missing] } : { ok: true, bytes };
}

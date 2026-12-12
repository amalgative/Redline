import { test } from "node:test";
import assert from "node:assert/strict";
import { LABEL_STYLES, buildLabel, formatLabelNumber, type LabelStyle } from "./labelScheme.ts";

/**
 * Page-label numbering — **checked against independent INVERSES**, not against a
 * table of expected strings.
 *
 * ## The oracle
 *
 * A table (`assert.equal(formatLabelNumber(4, "roman-upper"), "IV")`) proves the
 * four cases its author typed. The interesting failures in Roman and
 * spreadsheet-alpha numbering are all at boundaries nobody types out: 39/40,
 * 899/900, 26/27, 702/703. So instead each formatter is swept over its whole
 * working range and fed to a PARSER WRITTEN BACKWARDS from the spec — Roman
 * numerals decoded by the subtractive rule, alpha decoded as bijective base-26.
 * Round-tripping every value asks "is this reversible and unique", which is what
 * a page label actually has to be.
 *
 * ⚠ The parsers below are deliberately NOT the module's own algorithm run in
 * reverse; that would make the pair agree on a shared misunderstanding. They are
 * written from the definitions.
 */

/** Decode a Roman numeral by the subtractive rule. Independent of `toRoman`. */
function fromRoman(s: string): number {
  const V: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const cur = V[s[i]];
    const next = V[s[i + 1]] ?? 0;
    total += cur < next ? -cur : cur;
  }
  return total;
}

/** Decode bijective base-26 (A=1 … Z=26, AA=27). Independent of `toAlpha`. */
function fromAlpha(s: string): number {
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

test("⚠⚠ ROMAN ROUND-TRIP over 1…3999 — every label decodes back to its own number", () => {
  for (let n = 1; n <= 3999; n++) {
    const s = formatLabelNumber(n, "roman-upper");
    assert.equal(fromRoman(s), n, `${n} formatted as "${s}", which decodes to ${fromRoman(s)}`);
  }
});

test("⚠⚠ Roman uses the SUBTRACTIVE forms — no IIII, VIIII or XXXX at any value", () => {
  // The boundaries a hand-written table never reaches. `IIII` decodes to 4 just
  // fine, so the round-trip above cannot catch a non-canonical formatter — this
  // is the assertion that does.
  const banned = /IIII|VIIII|XXXX|LXXXX|CCCC|DCCCC/;
  for (let n = 1; n <= 3999; n++) {
    const s = formatLabelNumber(n, "roman-upper");
    assert.ok(!banned.test(s), `${n} formatted non-canonically as "${s}"`);
  }
  // And the specific subtractive pairs, since they are the rule being asserted.
  for (const [n, want] of [[4, "IV"], [9, "IX"], [40, "XL"], [90, "XC"], [400, "CD"], [900, "CM"]] as const) {
    assert.equal(formatLabelNumber(n, "roman-upper"), want);
  }
});

test("⚠⚠ ALPHA ROUND-TRIP over 1…5000 — bijective base-26, which is NOT base-26", () => {
  // The classic bug: treating it as ordinary base-26 gives a "Z → BA" jump or an
  // empty digit at 26. Sweeping across every carry boundary is the only way to
  // see it; 26/27, 52/53, 702/703 are where it breaks.
  for (let n = 1; n <= 5000; n++) {
    const s = formatLabelNumber(n, "alpha-upper");
    assert.match(s, /^[A-Z]+$/, `${n} produced "${s}"`);
    assert.equal(fromAlpha(s), n, `${n} formatted as "${s}", which decodes to ${fromAlpha(s)}`);
  }
  for (const [n, want] of [[1, "A"], [26, "Z"], [27, "AA"], [52, "AZ"], [53, "BA"], [702, "ZZ"], [703, "AAA"]] as const) {
    assert.equal(formatLabelNumber(n, "alpha-upper"), want, `the ${n} boundary`);
  }
});

test("⚠⚠ every styled label in a run is UNIQUE — a duplicate page label is unusable", () => {
  // Uniqueness is the property a page label exists for. Injectivity over a long
  // run is a stronger statement than any set of examples.
  for (const style of ["decimal", "roman-upper", "roman-lower", "alpha-upper", "alpha-lower"] as const) {
    const seen = new Set<string>();
    for (let n = 1; n <= 2000; n++) {
      const s = formatLabelNumber(n, style);
      assert.ok(!seen.has(s), `${style} produced "${s}" twice (at ${n})`);
      seen.add(s);
    }
  }
});

test("⚠ the lower-case styles are exactly their upper-case twins, lowered", () => {
  for (let n = 1; n <= 1500; n++) {
    assert.equal(formatLabelNumber(n, "roman-lower"), formatLabelNumber(n, "roman-upper").toLowerCase());
    assert.equal(formatLabelNumber(n, "alpha-lower"), formatLabelNumber(n, "alpha-upper").toLowerCase());
  }
});

test('⚠ "none" yields the empty string at every n — the prefix carries the whole label', () => {
  for (const n of [-5, 0, 1, 27, 3999]) assert.equal(formatLabelNumber(n, "none"), "");
  assert.equal(buildLabel("Cover", "none", 1, 0), "Cover", "prefix only");
});

test("⚠⚠ zero and negatives degrade to the plain number rather than producing an empty label", () => {
  // `toRoman`/`toAlpha` both guard `n <= 0` by returning `String(n)`. An empty
  // string here would silently give several pages the SAME (blank) label, which
  // is the one outcome a numbering scheme must never produce.
  for (const style of ["roman-upper", "roman-lower", "alpha-upper", "alpha-lower"] as const) {
    for (const n of [0, -1, -42]) {
      const s = formatLabelNumber(n, style);
      assert.ok(s.length > 0, `${style} at ${n} produced an empty label`);
      assert.equal(s, String(n), `${style} at ${n} should fall back to the raw number`);
    }
  }
});

test("⚠⚠ LABEL_STYLES offers EVERY LabelStyle — a style missing from the dropdown is unreachable", () => {
  // The allow-list-as-claim shape: the union is the truth, the array is the UI.
  // A style added to one and not the other is invisible rather than broken, and
  // this repo has found eight of twelve such lists wrong.
  const ALL: LabelStyle[] = ["decimal", "roman-lower", "roman-upper", "alpha-lower", "alpha-upper", "none"];
  const offered = LABEL_STYLES.map((s) => s.value);
  assert.deepEqual([...offered].sort(), [...ALL].sort(), "LABEL_STYLES and the LabelStyle union have diverged");
  assert.equal(new Set(offered).size, offered.length, "a style is listed twice");
  for (const s of LABEL_STYLES) assert.ok(s.label.length > 0, `${s.value} has no display label`);
  // Every offered style must actually format something (or deliberately nothing).
  for (const s of offered) assert.equal(typeof formatLabelNumber(3, s), "string");
});

test("⚠⚠ buildLabel walks the run from `start` — off-by-one here renumbers a whole document", () => {
  for (const style of ["decimal", "roman-upper", "alpha-upper"] as const) {
    for (const start of [1, 5, 26, 100]) {
      for (let k = 0; k < 30; k++) {
        assert.equal(
          buildLabel("A-", style, start, k),
          `A-${formatLabelNumber(start + k, style)}`,
          `${style} start=${start} k=${k}`,
        );
      }
    }
  }
  // k is 0-based: the FIRST page of a run carries `start` itself, not start+1.
  assert.equal(buildLabel("", "decimal", 7, 0), "7");
  assert.equal(buildLabel("", "decimal", 7, 1), "8");
});

test("⚠ the prefix is preserved verbatim — it is user text, not a format string", () => {
  for (const prefix of ["", "A-", "Sheet ", "1/2", "%s", "{n}", "  ", "Ω–"]) {
    assert.equal(buildLabel(prefix, "decimal", 3, 0), `${prefix}3`, `prefix "${prefix}" was altered`);
  }
});

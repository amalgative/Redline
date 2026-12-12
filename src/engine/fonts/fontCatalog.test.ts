import test from "node:test";
import assert from "node:assert/strict";
import { faceFor, familiesOf, filterFamilies, isPrivateFamily, parseStyleName, styleToggles, type CatalogFace } from "./fontCatalog.ts";

/** `spec.md` §62.1-§62.2 — families, styles, and the face that draws each. */

const F = (family: string, weight: number, italic = false, ps = `${family}-${weight}${italic ? "i" : ""}`): CatalogFace => ({
  family,
  weight,
  italic,
  postScriptName: ps,
});

const MAC = [
  F("Zapfino", 400),
  F("Arial", 400),
  F("Arial", 700),
  F("Arial", 400, true),
  F("Arial", 700, true),
  F("Avenir Next", 300),
  F("Avenir Next", 500),
  F("Avenir Next", 600),
  F("Avenir Next", 800),
  F("Helvetica", 400),
  F("Helvetica", 700),
  F("Apple Chancery", 400, false),
  F("Didot", 400),
  F("Didot", 400, true),
];

test("one row per family, installed defaults first in their old order, then alphabetical", () => {
  const names = familiesOf(MAC).map((f) => f.name);
  assert.deepEqual(names, ["Helvetica", "Arial", "Apple Chancery", "Avenir Next", "Didot", "Zapfino"]);
  assert.equal(familiesOf([F("arial", 400), F("Arial ", 700)]).length, 1, "case and edge spaces do not make two families");
});

test("⚠⚠ each family says which styles it REALLY has — the toggles' only source", () => {
  const by = Object.fromEntries(familiesOf(MAC).map((f) => [f.name, f]));
  assert.deepEqual([by.Arial.hasBold, by.Arial.hasItalic, by.Arial.hasBoldItalic], [true, true, true]);
  assert.deepEqual([by.Helvetica.hasBold, by.Helvetica.hasItalic, by.Helvetica.hasBoldItalic], [true, false, false]);
  assert.deepEqual([by.Didot.hasBold, by.Didot.hasItalic], [false, true], "an italic without a bold");
  assert.deepEqual([by.Zapfino.hasBold, by.Zapfino.hasItalic], [false, false], "a single face: both toggles off");
  assert.equal(by["Avenir Next"].hasBold, true, "600 and 800 are bold");
  const bodoni = familiesOf([F("Bodoni", 400), F("Bodoni", 700, true)])[0];
  assert.deepEqual([bodoni.hasItalic, bodoni.hasBoldItalic], [false, true], "a BOLD italic is not an italic toggle");
});

test("⚠⚠ faceFor returns NULL for a style the family lacks — never the regular face", () => {
  assert.equal(faceFor(MAC, "Helvetica", false, true), null, "no Helvetica italic here");
  assert.equal(faceFor(MAC, "Zapfino", true, false), null, "no bold Zapfino");
  assert.equal(faceFor(MAC, "Not Installed", false, false), null);
});

test("within a class, the weight nearest 400 or 700 wins, lighter on a tie", () => {
  assert.equal(faceFor(MAC, "Arial", true, true)?.weight, 700);
  assert.equal(faceFor(MAC, "avenir next", false, false)?.weight, 300, "300 and 500 tie at 100 from 400 — lighter wins");
  assert.equal(faceFor(MAC, "Avenir Next", true, false)?.weight, 600, "600 and 800 tie at 100 from 700 — lighter wins");
  assert.equal(faceFor([F("X", 900), F("X", 650)], "X", true, false)?.weight, 650);
  // ⚠ Order reversed on purpose: the lighter face must win the tie wherever it sits.
  assert.equal(faceFor([F("Y", 500), F("Y", 300)], "Y", false, false)?.weight, 300, "lighter wins even when listed second");
});

test("the filter needs every typed word, in any order and case", () => {
  const fams = familiesOf(MAC);
  assert.deepEqual(filterFamilies(fams, "next av").map((f) => f.name), ["Avenir Next"]);
  assert.deepEqual(filterFamilies(fams, "  ").length, fams.length, "an empty query filters nothing");
  assert.deepEqual(filterFamilies(fams, "a").map((f) => f.name), ["Helvetica", "Arial", "Apple Chancery", "Avenir Next", "Zapfino"], "Helvetica ends in a; Didot has none");
});

test("Local Font Access style names become weights — longest names first", () => {
  const cases: [string, number, boolean][] = [
    ["Regular", 400, false],
    ["Bold", 700, false],
    ["Bold Italic", 700, true],
    ["SemiBold", 600, false],
    ["Demi Bold Oblique", 600, true],
    ["ExtraLight", 200, false],
    ["Ultra-Bold", 800, false],
    ["Light Italic", 300, true],
    ["Condensed Black", 900, false],
    ["Medium", 500, false],
    ["Thin", 100, false],
  ];
  for (const [s, weight, italic] of cases) assert.deepEqual(parseStyleName(s), { weight, italic }, s);
});

test("⚠⚠ the toggles follow the family — and one that is ON can always be turned off", () => {
  const fams = familiesOf([...MAC, F("Bodoni", 400), F("Bodoni", 700, true)]);
  assert.deepEqual(styleToggles(fams, "Zapfino", false, false), { bold: false, italic: false }, "a single face");
  assert.deepEqual(styleToggles(fams, "Helvetica", false, false), { bold: true, italic: false });
  assert.deepEqual(styleToggles(fams, "Didot", false, true), { bold: false, italic: true }, "italic on, no bold italic");
  assert.deepEqual(styleToggles(fams, "Bodoni", false, false), { bold: false, italic: false }, "bold italic exists, but neither alone");
  assert.deepEqual(styleToggles(fams, "Bodoni", true, false), { bold: true, italic: true }, "from bold, italic reaches the bold italic");
  assert.deepEqual(styleToggles(fams, "Zapfino", true, true), { bold: true, italic: true }, "⚠ ON toggles stay pressable, to turn them OFF");
});

test("with no list, or a family this computer lacks, nothing is known — both enabled", () => {
  assert.deepEqual(styleToggles(null, "Zapfino", false, false), { bold: true, italic: true });
  assert.deepEqual(styleToggles(familiesOf(MAC), "Gotham", false, false), { bold: true, italic: true });
});

test("⚠ weights OFF the CSS ladder — fontconfig on Fedora reports 596, 632, 707, 849 (Linux session, 2026-09-17)", () => {
  const odd = [F("Odd", 350), F("Odd", 596), F("Odd", 632), F("Odd", 707), F("Odd", 849)];
  assert.equal(faceFor(odd, "Odd", false, false)?.weight, 350, "regular: nearest 400 below the bold line — 350, not 596");
  assert.equal(faceFor(odd, "Odd", true, false)?.weight, 707, "bold: nearest 700 — 707");
  const fam = familiesOf(odd)[0];
  assert.equal(fam.hasBold, true, "632 and up count as bold");
  assert.equal(faceFor([F("Semi", 596)], "Semi", true, false), null, "⚠ 596 is BELOW the 600 line: not a bold face, so Bold stays unavailable");
  assert.equal(familiesOf([F("Semi", 596)])[0].hasBold, false);
});

test("§62.1: a family whose name starts with a dot is the OS's own and is not offered", () => {
  for (const f of [".SF NS", ".New York", ".LastResort", ".Apple Color Emoji UI"]) assert.equal(isPrivateFamily(f), true, f);
  for (const f of ["Helvetica", "New York", "Arial.Narrow", ""]) assert.equal(isPrivateFamily(f), false, `${f} — only a LEADING dot marks it`);
});

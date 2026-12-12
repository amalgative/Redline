import test from "node:test";
import assert from "node:assert/strict";
import { summarizeFontFallbacks } from "./fontFallbackSummary.ts";
import type { FontFallback } from "./prepareFace.ts";

const fb = (family: string, reason: FontFallback["reason"]): FontFallback => ({ family, bold: false, italic: false, reason });

test("⚠ nothing fell back → null, never '0 fonts'", () => {
  assert.equal(summarizeFontFallbacks([]), null);
});

test("one family names itself and why", () => {
  assert.equal(
    summarizeFontFallbacks([fb("Gotham", "restricted")]),
    "text in Gotham (its license does not allow embedding) was saved in a standard PDF font instead",
  );
});

test("⚠⚠ families are grouped by WHY, licence first, and each named once", () => {
  assert.equal(
    summarizeFontFallbacks([
      fb("Futura PT", "not-installed"),
      fb("Gotham", "restricted"),
      fb("gotham", "restricted"),
      fb("Gotham ", "restricted"),
      fb("Proxima Nova", "restricted"),
      fb("Futura PT", "not-installed"),
    ]),
    "text in Gotham and Proxima Nova (their license does not allow embedding) and Futura PT (not installed on this computer) was saved in a standard PDF font instead",
  );
});

test("three reasons read as a list", () => {
  const s = summarizeFontFallbacks([fb("A", "unreadable"), fb("B", "not-installed"), fb("C", "restricted")])!;
  assert.match(s, /^text in C \(its license[^)]*\), B \(not installed[^)]*\) and A \(the font file could not be read\) was saved/);
});

test("⚠⚠ borrowed characters name the font that lacked them and the font that drew them", () => {
  const b = (family: string, chars: string, from?: string): FontFallback => ({
    family, bold: false, italic: false, reason: from ? "borrowed" : "no-glyph", chars, ...(from ? { from } : {}),
  });
  assert.equal(
    summarizeFontFallbacks([b("Helvetica Neue", "→", "Arial Unicode MS"), b("Helvetica Neue", "→Ω", "Arial Unicode MS")]),
    "Helvetica Neue has no →Ω, so they were drawn in Arial Unicode MS",
    "merged across reports, each character once",
  );
  assert.equal(
    summarizeFontFallbacks([b("Menlo", "☃")]),
    "none of the fonts Redline borrows from has ☃ (used in Menlo text), so it could not be drawn",
  );
  assert.equal(
    summarizeFontFallbacks([fb("Gotham", "restricted"), b("Avenir", "→", "Arial")]),
    "text in Gotham (its license does not allow embedding) was saved in a standard PDF font instead; Avenir has no →, so it was drawn in Arial",
  );
});

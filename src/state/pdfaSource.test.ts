import test from "node:test";
import assert from "node:assert/strict";
import { pdfaSourceFrom, type SourceFace } from "./fontStore.ts";
import { parseFontName } from "../engine/pdfa/pdfaFonts.ts";

const F = (family: string, postScriptName: string, weight = 400, italic = false): SourceFace => ({ family, postScriptName, weight, italic, handle: postScriptName });
const FACES = [F("Arial", "ArialMT"), F("Arial", "Arial-BoldMT", 700), F("Liberation Sans", "LiberationSans"), F("Menlo", "Menlo-Regular")];
const src = pdfaSourceFrom(FACES, async (f) => ({ bytes: new Uint8Array([1]), postScriptName: f.postScriptName }));

test("⚠ exact: by PostScript name first, then by family and style — and null when neither", async () => {
  assert.equal((await src.exact(parseFontName("/Arial-BoldMT")))?.postScriptName, "Arial-BoldMT");
  assert.equal((await src.exact(parseFontName("/Arial,Bold")))?.postScriptName, "Arial-BoldMT", "Word's spelling, by family and style");
  assert.equal(await src.exact(parseFontName("/Helvetica")), null, "Helvetica is not installed here");
  assert.equal(await src.exact(parseFontName("/Arial-ItalicMT")), null, "⚠ no italic Arial: null, never the regular face");
});

test("⚠⚠ lookalikes are only families that are INSTALLED, in the table's order", () => {
  assert.deepEqual(src.lookalikes(parseFontName("/Helvetica-Bold")), ["Arial", "Liberation Sans"]);
  assert.deepEqual(src.lookalikes(parseFontName("/Times-Roman")), [], "no Times lookalike installed: an empty offer, which becomes a refusal");
  assert.deepEqual(src.lookalikes(parseFontName("/Zapfino")), []);
});

test("⚠ face: a lookalike family WITHOUT the style gives null — never its regular weight for a bold", async () => {
  assert.equal(await src.face("Liberation Sans", true, false), null);
  assert.equal((await src.face("Liberation Sans", false, false))?.postScriptName, "LiberationSans");
});

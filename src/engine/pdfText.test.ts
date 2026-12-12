import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { pdfAscii, pdfText, pdfUri, readPdfText } from "./pdfText.ts";
import { HARD_TEXT as HARD } from "./testing/hardText.ts";

/**
 * `pdfText.ts` — text into a PDF and back out. The defect it closes is measured in its
 * header; these are the helper's own rules. The real writers are driven in
 * `export/pdfTextRoundTrip.test.ts`.
 */

/** Through a real save and a real parse — the only round trip that proves anything. */
async function throughAFile(values: (PDFString | PDFHexString)[]): Promise<(string | null)[]> {
  const doc = await PDFDocument.create();
  doc.addPage([100, 100]);
  const holder = doc.context.obj({}) as PDFDict;
  values.forEach((v, i) => holder.set(PDFName.of(`K${i}`), v));
  doc.catalog.set(PDFName.of("AmedTest"), doc.context.register(holder));
  const back = await PDFDocument.load(await doc.save({ useObjectStreams: false }), { updateMetadata: false });
  const dict = back.catalog.lookup(PDFName.of("AmedTest"), PDFDict);
  return values.map((_, i) => readPdfText(dict.get(PDFName.of(`K${i}`))));
}

test("⚠⚠⚠ every string survives a real save and a real parse EXACTLY — the helper", async () => {
  assert.deepEqual(await throughAFile(HARD.map(pdfText)), HARD);
});

test("⛔⛔ THE CONTROL: the bare idiom this replaces does NOT — it corrupts, and an unbalanced paren breaks the object", async () => {
  // eslint-disable-next-line no-restricted-syntax -- the defect, spelled on purpose
  const bare = (s: string) => (PDFString as unknown as { of(v: string): PDFString }).of(s);
  const survives: Record<string, boolean> = {};
  for (const s of HARD) {
    try {
      survives[s] = (await throughAFile([bare(s)]))[0] === s;
    } catch {
      survives[s] = false; // the object did not parse at all
    }
  }
  assert.equal(survives["plain ascii"], true, "plain ASCII always worked — which is why nothing noticed");
  for (const s of ["see (detail 4", "a) check this  b) and this", "back\\slash and C:\\drawings\\rev(3", "Verify wall Ω →", "Grundriß Erdgeschoß — 1:100", "日本語の注記"]) {
    assert.equal(survives[s], false, `${JSON.stringify(s)} is NOT preserved by PDFString.of — if this starts passing, pdf-lib changed and the helper may be redundant`);
  }
});

test("plain ASCII stays a LITERAL string — a file is no bigger and no less readable than before", () => {
  for (const s of ["plain ascii", "D:20261002120000Z", "0 0 0 rg /Helv 12 Tf", ""]) {
    const v = pdfText(s);
    assert.ok(v instanceof PDFString, s);
    assert.equal(v.asString(), s, "and with nothing to escape it is byte-for-byte what was written before");
  }
});

test("⚠ a literal's `\\`, `(`, `)` and line ends are ESCAPED; anything outside ASCII becomes UTF-16 hex", () => {
  assert.equal((pdfText("a) b\\c (d") as PDFString).asString(), "a\\) b\\\\c \\(d");
  assert.equal((pdfText("one\r\ntwo") as PDFString).asString(), "one\\r\\ntwo", "a raw CR LF in a literal is read back as ONE line feed");
  const hex = pdfText("Ω");
  assert.ok(hex instanceof PDFHexString);
  assert.equal(hex.asString().toUpperCase(), "FEFF03A9", "byte-order mark, then UTF-16BE");
});

test("⛔ pdfAscii REFUSES what it cannot carry — it never truncates to the low byte", () => {
  assert.throws(() => pdfAscii("https://example.com/Ω"), /not ASCII/);
  assert.equal(pdfAscii("D:2026(odd").asString(), "D:2026\\(odd", "…and still escapes");
});

test("a URI is ASCII: percent-encoded outside it, never double-encoded, parentheses escaped", async () => {
  const urls: [string, string][] = [
    ["https://example.com/plain?a=1&b=2#frag", "https://example.com/plain?a=1&b=2#frag"],
    ["https://en.wikipedia.org/wiki/Plan_(drawing", "https://en.wikipedia.org/wiki/Plan_(drawing"],
    ["https://example.com/Grundriß/日本", "https://example.com/Grundri%C3%9F/%E6%97%A5%E6%9C%AC"],
    ["https://example.com/already%20encoded/ß", "https://example.com/already%20encoded/%C3%9F"],
  ];
  const back = await throughAFile(urls.map(([u]) => pdfUri(u)));
  assert.deepEqual(back, urls.map(([, want]) => want));
});

test("⚠⚠ readPdfText reads BOTH kinds, and a literal's escapes — which `asString()` does not", () => {
  const literal = pdfText("see \\(detail 4") as PDFString;
  assert.equal(readPdfText(literal), "see \\(detail 4");
  assert.notEqual(literal.asString(), "see \\(detail 4", "the control: asString() is the RAW literal, escapes and all");
  assert.equal(readPdfText(PDFHexString.fromText("Ω →")), "Ω →");
  assert.equal(readPdfText(PDFName.of("NotAString")), null);
  assert.equal(readPdfText(undefined), null);
});

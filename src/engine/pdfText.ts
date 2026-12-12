import { PDFHexString, PDFString } from "pdf-lib";

/**
 * **Text going INTO a PDF, and coming back out — the one place either is done.**
 *
 * ## ⛔⛔⛔ WHY THIS EXISTS — `PDFString.of(userText)` WRITES A BROKEN FILE, AND DID FOR MONTHS
 *
 * pdf-lib's `PDFString.of(s)` does no encoding and no escaping: it writes `(` + one byte
 * per UTF-16 code unit, **truncated to its low byte** + `)`. Measured 2026-10-02 on a blank
 * page with one rectangle, exported as an annotation and read back by pdf-lib AND pdf.js:
 *
 *     comment "Verify wall Ω →"      reads back  "Verify wall © ™"
 *     comment "Grundriß — 1:100"     the dash reads back as U+0014
 *     comment "日本語の注記"           reads back  "å,žnè˘"
 *     comment "back\slash"           reads back  "backslash"
 *     comment "close) paren"         ⛔ the annotation object does NOT PARSE — it is gone
 *     comment "see (detail 4"        ⛔ the same
 *
 * The same for the author (`/T`), the subject, a reply, a bookmark title, a page label, a
 * form field's name and options, a file attachment's name, a 3D view's label. An em dash
 * and a list-style *"a) check this"* are both ordinary things to type in a comment.
 *
 * ⚠⚠ **NOTHING IN THIS REPO NOTICED, AND THE REASON IS THE ONE `/DA`'S NOTE ALREADY
 * RECORDS** (`pdfAnnots.ts`): every test wrote plain ASCII, and the app's own documents
 * travel as `.amed`, so its round trip never read the corrupt key. It was found by the
 * accessibility work, which reads `/Contents` to announce a markup — a second reader.
 *
 * ## The rule
 *
 * - **{@link pdfText}** for anything a person typed or will read. Plain ASCII becomes a
 *   literal string with `\`, `(`, `)` and line ends ESCAPED; anything else becomes a
 *   UTF-16BE hex string with a byte-order mark, which every reader understands.
 * - **{@link pdfAscii}** for the few keys that are byte strings and must NOT become
 *   UTF-16 — a URI, a `/DA` appearance string, a date. Escaped the same way; a character
 *   outside ASCII is refused loudly rather than truncated quietly.
 * - **{@link readPdfText}** to read either kind back. ⚠ `PDFString.asString()` returns the
 *   RAW literal — escapes unprocessed, bytes undecoded — so `see \(detail 4` comes back
 *   with its backslash. `decodeText()` is the one that reads a text string.
 *
 * ⚠ `sourceHygiene.test.ts` refuses a bare `PDFString.of(` anywhere else in `src/`.
 */

/** Printable ASCII and the three line characters — what a LITERAL string can carry exactly. */
const LITERAL_SAFE = /^[\x20-\x7e\n\r\t]*$/;

const ESCAPES: Record<string, string> = { "\\": "\\\\", "(": "\\(", ")": "\\)", "\n": "\\n", "\r": "\\r", "\t": "\\t" };

/**
 * ⚠ `\r` and `\n` are escaped, not written raw: inside a literal string a reader turns a
 * bare CR, or CR LF, into ONE line feed (PDF 32000-1 §7.3.4.2), so a Windows line end
 * would come back as a different string.
 */
const escapeLiteral = (s: string): string => s.replace(/[\\()\n\r\t]/g, (c) => ESCAPES[c]);

/** A PDF TEXT string for `s` — whatever it contains. */
export function pdfText(s: string): PDFString | PDFHexString {
  return LITERAL_SAFE.test(s) ? PDFString.of(escapeLiteral(s)) : PDFHexString.fromText(s);
}

/**
 * A PDF BYTE string for `s`, which must be ASCII — a URI, an appearance string, a date.
 *
 * ⚠ Throws on anything else. These keys have no encoding to fall back to, and the old
 * behaviour — write the low byte of each character — produced a different URL that still
 * looked like one.
 */
export function pdfAscii(s: string): PDFString {
  if (!LITERAL_SAFE.test(s)) throw new Error(`pdfAscii: not ASCII, and this key cannot carry anything else: ${JSON.stringify(s.slice(0, 60))}`);
  return PDFString.of(escapeLiteral(s));
}

/**
 * A URI for a PDF action: ASCII, with anything outside it percent-encoded.
 *
 * ⚠ `encodeURI`, not `encodeURIComponent` — the string is already a whole URL and its
 * `:/?#&=` must stay. It leaves `%` alone when it already begins an escape, so a URL
 * that arrives encoded is not encoded twice.
 */
export function pdfUri(url: string): PDFString {
  let ascii = url;
  if (!LITERAL_SAFE.test(url) || /[\n\r\t]/.test(url)) {
    try {
      ascii = encodeURI(url).replace(/%25([0-9a-fA-F]{2})/g, "%$1");
    } catch {
      // A lone surrogate: nothing can encode it. Dropped, so the rest of the URL survives.
      ascii = encodeURI(url.replace(/[\ud800-\udfff]/g, "")).replace(/%25([0-9a-fA-F]{2})/g, "%$1");
    }
  }
  return pdfAscii(ascii);
}

/** The text of a PDF string of either kind, or null when `v` is not one. */
export function readPdfText(v: unknown): string | null {
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : null;
}

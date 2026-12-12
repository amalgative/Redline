/**
 * Everything a person might type into a comment, a title or a label — and every one of
 * them except the first two was written WRONG by a bare `PDFString.of` (`pdfText.ts`).
 *
 * ⚠ Test data, shared by the helper's test and the writers' round-trip test so the two
 * cannot quietly test different strings. Add to it; do not trim it to what passes.
 */
export const HARD_TEXT: readonly string[] = [
  "plain ascii",
  "",
  "see (detail 4",
  "a) check this  b) and this",
  "balanced (like this) is fine too",
  "back\\slash and C:\\drawings\\rev(3",
  "ends with a backslash\\",
  "line one\nline two\r\nline three\ttabbed",
  "Verify wall Ω →",
  "Grundriß Erdgeschoß — 1:100",
  "café ° ± ½ ©",
  "日本語の注記",
  "emoji 🏗 and a surrogate pair",
  "\u0001 a control character",
];

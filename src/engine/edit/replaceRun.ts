import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import { operations, tokenize } from "../redaction/contentTokens";
import { metricsForFont } from "../redaction/fontMetrics";
import { Encodings } from "@pdf-lib/standard-fonts";
import { codesOf, encodeText, parseToUnicode, type ToUnicodeMap } from "./toUnicode";

/**
 * SPIKE (Edit page text, 0.8.0 B) — replace ONE text run on a page, in its own font,
 * without moving the text that follows it. The prototype the go/no-go is judged on.
 *
 * `docs/NEXT_THREE.md` §3's gate, as far as this prototype can reach:
 *   - encode the new text in the run's font or REFUSE, naming each missing character;
 *   - keep what follows in place: the new string is followed by a TJ adjustment
 *     equal to the width difference, so the pen ends where it ended before (≤ 0.1 pt,
 *     measured by pdf.js in the test).
 *
 * ⚠ What the prototype does NOT do, and the spike report says so: runs inside form
 * XObjects (the census counts how many), `Tc`/`Tw`/`Tz` other than their defaults
 * (refused — the compensation would be wrong), fonts without a width table
 * `metricsForFont` can read (refused), and anything to do with choosing a different
 * font. The PAGE's content stream is rewritten; nothing else in the file changes.
 */

export type ReplaceResult =
  | { ok: true; before: string; after: string }
  | { ok: false; reason: string; missing?: string[] };

const WIN_ANSI_CODE = (ch: string) =>
  Encodings.WinAnsi.canEncodeUnicodeCodePoint(ch.codePointAt(0)!) ? Encodings.WinAnsi.encodeUnicodeCodePoint(ch.codePointAt(0)!).code : undefined;

function toUnicodeOf(doc: PDFDocument, font: PDFDict): ToUnicodeMap | null {
  const s = doc.context.lookup(font.get(PDFName.of("ToUnicode")));
  if (!(s instanceof PDFRawStream)) return null;
  return parseToUnicode(new TextDecoder("latin1").decode(decodePDFRawStream(s).decode()));
}

const serializeString = (bytes: number[]) =>
  "<" + bytes.map((b) => b.toString(16).padStart(2, "0")).join("") + ">";

/**
 * Replace the `runIndex`-th show-string of page `pageIndex` (page content only, in
 * stream order) with `text`.
 */
export function replaceRun(doc: PDFDocument, pageIndex: number, runIndex: number, text: string): ReplaceResult {
  const page = doc.getPage(pageIndex);
  const contentsRef = page.node.get(PDFName.of("Contents"));
  const contents = doc.context.lookup(contentsRef);
  // ⚠ One stream only, for the prototype: an array of streams can split an
  // operation across boundaries, and rewriting one part of it corrupts the page.
  if (!(contents instanceof PDFRawStream)) return { ok: false, reason: "the page's content is split across several streams (not handled by the prototype)" };
  const data = decodePDFRawStream(contents).decode();
  const ops = operations(tokenize(data));
  const fontDict = page.node.Resources()?.lookupMaybe(PDFName.of("Font"), PDFDict);

  let font: PDFDict | undefined;
  let seen = -1;
  for (const op of ops) {
    if (op.op === "Tf") {
      const name = op.operands.find((o) => o.kind === "name");
      font = name ? doc.context.lookupMaybe(fontDict?.get(PDFName.of(String(name.value))) as PDFRef, PDFDict) : undefined;
      continue;
    }
    if (op.op === "Tc" || op.op === "Tw" || op.op === "Tz") {
      const v = op.operands.find((o) => o.kind === "number")?.value;
      const neutral = op.op === "Tz" ? v === 100 : v === 0;
      if (!neutral) return { ok: false, reason: `${op.op} is set on this page, and the prototype's width compensation ignores it` };
      continue;
    }
    if (op.op !== "Tj" && op.op !== "TJ") continue;
    const strings = op.operands.filter((o) => o.kind === "string" || o.kind === "hex");
    for (const target of strings) {
      if (++seen !== runIndex) continue;
      if (!font) return { ok: false, reason: "no font is set for this run" };
      const metrics = metricsForFont(doc.context, font);
      if (!metrics.ok) return { ok: false, reason: `the font's widths cannot be read: ${metrics.reason}` };
      const map = toUnicodeOf(doc, font);
      const oldBytes = [...(target.value as Uint8Array)];
      let oldCodes: number[];
      let before: string;
      let newBytes: number[];
      let newCodes: number[];
      if (map) {
        oldCodes = codesOf(oldBytes, map.codeBytes);
        before = oldCodes.map((c) => map.toText.get(c) ?? "�").join("");
        const enc = encodeText(map, text);
        if (!enc.ok) return { ok: false, reason: "the font has no glyph for some characters", missing: enc.missing };
        newBytes = enc.bytes;
        newCodes = codesOf(newBytes, map.codeBytes);
      } else if (metrics.metrics.singleByte) {
        oldCodes = oldBytes;
        before = oldBytes.map((b) => String.fromCharCode(b)).join("");
        const missing = [...text].filter((ch) => WIN_ANSI_CODE(ch) === undefined);
        if (missing.length) return { ok: false, reason: "WinAnsi has no code for some characters", missing: [...new Set(missing)] };
        newBytes = [...text].map((ch) => WIN_ANSI_CODE(ch)!);
        newCodes = newBytes;
      } else {
        return { ok: false, reason: "a multi-byte font with no ToUnicode map — its codes cannot be written" };
      }
      const width = (codes: number[]) => codes.reduce((w, c) => w + metrics.metrics.widthOf(c), 0);
      // TJ numbers are thousandths of text space and SUBTRACT from the pen: a longer
      // string is followed by a positive number of the same size, pulling back.
      const adjust = Math.round((width(newCodes) - width(oldCodes)) * 1000) / 1000;
      const replacement = adjust === 0 ? serializeString(newBytes) : `${serializeString(newBytes)} ${adjust}`;
      const bytesOut: number[] = [];
      const enc = new TextEncoder();
      let cursor = 0;
      const pushRange = (end: number) => {
        bytesOut.push(...data.subarray(cursor, end));
        cursor = end;
      };
      if (op.op === "Tj") {
        // `<old> Tj` becomes `[<new> adj] TJ` — the same operation, now able to compensate.
        pushRange(target.start);
        bytesOut.push(...enc.encode(`[${replacement}]`));
        cursor = target.end;
        const opTok = op.tokens.find((t) => t.kind === "op")!;
        pushRange(opTok.start);
        bytesOut.push(...enc.encode("TJ"));
        cursor = opTok.end;
      } else {
        pushRange(target.start);
        bytesOut.push(...enc.encode(replacement));
        cursor = target.end;
      }
      pushRange(data.length);
      const stream = doc.context.flateStream(new Uint8Array(bytesOut));
      if (contentsRef instanceof PDFRef) doc.context.assign(contentsRef, stream);
      else page.node.set(PDFName.of("Contents"), doc.context.register(stream));
      return { ok: true, before, after: text };
    }
  }
  return { ok: false, reason: `the page has ${seen + 1} text runs; there is no run ${runIndex}` };
}

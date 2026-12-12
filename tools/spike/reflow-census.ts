/**
 * SPIKE — paragraph reflow, measured with the ENGINE's reader (`edit/pageText.ts`) at RUN
 * level. Results and what they mean: `docs/SPIKE_REFLOW.md`.
 *
 *   node --import tsx tools/spike/reflow-census.ts <file.pdf>
 *
 * Asks: (1) how many wrapped paragraphs there are when grouping RUNS rather than pdf.js
 * items; (2) how many are one stream, one font, one size and wholly readable; (3) how many
 * can take an edit in their OWN font.
 * ⚠ Reads the file and prints; nothing is written, in memory or on disk. (3) asks the font's
 * codec whether it can ENCODE a text — see the note where it does, and why it once did not.
 */
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { pageStreams, pageTextRuns, type PageTextRun } from "../../src/engine/edit/pageText.ts";

const file = process.argv[2];
const doc = await PDFDocument.load(new Uint8Array(readFileSync(file)), { updateMetadata: false });
const PROBE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 .,;:()-/'\"";
const WORD = "The quick brown fox";
const CAPS = "PROVIDE NEW 5/8\" GYPSUM BOARD AT ALL WALLS, TYP. SEE A-601.";

const tot = {
  pages: doc.getPageCount(), pagesRefused: 0, runs: 0, chars: 0, upright: 0,
  paras: 0, wrapped: 0, wrappedChars: 0,
  oneStream: 0, oneFont: 0, oneSize: 0, readable: 0, v1: 0, v1Chars: 0,
  v1OwnFontAny: 0, v1OwnFontWord: 0, v1OwnFontCaps: 0, v1AllCaps: 0, v1AllCapsOwnCaps: 0, hanging: 0, multiRunLines: 0, inForms: 0,
};
const why = new Map<string, number>();
const bump = (k: string) => why.set(k, (why.get(k) ?? 0) + 1);
const samples: string[] = [];

for (let p = 0; p < tot.pages; p++) {
  const res = pageTextRuns(doc, p);
  if (!res.ok) { tot.pagesRefused++; continue; }
  const runs = res.runs.filter((r) => r.box.maxX > r.box.minX);
  tot.runs += runs.length;
  for (const r of runs) tot.chars += (r.text ?? "").replace(/\s/g, "").length;
  // Upright only: a run whose box is wider than tall, or a single character.
  const up = runs.filter((r) => r.box.maxX - r.box.minX >= r.box.maxY - r.box.minY || (r.text ?? "").length <= 1);
  tot.upright += up.length;
  type Line = { runs: PageTextRun[]; x0: number; x1: number; y: number; size: number };
  const lines: Line[] = [];
  for (const r of [...up].sort((a, b) => b.box.minY - a.box.minY || a.box.minX - b.box.minX)) {
    const l = lines.find((l) => Math.abs(l.y - r.box.minY) < 0.25 * r.size && Math.abs(l.size - r.size) < 0.1 * r.size && r.box.minX - l.x1 < 1.5 * r.size && r.box.minX - l.x1 > -0.5 * r.size);
    if (l) { l.runs.push(r); l.x1 = Math.max(l.x1, r.box.maxX); }
    else lines.push({ runs: [r], x0: r.box.minX, x1: r.box.maxX, y: r.box.minY, size: r.size });
  }
  lines.sort((a, b) => b.y - a.y || a.x0 - b.x0);
  const paras: { lines: Line[]; x0: number }[] = [];
  for (const l of lines) {
    const q = paras.find((q) => {
      const last = q.lines[q.lines.length - 1];
      const gap = last.y - l.y;
      // Left-aligned with the paragraph's BODY (its 2nd line once there is one), so a hanging
      // first line (a note number in the same run) still joins.
      return Math.abs(last.size - l.size) < 0.1 * l.size && gap > 0.9 * l.size && gap < 2.0 * l.size &&
        (Math.abs(q.x0 - l.x0) < l.size || (q.lines.length === 1 && l.x0 - q.x0 > 0 && l.x0 - q.x0 < 4 * l.size));
    });
    if (q) { if (q.lines.length === 1) q.x0 = l.x0; q.lines.push(l); }
    else paras.push({ x0: l.x0, lines: [l] });
  }
  const tests: { para: (typeof paras)[number]; run: PageTextRun }[] = [];
  for (const q of paras) {
    if (q.lines.length < 2) continue;
    tot.paras++;
    const right = Math.max(...q.lines.map((l) => l.x1));
    const widths = q.lines.map((l) => right - l.x0);
    const filled = q.lines.slice(0, -1).every((l) => l.x1 > right - 0.2 * (right - q.x0));
    if (!(q.lines.length >= 3 && filled && right - q.x0 > 20 * q.lines[0].size)) continue;
    void widths;
    tot.wrapped++;
    const rs = q.lines.flatMap((l) => l.runs);
    const n = rs.reduce((s, r) => s + (r.text ?? "").replace(/\s/g, "").length, 0);
    tot.wrappedChars += n;
    if (q.lines[0].x0 < q.x0 - 0.5 * q.lines[0].size) tot.hanging++;
    if (q.lines.some((l) => l.runs.length > 1)) tot.multiRunLines++;
    if (rs.some((r) => r.ref.form !== null)) tot.inForms++;
    const oneStream = new Set(rs.map((r) => r.ref.form)).size === 1 && rs.every((r) => r.pages === 1);
    const oneFont = new Set(rs.map((r) => r.fontName)).size === 1;
    const oneSize = rs.every((r) => Math.abs(r.size - rs[0].size) < 0.01);
    const readable = rs.every((r) => r.text !== null);
    if (oneStream) tot.oneStream++; else bump("more than one stream, or a shared form");
    if (oneFont) tot.oneFont++; else bump("more than one font");
    if (oneSize) tot.oneSize++; else bump("more than one size");
    if (readable) tot.readable++; else bump("a run that cannot be read");
    if (oneStream && oneFont && oneSize && readable) {
      tot.v1++;
      tot.v1Chars += n;
      tests.push({ para: q, run: rs[0] });
      if (samples.length < 8 && Math.random() < 0.05) samples.push(`p${p + 1} ${q.lines.length} lines, ${rs.length} runs, ${rs[0].fontName} @${rs[0].size.toFixed(1)}: ${q.lines.map((l) => l.runs.map((r) => r.text).join("")).join(" ⏎ ").slice(0, 200)}`);
    }
  }
  // Font capability — asked of the font's own codec, which only ANSWERS. ⚠⚠ The first version
  // asked by calling `replaceTextRun`, which rewrites the stream when it succeeds, and the
  // answer to the second question then depended on having asked the first: 86 of 175 with the
  // mixed-case sentence asked first, 67 asked second, on the same bytes. A measurement that
  // changes what it measures is not one.
  const streams = pageStreams(doc, p);
  if (!streams.ok) continue;
  for (const t of tests) {
    const stream = streams.streams.find((s) => s.form === t.run.ref.form);
    const codec = stream?.codecOf(stream.fontAt.get(t.run.ref.op) ?? "");
    if (!codec || typeof codec === "string") continue;
    const can = (text: string) => codec.encode(text).ok;
    if (can(PROBE)) tot.v1OwnFontAny++;
    if (can(WORD)) tot.v1OwnFontWord++;
    if (can(CAPS)) tot.v1OwnFontCaps++;
    const text = t.para.lines.flatMap((l) => l.runs).map((r) => r.text ?? "").join("");
    if (!/[a-z]/.test(text)) { tot.v1AllCaps++; if (can(CAPS)) tot.v1AllCapsOwnCaps++; }
  }
}
const pct = (a: number, b: number) => (b ? ((100 * a) / b).toFixed(1) + "%" : "—");
console.log(JSON.stringify({ file: file.split("/").pop(), ...tot }, null, 1));
console.log(`wrapped paragraphs: ${tot.wrapped} (${pct(tot.wrappedChars, tot.chars)} of chars)`);
console.log(`reflowable by v1's rules (one stream, one font, one size, readable): ${tot.v1} = ${pct(tot.v1, tot.wrapped)} of wrapped`);
console.log(`  of those, own font takes an ordinary sentence: ${pct(tot.v1OwnFontWord, tot.v1)} · the whole printable set: ${pct(tot.v1OwnFontAny, tot.v1)}`);
console.log(`  an UPPER-CASE note sentence in the own font: ${pct(tot.v1OwnFontCaps, tot.v1)} · all-caps paragraphs: ${tot.v1AllCaps}, of which take it: ${pct(tot.v1AllCapsOwnCaps, tot.v1AllCaps)}`);
console.log(`hanging first line: ${tot.hanging} · lines of several runs: ${tot.multiRunLines} · inside forms: ${tot.inForms}`);
console.log("refused because:", Object.fromEntries(why));
for (const s of samples) console.log("  " + s);

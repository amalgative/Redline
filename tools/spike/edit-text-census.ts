/**
 * SPIKE — run the edit-text census over PDFs and print JSON, with a pdf.js
 * character count per document as the second instrument.
 *
 *   node --import tsx tools/spike/edit-text-census.ts <file.pdf> [...]
 *
 * ⚠ Reads only. Nothing is written except stdout.
 */
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { censusOf } from "../../src/engine/edit/textCensus.ts";

const out: unknown[] = [];
for (const file of process.argv.slice(2)) {
  const bytes = new Uint8Array(readFileSync(file));
  const t0 = Date.now();
  try {
    const c = await censusOf(bytes.slice());
    let pdfjsChars = 0;
    const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
    for (let i = 1; i <= doc.numPages; i++) {
      const items = (await (await doc.getPage(i)).getTextContent()).items as { str: string }[];
      pdfjsChars += items.reduce((n, it) => n + it.str.replace(/\s/g, "").length, 0);
    }
    await doc.loadingTask.destroy();
    const ourChars = c.textByPage.join("").replace(/\s/g, "").length;
    const pct = (n: number, d: number) => (d ? Math.round((1000 * n) / d) / 10 : null);
    out.push({
      file: file.split("/").pop(),
      ms: Date.now() - t0,
      pages: c.pages,
      runs: c.runs,
      runsInFormsPct: pct(c.runsInForms, c.runs),
      decodedPct: pct(c.runs - c.undecodableRuns, c.runs),
      charsVsPdfjs: `${ourChars} / ${pdfjsChars}`,
      digitRunsEditablePct: pct(c.digitEditableRuns, c.runsWithDigits),
      alnumRunsEditablePct: pct(c.alnumEditableRuns, c.runs),
      fonts: c.fonts.map((f) => `${f.name} ${f.subtype}${f.embedded ? " emb" : ""}${f.subset ? " subset" : ""}${f.toUnicode ? " TU" : ""} [${f.glyphSource}] runs=${f.runs} undec=${f.undecodableRuns} digits=${f.digitsEditable} alnum=${f.alnumEditable}`),
    });
  } catch (e) {
    out.push({ file, error: String(e) });
  }
}
console.log(JSON.stringify(out, null, 1));

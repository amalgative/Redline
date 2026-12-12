import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Test fixtures for `spec.md` §58.1.1's font shapes — built, because no committed PDF
 * carries a /Differences, MacRoman or non-embedded CID font (the precedent is
 * `documents/encryptedFixture.ts`). Used by `pdfaFontsWide.test.ts` and by
 * `pdfa.veraPdf.test.ts`, which validates the same shapes after conversion.
 */

/** A page drawing `codes` in a non-embedded Helvetica with `encoding`. */
export async function simpleFontDoc(encoding: (d: PDFDocument) => unknown, codes: number[]): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  const page = d.addPage([400, 200]);
  const font = d.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" });
  const enc = encoding(d);
  if (enc) font.set(PDFName.of("Encoding"), enc as never);
  const ref = d.context.register(font);
  page.node.set(PDFName.of("Resources"), d.context.obj({ Font: { F1: ref } }));
  const hex = codes.map((c) => c.toString(16).padStart(2, "0")).join("");
  page.node.set(PDFName.of("Contents"), d.context.register(d.context.stream(`BT /F1 24 Tf 40 100 Td <${hex}> Tj ET`)));
  return d.save();
}

/** A document drawing `text` in `program` as a CID font, then with its program REMOVED. */
export async function cidDocWithoutProgram(program: Uint8Array, subset: boolean): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  d.registerFontkit(fontkit);
  const font = await d.embedFont(program, { subset });
  d.addPage([400, 200]).drawText("SHEET A-101", { font, x: 40, y: 100, size: 24 });
  const loaded = await PDFDocument.load(await d.save(), { updateMetadata: false });
  for (const [, o] of loaded.context.enumerateIndirectObjects()) {
    if (o instanceof PDFDict && o.get(PDFName.of("Type"))?.toString() === "/FontDescriptor") o.delete(PDFName.of("FontFile2"));
  }
  return loaded.save();
}


/**
 * A Latin OpenType-CFF font file on THIS host, or null. ⚠ None ships with macOS
 * (measured 2026-09-17: every Latin .otf in the system folders is glyf-flavoured), so
 * the CFF path is exercised where one exists — Linux distributions commonly carry them.
 */
export function findCffFont(): string | null {
  const roots = ["/usr/share/fonts", "/usr/local/share/fonts", join(homedir(), ".local/share/fonts"), "/Library/Fonts", "/System/Library/Fonts", join(homedir(), "Library/Fonts")];
  const visit = (dir: string, depth: number): string | null => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return null;
    }
    for (const n of names.sort()) {
      const path = join(dir, n);
      let st;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (st.isDirectory() && depth < 4) {
        const hit = visit(path, depth + 1);
        if (hit) return hit;
      } else if (/\.otf$/i.test(n) && st.size < 5_000_000) {
        try {
          const f = fontkit.create(new Uint8Array(readFileSync(path)));
          if ((f as unknown as { cff?: unknown }).cff && "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("").every((c) => f.hasGlyphForCodePoint(c.charCodeAt(0)))) return path;
        } catch {
          /* not a font this build reads — keep looking */
        }
      }
    }
    return null;
  };
  for (const r of roots) {
    const hit = visit(r, 0);
    if (hit) return hit;
  }
  return null;
}

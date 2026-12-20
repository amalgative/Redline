import { PDFDocument } from "pdf-lib";
import { docRegistry, replaceDocumentBytes } from "../documents/registry";
import { useEditTextStore } from "../../state/editTextStore";
import { pageTextRuns, replaceTextRun, replaceTextRunInFont, type PageTextRun, type ReplaceTextResult, type TextRunStyleOverride } from "./pageText";
import { useFontStore } from "../../state/fontStore";
import { faceFor } from "../fonts/fontCatalog";
import { prepareFace } from "../fonts/prepareFace";
import { LOOKALIKES, parseFontName } from "../pdfa/pdfaFontNames";

/**
 * §45.1 — Edit Text as operations on an OPEN document (`eraseRun.ts`'s split: the
 * pure engine is `pageText.ts`; the order that matters — measure, keep the old bytes,
 * swap — lives here once).
 */

export type PickResult = { kind: "run"; run: PageTextRun } | { kind: "message"; message: string };

const load = (bytes: ArrayBuffer) => PDFDocument.load(bytes.slice(0), { updateMetadata: false, ignoreEncryption: true });

/**
 * The text run under a click, or a sentence saying why there is nothing to edit.
 * ⚠ The SMALLEST box containing the point wins: a long run's box can cover a short
 * run drawn inside it, and the user clicked the one they can see.
 */
export async function pickTextRun(docId: string, page: number, point: { x: number; y: number }): Promise<PickResult> {
  const rt = docRegistry.get(docId);
  if (!rt) return { kind: "message", message: "That document is not open." };
  const doc = await load(rt.pdfBytes);
  const listed = pageTextRuns(doc, page);
  if (!listed.ok) return { kind: "message", message: `Text on this page can't be edited: ${listed.reason}.` };
  const pad = 1;
  const hits = listed.runs.filter(
    (r) => point.x >= r.box.minX - pad && point.x <= r.box.maxX + pad && point.y >= r.box.minY - pad && point.y <= r.box.maxY + pad,
  );
  if (!hits.length) return { kind: "message", message: "There is no page text there to edit." };
  const run = hits.sort((a, b) => (a.box.maxX - a.box.minX) * (a.box.maxY - a.box.minY) - (b.box.maxX - b.box.minX) * (b.box.maxY - b.box.minY))[0];
  if (run.text === null) {
    return { kind: "message", message: "This text's characters can't all be read from the file, so it can't be edited safely." };
  }
  return { kind: "run", run };
}

export type ApplyResult = { ok: true; message: string } | { ok: false; message: string; missing?: string[] };

/**
 * Replace a picked run's text and swap the document's bytes.
 * ⚠⚠ The run is found AGAIN on the current bytes and must still read what was picked;
 * anything else means the document changed underneath, and the edit is refused rather
 * than applied to whatever now sits at that position in the stream.
 */
/**
 * §45.1.3 — families to offer for path 2, best first: the drawing's OWN family when this
 * computer has it (its full font usually holds the glyph the file's subset lacks), then
 * installed metric-compatible lookalikes. Loads the font list first on the desktop.
 */
export async function suggestFamiliesForFontName(fontName: string): Promise<string[]> {
  await useFontStore.getState().loadIfGranted();
  const families = useFontStore.getState().families.map((f) => f.name);
  const lower = new Map(families.map((f) => [f.toLowerCase(), f]));
  const parsed = parseFontName(`/${fontName}`);
  const wanted = [parsed.family, ...(LOOKALIKES[parsed.family.toLowerCase()] ?? [])];
  return [...new Set(wanted.flatMap((w) => (lower.has(w.toLowerCase()) ? [lower.get(w.toLowerCase())!] : [])))];
}

export async function prepareInstalledFace(
  family: string,
  fontName: string,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; message: string }> {
  const store = useFontStore.getState();
  const parsed = parseFontName(`/${fontName}`);
  const face = faceFor(store.faces, family, parsed.bold, parsed.italic) ?? faceFor(store.faces, family, false, false);
  if (!face) return { ok: false, message: `${family} is not installed on this computer.` };
  const prepared = prepareFace(await store.source.file(face));
  if ("fallback" in prepared) {
    return {
      ok: false,
      message: prepared.fallback === "restricted" ? `${family}'s license does not allow it to be embedded in a PDF. Choose another font.` : `${family} could not be read.`,
    };
  }
  return { ok: true, bytes: prepared.bytes };
}

export async function suggestFamilies(run: PageTextRun): Promise<string[]> {
  return suggestFamiliesForFontName(run.fontName);
}

export async function applyTextEdit(docId: string, picked: PageTextRun, text: string, style?: TextRunStyleOverride): Promise<ApplyResult> {
  return apply(docId, picked, text, null, style);
}

/** Path 2 — the new text in `family`, embedded, when the drawing's own font lacks a character. */
export async function applyTextEditInFont(docId: string, picked: PageTextRun, text: string, family: string, style?: TextRunStyleOverride): Promise<ApplyResult> {
  return apply(docId, picked, text, family, style);
}

async function apply(docId: string, picked: PageTextRun, text: string, family: string | null, style?: TextRunStyleOverride): Promise<ApplyResult> {
  const rt = docRegistry.get(docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  const hasStyle = style?.fontSize !== undefined || style?.colorHex !== undefined;
  if (text === picked.text && !hasStyle) return { ok: false, message: "The text is unchanged." };
  if (!text.length) return { ok: false, message: "Type the new text. To remove text, use Erase Content." };
  const before = rt.pdfBytes;
  const doc = await load(before);
  const now = pageTextRuns(doc, picked.ref.page);
  const same =
    now.ok && now.runs.find((r) => r.ref.form === picked.ref.form && r.ref.op === picked.ref.op && r.ref.str === picked.ref.str && r.text === picked.text);
  if (!same) return { ok: false, message: "The page changed after the text was picked. Click it again." };
  let r: ReplaceTextResult;
  if (family === null) r = replaceTextRun(doc, picked.ref, text, style);
  else {
    const prep = await prepareInstalledFace(family, picked.fontName);
    if (!prep.ok) return { ok: false, message: prep.message };
    r = await replaceTextRunInFont(doc, picked.ref, text, prep.bytes, style);
  }
  if (!r.ok) {
    const font = family ?? "This font";
    return r.missing
      ? {
          ok: false,
          message: `${family ? `${family} has` : "This font has"} no ${r.missing.map((c) => `“${c}”`).join(", ")}, so the text can't be changed ${family ? "in it" : "in its own font"}.`,
          missing: r.missing,
        }
      : { ok: false, message: `${font === "This font" ? "This text" : font} can't be used here: ${r.reason}.` };
  }
  const out = await doc.save();
  const what = `“${r.before}” → “${r.after}”${family ? ` in ${family}` : ""}`;
  useEditTextStore.getState().setDoc(docId, { bytes: before.slice(0), what });
  await replaceDocumentBytes(docId, out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
  return { ok: true, message: `Edited ${what}` };
}

/** Put back exactly what the last Edit Text changed, or null when there is nothing to undo. */
export async function undoTextEdit(docId: string): Promise<string | null> {
  const rec = useEditTextStore.getState().ofDoc(docId);
  if (!rec) return null;
  await replaceDocumentBytes(docId, rec.bytes.slice(0));
  useEditTextStore.getState().clearDoc(docId);
  return rec.what;
}

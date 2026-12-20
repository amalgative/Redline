import { PDFDocument } from "pdf-lib";
import { docRegistry, replaceDocumentBytes } from "../documents/registry";
import { useEditTextStore } from "../../state/editTextStore";
import { useEditParagraphStore, type ParagraphSelection } from "../../state/editParagraphStore";
import { measureReflow, pageTextLines, paragraphText, proposeParagraph, reflowParagraphBytes, reflowParagraphBytesInFont, type PageTextLine } from "./paragraph";
import { prepareInstalledFace, suggestFamiliesForFontName } from "./editTextRun";
import type { TextRunStyleOverride } from "./pageText";

/**
 * §45.2 — Edit Paragraph as operations on an OPEN document (`editTextRun.ts`'s split: the
 * pure engine is `paragraph.ts`; what reads a store, keeps the old bytes and swaps lives here).
 */

const load = (bytes: ArrayBuffer) => PDFDocument.load(bytes.slice(0), { updateMetadata: false, ignoreEncryption: true });

/**
 * The page's lines, kept for as long as the document's bytes are these bytes.
 * ⚠ Keyed by the ArrayBuffer ITSELF: `replaceDocumentBytes` installs a new one, so an edit —
 * this tool's or any other — can never be answered from lines read off the old file.
 */
let cache: { bytes: ArrayBuffer; page: number; doc: PDFDocument; lines: PageTextLine[] } | null = null;
async function linesOf(docId: string, page: number): Promise<{ ok: true; doc: PDFDocument; lines: PageTextLine[] } | { ok: false; message: string }> {
  const rt = docRegistry.get(docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  if (cache && cache.bytes === rt.pdfBytes && cache.page === page) return { ok: true, doc: cache.doc, lines: cache.lines };
  const doc = await load(rt.pdfBytes);
  const listed = pageTextLines(doc, page);
  if (!listed.ok) return { ok: false, message: `Text on this page can't be edited: ${listed.reason}.` };
  cache = { bytes: rt.pdfBytes, page, doc, lines: listed.lines };
  return { ok: true, doc, lines: listed.lines };
}

const byReadingOrder = (lines: PageTextLine[]) => [...lines].sort((p, q) => q.baseY - p.baseY);

export type ParagraphPick =
  /** The highlight changed. */
  | { kind: "selected"; selection: ParagraphSelection }
  /** A line that was already highlighted was clicked again: open the dialog. */
  | { kind: "open"; selection: ParagraphSelection }
  | { kind: "message"; message: string };

/**
 * A click of the Edit Paragraph tool (§45.2.1).
 *
 * - A plain click on a line PROPOSES the paragraph around it and highlights it.
 * - A plain click on a line that is already highlighted opens the dialog.
 * - Shift-click adds the line to the highlighted set, or removes it.
 *
 * ⚠ The SMALLEST box containing the point wins — `pickTextRun`'s rule, for its reason.
 */
export async function pickParagraphLine(docId: string, page: number, point: { x: number; y: number }, shift: boolean): Promise<ParagraphPick> {
  const got = await linesOf(docId, page);
  if (!got.ok) return { kind: "message", message: got.message };
  const pad = 1;
  const hits = got.lines.filter((l) => point.x >= l.box.minX - pad && point.x <= l.box.maxX + pad && point.y >= l.box.minY - pad && point.y <= l.box.maxY + pad);
  if (!hits.length) return { kind: "message", message: "There is no page text there." };
  const area = (l: PageTextLine) => (l.box.maxX - l.box.minX) * (l.box.maxY - l.box.minY);
  const line = hits.sort((a, b) => area(a) - area(b))[0];
  if (line.text === null) return { kind: "message", message: "This text's characters can't all be read from the file, so it can't be edited safely." };

  const store = useEditParagraphStore.getState();
  const cur = store.selection && store.selection.docId === docId && store.selection.page === page ? store.selection : null;
  let ids: string[];
  if (shift && cur) {
    const has = cur.lines.some((l) => l.id === line.id);
    ids = has ? cur.lines.filter((l) => l.id !== line.id).map((l) => l.id) : [...cur.lines.map((l) => l.id), line.id];
    if (!ids.length) {
      store.set(null);
      return { kind: "message", message: "No lines are selected." };
    }
  } else if (cur && cur.lines.some((l) => l.id === line.id)) {
    return { kind: "open", selection: cur };
  } else {
    ids = proposeParagraph(got.lines, line.id);
  }
  const selection: ParagraphSelection = { docId, page, lines: byReadingOrder(ids.map((id) => got.lines.find((l) => l.id === id)!)) };
  store.set(selection);
  return { kind: "selected", selection };
}

/** The highlighted paragraph as one flowing text, or null when any of it cannot be read. */
export const selectionText = (s: ParagraphSelection) => paragraphText(s.lines);

/** True when the selected lines' left edges differ by more than one size — not a left-aligned block (§45.2.2). */
export function isRagged(s: ParagraphSelection): boolean {
  const body = s.lines.slice(1);
  if (body.length < 2) return false;
  const xs = body.map((l) => l.x0);
  return Math.max(...xs) - Math.min(...xs) > s.lines[0].rsize;
}

/** How many lines the edited text would need — for the dialog, as it is typed. Writes nothing. */
export async function measureParagraphEdit(s: ParagraphSelection, text: string): Promise<{ ok: true; before: number; after: number } | { ok: false; message: string }> {
  const got = await linesOf(s.docId, s.page);
  if (!got.ok) return got;
  const m = measureReflow(got.doc, s.page, s.lines.map((l) => l.id), text);
  return m.ok ? { ok: true, before: m.linesBefore, after: m.linesAfter } : { ok: false, message: refusalText(m.reason, m.missing) };
}

function refusalText(reason: string, missing?: string[]): string {
  return missing
    ? `This font has no ${missing.map((c) => `“${c}”`).join(", ")}, so the paragraph can't be changed to that in its own font.`
    : `This paragraph can't be changed that way: ${reason}.`;
}

export type ParagraphApply = { ok: true; message: string } | { ok: false; message: string; missing?: string[] };

/** Suggest installed fallback families when the paragraph's own font lacks characters. */
export async function suggestParagraphFamilies(s: ParagraphSelection): Promise<string[]> {
  return suggestFamiliesForFontName(s.lines[0]?.fontName ?? "");
}

/**
 * Re-wrap the highlighted paragraph as `text` and swap the document's bytes.
 * ⚠⚠ The lines are read AGAIN from the current bytes and must still say what the dialog
 * showed — `applyTextEdit`'s rule: anything else means the document changed underneath.
 */
export async function applyParagraphEdit(s: ParagraphSelection, shown: string, text: string, style?: TextRunStyleOverride): Promise<ParagraphApply> {
  return applyParagraph(s, shown, text, null, style);
}

/** Path 2 — re-wrap the paragraph in an installed fallback `family` when its own font lacks glyphs. */
export async function applyParagraphEditInFont(
  s: ParagraphSelection,
  shown: string,
  text: string,
  family: string,
  style?: TextRunStyleOverride,
): Promise<ParagraphApply> {
  return applyParagraph(s, shown, text, family, style);
}

async function applyParagraph(
  s: ParagraphSelection,
  shown: string,
  text: string,
  family: string | null,
  style?: TextRunStyleOverride,
): Promise<ParagraphApply> {
  const rt = docRegistry.get(s.docId);
  if (!rt) return { ok: false, message: "That document is not open." };
  const hasStyle = style?.fontSize !== undefined || style?.colorHex !== undefined;
  if (text === shown && !hasStyle) return { ok: false, message: "The text is unchanged." };
  if (!text.trim().length) return { ok: false, message: "Type the new text. To remove text, use Erase Content." };
  const got = await linesOf(s.docId, s.page);
  if (!got.ok) return got;
  const now = s.lines.map((l) => got.lines.find((x) => x.id === l.id));
  if (now.some((l) => !l) || paragraphText(now as PageTextLine[]) !== shown) {
    return { ok: false, message: "The page changed after the paragraph was picked. Click it again." };
  }
  const before = rt.pdfBytes;
  const lineIds = s.lines.map((l) => l.id);
  let r;
  if (family === null) {
    r = await reflowParagraphBytes(new Uint8Array(before), s.page, lineIds, text, style);
  } else {
    const prep = await prepareInstalledFace(family, s.lines[0]?.fontName ?? "");
    if (!prep.ok) return { ok: false, message: prep.message };
    r = await reflowParagraphBytesInFont(new Uint8Array(before), s.page, lineIds, text, prep.bytes, style);
  }
  if (!r.ok) {
    if (r.missing && family) {
      return {
        ok: false,
        message: `${family} has no ${r.missing.map((c) => `“${c}”`).join(", ")}, so the paragraph can't be written in it.`,
        missing: r.missing,
      };
    }
    return { ok: false, message: refusalText(r.reason, r.missing), ...(r.missing ? { missing: r.missing } : {}) };
  }
  const clip = (t: string) => (t.length > 32 ? `${t.slice(0, 31)}…` : t);
  const what = `paragraph “${clip(r.before)}”${family ? ` in ${family}` : ""} (${r.linesBefore} → ${r.linesAfter} line${r.linesAfter === 1 ? "" : "s"})`;
  // The same recovery slot as Edit Text: one byte swap to undo, whichever tool made it.
  useEditTextStore.getState().setDoc(s.docId, { bytes: before.slice(0), what });
  useEditParagraphStore.getState().set(null);
  await replaceDocumentBytes(s.docId, r.bytes.buffer.slice(r.bytes.byteOffset, r.bytes.byteOffset + r.bytes.byteLength) as ArrayBuffer);
  return { ok: true, message: `Edited the ${what}` };
}

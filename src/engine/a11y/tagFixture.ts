import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fontkit from "@pdf-lib/fontkit";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString, rgb, type PDFRef } from "pdf-lib";

/**
 * Documents for `tagDocument`'s tests — built in memory, so nothing here needs a fixture
 * and the tests run on every host (`CLAUDE.md`: a fixture-gated test is DARK without it).
 *
 * ⚠ A test-only module: it is imported by `tagDocument.test.ts` and
 * `tagDocument.veraPdf.test.ts` and by nothing the app ships.
 */

export const exact = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

const LIBERATION = () =>
  new Uint8Array(readFileSync(fileURLToPath(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url))));

export interface DrawingOpts {
  /** The document's own Info title. Omitted → none. */
  title?: string;
  /** Draw text in an EMBEDDED font on every page (PDF/UA needs every font embedded). */
  text?: boolean;
  /** Annotations on page 2: markups, a popup, two links. */
  annotations?: boolean;
  /** Form widgets on page 1; `labelled` gives each a `/TU`. */
  widgets?: "unlabelled" | "labelled";
  /** Extra raw content appended to page 1's stream. */
  rawPage1?: string;
  pages?: number;
}

/**
 * A small drawing set: vector linework on every page, and whatever `opts` asks for.
 *
 * ⚠ Page 1's linework is drawn with pdf-lib's own operators, which leave the graphics
 * state balanced — the unbalanced cases are appended as `rawPage1` by the test that
 * wants them.
 */
export async function drawingDoc(opts: DrawingOpts = {}): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  if (opts.title) doc.setTitle(opts.title);
  let font;
  if (opts.text) {
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(LIBERATION(), { subset: false });
  }
  const n = opts.pages ?? 3;
  for (let i = 0; i < n; i++) {
    const page = doc.addPage([792, 612]);
    page.drawRectangle({ x: 40, y: 40, width: 712, height: 532, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    page.drawLine({ start: { x: 60, y: 60 + i * 40 }, end: { x: 700, y: 500 - i * 40 }, thickness: 0.5 });
    if (font) page.drawText(`WALL TYPE ${i + 1} — SEE DETAIL ${i + 4}/A-501`, { x: 80, y: 520, size: 12, font });
  }
  const pages = doc.getPages();
  const reg = (o: Record<string, unknown>): PDFRef => doc.context.register(doc.context.obj(o as never));

  if (opts.rawPage1) {
    const extra = doc.context.register(doc.context.stream(opts.rawPage1));
    const prev = pages[0].node.get(PDFName.of("Contents"));
    const list = prev instanceof PDFArray ? prev.asArray() : prev ? [prev] : [];
    pages[0].node.set(PDFName.of("Contents"), doc.context.obj([...list, extra]));
  }

  if (opts.annotations && pages[1]) {
    const p = pages[1].ref;
    const markup = (extra: Record<string, unknown>) =>
      reg({ Type: "Annot", Subtype: "Square", Rect: [100, 100, 220, 180], P: p, F: 4, ...extra });
    const commented = markup({ Contents: PDFString.of("Verify wall type"), Subj: PDFString.of("Rectangle"), T: PDFString.of("ann") });
    const subjectOnly = markup({ Subj: PDFString.of("Cloud+"), Rect: [240, 100, 360, 180] });
    const bare = markup({ Rect: [380, 100, 500, 180] });
    const popup = reg({ Type: "Annot", Subtype: "Popup", Rect: [520, 100, 640, 180], Parent: commented, F: 4 });
    const uri = reg({
      Type: "Annot", Subtype: "Link", Rect: [100, 300, 220, 320], P: p, F: 4,
      A: { Type: "Action", S: "URI", URI: PDFString.of("https://example.com/spec") },
    });
    const jump = reg({ Type: "Annot", Subtype: "Link", Rect: [240, 300, 360, 320], P: p, F: 4, Dest: [pages[0].ref, "Fit"] });
    const described = reg({
      Type: "Annot", Subtype: "Link", Rect: [380, 300, 500, 320], P: p, F: 4, Contents: PDFString.of("Door schedule"),
      A: { Type: "Action", S: "URI", URI: PDFString.of("https://example.com/doors") },
    });
    pages[1].node.set(PDFName.of("Annots"), doc.context.obj([commented, subjectOnly, bare, popup, uri, jump, described]));
  }

  if (opts.widgets) {
    const tu = opts.widgets === "labelled";
    const widget = (name: string | null, extra: Record<string, unknown> = {}) =>
      reg({
        Type: "Annot", Subtype: "Widget", FT: PDFName.of("Tx"), Rect: [60, 560, 200, 580], P: pages[0].ref, F: 4,
        ...(name ? { T: PDFString.of(name) } : {}),
        ...(tu ? { TU: PDFString.of(`Label for ${name ?? "kid"}`) } : {}),
        ...extra,
      });
    const plain = widget("Checked by");
    const parent = reg({ T: PDFString.of("Sheet"), FT: PDFName.of("Tx") });
    const kid = widget(null, { Parent: parent, T: PDFString.of("Revision") });
    doc.context.lookup(parent, PDFDict).set(PDFName.of("Kids"), doc.context.obj([kid]));
    pages[0].node.set(PDFName.of("Annots"), doc.context.obj([plain, kid]));
    doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: [plain, parent] }));
  }

  return exact(await doc.save({ useObjectStreams: false }));
}

/** A document whose trailer says it is encrypted. ⚠ Not real ciphertext — the refusal reads the trailer. */
export async function encryptedDoc(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.setTitle("Encrypted");
  doc.addPage([200, 200]);
  doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: "Standard", V: 1, R: 2, P: -44 }));
  return exact(await doc.save({ useObjectStreams: false }));
}

/** A document with a signature field that carries a VALUE — the shape a rewrite would break. */
export async function signedDoc(where: "acroform" | "widget-only"): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  doc.setTitle("Signed");
  const page = doc.addPage([200, 200]);
  const value = doc.context.register(doc.context.obj({ Type: "Sig", Filter: "Adobe.PPKLite", SubFilter: "adbe.pkcs7.detached" }));
  const field = doc.context.register(
    doc.context.obj({ Type: "Annot", Subtype: "Widget", FT: PDFName.of("Sig"), T: PDFString.of("Signature1"), Rect: [0, 0, 0, 0], P: page.ref, V: value, F: 132 }),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj([field]));
  if (where === "acroform") doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: [field], SigFlags: 3 }));
  return exact(await doc.save({ useObjectStreams: false }));
}

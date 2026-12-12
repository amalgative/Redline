import { test } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { authorA11yMetadata, readA11yFields } from "../a11y/authorMetadata.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";
import { addFormField, formFieldNames, setFieldProperties } from "../forms/formWrite.ts";
import { enrichAnnot, readAnnotDicts } from "../import/annotDicts.ts";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { embed3DContent } from "../model3d/embed.ts";
import { findEmbeddedModels } from "../model3d/embedded.ts";
import { readPdfText } from "../pdfText.ts";
import type { Markup } from "../scene/markup.ts";
import { encryptPdfBytes } from "../security/encryptPdf.ts";
import { MODEL_GLB } from "../testing/fixtures.ts";
import { HARD_TEXT } from "../testing/hardText.ts";
import { exportAnnotatedPdf } from "./exportPdf.ts";

/**
 * **What a person TYPED is what the file SAYS** — every writer that puts user text in a PDF,
 * read back by a reader that is not the writer.
 *
 * ⛔⛔⛔ Until 2026-10-02 none of these held outside plain ASCII (`pdfText.ts` has the
 * measurements): a comment with an em dash came back with a control character in its
 * place, and a comment reading *"a) check this"* made the annotation unparseable. Every
 * test in this repo wrote ASCII, and the app's own documents travel as `.amed`, so its own
 * round trip never read the damaged key.
 *
 * ⚠ THREE readers per string where it matters, because they fail differently: pdf-lib
 * (strict — an unparseable object is an error), pdf.js (lenient — what a viewer shows),
 * and this app's own importer (what a colleague opening the file in Redline gets).
 * ⚠ No fixture: these run on every host.
 */

const exact = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const OPTS: NonNullable<Parameters<typeof exportAnnotatedPdf>[2]> = { flags: EMPTY_DOC_FLAGS, links: { places: [], hyperlinks: [] }, spaces: { spaces: [] }, markupOutput: "annotations" };

async function blank(pages = 1): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([400, 400]);
  return exact(await d.save());
}

const rect = (text: string): Markup =>
  ({
    id: "r", page: 0, layerId: null, type: "rectangle", x: 100, y: 100, width: 120, height: 80,
    strokeColor: "#e53935", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid",
    createdAt: 0, author: text, subject: text, comments: text,
  }) as unknown as Markup;

/** The first annotation's three text keys, as pdf-lib reads the written file. */
async function byPdfLib(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Annots")), PDFArray);
  const a = doc.context.lookup(annots.get(0), PDFDict);
  return { contents: readPdfText(a.get(PDFName.of("Contents"))), author: readPdfText(a.get(PDFName.of("T"))), subject: readPdfText(a.get(PDFName.of("Subj"))) };
}
async function byPdfJs(bytes: Uint8Array) {
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const a = (await (await d.getPage(1)).getAnnotations())[0] as { contentsObj?: { str: string }; titleObj?: { str: string }; url?: string };
  await d.loadingTask.destroy();
  return { contents: a?.contentsObj?.str ?? null, author: a?.titleObj?.str ?? null, url: a?.url };
}
/** Back in through this app's own importer — what a colleague opening the file gets. */
async function reimport(bytes: Uint8Array): Promise<Markup[]> {
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const dicts = await readAnnotDicts(exact(bytes)).catch(() => new Map());
  const page = await d.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const view = page.view as number[];
  const annots = raw.map((a: Record<string, unknown>) => enrichAnnot(a, a.id ? dicts.get(a.id as string) : undefined));
  let n = 0;
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `m${n++}`,
    layerId: null,
  });
  await d.loadingTask.destroy();
  return markups;
}

test("⛔⛔⛔ a markup's COMMENT, AUTHOR and SUBJECT are what was typed — by pdf-lib, by pdf.js, and by this app's own import", async () => {
  const typed = HARD_TEXT.filter((s) => s !== "");
  assert.ok(typed.length > 10, "the control: there are strings to try");
  for (const s of typed) {
    const out = await exportAnnotatedPdf(await blank(), [rect(s)], OPTS);
    const lib = await byPdfLib(out);
    assert.deepEqual(lib, { contents: s, author: s, subject: s }, `pdf-lib, ${JSON.stringify(s)}`);
    const js = await byPdfJs(out);
    assert.equal(js.contents, s, `pdf.js /Contents, ${JSON.stringify(s)}`);
    assert.equal(js.author, s, `pdf.js /T, ${JSON.stringify(s)}`);
    const back = await reimport(out);
    assert.equal(back.length, 1, `re-imported, ${JSON.stringify(s)} — an unparseable annotation is simply ABSENT here`);
    const m = back[0] as unknown as { comments?: string; author?: string };
    assert.equal(m.comments, s, `this app's import, comment, ${JSON.stringify(s)}`);
    assert.equal(m.author, s, `this app's import, author, ${JSON.stringify(s)}`);
  }
});

test("⚠⚠ a text box's own WORDS, and a reply in a comment thread", async () => {
  for (const s of ["a) first  b) second", "Grundriß — 1:100", "日本語"]) {
    const text = {
      id: "t", page: 0, layerId: null, type: "text", x: 40, y: 300, width: 220, height: 40, content: s,
      fontFamily: "Helvetica", fontSize: 12, textColor: "#000000", lineHeight: 1.2, bold: false, italic: false, underline: false, align: "left",
      strokeColor: "#e53935", strokeWidth: 0, strokeOpacity: 1, fillColor: null, fillOpacity: 1, lineStyle: "solid", createdAt: 0, author: "t", subject: "Text",
    } as unknown as Markup;
    const noted = { ...(rect("plain") as unknown as Record<string, unknown>), replies: [{ id: "rp", author: s, text: s, createdAt: 1 }] } as unknown as Markup;
    const a = await byPdfLib(await exportAnnotatedPdf(await blank(), [text], OPTS));
    assert.equal(a.contents, s, `a text box's /Contents, ${JSON.stringify(s)}`);

    const out = await exportAnnotatedPdf(await blank(), [noted], OPTS);
    const doc = await PDFDocument.load(out, { updateMetadata: false });
    const all = doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Annots")), PDFArray).asArray().map((r) => doc.context.lookup(r, PDFDict));
    const reply = all.find((d) => d.has(PDFName.of("IRT")));
    assert.ok(reply, "the control: the reply IS in the file as its own annotation");
    assert.equal(readPdfText(reply.get(PDFName.of("Contents"))), s, `the reply's text, ${JSON.stringify(s)}`);
    assert.equal(readPdfText(reply.get(PDFName.of("T"))), s, `the reply's author, ${JSON.stringify(s)}`);
  }
});

test("⚠⚠ a hyperlink's URL: an unbalanced parenthesis does not break the link, and a non-ASCII URL is percent-encoded", async () => {
  const link = (url: string) => ({ ...OPTS, links: { places: [], hyperlinks: [{ id: "h", page: 0, x: 10, y: 10, width: 50, height: 20, action: { kind: "hyperlink", url } }] } });
  const cases: [string, string][] = [
    ["https://en.wikipedia.org/wiki/Plan_(drawing", "https://en.wikipedia.org/wiki/Plan_(drawing"],
    ["https://example.com/Grundriß", "https://example.com/Grundri%C3%9F"],
  ];
  for (const [url, want] of cases) {
    const out = await exportAnnotatedPdf(await blank(), [], link(url) as never);
    assert.equal((await byPdfJs(out)).url, want, url);
  }
});

test("⚠⚠ a PAGE LABEL and a BOOKMARK title — the sheet number is the thing a register reads", async () => {
  const labels = ["A-101 (rev 2", "Grundriß — EG", "日本"];
  const bookmarks = labels.map((title, i) => ({ title, pageIndex: i, bold: false, italic: false, color: null, children: [] }));
  const out = await exportAnnotatedPdf(await blank(3), [], { ...OPTS, pageLabels: labels, bookmarks } as never);
  const d = await pdfjs.getDocument({ data: out.slice(), verbosity: 0 }).promise;
  assert.deepEqual(await d.getPageLabels(), labels);
  assert.deepEqual(((await d.getOutline()) ?? []).map((o: { title: string }) => o.title), labels);
  await d.loadingTask.destroy();
});

test("⚠⚠ a form field's NAME, its default value and its options", async () => {
  for (const s of ["Checked by (initials", "Prüfer — Datum", "名前"]) {
    const { bytes, name } = await addFormField(await blank(), { type: "dropdown", page: 0, x: 20, y: 20, width: 120, height: 20, name: s } as never);
    assert.equal(name, s);
    assert.deepEqual(await formFieldNames(exact(bytes)), [s], `the field's name, ${JSON.stringify(s)}`);
    const set = await setFieldProperties(exact(bytes), s, { options: [s, "plain"], defaultValue: s } as never);
    const doc = await PDFDocument.load(set, { updateMetadata: false });
    /* ⚠ From the FORM, not the page: a field's values live on the field, and its widget
       on the page may be a separate kid. */
    const form = doc.catalog.lookup(PDFName.of("AcroForm"), PDFDict);
    const field = doc.context.lookup(doc.context.lookup(form.get(PDFName.of("Fields")), PDFArray).get(0), PDFDict);
    assert.equal(readPdfText(field.get(PDFName.of("DV"))), s, `its default value, ${JSON.stringify(s)}`);
    const opts = doc.context.lookup(field.get(PDFName.of("Opt")), PDFArray).asArray().map((o) => readPdfText(o));
    assert.deepEqual(opts, [s, "plain"], `its options, ${JSON.stringify(s)}`);
  }
});

test("⚠⚠ a SIGNATURE field's name — the one field type this app builds by hand rather than through pdf-lib's form", async () => {
  /* ⚠ Its own test because it is its own WRITER: a mutation of that site survived the
     dropdown test above, which never reaches it (2026-10-02). */
  for (const s of ["Approved by (PE", "Prüfer — Unterschrift", "署名"]) {
    const { bytes, name } = await addFormField(await blank(), { type: "signature", page: 0, x: 20, y: 20, width: 160, height: 40, name: s } as never);
    assert.equal(name, s);
    assert.deepEqual(await formFieldNames(exact(bytes)), [s], JSON.stringify(s));
  }
});

test("⚠⚠ the Accessibility dialog's field LABEL — and a label another producer wrote as a hex string is READ", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const w = doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Widget", FT: PDFName.of("Tx"), T: PDFString.of("f1"), Rect: [10, 10, 100, 30] }));
  page.node.set(PDFName.of("Annots"), doc.context.obj([w]));
  const src = exact(await doc.save({ useObjectStreams: false }));
  for (const label of ["Your name (as on the permit", "Ihr Name — vollständig", "氏名"]) {
    const r = await authorA11yMetadata(src, { lang: "en-GB", title: "", fields: [{ name: "f1", label }] });
    const fields = await readA11yFields(exact(r.bytes));
    assert.deepEqual(fields.map((f) => f.label), [label], `⛔ a hex /TU used to read back as NO label, and the dialog showed the field as unlabelled`);
  }
});

test("⚠⚠⚠ ENCRYPTING a file keeps its strings: an escaped literal is encrypted as the TEXT, not as its escapes", async () => {
  const typed = "a) see (detail 4\\5";
  const out = await exportAnnotatedPdf(await blank(), [rect(typed)], OPTS);
  assert.equal((await byPdfJs(out)).contents, typed, "the control: readable before encryption");
  const enc = await encryptPdfBytes(out, { userPassword: "open-me", ownerPassword: "own-me" } as never);
  const d = await pdfjs.getDocument({ data: enc.slice(), password: "open-me", verbosity: 0 }).promise;
  const a = (await (await d.getPage(1)).getAnnotations())[0] as { contentsObj?: { str: string }; titleObj?: { str: string } };
  await d.loadingTask.destroy();
  assert.equal(a?.contentsObj?.str, typed, "⛔ `asString()` handed the encryptor the RAW literal, so the backslashes were encrypted too");
  assert.equal(a?.titleObj?.str, typed);
});

test("⚠⚠ an embedded 3D MODEL'S NAME — and the trap that caught this fix: a local function with the helper's name", async () => {
  /* ⛔ `model3d/embed.ts` had its own `pdfText` (an escape for a content-stream `Tj`, which
     returns a plain JS string). The first version of this fix called the helper by that
     name there and bound to the LOCAL one — every string became a pdf-lib NAME, and it
     typechecked. The 3D suite caught it; this is the non-ASCII half it does not have. */
  const glb = new Uint8Array(readFileSync(MODEL_GLB));
  for (const fileName of ["Halle (Ost.glb", "Tragwerk — Übersicht.glb", "構造.glb"]) {
    const r = await embed3DContent(await blank(), { fileName, bytes: glb }, { page: 0, x: 40, y: 40, width: 200, height: 150 });
    const found = await findEmbeddedModels(r.bytes);
    assert.deepEqual(found.map((m) => m.name), [fileName], "⛔ `構造.glb` used to THROW here — the poster's Helvetica could not measure it");

    /* The poster: its caption is written in the FONT'S encoding as hex, never as raw UTF-8,
       and a character Helvetica cannot draw is a `?` in the picture only. */
    const doc = await PDFDocument.load(r.bytes, { updateMetadata: false });
    const annot = doc.context.lookup(doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Annots")), PDFArray).get(0), PDFDict);
    const ap = doc.context.lookup(doc.context.lookup(annot.get(PDFName.of("AP")), PDFDict).get(PDFName.of("N")));
    const stream = Buffer.from((ap as unknown as { contents: Uint8Array }).contents).toString("latin1");
    const shown = /<([0-9A-Fa-f]+)> Tj/.exec(stream);
    assert.ok(shown, `the caption is a hex string: ${stream.slice(0, 200)}`);
    const glyphs = Buffer.from(shown[1], "hex");
    assert.equal(glyphs.length, [...fileName].length, "ONE byte per character — raw UTF-8 would be two or three for anything outside ASCII");
    if (fileName === "構造.glb") assert.equal(glyphs.toString("latin1"), "??.glb");
    if (fileName === "Halle (Ost.glb") assert.equal(glyphs.toString("latin1"), fileName, "and an unbalanced parenthesis is no longer the stream's problem");
  }
});

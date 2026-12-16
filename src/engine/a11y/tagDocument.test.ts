import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFString,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { preflight } from "../preflight/rules.ts";
import { SAMPLE } from "../testing/fixtures.ts";
import { claimPdfUa, defaultSheetDescription, describeTagRefusal, pageProblem, readTagFacts, saveTaggedCopy, tagForAccessibility } from "./tagDocument.ts";
import { segmentPageStream } from "./segmentPageStream.ts";
import { drawingDoc, encryptedDoc, exact, signedDoc } from "./tagFixture.ts";

/**
 * `spec.md` §34.6 Phase 1 — **Save a Tagged Copy**, the sheet as a described figure.
 *
 * ⚠⚠ None of these needs a fixture or a validator, so they run on every host. veraPDF's
 * verdict on the same output is in `tagDocument.veraPdf.test.ts`, and that one is the
 * instrument that does not share this module's misunderstandings — what is here is the
 * structure walked back by hand, pdf.js reading what is drawn, and the refusals.
 */

const OPTS = { lang: "en-US", title: "Charles Drive — architectural set" };
const enc = new TextEncoder();
const bytesOf = (s: string) => enc.encode(s);

const name = (d: PDFDict, k: string) => d.get(PDFName.of(k))?.toString();
const said = (doc: PDFDocument, v: PDFObject | undefined): string | null => {
  const s = v ? doc.context.lookup(v) : undefined;
  return s instanceof PDFString || s instanceof PDFHexString ? s.decodeText() : null;
};
const load = (b: Uint8Array) => PDFDocument.load(b, { updateMetadata: false });
async function tagged(src: ArrayBuffer, opts: Partial<Parameters<typeof tagForAccessibility>[1]> = {}) {
  const r = await tagForAccessibility(src, { ...OPTS, ...opts });
  assert.ok(r.ok, r.ok ? "" : `refused: ${describeTagRefusal(r.refusal)}`);
  return { ...r, doc: await load(r.bytes) };
}

/** The structure tree, walked: Document → one Sect per page → its children. */
function tree(doc: PDFDocument) {
  const root = doc.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict);
  const document = doc.context.lookup(root.get(PDFName.of("K")), PDFDict);
  const sects = doc.context.lookup(document.get(PDFName.of("K")), PDFArray).asArray().map((r) => doc.context.lookup(r, PDFDict));
  const kidsOf = (sect: PDFDict) => doc.context.lookup(sect.get(PDFName.of("K")), PDFArray).asArray().map((r) => ({ ref: r as PDFRef, el: doc.context.lookup(r, PDFDict) }));
  /** `/ParentTree`'s number tree as a map. ⚠ A flat `/Nums` — the only shape this writer makes. */
  const nums = doc.context.lookup(doc.context.lookup(root.get(PDFName.of("ParentTree")), PDFDict).get(PDFName.of("Nums")), PDFArray).asArray();
  const parents = new Map<number, PDFObject>();
  for (let i = 0; i < nums.length; i += 2) parents.set((nums[i] as PDFNumber).asNumber(), nums[i + 1]);
  return { root, document, sects, kidsOf, parents, pairs: nums.length / 2 };
}

const streamText = (doc: PDFDocument, ref: PDFObject): string => {
  const s = doc.context.lookup(ref);
  assert.ok(s instanceof PDFRawStream, "a /Contents entry is a stream");
  return new TextDecoder("latin1").decode(decodePDFRawStream(s).decode());
};
const contentsOf = (doc: PDFDocument, i: number): PDFObject[] => doc.context.lookup(doc.getPages()[i].node.get(PDFName.of("Contents")), PDFArray).asArray();

/* ───────────────────────────── the wrap ───────────────────────────── */

test("⚠⚠ every page's content is wrapped in ONE Figure sequence, and its own streams are the SAME OBJECTS, byte for byte", async () => {
  const src = await drawingDoc({ text: true });
  const before = await load(new Uint8Array(src));
  const { doc } = await tagged(src);
  assert.equal(doc.getPageCount(), 3);
  for (let i = 0; i < 3; i++) {
    const list = contentsOf(doc, i);
    assert.ok(list.length >= 3, "an opener, the page's own stream(s), a closer");
    assert.equal(streamText(doc, list[0]).trim(), "/Figure <</MCID 0>> BDC");
    assert.equal(streamText(doc, list[list.length - 1]).trim(), "EMC");
    const own = list.slice(1, -1);
    const prev = before.getPages()[i].node.get(PDFName.of("Contents"))!;
    const was = prev instanceof PDFArray ? prev.asArray() : [prev];
    assert.equal(own.length, was.length);
    own.forEach((ref, k) => {
      const a = doc.context.lookup(ref) as PDFRawStream;
      const b = before.context.lookup(was[k]) as PDFRawStream;
      // ⚠ The RAW bytes — still compressed. Nothing was decoded and written back.
      assert.deepEqual(Buffer.from(a.contents), Buffer.from(b.contents), `page ${i + 1}'s own stream ${k} is untouched`);
    });
  }
});

test("⚠⚠ the wrapped page is BALANCED — its own reader finds nothing wrong with what was written", async () => {
  const { doc } = await tagged(await drawingDoc({ text: true }));
  for (let i = 0; i < doc.getPageCount(); i++) {
    const whole = contentsOf(doc, i).map((r) => streamText(doc, r)).join("\n");
    assert.equal(pageProblem(bytesOf(whole)), null, `page ${i + 1}`);
    assert.equal((whole.match(/\bBDC\b/g) ?? []).length, 1, "exactly one sequence opened");
    assert.equal((whole.match(/\bEMC\b/g) ?? []).length, 1, "and exactly one closed");
  }
});

/** What pdf.js draws on a page, with the marked-content operators taken out. */
async function drawn(bytes: Uint8Array, page: number): Promise<{ ops: unknown[]; marks: number }> {
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const ol = await (await d.getPage(page)).getOperatorList();
  const MARK = new Set([pdfjs.OPS.beginMarkedContent, pdfjs.OPS.beginMarkedContentProps, pdfjs.OPS.endMarkedContent]);
  const ops: unknown[] = [];
  let marks = 0;
  ol.fnArray.forEach((fn: number, k: number) => {
    if (MARK.has(fn)) marks++;
    else {
      const args = JSON.stringify(ol.argsArray[k], (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v));
      /* ⚠ pdf.js names a loaded font `g_d<N>_f1`, where N counts the documents THIS PROCESS
         has opened — so the same font in the same file is a different string on the second
         load. The counter is taken out; the font's own number within the document stays. */
      ops.push([fn, args?.replace(/"g_d\d+_/g, '"g_d_')]);
    }
  });
  await d.loadingTask.destroy();
  return { ops, marks };
}
async function textOf(bytes: Uint8Array, page: number): Promise<string[]> {
  const d = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const tc = await (await d.getPage(page)).getTextContent();
  const out = tc.items.map((it) => ("str" in it ? `${it.str}@${it.transform.map((n: number) => n.toFixed(3)).join(",")}` : ""));
  await d.loadingTask.destroy();
  return out;
}

test("⚠⚠⚠ pdf.js draws EXACTLY what it drew before: the same operators with the same operands, plus the one sequence", async () => {
  for (const [what, src] of [
    ["a drawing with embedded text", await drawingDoc({ text: true, annotations: true })],
    ["a real file (sample.pdf)", exact(new Uint8Array(readFileSync(SAMPLE)))],
  ] as const) {
    const r = await tagForAccessibility(src, OPTS);
    assert.ok(r.ok, what);
    const pages = (await load(r.bytes)).getPageCount();
    assert.ok(pages > 0);
    for (let p = 1; p <= pages; p++) {
      const a = await drawn(new Uint8Array(src), p);
      const b = await drawn(r.bytes, p);
      assert.ok(a.ops.length > 0, `${what} page ${p}: the control — there IS something drawn to compare`);
      assert.deepEqual(b.ops, a.ops, `${what} page ${p}`);
      assert.equal(b.marks - a.marks, 2, `${what} page ${p}: one sequence opened and closed, and nothing else added`);
    }
  }
});

test("⚠⚠ the same TEXT at the same positions — the wrap moves nothing", async () => {
  const src = await drawingDoc({ text: true });
  const r = await tagForAccessibility(src, OPTS);
  assert.ok(r.ok);
  for (let p = 1; p <= 3; p++) {
    const a = await textOf(new Uint8Array(src), p);
    assert.ok(a.some((s) => s.startsWith("WALL TYPE")), "the control: the text is readable in the original");
    assert.deepEqual(await textOf(r.bytes, p), a);
  }
});

/* ───────────────────────────── the tree ───────────────────────────── */

test("⚠⚠ the tree walked back: Document → a Sect per page titled by its LABEL → one Figure owning MCID 0 on that page", async () => {
  const { doc } = await tagged(await drawingDoc(), { pageLabels: ["A-001", "A-101", null] });
  const t = tree(doc);
  assert.equal(name(t.root, "Type"), "/StructTreeRoot");
  assert.equal(name(t.document, "S"), "/Document");
  assert.equal(t.sects.length, 3);
  const labels = ["A-001", "A-101", "page 3"];
  doc.getPages().forEach((page, i) => {
    const sect = t.sects[i];
    assert.equal(name(sect, "S"), "/Sect");
    assert.equal(said(doc, sect.get(PDFName.of("T"))), labels[i], "a page with no label says its number, never an invented sheet name");
    const kids = t.kidsOf(sect);
    assert.equal(kids.length, 1);
    const fig = kids[0].el;
    assert.equal(name(fig, "S"), "/Figure");
    assert.equal(fig.get(PDFName.of("Pg")), page.ref, "the Figure names ITS page");
    assert.equal((fig.get(PDFName.of("K")) as PDFNumber).asNumber(), 0);
    assert.equal(said(doc, fig.get(PDFName.of("Alt"))), defaultSheetDescription(labels[i]));
    /* The join, from the page's side: /StructParents → the ParentTree → [the Figure]. */
    const key = (page.node.get(PDFName.of("StructParents")) as PDFNumber).asNumber();
    const owners = doc.context.lookup(t.parents.get(key)!, PDFArray).asArray();
    assert.deepEqual(owners, [kids[0].ref], "MCID 0 on this page belongs to this page's Figure and to nothing else");
  });
});

test("⚠⚠ every ParentTree key is used ONCE — a key shared by two pages would hand one sheet's content to another's Figure", async () => {
  const { doc } = await tagged(await drawingDoc({ annotations: true, widgets: "labelled" }));
  const t = tree(doc);
  const keys: number[] = [];
  for (const page of doc.getPages()) {
    keys.push((page.node.get(PDFName.of("StructParents")) as PDFNumber).asNumber());
    const annots = doc.context.lookup(page.node.get(PDFName.of("Annots")));
    if (annots instanceof PDFArray)
      for (const a of annots.asArray()) {
        const k = doc.context.lookup(a, PDFDict).get(PDFName.of("StructParent"));
        if (k) keys.push((k as PDFNumber).asNumber());
      }
  }
  assert.ok(keys.length > 3, "the control: pages AND annotations contributed keys");
  assert.equal(new Set(keys).size, keys.length, `keys ${keys.join(",")}`);
  assert.equal(t.pairs, keys.length, "the tree holds exactly the keys in use");
  assert.equal((t.root.get(PDFName.of("ParentTreeNextKey")) as PDFNumber).asNumber(), keys.length);
});

test("the catalog says it: Marked, a /Lang that is a STRING, DisplayDocTitle, and the title in both places", async () => {
  const { doc, bytes } = await tagged(await drawingDoc());
  assert.equal(doc.catalog.lookup(PDFName.of("MarkInfo"), PDFDict).get(PDFName.of("Marked"))?.toString(), "true");
  const lang = doc.catalog.get(PDFName.of("Lang"));
  assert.ok(lang instanceof PDFString, "⚠ §34.3's trap: a NAME (/en-US) reads plausibly and means nothing to a reader");
  assert.equal(lang.decodeText(), "en-US");
  assert.equal(doc.catalog.lookup(PDFName.of("ViewerPreferences"), PDFDict).get(PDFName.of("DisplayDocTitle"))?.toString(), "true");
  assert.equal(doc.getTitle(), OPTS.title);
  const report = await preflight(exact(bytes), "pdfua1");
  const failing = report.findings.filter((f) => f.severity === "fail").map((f) => f.rule);
  assert.deepEqual(failing, ["ua.xmpUaid"], "§34.3's own report: everything it checks passes EXCEPT the claim, which this step does not make");
});

/* ───────────────────────────── descriptions ───────────────────────────── */

test("⚠⚠ a sheet's description is the USER'S; the default is said only where they wrote none, and the report lists those sheets", async () => {
  const { doc, report } = await tagged(await drawingDoc(), {
    pageLabels: ["A-001", "A-101", "A-102"],
    sheetDescriptions: ["Site plan showing the building, the car park and the two site entrances", "   ", undefined],
  });
  const t = tree(doc);
  const alt = (i: number) => said(doc, t.kidsOf(t.sects[i])[0].el.get(PDFName.of("Alt")));
  assert.equal(alt(0), "Site plan showing the building, the car park and the two site entrances");
  assert.equal(alt(1), "Drawing sheet A-101", "blank is not a description");
  assert.equal(alt(2), "Drawing sheet A-102");
  assert.deepEqual(report.defaultDescriptions, [1, 2]);
});

test("⚠⚠ words survive as WRITTEN — parentheses, a backslash, and text outside ASCII", async () => {
  const hard = ["Plan (level 2) — see A-501)", "C:\\drawings\\rev(3", "Grundriss Erdgeschoß — 1:100 ✓"];
  const { doc } = await tagged(await drawingDoc(), { sheetDescriptions: hard, pageLabels: ["A(1)", "B\\2", "Ü-3"], title: "Set (rev 2) \\ final" });
  const t = tree(doc);
  hard.forEach((want, i) => assert.equal(said(doc, t.kidsOf(t.sects[i])[0].el.get(PDFName.of("Alt"))), want));
  assert.deepEqual(t.sects.map((s) => said(doc, s.get(PDFName.of("T")))), ["A(1)", "B\\2", "Ü-3"]);
  assert.equal(doc.getTitle(), "Set (rev 2) \\ final");
});

/* ───────────────────────────── annotations ───────────────────────────── */

/** Page 2's annotations after tagging, each with the element the ParentTree gives it. */
async function annotated(opts: Parameters<typeof drawingDoc>[0] = { annotations: true }, page = 1) {
  const r = await tagged(await drawingDoc(opts));
  const t = tree(r.doc);
  const annots = r.doc.context.lookup(r.doc.getPages()[page].node.get(PDFName.of("Annots")), PDFArray).asArray();
  const rows = annots.map((ref) => {
    const a = r.doc.context.lookup(ref, PDFDict);
    const key = a.get(PDFName.of("StructParent"));
    const el = key ? r.doc.context.lookup(t.parents.get((key as PDFNumber).asNumber())!, PDFDict) : null;
    return { ref, a, el, subtype: name(a, "Subtype") };
  });
  return { ...r, t, rows, page: r.doc.getPages()[page] };
}

test("⚠⚠ every annotation resolves through the ParentTree to ITS OWN element, which points back at it", async () => {
  const { doc, t, rows, page, report } = await annotated();
  const real = rows.filter((r) => r.subtype !== "/Popup");
  assert.equal(real.length, 6);
  for (const r of real) {
    assert.ok(r.el, `${r.subtype} has a /StructParent that resolves`);
    const k = doc.context.lookup(r.el!.get(PDFName.of("K")));
    /* ⚠ One reference, or — for a markup with a popup — the markup's and then the popup's. */
    const objr = k instanceof PDFArray ? doc.context.lookup(k.get(0), PDFDict) : (k as PDFDict);
    assert.equal(name(objr, "Type"), "/OBJR");
    assert.equal(objr.get(PDFName.of("Obj")), r.ref, "the element's object reference is THIS annotation");
    assert.equal(r.el!.get(PDFName.of("Pg")), page.ref);
  }
  assert.deepEqual(real.map((r) => name(r.el!, "S")), ["/Annot", "/Annot", "/Annot", "/Link", "/Link", "/Link"]);
  /* …and from the tree's side: the page's Sect holds the Figure and those six, in order. */
  const kids = t.kidsOf(t.sects[1]);
  assert.equal(kids.length, 7);
  assert.equal(name(page.node, "Tabs"), "/S", "the tab order follows the structure");
  assert.deepEqual([report.annotations, report.links, report.widgets], [3, 3, 0]);
});

test("⚠⚠ a POPUP sits inside ITS MARKUP'S element — a second reference there, no element and no words of its own", async () => {
  const { doc, rows, t } = await annotated();
  const popup = rows.find((r) => r.subtype === "/Popup")!;
  const commented = rows[0];
  assert.ok(popup.el, "⛔ the first version left it out of the tree, which veraPDF fails (UA-1 7.18.1-1): only UA-2 exempts a popup");
  assert.equal(popup.el, commented.el, "its /StructParent resolves to the element of the markup whose comment it shows");
  const refs = doc.context.lookup(commented.el!.get(PDFName.of("K")), PDFArray).asArray().map((k) => doc.context.lookup(k, PDFDict).get(PDFName.of("Obj")));
  assert.deepEqual(refs, [commented.ref, popup.ref], "the markup first, then its popup");
  assert.equal(said(doc, commented.el!.get(PDFName.of("Alt"))), "Verify wall type", "announced by the MARKUP'S words");
  assert.equal(t.kidsOf(t.sects[1]).length, 7, "and it added no element of its own: the Figure and six annotations");
});

test("⚠ a popup that belongs to nothing on its page gets its own element, announced as what it is", async () => {
  const src = await load(new Uint8Array(await drawingDoc({ annotations: true })));
  const annots = src.context.lookup(src.getPages()[1].node.get(PDFName.of("Annots")), PDFArray);
  const popup = annots.asArray().map((r) => src.context.lookup(r, PDFDict)).find((a) => name(a, "Subtype") === "/Popup")!;
  popup.delete(PDFName.of("Parent"));
  const { doc } = await tagged(exact(await src.save({ useObjectStreams: false })));
  const t = tree(doc);
  const kids = t.kidsOf(t.sects[1]);
  assert.equal(kids.length, 8, "one more element than when it had a parent");
  assert.equal(said(doc, kids[kids.length - 1].el.get(PDFName.of("Alt"))), "Popup annotation");
});

test("⚠⚠⚠ a markup's COMMENT is never written: what a reader announces goes on the ELEMENT, and the annotation is as it was", async () => {
  const { doc, rows } = await annotated();
  const [commented, subjectOnly, bare] = rows;
  const alt = (r: (typeof rows)[number]) => said(doc, r.el!.get(PDFName.of("Alt")));
  assert.equal(alt(commented), "Verify wall type", "the author's comment");
  assert.equal(alt(subjectOnly), "Cloud+", "else its subject — also the author's");
  assert.equal(alt(bare), "Square annotation", "else what KIND it is: a fact about the file, not a description of it");
  assert.equal(said(doc, commented.a.get(PDFName.of("Contents"))), "Verify wall type");
  assert.equal(subjectOnly.a.get(PDFName.of("Contents")), undefined, "⛔ the first draft wrote the announcement here — and this app would show it as a comment nobody typed");
  assert.equal(bare.a.get(PDFName.of("Contents")), undefined);
});

test("⚠⚠ a LINK is described by where it goes — read from its action — and a description it already has is kept", async () => {
  const { doc, rows } = await annotated();
  const [uri, jump, described] = rows.filter((r) => r.subtype === "/Link");
  const contents = (r: (typeof rows)[number]) => said(doc, r.a.get(PDFName.of("Contents")));
  assert.equal(contents(uri), "Link to https://example.com/spec");
  assert.equal(contents(jump), "Link to another place in this document");
  assert.equal(contents(described), "Door schedule", "its own words win");
  assert.equal(said(doc, described.el!.get(PDFName.of("Alt"))), "Door schedule");
});

test("⛔⛔ a form field's label is NEVER invented: an unlabelled widget gets a Form element with no /Alt, and is REPORTED by name", async () => {
  const { doc, rows, report } = await annotated({ widgets: "unlabelled" }, 0);
  assert.equal(rows.length, 2);
  for (const r of rows) {
    assert.equal(name(r.el!, "S"), "/Form");
    assert.equal(r.el!.get(PDFName.of("Alt")), undefined);
    assert.equal(r.a.get(PDFName.of("TU")), undefined, "`Text1` read aloud as a label is worse than silence (authorMetadata.ts)");
  }
  assert.deepEqual(report.unlabelledWidgets.sort(), ["Checked by", "Sheet.Revision"], "by FULLY QUALIFIED name — what the Accessibility dialog lists them as");
  assert.equal(report.widgets, 2);
  assert.ok(doc.catalog.has(PDFName.of("AcroForm")), "the form itself is untouched");
});

test("a widget the user HAS labelled is announced by that label", async () => {
  const { doc, rows, report } = await annotated({ widgets: "labelled" }, 0);
  assert.deepEqual(rows.map((r) => said(doc, r.el!.get(PDFName.of("Alt")))), ["Label for Checked by", "Label for kid"]);
  assert.deepEqual(report.unlabelledWidgets, []);
});

/* ───────────────────────────── refusals ───────────────────────────── */

test("⚠ the control: an untagged, unencrypted, unsigned document with a title and a language is NOT refused", async () => {
  const r = await tagForAccessibility(await drawingDoc(), OPTS);
  assert.ok(r.ok);
  assert.equal(r.report.pages, 3);
});

test("⛔ no language chosen: refused — it is never detected", async () => {
  for (const lang of ["", "   "]) {
    const r = await tagForAccessibility(await drawingDoc(), { ...OPTS, lang });
    assert.deepEqual(r, { ok: false, refusal: { kind: "no-language" } });
  }
});

test("⛔ no title anywhere: refused — but the document's OWN title is a stated fact and is used", async () => {
  const none = await tagForAccessibility(await drawingDoc(), { lang: "en", title: " " });
  assert.deepEqual(none, { ok: false, refusal: { kind: "no-title" } });
  const own = await tagForAccessibility(await drawingDoc({ title: "Issued for permit" }), { lang: "en", title: "" });
  assert.ok(own.ok);
  const doc = await load(own.bytes);
  assert.equal(doc.getTitle(), "Issued for permit");
  const xmp = new TextDecoder().decode(decodePDFRawStream(doc.catalog.lookup(PDFName.of("Metadata")) as PDFRawStream).decode());
  assert.match(xmp, /<dc:title>[\s\S]*Issued for permit/, "⚠ and it is put in the XMP packet, which an Info-only title never reached");
});

test("⛔ an ALREADY TAGGED document is refused — by either sign, and a copy this app tagged is one", async () => {
  const once = await tagForAccessibility(await drawingDoc(), OPTS);
  assert.ok(once.ok);
  const again = await tagForAccessibility(exact(once.bytes), OPTS);
  assert.deepEqual(again, { ok: false, refusal: { kind: "already-tagged" } });

  /* Each sign ALONE: a tree with no MarkInfo, and MarkInfo with no tree. */
  for (const drop of ["MarkInfo", "StructTreeRoot"]) {
    const doc = await load(once.bytes);
    doc.catalog.delete(PDFName.of(drop));
    const r = await tagForAccessibility(exact(await doc.save({ useObjectStreams: false })), OPTS);
    assert.deepEqual(r, { ok: false, refusal: { kind: "already-tagged" } }, `with /${drop} removed the other sign still refuses`);
  }
  assert.match(describeTagRefusal({ kind: "already-tagged" }), /already has accessibility tags/);
});

test("⛔ an encrypted document is refused before anything is read from its pages", async () => {
  const r = await tagForAccessibility(await encryptedDoc(), OPTS);
  assert.deepEqual(r, { ok: false, refusal: { kind: "encrypted" } });
});

test("⛔⛔ a SIGNED document is refused — found through the form AND through the page alone", async () => {
  for (const where of ["acroform", "widget-only"] as const) {
    const r = await tagForAccessibility(await signedDoc(where), OPTS);
    assert.deepEqual(r, { ok: false, refusal: { kind: "signed", fields: 1 } }, `${where}: "no catalog form" is not "no signatures"`);
  }
  assert.match(describeTagRefusal({ kind: "signed", fields: 2 }), /2 signatures/);
});

test("⚠ an EMPTY signature field is not a signature: nothing has been signed, so nothing would break", async () => {
  const doc = await load(new Uint8Array(await signedDoc("acroform")));
  const field = doc.context.lookup(doc.context.lookup(doc.getPages()[0].node.get(PDFName.of("Annots")), PDFArray).get(0), PDFDict);
  field.delete(PDFName.of("V"));
  const r = await tagForAccessibility(exact(await doc.save({ useObjectStreams: false })), OPTS);
  assert.ok(r.ok);
});

test("⛔⛔ a page whose content cannot be wrapped refuses the WHOLE copy, by that sheet's label", async () => {
  const cases: [string, RegExp][] = [
    ["/OC /Layer1 BDC 0 0 10 10 re f", /leaves a marked-content sequence open/],
    ["EMC", /closes a marked-content sequence it never opened/],
    ["BT /F1 12 Tf", /ends inside a text object/],
  ];
  for (const [raw, why] of cases) {
    const r = await tagForAccessibility(await drawingDoc({ rawPage1: raw }), { ...OPTS, pageLabels: ["A-001"] });
    assert.equal(r.ok, false, raw);
    if (r.ok) continue;
    assert.equal(r.refusal.kind, "unreadable-page");
    if (r.refusal.kind !== "unreadable-page") continue;
    assert.equal(r.refusal.page, 0);
    assert.equal(r.refusal.label, "A-001");
    assert.match(r.refusal.why, why);
    assert.match(describeTagRefusal(r.refusal), /Sheet A-001 could not be tagged[\s\S]*No copy was written/);
  }
});

test("⚠ what is NOT a reason to refuse: an unbalanced `q`, and marked content that is balanced", async () => {
  assert.equal(pageProblem(bytesOf("q 1 0 0 1 10 10 cm 0 0 5 5 re f")), null, "graphics state does not nest with marked content, and real producers leave one open");
  assert.equal(pageProblem(bytesOf("/OC /L1 BDC 0 0 5 5 re f EMC BT ET")), null);
  const r = await tagForAccessibility(await drawingDoc({ rawPage1: "q 0 0 5 5 re f /OC /L1 BDC 1 1 2 2 re f EMC" }), OPTS);
  assert.ok(r.ok);
  assert.deepEqual(r.report.artifactPages, []);
});

/* ───────────────────────────── before the form ───────────────────────────── */

test("⚠⚠ the facts the form is built from: the document's OWN title or none, its pages, its unlabelled fields", async () => {
  const bare = await readTagFacts(await drawingDoc({ widgets: "unlabelled" }));
  assert.deepEqual(bare, { ok: true, facts: { title: null, pages: 3, unlabelledWidgets: ["Checked by", "Sheet.Revision"], artifactPages: [] } });
  const titled = await readTagFacts(await drawingDoc({ title: "  Issued for permit ", widgets: "labelled", rawPage1: "/Artifact BMC EMC" }));
  assert.deepEqual(titled, { ok: true, facts: { title: "Issued for permit", pages: 3, unlabelledWidgets: [], artifactPages: [0] } });
});

test("⚠⚠ every refusal that does not depend on what is typed is known BEFORE the form — the same ones the tagger gives", async () => {
  const once = await tagForAccessibility(await drawingDoc(), OPTS);
  assert.ok(once.ok);
  const cases: [string, ArrayBuffer, string][] = [
    ["already tagged", exact(once.bytes), "already-tagged"],
    ["encrypted", await encryptedDoc(), "encrypted"],
    ["signed", await signedDoc("widget-only"), "signed"],
    ["an unwrappable page", await drawingDoc({ rawPage1: "BT" }), "unreadable-page"],
  ];
  for (const [what, src, kind] of cases) {
    const early = await readTagFacts(src, ["A-001"]);
    const late = await tagForAccessibility(src, { ...OPTS, pageLabels: ["A-001"] });
    assert.equal(early.ok, false, what);
    assert.deepEqual(early, late, `${what}: one definition — the dialog and the tagger cannot disagree`);
    assert.equal(!early.ok && early.refusal.kind, kind);
  }
  /* ⚠ And it does NOT refuse for what the form is about to ask: no language, no title. */
  assert.equal((await readTagFacts(await drawingDoc())).ok, true);
});

/* ───────────────────────────── the claim ───────────────────────────── */

const xmpOf = async (bytes: Uint8Array): Promise<string> => {
  const doc = await load(bytes);
  return new TextDecoder().decode(decodePDFRawStream(doc.catalog.lookup(PDFName.of("Metadata")) as PDFRawStream).decode());
};

test("⚠⚠ the tagging step itself NEVER claims conformance", async () => {
  const r = await tagForAccessibility(await drawingDoc(), OPTS);
  assert.ok(r.ok);
  assert.doesNotMatch(await xmpOf(r.bytes), /pdfuaid/);
});

test("⚠⚠ the claim is written when nothing this build can check stands against it — and then §34.3's report agrees", async () => {
  const r = await saveTaggedCopy(await drawingDoc({ text: true, annotations: true, widgets: "labelled" }), OPTS);
  assert.ok(r.ok);
  assert.equal(r.copy.claimsPdfUa, true);
  assert.deepEqual(r.copy.withheld, []);
  assert.match(await xmpOf(r.copy.bytes), /xmlns:pdfuaid="http:\/\/www\.aiim\.org\/pdfua\/ns\/id\/"[\s\S]*<pdfuaid:part>1<\/pdfuaid:part>/);
  const report = await preflight(exact(r.copy.bytes), "pdfua1");
  assert.deepEqual(report.findings.filter((f) => f.severity === "fail"), []);
});

test("⛔⛔ the claim is WITHHELD, with the reason in words, for each thing that stands against it", async () => {
  const cases: [string, ArrayBuffer, RegExp][] = [
    ["an unlabelled form field", await drawingDoc({ widgets: "unlabelled" }), /Form field with no label/],
    ["a font that is not embedded (sample.pdf)", exact(new Uint8Array(readFileSync(SAMPLE))), /[Ff]ont/],
    ["content already marked as an artifact", await drawingDoc({ rawPage1: "/Artifact BMC 0 0 5 5 re f EMC" }), /already mark part of their content as an artifact/],
  ];
  for (const [what, src, why] of cases) {
    const r = await saveTaggedCopy(src, OPTS);
    assert.ok(r.ok, what);
    assert.equal(r.copy.claimsPdfUa, false, what);
    assert.ok(r.copy.withheld.length > 0, `${what}: withheld is empty EXACTLY when the claim is made`);
    assert.ok(r.copy.withheld.some((w) => why.test(w)), `${what}: ${r.copy.withheld.join(" | ")}`);
    assert.doesNotMatch(await xmpOf(r.copy.bytes), /pdfuaid/, `${what}: and the file does not say it conforms`);
    /* ⚠ The copy is still WRITTEN and still tagged — withholding the claim is not a refusal. */
    assert.ok((await load(r.copy.bytes)).catalog.has(PDFName.of("StructTreeRoot")), what);
  }
});

test("⚠ a page that already marks an artifact is REPORTED by index, both spellings of the operator", async () => {
  for (const raw of ["/Artifact BMC 0 0 5 5 re f EMC", "/Artifact <</Type /Pagination>> BDC 0 0 5 5 re f EMC"]) {
    const r = await tagForAccessibility(await drawingDoc({ rawPage1: raw }), OPTS);
    assert.ok(r.ok);
    assert.deepEqual(r.report.artifactPages, [0], raw);
  }
});

test("⚠⚠ an existing XMP packet is EDITED, never replaced — and one this build cannot edit gets no claim", async () => {
  const withXmp = async (xmp: string) => {
    const doc = await load(new Uint8Array(await drawingDoc()));
    doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.stream(xmp, { Type: PDFName.of("Metadata"), Subtype: PDFName.of("XML") })));
    return exact(await doc.save({ useObjectStreams: false }));
  };
  const producer = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>AutoCAD 2026 - English</xmp:CreatorTool></rdf:Description></rdf:RDF></x:xmpmeta>`;
  const kept = await saveTaggedCopy(await withXmp(producer), OPTS);
  assert.ok(kept.ok);
  assert.equal(kept.copy.claimsPdfUa, true);
  const xmp = await xmpOf(kept.copy.bytes);
  assert.match(xmp, /<xmp:CreatorTool>AutoCAD 2026 - English<\/xmp:CreatorTool>/, "the producer's own record survives");
  assert.match(xmp, /<pdfuaid:part>1<\/pdfuaid:part>/);

  const odd = await saveTaggedCopy(await withXmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><something-else/></x:xmpmeta>`), OPTS);
  assert.ok(odd.ok);
  assert.equal(odd.copy.claimsPdfUa, false);
  assert.ok(odd.copy.withheld.length > 0);
  assert.match(await xmpOf(odd.copy.bytes), /<something-else\/>/, "left exactly as it was");
  assert.equal(await claimPdfUa(odd.copy.bytes), null, "a claim is not worth mangling somebody's metadata for");
});

test("the claim is written once: claiming a copy that already claims changes nothing", async () => {
  const r = await saveTaggedCopy(await drawingDoc(), OPTS);
  assert.ok(r.ok && r.copy.claimsPdfUa);
  const again = await claimPdfUa(r.copy.bytes);
  assert.equal(again, r.copy.bytes);
});

/* ───────────────────── Phase 2 & Phase 3 (text & title block) ───────────────────── */

test("Phase 2: exposeTextRuns tags text objects as /P in content-stream order with multi-MCID /Figure and identical pdf.js output", async () => {
  const doc = await drawingDoc({ text: true, annotations: true, widgets: "labelled" });
  const loaded = await load(new Uint8Array(doc));
  // Add a second graphics stream on page 1 after text to verify multi-MCID /Figure.
  const extra = loaded.context.register(loaded.context.stream("q 10 10 20 20 re S Q"));
  const p0 = loaded.getPages()[0];
  const prev = p0.node.get(PDFName.of("Contents"));
  const list = prev instanceof PDFArray ? prev.asArray() : prev ? [prev] : [];
  p0.node.set(PDFName.of("Contents"), loaded.context.obj([...list, extra]));
  const src = exact(await loaded.save({ useObjectStreams: false }));

  const res = await saveTaggedCopy(src, { ...OPTS, exposeTextRuns: true });
  assert.ok(res.ok);
  assert.equal(res.copy.report.textExposed, true);
  assert.ok((res.copy.report.textRuns ?? 0) >= 3);
  assert.equal(res.copy.claimsPdfUa, true, `expected PDF/UA claim cleanly: ${res.copy.withheld.join("; ")}`);

  const out = await load(res.copy.bytes);
  const t = tree(out);
  for (let i = 0; i < out.getPageCount(); i++) {
    const kids = t.kidsOf(t.sects[i]);
    const tags = kids.map((k) => name(k.el, "S"));
    assert.ok(tags.includes("/Figure"), `page ${i + 1} retains its Figure`);
    assert.ok(tags.includes("/P"), `page ${i + 1} exposes /P elements`);
    assert.ok(!tags.some((tag) => /^\/H\d*$/.test(tag ?? "")), "never promotes headings");
    const whole = contentsOf(out, i).map((r) => streamText(out, r)).join("\n");
    assert.equal(pageProblem(bytesOf(whole)), null, `page ${i + 1} stream balanced`);
    const a = await drawn(new Uint8Array(src), i + 1);
    const b = await drawn(res.copy.bytes, i + 1);
    assert.deepEqual(b.ops, a.ops, `page ${i + 1} drawing operators preserved`);
    assert.deepEqual(await textOf(res.copy.bytes, i + 1), await textOf(new Uint8Array(src), i + 1));
  }
});

test("Phase 2: top-level /Artifact blocks stay outside /Figure so PDF/UA claim succeeds cleanly", async () => {
  const src = await drawingDoc({ text: true, rawPage1: "/Artifact BMC 0 0 5 5 re f EMC" });
  const res = await saveTaggedCopy(src, { ...OPTS, exposeTextRuns: true });
  assert.ok(res.ok);
  assert.deepEqual(res.copy.report.artifactPages, [], "top-level artifacts are separated from figures");
  assert.equal(res.copy.claimsPdfUa, true, `withheld: ${res.copy.withheld.join("; ")}`);
  const pf = await preflight(exact(res.copy.bytes), "pdfua1");
  assert.deepEqual(pf.findings.filter((f) => f.severity === "fail"), []);
});

test("Phase 3: titleBlockRect hoists title-block /P first in /Sect and populates /Sect /T with label fallback", async () => {
  const fontkit = (await import("@pdf-lib/fontkit")).default;
  const { rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const ttf = new Uint8Array(
    readFileSync(new URL("../../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", import.meta.url)),
  );
  const font = await doc.embedFont(ttf, { subset: false });

  // Sheet 1: body note drawn first in stream order, title block drawn after in bottom-right.
  const p1 = doc.addPage([792, 612]);
  p1.drawText("GENERAL NOTES", { x: 80, y: 500, size: 12, font });
  p1.drawRectangle({ x: 40, y: 40, width: 712, height: 532, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  p1.drawText("FLOOR PLAN A-101", { x: 640, y: 70, size: 14, font });

  // Sheet 2: body note only, empty title-block corner -> falls back to pageLabels[1].
  const p2 = doc.addPage([792, 612]);
  p2.drawText("ROOF FRAMING", { x: 80, y: 500, size: 12, font });
  p2.drawRectangle({ x: 40, y: 40, width: 712, height: 532, borderColor: rgb(0, 0, 0), borderWidth: 1 });

  const src = exact(await doc.save({ useObjectStreams: false }));
  const res = await saveTaggedCopy(src, {
    ...OPTS,
    pageLabels: ["Sheet 1", "A-102"],
    titleBlockRect: { minX: 600, minY: 40, maxX: 760, maxY: 120 },
    titleBlockTexts: ["FIRST FLOOR PLAN", ""],
  });
  assert.ok(res.ok);
  assert.equal(res.copy.report.titleBlockPages, 1);
  assert.equal(res.copy.report.titleBlockRuns, 1);

  const out = await load(res.copy.bytes);
  const t = tree(out);
  assert.equal(said(out, t.sects[0].get(PDFName.of("T"))), "FIRST FLOOR PLAN");
  assert.equal(said(out, t.sects[1].get(PDFName.of("T"))), "A-102", "empty title block falls back to page label");

  const p1Kids = t.kidsOf(t.sects[0]).map((k) => name(k.el, "S"));
  assert.deepEqual(p1Kids, ["/P", "/Figure", "/P"], "title-block /P precedes /Figure before body /P without duplication");
});

test("segmentPageStream falls back safely on unterminated inline images", () => {
  const seg = segmentPageStream(bytesOf("BT /F1 12 Tf (Hello) Tj ET\nBI /W 2 /H 1 /CS /G /BPC 8 ID \x01\x02"));
  assert.equal(seg.fallback, true);
});

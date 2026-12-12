import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFArray, PDFNumber, PDFString, PDFDict } from "pdf-lib";
import { readDestinations, readEmbeddedFiles } from "./nameTree.ts";

/**
 * The name-tree reader that replaces pdf.js 6's, which enumerates nothing.
 *
 * ## ⚠⚠ WHY THIS FILE AND NOT JUST THE THREE CALLERS
 *
 * `namedDests`, `subsetRoundTrip` and `stitchRoundTrip` all exercise ONE tree
 * shape — a single flat node, because that is what `pdf-lib` writes. The forms
 * that break readers are the ones no test here produces by accident: a
 * two-level `/Kids` tree (what Acrobat writes), the pre-1.2 catalog `/Dests`
 * dictionary, and a tree whose kid points back at its parent. Each is built by
 * hand below.
 *
 * ⚠ Every expectation is what **pdf.js 4.10.38 returned for the same bytes**,
 * measured 2026-09-06 — including the value shape, `[{num,gen}, {name:"XYZ"},
 * …]`. The replacement is pinned to the behaviour it replaces, not to what
 * looked reasonable while writing it.
 */

function dest(doc: PDFDocument, pageRef: unknown): PDFArray {
  const arr = PDFArray.withContext(doc.context);
  arr.push(pageRef as never);
  arr.push(PDFName.of("XYZ"));
  arr.push(PDFNumber.of(100));
  arr.push(PDFNumber.of(700));
  arr.push(PDFNumber.of(0));
  return arr;
}

/** A single flat `/Names [ key value … ]` node — what pdf-lib writes. */
async function flatTree(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([612, 792]), doc.addPage([612, 792])];
  const names = PDFArray.withContext(doc.context);
  for (const [n, i] of [["alpha", 0], ["beta", 1]] as [string, number][]) {
    names.push(PDFString.of(n));
    names.push(dest(doc, pages[i].ref));
  }
  const d = PDFDict.withContext(doc.context);
  d.set(PDFName.of("Names"), names);
  const nd = PDFDict.withContext(doc.context);
  nd.set(PDFName.of("Dests"), d);
  doc.catalog.set(PDFName.of("Names"), nd);
  return doc.save();
}

/** A two-level tree with `/Kids` and `/Limits` — the form Acrobat writes. */
async function kidsTree(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([612, 792]), doc.addPage([612, 792])];
  const leaf = (n: string, i: number) => {
    const names = PDFArray.withContext(doc.context);
    names.push(PDFString.of(n));
    names.push(dest(doc, pages[i].ref));
    const lf = PDFDict.withContext(doc.context);
    lf.set(PDFName.of("Names"), names);
    const lim = PDFArray.withContext(doc.context);
    lim.push(PDFString.of(n));
    lim.push(PDFString.of(n));
    lf.set(PDFName.of("Limits"), lim);
    return doc.context.register(lf);
  };
  const kids = PDFArray.withContext(doc.context);
  kids.push(leaf("alpha", 0));
  kids.push(leaf("beta", 1));
  const root = PDFDict.withContext(doc.context);
  root.set(PDFName.of("Kids"), kids);
  const nd = PDFDict.withContext(doc.context);
  nd.set(PDFName.of("Dests"), doc.context.register(root));
  doc.catalog.set(PDFName.of("Names"), nd);
  return doc.save();
}

/** The pre-1.2 form: `/Dests` in the catalog, a dictionary keyed by NAME. */
async function oldForm(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([612, 792]), doc.addPage([612, 792])];
  const dests = PDFDict.withContext(doc.context);
  dests.set(PDFName.of("alpha"), dest(doc, pages[0].ref));
  dests.set(PDFName.of("beta"), dest(doc, pages[1].ref));
  doc.catalog.set(PDFName.of("Dests"), doc.context.register(dests));
  return doc.save();
}

const XYZ = [{ name: "XYZ" }, 100, 700, 0];

for (const [label, build] of [
  ["a flat /Names node", flatTree],
  ["a two-level /Kids tree — what Acrobat writes", kidsTree],
  ["the pre-1.2 catalog /Dests dictionary", oldForm],
] as const) {
  test(`⚠⚠ destinations are read from ${label}`, async () => {
    const got = await readDestinations(await build());
    assert.deepEqual(Object.keys(got).sort(), ["alpha", "beta"], `got ${JSON.stringify(Object.keys(got))}`);
    // ⚠ The page stays a REF — `readNamedDestinations` hands it to pdf.js's
    // getPageIndex, which needs {num, gen}. Resolving it here would break that.
    const [ref, ...rest] = got.alpha;
    assert.equal(typeof (ref as { num?: number })?.num, "number", "the page ref was resolved away");
    assert.deepEqual(rest, XYZ, "the destination arguments changed shape");
  });
}

test("⚠⚠ a /Kids CYCLE terminates — this walks untrusted structure", async () => {
  /*
   * ⚠ Every PDF this app opens is attacker-supplied. A kid pointing back at its
   * own parent is trivially authorable, and without the `seen` set the walk
   * never returns — a hang with no error, on file open.
   */
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const root = PDFDict.withContext(doc.context);
  const rootRef = doc.context.nextRef();
  const names = PDFArray.withContext(doc.context);
  names.push(PDFString.of("alpha"));
  names.push(dest(doc, page.ref));
  const leaf = PDFDict.withContext(doc.context);
  leaf.set(PDFName.of("Names"), names);
  const kids = PDFArray.withContext(doc.context);
  kids.push(doc.context.register(leaf));
  kids.push(rootRef); // ⚠ back at itself
  root.set(PDFName.of("Kids"), kids);
  doc.context.assign(rootRef, root);
  const nd = PDFDict.withContext(doc.context);
  nd.set(PDFName.of("Dests"), rootRef);
  doc.catalog.set(PDFName.of("Names"), nd);

  const got = await readDestinations(await doc.save());
  assert.deepEqual(Object.keys(got), ["alpha"], "the cycle changed what was read");
});

test("⚠⚠ an embedded file comes back with its BYTES, under both of its names", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  await doc.attach(new TextEncoder().encode('{"v":2,"markups":[]}'), "amalgative-markups.json",
    { mimeType: "application/json" });
  const files = await readEmbeddedFiles(await doc.save());
  assert.ok(files, "the reader refused a document that is not encrypted");
  const content = files.get("amalgative-markups.json");
  assert.ok(content, `not found: ${JSON.stringify([...files.keys()])}`);
  assert.equal(new TextDecoder().decode(content), '{"v":2,"markups":[]}');
});

test("⛔ an ENCRYPTED document is REFUSED, not answered wrongly", async () => {
  /*
   * ⚠⚠ pdf-lib does not decrypt. With `ignoreEncryption` the structure parses
   * and every stream stays ciphertext, so an attachment would decode to rubbish
   * that still parses as SOMETHING — and a corrupt markup payload OVERWRITES
   * the user's work, where a missing one merely fails to restore it.
   */
  const { encryptedPdfForTest } = await import("./encryptedFixture.ts");
  const files = await readEmbeddedFiles(encryptedPdfForTest("open-me"));
  assert.equal(files, null, "an encrypted document was answered instead of refused");
});

test("⚠ a document with no destinations reads as empty, not as a throw", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  assert.deepEqual(Object.keys(await readDestinations(await doc.save())), []);
});

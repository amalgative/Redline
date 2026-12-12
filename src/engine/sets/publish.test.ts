import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { packageSet, packageSources } from "./publish.ts";
import {
  DEFAULT_SET_OPTIONS, sortSetEntries, type PdfSet, type SetEntry, type SetOptions,
} from "./sets.ts";
import { readAttachments } from "../attachments/attachments.ts";

/**
 * Sets ▸ Publish ▸ **Package** (§1190).
 *
 * ## ⚠⚠ Combine (§1188) is deliberately NOT tested here — it is `collateSet`
 *
 * `printSet.ts`'s `collateSet` already builds "one PDF, sheets in Set order",
 * and `printSet.test.ts` covers it. A `combineSet` written here on 2026-08-06
 * was **deleted before it shipped** as a near-duplicate — see `publish.ts`'s
 * header for why the C1 guard did not prevent that (its probe was the NAME
 * `combineSet`, and the behaviour ships under another one).
 *
 * ## The oracle, and why it is not a field assertion
 *
 * Package is verified through **`readAttachments`** — this repo's own reader,
 * written independently of anything here. A portfolio the app that made it
 * cannot read is not a portfolio. Asserting the arguments went in would pass on
 * a file no viewer can open.
 *
 * ⚠ `PROJECT_STATE.md` §8.5 records twenty-one losses found by sweeping rather
 * than asserting named fields; these follow that shape.
 */

/** A PDF whose i-th page is `100 + i` points wide — the page's own identity. */
async function fixture(pages: number, base = 100): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([base + i, 300]);
  return d.save();
}

/** `readAttachments` takes an ArrayBuffer; a Uint8Array's buffer may be a slice. */
const asArrayBuffer = (u: Uint8Array): ArrayBuffer =>
  u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

// ── §1190 Package ───────────────────────────────────────────────────────────

test("§1190 — every source file is embedded WHOLE and reads back", () => {
  return (async () => {
    // The oracle is this repo's own reader: a portfolio its own app cannot read
    // is not a portfolio.
    const a = await fixture(3, 100);
    const b = await fixture(2, 200);
    const r = await packageSet([{ fileName: "a.pdf", bytes: a }, { fileName: "b.pdf", bytes: b }]);
    assert.equal(r.fileCount, 2);
    assert.deepEqual(r.skipped, []);
    const names = (await readAttachments(asArrayBuffer(r.bytes))).map((x) => x.name).sort();
    assert.deepEqual(names, ["a.pdf", "b.pdf"]);
  })();
});

test("⚠⚠ an embedded file is byte-identical — Package must not re-save the source", () => {
  return (async () => {
    // The point of Package over Combine is that the recipient gets the ORIGINAL
    // documents. Round-tripping them through pdf-lib would silently drop
    // whatever this app does not model.
    const a = await fixture(3, 100);
    const r = await packageSet([{ fileName: "a.pdf", bytes: a }]);
    const got = (await readAttachments(asArrayBuffer(r.bytes)))[0];
    assert.deepEqual(Array.from(got.bytes ?? []), Array.from(a), "embedded bytes must equal the input exactly");
  })();
});

test("⚠ duplicate file names are RENAMED, never dropped", () => {
  return (async () => {
    // Two different drawings both called A-101.pdf is the normal case in a bid
    // set. A name tree keyed by name would keep only the last.
    const a = await fixture(1, 100);
    const b = await fixture(1, 200);
    const r = await packageSet([
      { fileName: "A-101.pdf", bytes: a },
      { fileName: "A-101.pdf", bytes: b },
    ]);
    assert.equal(r.fileCount, 2, "both must survive");
    const names = (await readAttachments(asArrayBuffer(r.bytes))).map((x) => x.name).sort();
    assert.deepEqual(names, ["A-101 (2).pdf", "A-101.pdf"], "the extension is kept on the renamed copy");
  })();
});

test("⚠⚠ the catalog carries /Collection — without it a viewer shows loose attachments", () => {
  return (async () => {
    const a = await fixture(1, 100);
    const r = await packageSet([{ fileName: "a.pdf", bytes: a }]);
    const doc = await PDFDocument.load(r.bytes);
    const collection = doc.catalog.get(PDFName.of("Collection"));
    assert.ok(collection, "no /Collection entry — this is not a portfolio");
  })();
});

test("⚠⚠ a cover PAGE exists — a portfolio-blind viewer shows pages, not files", () => {
  return (async () => {
    // Most browser viewers ignore /Collection entirely. Without a cover the
    // recipient opens a blank or zero-page file and concludes it is corrupt.
    const a = await fixture(1, 100);
    const r = await packageSet([{ fileName: "a.pdf", bytes: a }], { title: "Bid Set" });
    const doc = await PDFDocument.load(r.bytes);
    assert.ok(doc.getPageCount() >= 1, "a portfolio with no page is unopenable in a plain viewer");
  })();
});

test("⚠ an empty source is reported rather than embedded as a broken entry", () => {
  return (async () => {
    const a = await fixture(1, 100);
    const r = await packageSet([
      { fileName: "a.pdf", bytes: a },
      { fileName: "empty.pdf", bytes: new Uint8Array() },
    ]);
    assert.equal(r.fileCount, 1);
    assert.equal(r.skipped.length, 1);
    assert.equal(r.skipped[0].fileName, "empty.pdf");
  })();
});

test("packaging nothing still yields a readable PDF", () => {
  return (async () => {
    // ⚠ Deliberately NOT symmetric with `collateSet`, which returns empty bytes
    // when nothing was collatable. A portfolio with no files is still a real
    // document because the cover page exists; a combined PDF with no pages is
    // not a file at all.
    const r = await packageSet([]);
    assert.equal(r.fileCount, 0);
    const doc = await PDFDocument.load(r.bytes);
    assert.ok(doc.getPageCount() >= 1);
  })();
});

test("⚠⚠ this module does NOT export a combiner — Combine is `collateSet`", () => {
  return (async () => {
    // An exemption is a claim, so it gets the test that it still holds. A
    // second collator here would be the "two export paths reasoning separately
    // about one artifact" failure that has already cost this branch four
    // defects — and a near-duplicate was in fact written and deleted on
    // 2026-08-06. If you are re-adding one, you have to delete this first,
    // which is the point.
    const mod = await import("./publish.ts");
    const combiners = Object.keys(mod).filter((k) => /combine|collate|merge/i.test(k));
    assert.deepEqual(combiners, [], "use printSet.ts's collateSet");
  })();
});

/* ── The Set's order reaches the portfolio (driven 2026-08-12) ────────────── */

const entry = (fileName: string, pageIndex: number): SetEntry => ({
  docId: null, path: `/set/${fileName}`, fileName, pageIndex,
  pageLabel: String(pageIndex + 1), sheetName: undefined,
});

const setOf = (entries: SetEntry[], options: Partial<SetOptions> = {}): PdfSet => ({
  id: "s", name: "Set", entries, path: null,
  options: { ...DEFAULT_SET_OPTIONS, ...options },
});

test("⚠⚠ Package lists the sources in the SET's order, not the order they were added", () => {
  // Driven: a Set of A-102.pdf (2 pages) added before A-101.pdf (3 pages),
  // default sort. The panel, Combine and Print Set all began with A-101; the
  // portfolio's cover page began with A-102.
  const set = setOf([
    entry("A-102.pdf", 0), entry("A-102.pdf", 1),
    entry("A-101.pdf", 0), entry("A-101.pdf", 1), entry("A-101.pdf", 2),
  ]);
  assert.deepEqual(packageSources(set).map((e) => e.fileName), ["A-101.pdf", "A-102.pdf"]);
});

test("⚠ the order is `sortSetEntries`' own answer, not a copy of it", () => {
  // Pinned against the function rather than against an expected list, so the
  // portfolio cannot drift from the panel the way the drawing log did. Every
  // Sort By mode, including the two where storage order and Set order agree.
  const entries = [
    entry("A-102.pdf", 0), entry("A-102.pdf", 1),
    entry("A-101.pdf", 0), entry("A-101.pdf", 1), entry("A-101.pdf", 2),
  ];
  for (const sortBy of ["pageLabel", "fileNameThenLabel", "fileNameThenIndex", "manual"] as const) {
    for (const sortOrder of ["alphabeticAscending", "alphabeticDescending"] as const) {
      const set = setOf(entries, { sortBy, sortOrder });
      const firstSeen: string[] = [];
      for (const e of sortSetEntries(set.entries, set.options)) {
        if (!firstSeen.includes(e.fileName)) firstSeen.push(e.fileName);
      }
      assert.deepEqual(
        packageSources(set).map((e) => e.fileName), firstSeen, `${sortBy}/${sortOrder}`,
      );
    }
  }
});

test("⚠ one source, however many sheets it contributes", () => {
  const set = setOf([entry("A-101.pdf", 0), entry("A-101.pdf", 1), entry("A-101.pdf", 2)]);
  assert.equal(packageSources(set).length, 1);
});

test("⚠⚠ the EmbeddedFiles name tree is written SORTED, whatever order the Set is in", async () => {
  // PDF 32000-1 §7.9.6: a name tree's keys "shall be sorted", because a reader
  // may binary-search them. pdf-lib pushes in attach order, so a Set holding
  // A-102 before A-101 produced an unsorted tree — valid-looking, and outside
  // the format.
  const r = await packageSet([
    { fileName: "A-102.pdf", bytes: await fixture(2) },
    { fileName: "A-101.pdf", bytes: await fixture(3) },
    { fileName: "A-100.pdf", bytes: await fixture(1) },
  ]);
  const doc = await PDFDocument.load(r.bytes);
  const names = doc.catalog.lookup(PDFName.of("Names"), PDFDict);
  const arr = names.lookup(PDFName.of("EmbeddedFiles"), PDFDict).lookup(PDFName.of("Names"), PDFArray);
  const keys: string[] = [];
  for (let i = 0; i < arr.size(); i += 2) keys.push((arr.get(i) as PDFHexString).decodeText());
  assert.deepEqual(keys, ["A-100.pdf", "A-101.pdf", "A-102.pdf"]);
  assert.deepEqual([...keys].sort(), keys, "the tree is in lexical order");
  // ⚠ And the files themselves are all still there — sorting must not drop a pair.
  const read = await readAttachments(asArrayBuffer(r.bytes));
  assert.equal(read.length, 3);
});

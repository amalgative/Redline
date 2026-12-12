import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFDict, PDFName, PDFHexString, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import {
  DEFAULT_OPTIMIZE_OPTIONS,
  analyzeDocument,
  formatSize,
  reduceFileSize,
  repairPdf,
  savedPercent,
} from "./optimize.ts";
import { fixtureAbsent, BB_TEST } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * Exercised against the real fixture as well as synthesized files: a rewrite
 * that works on a PDF this code also generated proves much less than one that
 * survives a file Revu wrote.
 */

const FIXTURE = BB_TEST;

function readFixture(): ArrayBuffer {
  const b = new Uint8Array(readFileSync(FIXTURE));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const toAB = (u: Uint8Array): ArrayBuffer =>
  u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

/** A small document with the removable extras attached. */
async function docWithExtras(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  // Private application data on the page.
  const piece = doc.context.obj({ SomeApp: { LastModified: PDFHexString.of("00") } });
  page.node.set(PDFName.of("PieceInfo"), doc.context.register(piece));
  // Document-level JavaScript + an embedded file, both under /Names.
  const names = doc.context.obj({
    JavaScript: doc.context.obj({ Names: [] }),
    EmbeddedFiles: doc.context.obj({ Names: [] }),
  });
  doc.catalog.set(PDFName.of("Names"), doc.context.register(names));
  doc.catalog.set(PDFName.of("StructTreeRoot"), doc.context.register(doc.context.obj({})));
  doc.catalog.set(PDFName.of("MarkInfo"), doc.context.register(doc.context.obj({ Marked: true })));
  return toAB(await doc.save());
}

// ── analysis ────────────────────────────────────────────────────────────────

test("the analysis reports what the document actually carries", async () => {
  const found = await analyzeDocument(await docWithExtras());
  const by = Object.fromEntries(found.map((c) => [c.id, c]));
  assert.equal(by.pieceInfo.present, true);
  assert.equal(by.javascript.present, true);
  assert.equal(by.attachments.present, true);
  assert.equal(by.structureTree.present, true);
  assert.equal(by.objectStreams.present, true, "a rewrite is always on offer");
});

test("a plain document offers the rewrite and nothing else", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const found = await analyzeDocument(toAB(await doc.save()));
  const present = found.filter((c) => c.present).map((c) => c.id);
  assert.deepEqual(present, ["objectStreams"]);
});

test("the destructive candidates carry a warning in their note", async () => {
  const found = await analyzeDocument(await docWithExtras());
  for (const id of ["attachments", "metadata", "structureTree"]) {
    const c = found.find((x) => x.id === id);
    assert.ok(c && c.note.includes("⚠"), `${id} must warn about what it costs`);
  }
});

test("the analysis reads the real Revu fixture without throwing", { skip: NO_BB }, async () => {
  const found = await analyzeDocument(readFixture());
  assert.ok(found.length > 0);
  assert.ok(found.some((c) => c.id === "objectStreams" && c.present));
});

// ── reduce ──────────────────────────────────────────────────────────────────

test("⚠ defaults keep attachments, metadata and accessibility tags", async () => {
  // A size feature that quietly strips a screen-reader's tags, or someone's
  // attached file, is doing something nobody asked for.
  assert.equal(DEFAULT_OPTIMIZE_OPTIONS.attachments, false);
  assert.equal(DEFAULT_OPTIMIZE_OPTIONS.metadata, false);
  assert.equal(DEFAULT_OPTIMIZE_OPTIONS.structureTree, false);
});

test("removing an option actually removes it from the written file", async () => {
  const src = await docWithExtras();
  const res = await reduceFileSize(src, {
    attachments: true,
    javascript: true,
    pieceInfo: true,
    structureTree: true,
  });
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  const names = back.catalog.get(PDFName.of("Names"));
  assert.equal(back.catalog.get(PDFName.of("StructTreeRoot")), undefined);
  assert.equal(back.catalog.get(PDFName.of("MarkInfo")), undefined,
    "MarkInfo must go with the tree, or the file claims to be tagged when it isn't");
  assert.equal(back.getPages()[0].node.get(PDFName.of("PieceInfo")), undefined);
  if (names) {
    const d = back.context.lookup(names);
    assert.ok(d instanceof PDFDict, "/Names should still resolve to a dictionary");
    assert.equal(d.get(PDFName.of("EmbeddedFiles")), undefined);
    assert.equal(d.get(PDFName.of("JavaScript")), undefined);
  }
  assert.ok(res.removed.includes("attachments"));
  assert.ok(res.removed.includes("structureTree"));
});

test("defaults leave the protected things in place", async () => {
  const res = await reduceFileSize(await docWithExtras());
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.ok(back.catalog.get(PDFName.of("StructTreeRoot")), "tags must survive the default run");
  assert.ok(!res.removed.includes("attachments"));
  assert.ok(!res.removed.includes("structureTree"));
});

test("an option that finds nothing is not reported as removed", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  const res = await reduceFileSize(toAB(await doc.save()), { attachments: true, thumbnails: true });
  assert.ok(!res.removed.includes("attachments"), "nothing was there to remove");
  assert.ok(!res.removed.includes("thumbnails"));
});

test("the real fixture still opens, with all its pages, after a default reduce", { skip: NO_BB }, async () => {
  const src = readFixture();
  const before = await PDFDocument.load(src, { throwOnInvalidObject: false });
  const res = await reduceFileSize(src);
  const after = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(after.getPageCount(), before.getPageCount(), "a reduce must not lose pages");
  assert.equal(res.before, src.byteLength);
  assert.equal(res.after, res.bytes.length);
  assert.equal(res.saved, res.before - res.after);
});

test("⚠ growth is reported rather than hidden", { skip: NO_BB }, async () => {
  // A file already written by a better serializer comes back larger. Silently
  // overwriting it in a feature called Reduce File Size is the worst outcome.
  const res = await reduceFileSize(readFixture());
  assert.equal(res.grew, res.after >= res.before, "`grew` must track the real numbers");
  if (res.grew) assert.ok(res.saved <= 0, "a grown file cannot report a saving");
});

test("annotations survive a reduce — they are content, not overhead", { skip: NO_BB }, async () => {
  const src = readFixture();
  const res = await reduceFileSize(src);
  const after = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  const annots = after
    .getPages()
    .reduce((n, p) => n + (p.node.Annots()?.size() ?? 0), 0);
  assert.ok(annots > 0, "the fixture's markups must still be there");
});

// ── repair ──────────────────────────────────────────────────────────────────

test("repair round-trips the real fixture and keeps its pages", { skip: NO_BB }, async () => {
  const src = readFixture();
  const res = await repairPdf(src);
  const after = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  const before = await PDFDocument.load(src, { throwOnInvalidObject: false });
  assert.equal(after.getPageCount(), before.getPageCount());
  assert.ok(res.notes.some((n) => /page/i.test(n)));
  assert.ok(res.notes.some((n) => /Cross-reference/i.test(n)));
});

test("repair gives a page with no MediaBox a real one", async () => {
  // Classic "displays wrongly": every viewer guesses a different default.
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 400]);
  page.node.delete(PDFName.of("MediaBox"));
  const res = await repairPdf(toAB(await doc.save()));
  assert.ok(res.notes.some((n) => /MediaBox/.test(n)), res.notes.join(" | "));
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  const box = back.getPages()[0].getMediaBox();
  assert.equal(box.width, 612);
  assert.equal(box.height, 792);
});

/**
 * A one-page document whose `/MediaBox` sits `depth` `/Pages` nodes above the
 * leaf. `depth: 0` is the ordinary pdf-lib page; `1` is the immediate parent;
 * `2` puts an intermediate node in between, which is what a balanced page tree
 * looks like and what the old one-level check could not see.
 */
async function boxAtDepth(depth: 0 | 1 | 2): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([1224, 792]); // deliberately NOT US Letter
  if (depth === 0) return toAB(await doc.save());
  const rootRef = doc.catalog.get(PDFName.of("Pages")) as PDFRef;
  const root = doc.context.lookup(rootRef) as PDFDict;
  const leafRef = doc.context.getObjectRef(page.node)!;
  const mb = page.node.get(PDFName.of("MediaBox"))!;
  page.node.delete(PDFName.of("MediaBox"));
  if (depth === 2) {
    const mid = doc.context.obj({ Type: "Pages", Parent: rootRef, Kids: [leafRef], Count: 1 });
    const midRef = doc.context.register(mid);
    root.set(PDFName.of("Kids"), doc.context.obj([midRef]));
    page.node.set(PDFName.of("Parent"), midRef);
  }
  root.set(PDFName.of("MediaBox"), mb);
  return toAB(await doc.save());
}

/**
 * ⚠⚠⚠ **REPAIR USED TO RESIZE A REAL SHEET TO US LETTER AND CALL IT A FIX.**
 * `/MediaBox` is inheritable (§7.7.3.4) and the page tree may be any depth
 * (§7.7.3.2) — a set written as a balanced tree keeps a leaf's box on its
 * GRANDparent. The old check read the leaf, then one `Parent()`, then gave up,
 * so a 1224×792 sheet came back 612×792 with a note claiming a repair.
 *
 * ⚠⚠ **Depth 0 and 1 are in the table on purpose.** They both passed before the
 * fix, so a mutant that reverts the ascent must be killed by depth 2 alone —
 * and a "fix" that simply stopped setting the box would pass all three here and
 * die on the test below it. **The pair is the guard, not either half.**
 */
for (const depth of [0, 1, 2] as const) {
  test(`repair keeps a 1224×792 sheet whose /MediaBox is ${depth} node(s) up`, async () => {
    const res = await repairPdf(await boxAtDepth(depth));
    assert.equal(
      res.notes.some((n) => /MediaBox/.test(n)),
      false,
      `nothing was missing, so nothing should have been "fixed": ${res.notes.join(" | ")}`,
    );
    const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
    const box = back.getPages()[0].getMediaBox();
    assert.equal(box.width, 1224);
    assert.equal(box.height, 792);
  });
}

test("repair drops an /Annots that is not an array", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.node.set(PDFName.of("Annots"), PDFName.of("Broken"));
  const res = await repairPdf(toAB(await doc.save()));
  assert.ok(res.notes.some((n) => /Annots/.test(n)), res.notes.join(" | "));
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(back.getPages()[0].node.get(PDFName.of("Annots")), undefined);
});

test("repair reports sizes both ways round", { skip: NO_BB }, async () => {
  const src = readFixture();
  const res = await repairPdf(src);
  assert.equal(res.before, src.byteLength);
  assert.equal(res.after, res.bytes.length);
});

// ── reporting ───────────────────────────────────────────────────────────────

test("savedPercent never goes negative — `grew` is what says that", () => {
  assert.equal(savedPercent(1000, 900), 10);
  assert.equal(savedPercent(1000, 1000), 0);
  assert.equal(savedPercent(1000, 1200), 0);
  assert.equal(savedPercent(0, 0), 0);
});

test("formatSize reads like a file manager", () => {
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(2048), "2 KB");
  assert.equal(formatSize(5 * 1024 * 1024), "5.0 MB");
});

/**
 * ⚠⚠⚠ **"DOCUMENT JAVASCRIPT" READ ONE CONTAINER AND ITS OWN NOTE NAMED THE ONE
 * IT MISSED.** It looked in `/Names /JavaScript` alone and called the result
 * *"scripts that run on open"* — while the entry literally named for running on
 * open is the catalogue's `/OpenAction` (§12.3.2, §12.6.4.16), and `/AA` holds
 * will-close, will-save and will-print. Measured 2026-09-02: a document whose
 * only script was an `/OpenAction` reported **no JavaScript at all** and kept it
 * through a run with the option ON.
 *
 * ⚠⚠ **The removal half and the KEEP half are one guard.** `/OpenAction` is a
 * destination array on most ordinary files, so a version that deleted it on
 * presence would pass every "the script is gone" assertion here and throw away
 * the opening view of every document that has one.
 */
const jsDoc = async (build: (doc: PDFDocument) => void): Promise<ArrayBuffer> => {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  build(doc);
  return toAB(await doc.save());
};

const jsAction = (doc: PDFDocument, src: string) =>
  doc.context.register(doc.context.obj({ S: "JavaScript", JS: src }));

test("⚠⚠ document JavaScript in /OpenAction is seen and removed", async () => {
  const src = await jsDoc((doc) => {
    doc.catalog.set(PDFName.of("OpenAction"), jsAction(doc, "app.launchURL('http://x')"));
  });
  const found = await analyzeDocument(src);
  assert.equal(found.find((c) => c.id === "javascript")!.present, true);

  const res = await reduceFileSize(src, { javascript: true });
  assert.ok(res.removed.includes("javascript"));
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(back.catalog.get(PDFName.of("OpenAction")), undefined);
});

test("⚠⚠ an /OpenAction that is a DESTINATION survives — it is not a script", async () => {
  // The common case: "open at page 1, fit the width". §12.3.2.
  const src = await jsDoc((doc) => {
    const page = doc.getPages()[0];
    doc.catalog.set(
      PDFName.of("OpenAction"),
      doc.context.obj([doc.context.getObjectRef(page.node)!, PDFName.of("Fit")]),
    );
  });
  assert.equal((await analyzeDocument(src)).find((c) => c.id === "javascript")!.present, false);

  const res = await reduceFileSize(src, { javascript: true });
  assert.ok(!res.removed.includes("javascript"), "nothing scriptable was there");
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.notEqual(back.catalog.get(PDFName.of("OpenAction")), undefined);
});

test("⚠⚠ an /OpenAction that is a NON-script ACTION survives too", async () => {
  const src = await jsDoc((doc) => {
    const page = doc.getPages()[0];
    doc.catalog.set(
      PDFName.of("OpenAction"),
      doc.context.register(
        doc.context.obj({ S: "GoTo", D: [doc.context.getObjectRef(page.node)!, PDFName.of("Fit")] }),
      ),
    );
  });
  const res = await reduceFileSize(src, { javascript: true });
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.notEqual(back.catalog.get(PDFName.of("OpenAction")), undefined);
});

test("⚠⚠ catalogue /AA loses its script entries ONE AT A TIME", async () => {
  const src = await jsDoc((doc) => {
    const page = doc.getPages()[0];
    doc.catalog.set(
      PDFName.of("AA"),
      doc.context.obj({
        WC: jsAction(doc, "app.alert('closing')"),
        WP: doc.context.register(
          doc.context.obj({ S: "GoTo", D: [doc.context.getObjectRef(page.node)!, PDFName.of("Fit")] }),
        ),
      }),
    );
  });
  assert.equal((await analyzeDocument(src)).find((c) => c.id === "javascript")!.present, true);

  const res = await reduceFileSize(src, { javascript: true });
  assert.ok(res.removed.includes("javascript"));
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  const aa = back.context.lookup(back.catalog.get(PDFName.of("AA")));
  assert.ok(aa instanceof PDFDict, "the whole /AA was taken, not just the script");
  assert.equal(aa.get(PDFName.of("WC")), undefined);
  assert.notEqual(aa.get(PDFName.of("WP")), undefined);
});

test("⚠ an /AA left with nothing in it is dropped rather than kept empty", async () => {
  const src = await jsDoc((doc) => {
    doc.catalog.set(PDFName.of("AA"), doc.context.obj({ WS: jsAction(doc, "app.alert('saving')") }));
  });
  const res = await reduceFileSize(src, { javascript: true });
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(back.catalog.get(PDFName.of("AA")), undefined);
});

/**
 * ⚠⚠⚠ **UNLINKING IS NOT REMOVING, AND EVERY OPTION IN THIS MODULE BELIEVED IT
 * WAS.** Its header used to say *"pdf-lib serializes the object GRAPH, so
 * anything no longer referenced simply isn't written"*. Measured 2026-09-02 it is
 * false — `save()` writes every indirect object in the context — so removing six
 * keys took out six keys and **left all six payloads extractable**, 1302 bytes
 * to 1234, while the report claimed seven removals.
 *
 * ⚠⚠ **AND A GREEN TEST SUITE SAID NOTHING, BECAUSE OF THE FIXTURE.** The
 * attachments test attached `EmbeddedFiles: { Names: [] }` — an EMPTY name tree
 * with no file behind it — so there was no payload to leave behind. *A survival
 * is a claim about your fixture before it is a claim about your code.*
 *
 * ⚠ **The oracle DECODES.** A byte grep cannot see a flate stream, and the first
 * attempt at this measurement reported the payload gone because of it.
 */
const payloadReachable = (doc: PDFDocument, needle: string): boolean => {
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      try {
        if (Buffer.from(decodePDFRawStream(obj).decode()).toString("latin1").includes(needle)) return true;
      } catch { /* undecodable */ }
      continue;
    }
    try { if (obj.toString().includes(needle)) return true; } catch { /* unprintable */ }
  }
  return false;
};

/** One document with a REAL payload behind every removable option. */
async function loadedDoc(): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const mk = (s: string) => doc.context.register(doc.context.flateStream(s));
  const spec = doc.context.register(
    doc.context.obj({ Type: "Filespec", F: "a.txt", UF: "a.txt",
      EF: doc.context.obj({ F: mk("PAYLOAD-EMBEDDEDFILE") }) }),
  );
  doc.catalog.set(PDFName.of("Names"), doc.context.register(doc.context.obj({
    EmbeddedFiles: doc.context.obj({ Names: [doc.context.obj("a.txt"), spec] }),
    JavaScript: doc.context.obj({
      Names: [doc.context.obj("s"),
        doc.context.register(doc.context.obj({ S: "JavaScript", JS: "PAYLOAD-JAVASCRIPT" }))],
    }),
  })));
  doc.catalog.set(PDFName.of("Metadata"), mk("<x:xmpmeta>PAYLOAD-XMP</x:xmpmeta>"));
  page.node.set(PDFName.of("Thumb"), mk("PAYLOAD-THUMBNAIL"));
  page.node.set(PDFName.of("PieceInfo"), doc.context.register(doc.context.obj({
    SomeApp: doc.context.obj({ Private: mk("PAYLOAD-PIECEINFO") }) })));
  doc.catalog.set(PDFName.of("StructTreeRoot"), doc.context.register(doc.context.obj({
    Type: "StructTreeRoot",
    // ⚠ /Pg points BACK at a live page. The sweep must reach it and refuse it.
    K: doc.context.register(doc.context.obj({
      Type: "StructElem", S: "P", Pg: doc.context.getObjectRef(page.node)!,
      K: mk("PAYLOAD-STRUCTTREE"),
    })),
  })));
  return toAB(await doc.save());
}

const PAYLOADS = ["PAYLOAD-EMBEDDEDFILE", "PAYLOAD-JAVASCRIPT", "PAYLOAD-XMP",
  "PAYLOAD-THUMBNAIL", "PAYLOAD-PIECEINFO", "PAYLOAD-STRUCTTREE"] as const;

test("⚠⚠⚠ every removal takes the BYTES, not just the key", async () => {
  const src = await loadedDoc();
  const before = await PDFDocument.load(src, { throwOnInvalidObject: false });
  // The oracle is worthless if it cannot see them to begin with.
  for (const p of PAYLOADS) {
    assert.ok(payloadReachable(before, p), `${p} is not in the fixture — the check would be vacuous`);
  }

  const res = await reduceFileSize(src, {
    attachments: true, javascript: true, thumbnails: true,
    metadata: true, structureTree: true, pieceInfo: true,
  });
  const after = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  const survivors = PAYLOADS.filter((p) => payloadReachable(after, p));
  assert.deepEqual(survivors, [], `still extractable after "removal": ${survivors.join(", ")}`);
  assert.ok(res.saved > 0, `nothing was actually saved: ${res.before} -> ${res.after}`);
});

test("⚠⚠ the page /StructTreeRoot pointed AT survives — the closure reaches it, the count saves it", async () => {
  const res = await reduceFileSize(await loadedDoc(), { structureTree: true });
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(back.getPageCount(), 1);
  assert.deepEqual(back.getPages()[0].getSize(), { width: 300, height: 300 });
});

test("⚠⚠ NOT a garbage collector — an object the file ARRIVED with unreferenced stays", async () => {
  /**
   * The restriction is the design, not an oversight. A reference this walk
   * cannot see would make general collection destructive, so only objects THIS
   * RUN detached are candidates. `objectGraph.ts`.
   */
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  doc.context.register(doc.context.flateStream("ARRIVED-ORPHANED"));
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.flateStream("PAYLOAD-XMP")));
  const src = toAB(await doc.save());

  const res = await reduceFileSize(src, { metadata: true });
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(payloadReachable(back, "PAYLOAD-XMP"), false, "the detached object should be gone");
  assert.equal(payloadReachable(back, "ARRIVED-ORPHANED"), true, "this run did not detach it");
});

/**
 * ⚠⚠⚠ **THE OWNER'S RULING, 2026-09-02: A FILE ATTACHED BY AN ANNOTATION IS AN
 * ATTACHMENT.** A PDF holds attachments in two unrelated places — the
 * catalogue's `/Names /EmbeddedFiles` and a `/FileAttachment` annotation on a
 * page (§12.5.6.15) — and this feature read one. Measured before the ruling: a
 * document whose only attachment was an annotation reported *"not present"* and
 * kept the payload through a run with the option ON.
 *
 * ⚠⚠ **The `/Popup` goes with it and a neighbour does NOT**, which is the pair
 * that makes this a guard rather than a licence to clear `/Annots`.
 */
test("⚠⚠ an attachment placed on a PAGE is seen, and its file goes with it", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const spec = doc.context.register(doc.context.obj({
    Type: "Filespec", F: "payroll.txt", UF: "payroll.txt",
    EF: doc.context.obj({ F: doc.context.register(doc.context.flateStream("SECRET-PAYROLL")) }),
  }));
  const attachRef = doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "FileAttachment", Rect: [10, 10, 30, 30], FS: spec,
  }));
  const popupRef = doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "Popup", Rect: [40, 10, 200, 90], Parent: attachRef,
  }));
  (doc.context.lookup(attachRef) as PDFDict).set(PDFName.of("Popup"), popupRef);
  // A neighbour that must survive: this is a Reduce File Size option, not a
  // licence to clear the page's markups.
  const noteRef = doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "Square", Rect: [100, 100, 200, 200], Contents: "KEEP-THIS-MARKUP",
  }));
  page.node.set(PDFName.of("Annots"), doc.context.obj([attachRef, popupRef, noteRef]));
  const src = toAB(await doc.save());

  const before = await PDFDocument.load(src, { throwOnInvalidObject: false });
  assert.ok(payloadReachable(before, "SECRET-PAYROLL"), "vacuous fixture");
  assert.equal((await analyzeDocument(src)).find((c) => c.id === "attachments")!.present, true);

  const res = await reduceFileSize(src, { attachments: true });
  assert.ok(res.removed.includes("attachments"));
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(payloadReachable(back, "SECRET-PAYROLL"), false, "the attached file is still in the file");

  const annots = back.getPages()[0].node.Annots();
  assert.equal(annots?.size(), 1, "the attachment and its popup should go, and nothing else");
  const left = back.context.lookup(annots!.get(0)) as PDFDict;
  assert.equal(String(left.get(PDFName.of("Subtype"))), "/Square");
  assert.ok(payloadReachable(back, "KEEP-THIS-MARKUP"), "an unrelated markup was taken with it");
});

test("⚠ a page whose only annotation was the attachment loses /Annots rather than keeping an empty one", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const spec = doc.context.register(doc.context.obj({
    Type: "Filespec", F: "a.txt", EF: doc.context.obj({ F: doc.context.register(doc.context.flateStream("X")) }),
  }));
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "FileAttachment", Rect: [1, 1, 2, 2], FS: spec }))]));
  const res = await reduceFileSize(toAB(await doc.save()), { attachments: true });
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(back.getPages()[0].node.get(PDFName.of("Annots")), undefined);
});

test("⚠ attachments OFF leaves an attachment annotation exactly where it is", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const spec = doc.context.register(doc.context.obj({
    Type: "Filespec", F: "a.txt", EF: doc.context.obj({ F: doc.context.register(doc.context.flateStream("KEEP-PAYLOAD")) }),
  }));
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "FileAttachment", Rect: [1, 1, 2, 2], FS: spec }))]));
  const res = await reduceFileSize(toAB(await doc.save()), { attachments: false });
  assert.ok(!res.removed.includes("attachments"));
  const back = await PDFDocument.load(res.bytes, { throwOnInvalidObject: false });
  assert.equal(back.getPages()[0].node.Annots()?.size(), 1);
  assert.ok(payloadReachable(back, "KEEP-PAYLOAD"));
});

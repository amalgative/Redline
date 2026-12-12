import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString, PDFArray, PDFDict, PDFRef } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { enrichAnnot, readAnnotDicts } from "./annotDicts.ts";
import { markupsFromAnnots, type RawAnnot } from "./pdfAnnotImport.ts";
import { exportAnnotatedPdf } from "../export/exportPdf.ts";
import { addReply, canEditReply, deleteReply, editReply, replyRows } from "../../ui/panels/MarkupsListPanel.tsx";
import type { Markup } from "../scene/markup.ts";
import { readFileSync } from "node:fs";
import { fixtureAbsent, BB_REPLIES, BB_REPLIES_OURS } from "../testing/fixtures.ts";

/**
 * **A reply is not a markup — and we used to make two of every one.**
 *
 * ⚠⚠ Measured 2026-08-20 (`docs/REPLIES.md`). A `/Square` with two replies
 * imported as **THREE markups**: the shape plus two stray sticky notes stacked
 * at its corner, because a reply's `/Rect` is degenerate. And a save wrote those
 * notes out AGAIN beside the untouched originals — so **every save pinned
 * another duplicate pair onto the drawing.**
 *
 * ⚠ The fix is not the reply MODEL, which is still unscoped pending a Revu
 * fixture. It is that an annotation we do not model must not be turned into a
 * different one we do. The originals pass through a save untouched, so the
 * conversation survives in the file and is simply not shown here — the owner's
 * call, rather than folding it into `comments`, which is a different field and
 * could not be un-merged afterwards.
 */

/** Build a page of annotations and run it through the real import. */
async function importOf(build: (ctx: PDFDocument["context"], parent: PDFRef) => PDFRef[]): Promise<{
  markups: Markup[]; consumed: string[]; skipped: { subtype: string; count: number }[]; bytes: Uint8Array;
}> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const ctx = doc.context;
  const parent = ctx.register(ctx.obj({
    Type: "Annot", Subtype: "Square", Rect: [100, 600, 300, 680],
    C: [1, 0, 0], T: PDFString.of("Alice"), NM: PDFString.of("PARENT-1"),
    Contents: PDFString.of("Check this dimension"), F: 4,
  }));
  page.node.set(PDFName.of("Annots"), ctx.obj([parent, ...build(ctx, parent)]) as PDFArray);
  const bytes = await doc.save();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const dicts = await readAnnotDicts(ab).catch(() => new Map());
  const jd = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pg = await jd.getPage(1);
  const view = pg.view as number[];
  const raw = (await pg.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
  const en = raw.map((a) => {
    const d = a.id ? dicts.get(a.id) : undefined;
    return d ? enrichAnnot(a, d) : a;
  });
  let n = 0;
  const r = markupsFromAnnots(en, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `m${n++}`, layerId: null,
  });
  await jd.loadingTask.destroy();
  return { ...r, bytes };
}

/** Run a whole file through the real import — used by the fixture tests. */
async function importFile(bytes: Uint8Array): Promise<Markup[]> {
  const dicts = await readAnnotDicts(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    .catch(() => new Map());
  const jd = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out: Markup[] = [];
  for (let p = 1; p <= jd.numPages; p++) {
    const pg = await jd.getPage(p);
    const view = pg.view as number[];
    const raw = (await pg.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
    const en = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`, layerId: null,
    });
    out.push(...markups);
  }
  await jd.loadingTask.destroy();
  return out;
}

const reply = (ctx: PDFDocument["context"], parent: PDFRef, who: string, text: string, rt = true) =>
  ctx.register(ctx.obj({
    Type: "Annot", Subtype: "Text", Rect: [100, 600, 100, 600], IRT: parent,
    ...(rt ? { RT: PDFName.of("R") } : {}),
    T: PDFString.of(who), Contents: PDFString.of(text), F: 4,
  }));

test("⚠⚠ a markup with replies imports as ONE markup, not one per reply", async () => {
  const { markups, consumed, skipped } = await importOf((ctx, p) => [
    reply(ctx, p, "Bob", "Agreed, it is 2400 not 2450"),
    reply(ctx, p, "Alice", "Fixed on rev C"),
  ]);
  assert.equal(markups.length, 1, `${markups.length} markups from one shape and two replies`);
  assert.equal(markups[0].type, "rectangle", "the parent itself was lost");
  // ⚠ CONSUMED, not skipped. We recognised the reply exactly; reporting it as an
  // unsupported subtype would send the next reader hunting a missing importer.
  assert.equal(consumed.length, 3, `${consumed.length} consumed, expected the shape and both replies`);
  assert.deepEqual(skipped, [], `replies were reported as unsupported: ${skipped.map((x) => x.subtype).join(", ")}`);
});

test("⚠⚠ a reply with NO /RT is still a reply — the spec's default is /R", async () => {
  /**
   * ISO 32000-1 §12.5.6.4: `/RT` defaults to `/R`. The state-reply branch in
   * `annotDicts` already relies on that ("`/RT` is absent in some producers'
   * output"), so detection keyed on `/RT /R` being PRESENT would let a whole
   * producer's replies through as sticky notes.
   */
  const { markups } = await importOf((ctx, p) => [reply(ctx, p, "Carol", "No /RT at all", false)]);
  assert.equal(markups.length, 1, "a reply with no /RT became a markup");
});

test("⚠⚠ …and the save reproduces the thread exactly — no duplicate notes", async () => {
  const { markups, bytes } = await importOf((ctx, p) => [
    reply(ctx, p, "Bob", "Agreed"),
    reply(ctx, p, "Alice", "Fixed on rev C"),
  ]);
  const out = await exportAnnotatedPdf(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    markups, { markupOutput: "annotations" },
  );
  const back = await PDFDocument.load(out);
  let total = 0, irt = 0;
  for (const page of back.getPages()) {
    const an = page.node.Annots();
    if (!an) continue;
    for (let i = 0; i < an.size(); i++) {
      const a = an.lookup(i, PDFDict);
      if (!a) continue;
      total++;
      if (a.get(PDFName.of("IRT")) instanceof PDFRef) irt++;
    }
  }
  // ⚠ Three in, three out. Before the fix this was FIVE — the originals plus a
  // sticky note for each reply — and it grew by two on every save.
  assert.equal(total, 3, `${total} annotations after a save, expected the 3 that went in`);
  assert.equal(irt, 2, `${irt} replies survived, expected both`);
});

test("⚠⚠ a /RT /Group member is NOT a reply — it is a tool-chest stamp", async () => {
  /**
   * THE CONTROL THAT MATTERS. `/IRT` means two things: a REPLY and Revu's
   * grouping. Dropping every `/IRT` would eat the parts of every tool-chest
   * stamp in `BB_test.pdf` — 28 of them — which is the "my stamps exploded"
   * failure in reverse, and far worse than the defect being fixed.
   */
  const { markups } = await importOf((ctx, p) => [
    ctx.register(ctx.obj({
      Type: "Annot", Subtype: "Square", Rect: [320, 600, 400, 680], C: [0, 0, 1],
      IRT: p, RT: PDFName.of("Group"), T: PDFString.of("Alice"), F: 4,
    })),
  ]);
  assert.equal(markups.length, 2, "a grouped stamp part was dropped as if it were a reply");
});

test("⚠ a plain sticky note with no /IRT still imports — the other control", async () => {
  // A `/Text` annotation IS our `note` markup. Over-matching on subtype rather
  // than on `/IRT` would silently delete every sticky note in every file.
  const { markups } = await importOf((ctx) => [
    ctx.register(ctx.obj({
      Type: "Annot", Subtype: "Text", Rect: [400, 600, 420, 620],
      T: PDFString.of("Alice"), Contents: PDFString.of("a real note"), F: 4,
    })),
  ]);
  assert.equal(markups.length, 2, "a standalone sticky note was dropped");
  assert.ok(markups.some((m) => m.type === "note"), "the note did not import as a note");
});

/* ── what REVU actually writes, measured ─────────────────────────────────── */

/**
 * **`fixtures/BB_replies.pdf` — authored in Revu 20, 2026-08-20.**
 *
 * ⚠⚠ Every assertion above was written from ISO 32000-1. This is the file that
 * says whether the spec describes what Revu does, and on the one question that
 * decided the detection rule **it does not**:
 *
 * ```
 *   30R  /Square  IRT=-     RT=-   F=4     the markup
 *   32R  /Text    IRT=30R   RT=-   F=28    reply to it
 *   35R  /Text    IRT=30R   RT=-   F=28    reply to it
 *   38R  /Text    IRT=32R   RT=-   F=28    reply to the REPLY
 * ```
 *
 * ⚠⚠ **Revu writes NO `/RT` AT ALL** — not `/RT /R` — relying on §12.5.6.4's
 * default. Detection keyed on `/RT /R` being PRESENT would let **every Revu
 * reply through as a sticky note**, which is the whole defect. The
 * spec-derived test above turns out to be the case that actually occurs.
 *
 * ⚠⚠ **A reply to a reply points `/IRT` at the REPLY** (`38R → 32R`), so a Revu
 * thread is a genuine TREE in the file, not a flat list its UI renders as one.
 * That answers `docs/REPLIES.md` question 4: the model needs `inReplyTo`.
 *
 * ⚠ **`/F 28`, not `/F 2`.** 4 Print + 8 NoZoom + 16 NoRotate — Revu does NOT
 * hide a comment reply; it is a fixed-size icon on the sheet. ⚠ That is the
 * opposite of the choice `pdfAnnots.ts` makes for a REVIEW STATE, and correctly
 * so: a state is metadata, a comment is something a person should see.
 *
 * ⚠ The `/Rect` is an 18×20 icon box at the parent's bottom-left, NOT degenerate,
 * and all three replies share it — so they stack.
 */
test("⚠⚠ Revu's own reply thread imports as ONE markup", { skip: fixtureAbsent(BB_REPLIES) }, async () => {
  const b = new Uint8Array(readFileSync(BB_REPLIES));
  const dicts = await readAnnotDicts(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
    .catch(() => new Map());
  const jd = await pdfjs.getDocument({ data: b.slice() }).promise;
  const out: Markup[] = [];
  for (let p = 1; p <= jd.numPages; p++) {
    const pg = await jd.getPage(p);
    const view = pg.view as number[];
    const raw = (await pg.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
    const en = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`, layerId: null,
    });
    out.push(...markups);
  }
  await jd.loadingTask.destroy();
  assert.equal(out.length, 1, `${out.length} markups from Revu's one shape and three replies`);
  assert.equal(out[0].type, "rectangle");
  assert.equal(out.filter((m) => m.type === "note").length, 0, "a Revu reply came in as a sticky note");
});

test("⚠⚠ Revu writes NO /RT, and nests a reply to a reply — both measured", { skip: fixtureAbsent(BB_REPLIES) }, async () => {
  /**
   * ⚠ These are the FACTS the detection rule and the future model rest on, so
   * they are asserted against the file rather than described in a comment. If
   * they fail, either the fixture was replaced or Revu changed — investigate,
   * do not update (`ENVIRONMENT.md`).
   */
  const doc = await PDFDocument.load(readFileSync(BB_REPLIES), { updateMetadata: false, throwOnInvalidObject: false });
  const replies: { self: number; irt: number; rt: string | undefined; f: number | undefined }[] = [];
  let markup: number | undefined;
  for (const page of doc.getPages()) {
    const an = page.node.Annots();
    if (!an) continue;
    for (let i = 0; i < an.size(); i++) {
      const ref = an.get(i);
      const a = an.lookup(i, PDFDict);
      if (!a || !(ref instanceof PDFRef)) continue;
      const irt = a.get(PDFName.of("IRT"));
      const rt = a.get(PDFName.of("RT"));
      const f = a.lookup(PDFName.of("F")) as unknown as { asNumber?(): number };
      if (String(a.get(PDFName.of("Subtype"))) === "/Square") markup = ref.objectNumber;
      if (irt instanceof PDFRef) {
        replies.push({
          self: ref.objectNumber, irt: irt.objectNumber,
          rt: rt instanceof PDFName ? rt.asString() : undefined,
          f: f?.asNumber?.(),
        });
      }
    }
  }
  assert.equal(replies.length, 3, `${replies.length} replies in the fixture, expected 3`);
  assert.ok(markup !== undefined, "the parent /Square is missing");

  // ⚠⚠ NO /RT. Keying detection on `/RT /R` being present would miss every one.
  for (const r of replies) {
    assert.equal(r.rt, undefined, `Revu wrote /RT ${r.rt} — the detection rule's premise changed`);
    // ⚠ 4 Print + 8 NoZoom + 16 NoRotate. NOT 2 (Hidden): a comment reply is a
    // visible icon, unlike the review-state reply `pdfAnnots.ts` writes.
    assert.equal(r.f, 28, `reply /F is ${r.f}, expected 28 — Revu does not hide a comment reply`);
  }

  // ⚠⚠ THE ONE THAT DECIDES THE MODEL. Two replies point at the markup; one
  // points at a REPLY. A flat list could not express that.
  const toMarkup = replies.filter((r) => r.irt === markup);
  const toReply = replies.filter((r) => r.irt !== markup);
  assert.equal(toMarkup.length, 2, "expected two replies on the markup itself");
  assert.equal(toReply.length, 1, "expected one reply to a reply");
  assert.ok(
    toMarkup.some((r) => r.self === toReply[0].irt),
    "the nested reply does not point at another reply — Revu's thread would be flat after all",
  );
});

test("⚠⚠ Revu reads, preserves and EXTENDS our thread — the export shape, validated", { skip: fixtureAbsent(BB_REPLIES_OURS) }, async () => {
  /**
   * ⚠⚠ **The export design was checked BEFORE it was built.** A file carrying
   * the shape we intend to write — `/Text` + `/IRT`, no `/RT`, `/F 28`, one
   * reply nested on another — plus a review status exactly as `pdfAnnots.ts`
   * writes it, was opened in Revu 20 on 2026-08-20.
   *
   * Revu showed the thread NESTED in its Markups List, showed the status as
   * **"Accepted set by Amalgative"**, preserved every annotation unchanged on
   * save, and appended its own reply (`/IRT` at our markup, no `/RT`, `/F 28`).
   *
   * ⚠⚠ **That settles the OWNER CHECK standing in `pdfAnnots.ts`**: *"Whether
   * Revu's Markups List shows a status written this way … can't be confirmed
   * without Revu, and this is the one claim here that rests on the spec rather
   * than on measurement."* It does show it. Measured.
   *
   * ⚠ This file holds BOTH vocabularies — three replies of ours and one of
   * Revu's, on one markup — which is what makes it a regression guard rather
   * than a second copy of `BB_replies.pdf`.
   */
  const b = new Uint8Array(readFileSync(BB_REPLIES_OURS));
  const dicts = await readAnnotDicts(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer)
    .catch(() => new Map());
  const jd = await pdfjs.getDocument({ data: b.slice() }).promise;
  const out: Markup[] = [];
  for (let p = 1; p <= jd.numPages; p++) {
    const pg = await jd.getPage(p);
    const view = pg.view as number[];
    const raw = (await pg.getAnnotations({ intent: "display" })) as unknown as RawAnnot[];
    const en = raw.map((a) => {
      const d = a.id ? dicts.get(a.id) : undefined;
      return d ? enrichAnnot(a, d) : a;
    });
    let n = 0;
    const { markups } = markupsFromAnnots(en, p - 1, {
      geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
      newId: () => `p${p}m${n++}`, layerId: null,
    });
    out.push(...markups);
  }
  await jd.loadingTask.destroy();

  // Two markups: the one carrying a status, and the one carrying the thread.
  assert.equal(out.length, 2, `${out.length} markups — four replies leaked in as notes`);
  assert.equal(out.filter((m) => m.type === "note").length, 0, "a reply came in as a sticky note");
  // ⚠ And the STATUS survived the trip through Revu, which is the half that
  // rested on the spec until this file existed.
  assert.ok(
    out.some((m) => (m as { status?: string }).status === "Accepted"),
    `no markup came back Accepted: ${out.map((m) => (m as { status?: string }).status ?? "-").join(", ")}`,
  );
});

/* ── the round trip through OUR export, and the thread's shape ───────────── */

test("⚠⚠ a thread survives OUR save, nesting included", { skip: fixtureAbsent(BB_REPLIES) }, async () => {
  /**
   * ⚠ Exported onto the ORIGINAL bytes — the real save path, where the source
   * annotations are still on the page. ⚠⚠ Getting that wrong is not theoretical:
   * once the exporter writes replies of its own, the originals must be REPLACED
   * rather than kept, or a save duplicates the thread — the defect this session
   * opened with, rebuilt from the other end. `replyThreadOwner` is what prunes
   * them, and this asserts the count.
   */
  const orig = new Uint8Array(readFileSync(BB_REPLIES));
  const ab = orig.buffer.slice(orig.byteOffset, orig.byteOffset + orig.byteLength) as ArrayBuffer;
  const before = await importFile(orig);
  assert.equal(before.length, 1);
  assert.equal(before[0].replies?.length, 3, "the fixture's thread did not import");

  const out = await exportAnnotatedPdf(ab, before, { markupOutput: "annotations" });
  const doc = await PDFDocument.load(out);
  const an = doc.getPages()[0].node.Annots()!;
  assert.equal(an.size(), 4, `${an.size()} annotations after a save — expected the markup and its 3 replies`);

  const back = await importFile(new Uint8Array(out));
  assert.equal(back.length, 1, "the save produced extra markups");
  const rs = back[0].replies ?? [];
  assert.equal(rs.length, 3, "a reply was lost on the way out");
  assert.equal(rs.filter((r) => r.inReplyTo).length, 1, "the NESTED reply flattened onto the markup");
  assert.deepEqual(
    rs.map((r) => r.text),
    ["Agreed, it is 2400 not 2450", "Fixed on rev C", "Nested: replying to the reply"],
    "the thread came back in a different order or with different text",
  );
});

test("⚠⚠ a reply's DATES survive our save — /CreationDate and /M both", { skip: fixtureAbsent(BB_REPLIES) }, async () => {
  /**
   * ⚠⚠ **This failed when it was written, and the whole suite was green.**
   * `annotDicts` read `/CreationDate`; the exporter wrote NEITHER date key on a
   * reply. So a Revu thread imported with real timestamps and came back from our
   * own save with `createdAt: 0` — which the Markups List renders as an EMPTY
   * Date column, on every reply, in every file we saved. Found by DRIVING the
   * round trip, not by reading.
   *
   * ⚠⚠ And the two keys are DIFFERENT FACTS. Revu writes both and lets them
   * diverge — this fixture's replies trail their own creation by 26s, 6s and 7s.
   * ⚠ That is NOT an edit, and reading it as one produced a false "edited"
   * marker in the panel: the `/Square` in the same file has the two equal, and
   * three replies bumped by one SAVE would share one instant rather than each
   * trailing its own. It is typing time. The dates are carried for fidelity.
   *
   * ⚠ Asserting the exact epochs rather than "is truthy" is what makes this a
   * control: a writer that stamped `Date.now()` on both, or copied one into the
   * other, satisfies truthiness.
   */
  const orig = new Uint8Array(readFileSync(BB_REPLIES));
  const ab = orig.buffer.slice(orig.byteOffset, orig.byteOffset + orig.byteLength) as ArrayBuffer;
  const before = (await importFile(orig))[0].replies ?? [];
  assert.equal(before.length, 3, "the fixture's thread did not import");

  /**
   * The fixture's own timestamps, read off the Revu-authored dictionaries.
   *
   * ⚠⚠ **CORRECTED 2026-08-20 — these were SEVEN HOURS EARLY, and this test
   * pinned the error.** They were produced by the importer, which dropped the
   * UTC offset every Revu date carries (`D:20260814114737-07'00'`), so the
   * "exact epochs" that made this a control were exactly wrong. See
   * `import/annotDateOffset.test.ts` and `../pdfDate.ts`.
   *
   * ⚠ The DIFFERENCES are unchanged — 26s, 6s and 7s — so the finding the
   * comment above rests on, that `/M` trails creation by typing time rather
   * than recording an edit, is untouched by the correction. A skew that moves
   * every date by the same amount is invisible to any assertion about spacing,
   * which is why this sat here through the session that wrote it.
   *
   * ⚠ Now derived by hand from the strings in the file — `11:47:37 -07'00'` is
   * `18:47:37Z` — rather than by re-running the importer, so a second regression
   * in the parser cannot re-bless itself here.
   */
  const CREATED = [1786733257000, 1786733287000, 1786733334000];
  const MODIFIED = [1786733283000, 1786733293000, 1786733341000];
  // ⚠ The control the correction must not weaken: the trails stay 26/6/7s.
  assert.deepEqual(MODIFIED.map((m, i) => (m - CREATED[i]) / 1000), [26, 6, 7],
    "the corrected constants no longer carry the typing-time trails this test is about");
  assert.deepEqual(before.map((r) => r.createdAt), CREATED, "the import lost /CreationDate");
  assert.deepEqual(before.map((r) => r.modifiedAt), MODIFIED, "the import lost /M, or collapsed it into /CreationDate");

  const back = (await importFile(new Uint8Array(
    await exportAnnotatedPdf(ab, await importFile(orig), { markupOutput: "annotations" }),
  )))[0].replies ?? [];
  assert.deepEqual(back.map((r) => r.createdAt), CREATED, "⚠ a reply's creation date did not survive the save");
  assert.deepEqual(back.map((r) => r.modifiedAt), MODIFIED, "⚠ a reply's edit time did not survive the save");
});

test("⚠ an UNEDITED reply carries no modifiedAt — /M equal to /CreationDate is not an edit", async () => {
  /**
   * ⚠⚠ The other direction, and the reason `modifiedAt` is absent rather than
   * equal to `createdAt`. Revu writes `/M` on every reply INCLUDING ones nobody
   * touched, where it equals `/CreationDate`. Storing that verbatim would mark
   * every imported reply as edited, and the panel would put "edited" beside a
   * comment no one had changed. ⚠ Also covers the `/M`-only case: a reply with
   * no `/CreationDate` must not report its modification time as an edit either.
   */
  const same = "D:20260814114737-07'00'";
  const { markups } = await importOf((ctx, parent) => [
    ctx.register(ctx.obj({
      Type: "Annot", Subtype: "Text", Rect: [10, 10, 28, 30], F: 28, IRT: parent,
      T: PDFString.of("Lee"), Contents: PDFString.of("untouched"), NM: PDFString.of("r1"),
      CreationDate: PDFString.of(same), M: PDFString.of(same),
    })),
    ctx.register(ctx.obj({
      Type: "Annot", Subtype: "Text", Rect: [10, 10, 28, 30], F: 28, IRT: parent,
      T: PDFString.of("Lee"), Contents: PDFString.of("no creation date"), NM: PDFString.of("r2"),
      M: PDFString.of(same),
    })),
  ]);
  const rs = markups[0].replies ?? [];
  assert.equal(rs.length, 2, "the replies did not import");
  assert.equal(rs[0].modifiedAt, undefined, "/M equal to /CreationDate was read as an edit");
  assert.equal(rs[1].modifiedAt, undefined, "an /M with no /CreationDate was read as an edit");
  // ⚠ The control: it still has a DATE. Dropping /M entirely would pass the two
  // assertions above and lose the only timestamp the second reply has.
  assert.ok(rs[0].createdAt > 0 && rs[1].createdAt > 0, "the reply lost its date altogether");
  assert.equal(rs[0].createdAt, rs[1].createdAt, "the /M fallback read a different instant");
});

/** A markup carrying a thread, for the flattener tests. */
const mk = (replies: unknown[]) => ({ id: "m", type: "rectangle", replies } as unknown as Markup);

test("⚠⚠ the thread renders DEPTH-FIRST — a nested reply sits under the parent it ANSWERS", () => {
  /**
   * ⚠⚠ **This failed when it was written, and the feature had shipped.** The
   * flattener returned FILE order with a depth attached, so the Revu fixture's
   * thread rendered:
   *
   * ```
   *   ↳ Agreed, it is 2400 not 2450
   *   ↳ Fixed on rev C
   *     ↳ Nested: replying to the reply     ← indented under the WRONG parent
   * ```
   *
   * The nested reply answers "Agreed…" and sat under "Fixed on rev C". ⚠ An
   * indent WITHOUT the ordering is worse than a flat list: it makes a specific
   * and wrong claim about who answered whom, and the previous tests all passed
   * because they only ever asked what the DEPTHS were.
   *
   * ⚠ Measured in Revu 20, 2026-08-20 — both its Markups List and its on-sheet
   * tooltip put a reply's children immediately after it, before the next
   * sibling. `docs/REPLIES.md` §3 had recorded that ordering and only the indent
   * was built.
   */
  const m = mk([
    { id: "a", author: "Lee", createdAt: 1, text: "Agreed, it is 2400 not 2450" },
    { id: "b", author: "Lee", createdAt: 2, text: "Fixed on rev C" },
    { id: "c", author: "Lee", createdAt: 3, text: "Nested: replying to the reply", inReplyTo: "a" },
  ]);
  assert.deepEqual(
    replyRows(m).map((r) => `${"  ".repeat(r.depth)}${r.reply.text}`),
    [
      "Agreed, it is 2400 not 2450",
      "  Nested: replying to the reply",
      "Fixed on rev C",
    ],
    "the thread is not in Revu's depth-first order",
  );
});

test("⚠ siblings keep their FILE order, which is chronological", () => {
  // ⚠ The control on the depth-first walk: it must not re-sort within a level.
  const m = mk([
    { id: "a", author: "A", createdAt: 1, text: "first" },
    { id: "b", author: "B", createdAt: 2, text: "second" },
    { id: "c", author: "C", createdAt: 3, text: "third" },
  ]);
  assert.deepEqual(replyRows(m).map((r) => r.reply.text), ["first", "second", "third"]);
  assert.deepEqual(replyRows(m).map((r) => r.depth), [0, 0, 0]);
});

test("⚠ a deep chain nests one level per link, in order", () => {
  const m = mk([
    { id: "a", author: "A", createdAt: 1, text: "a" },
    { id: "d", author: "D", createdAt: 4, text: "d" },
    { id: "b", author: "B", createdAt: 2, text: "b", inReplyTo: "a" },
    { id: "c", author: "C", createdAt: 3, text: "c", inReplyTo: "b" },
  ]);
  assert.deepEqual(
    replyRows(m).map((r) => `${r.depth}:${r.reply.text}`),
    ["0:a", "1:b", "2:c", "0:d"],
    "a chain did not walk depth-first, or a later sibling was pulled inside it",
  );
});

test("⚠⚠ every reply gets exactly ONE row, even in a cycle", () => {
  /**
   * ⚠ A depth-first walk over a malformed file is where a comment goes missing
   * or gets rendered twice. `a → b → a` has no root at all, so the walk emits
   * nothing and the sweep afterwards must still place both.
   */
  const m = mk([
    { id: "x", author: "A", createdAt: 1, text: "x", inReplyTo: "y" },
    { id: "y", author: "B", createdAt: 2, text: "y", inReplyTo: "x" },
  ]);
  const rows = replyRows(m);
  assert.deepEqual(rows.map((r) => r.reply.id).sort(), ["x", "y"], "a cycle lost or duplicated a reply");
  assert.deepEqual(rows.map((r) => r.depth), [0, 0], "a cycle produced a runaway indent");

  // ⚠ And a cycle hanging OFF a real root: the root's own subtree still renders.
  const m2 = mk([
    { id: "r", author: "A", createdAt: 1, text: "root" },
    { id: "p", author: "B", createdAt: 2, text: "p", inReplyTo: "q" },
    { id: "q", author: "C", createdAt: 3, text: "q", inReplyTo: "p" },
  ]);
  const rows2 = replyRows(m2);
  assert.equal(rows2.length, 3, "a cycle beside a real root lost a reply");
  assert.equal(rows2[0].reply.id, "r", "the real root did not come first");
});

test("⚠ an orphan — inReplyTo naming a reply that is not here — shows at depth 0, not dropped", () => {
  const rows = replyRows(mk([{ id: "z", author: "A", createdAt: 1, text: "z", inReplyTo: "gone" }]));
  assert.deepEqual(rows.map((r) => `${r.depth}:${r.reply.id}`), ["0:z"], "a comment vanished with its parent");
});

test("⚠ the thread flattener indents by DEPTH, and a loop cannot hang it", () => {
  /**
   * ⚠ A malformed file whose `inReplyTo` chain loops would hang the panel — the
   * same bound the importer's `/IRT` walk needs, for the same reason. An
   * unresolved parent puts the reply at depth 0 rather than dropping it: losing
   * a comment because its parent is missing is worse than a wrong indent.
   */
  const rows = replyRows(mk([
    { id: "a", author: "A", createdAt: 1, text: "one" },
    { id: "b", author: "B", createdAt: 2, text: "two", inReplyTo: "a" },
    { id: "c", author: "C", createdAt: 3, text: "three", inReplyTo: "b" },
  ]));
  assert.deepEqual(rows.map((r) => r.depth), [0, 1, 2], "depth is not following inReplyTo");

  // A 2-cycle: each answers the other. Must terminate, and keep both.
  const looped = replyRows(mk([
    { id: "x", author: "A", createdAt: 1, text: "x", inReplyTo: "y" },
    { id: "y", author: "B", createdAt: 2, text: "y", inReplyTo: "x" },
  ]));
  assert.equal(looped.length, 2, "a looping thread lost a reply");

  // An unresolved parent — the reply Revu wrote to something we did not import.
  const orphan = replyRows(mk([{ id: "z", author: "A", createdAt: 1, text: "z", inReplyTo: "gone" }]));
  assert.deepEqual(orphan.map((r) => r.depth), [0], "an orphan reply was dropped or mis-indented");
});

/** A markup carrying a thread, for the authoring helpers below. */
const threaded = (replies: unknown[]) => ({ id: "m", type: "rectangle", replies } as unknown as Markup);

test("⚠⚠ deleting the middle of a thread RE-PARENTS its answers, it does not eat them", () => {
  /**
   * ⚠⚠ The failure this exists to stop: deleting one comment silently taking
   * every comment below it. `replyRows` would not even reveal it — its bounded
   * walk puts an orphan at depth 0, so a lost parent renders as a tidy
   * top-level reply rather than as damage.
   *
   * ⚠ `a → b → c`: removing `b` must leave `c` answering `a`, not the markup,
   * and not nothing.
   */
  const m = threaded([
    { id: "a", author: "A", createdAt: 1, text: "a" },
    { id: "b", author: "B", createdAt: 2, text: "b", inReplyTo: "a" },
    { id: "c", author: "C", createdAt: 3, text: "c", inReplyTo: "b" },
  ]);
  const after = deleteReply(m, "b");
  assert.deepEqual(after.map((r) => r.id), ["a", "c"], "a reply below the deleted one was lost");
  assert.equal(after[1].inReplyTo, "a", "the orphan was not re-parented onto what b answered");
  assert.deepEqual(replyRows({ ...m, replies: after }).map((r) => r.depth), [0, 1], "the indent no longer matches the thread");
});

test("⚠ deleting a MARKUP-level reply leaves its answers at markup level, with no inReplyTo key", () => {
  /**
   * ⚠⚠ The `undefined` trap. `{ ...rest, inReplyTo: undefined }` has the key,
   * and `"inReplyTo" in r` is then true — which XFDF's `JSON.stringify` drops
   * but a structural comparison does not. Absent must mean absent.
   */
  const m = threaded([
    { id: "a", author: "A", createdAt: 1, text: "a" },
    { id: "b", author: "B", createdAt: 2, text: "b", inReplyTo: "a" },
  ]);
  const after = deleteReply(m, "a");
  assert.deepEqual(after.map((r) => r.id), ["b"]);
  assert.equal("inReplyTo" in after[0], false, "the re-parented reply kept an inReplyTo key holding undefined");
  assert.deepEqual(replyRows({ ...m, replies: after }).map((r) => r.depth), [0]);
});

test("⚠ deleting a reply that is not there changes nothing", () => {
  const m = threaded([{ id: "a", author: "A", createdAt: 1, text: "a" }]);
  assert.deepEqual(deleteReply(m, "gone"), m.replies, "a missing id rewrote the thread");
});

test("⚠⚠ editing a reply moves modifiedAt and LEAVES createdAt", () => {
  /**
   * ⚠ ISO 32000-1 §12.5.2's meaning for the two keys, and what Revu's files do.
   * An edit that rewrote `createdAt` would restate when the comment was made,
   * and the Date column would quietly move.
   *
   * ⚠ The converse is NOT asserted anywhere and must not be: a reply with a
   * `modifiedAt` has not necessarily been edited. See the date round-trip test.
   */
  const m = threaded([
    { id: "a", author: "A", createdAt: 1000, text: "before" },
    { id: "b", author: "B", createdAt: 2000, text: "other" },
  ]);
  const after = editReply(m, "a", "after", 9000);
  assert.equal(after[0].text, "after");
  assert.equal(after[0].createdAt, 1000, "an edit rewrote the CREATION date");
  assert.equal(after[0].modifiedAt, 9000, "an edit did not stamp the modification date");
  assert.deepEqual(after[1], m.replies![1], "editing one reply changed another");
});

test("⚠ a new reply carries NO modifiedAt — nothing has edited it yet", () => {
  // ⚠ Otherwise the panel prints "· edited" beside a comment as it is written.
  const added = addReply(threaded([]), { id: "n", author: "Me", text: "hi", at: 500 });
  assert.equal(added.length, 1);
  assert.equal("modifiedAt" in added[0], false, "a brand-new reply claimed it had been edited");
  assert.equal("inReplyTo" in added[0], false, "a markup-level reply carried an inReplyTo key");
  assert.equal(added[0].createdAt, 500);
});

test("⚠ a nested reply records what it answers, and appends rather than replacing", () => {
  const m = threaded([{ id: "a", author: "A", createdAt: 1, text: "a" }]);
  const added = addReply(m, { id: "n", author: "Me", text: "re", at: 2, inReplyTo: "a" });
  assert.deepEqual(added.map((r) => r.id), ["a", "n"], "the existing thread was replaced, not appended to");
  assert.equal(added[1].inReplyTo, "a");
  assert.deepEqual(replyRows({ ...m, replies: added }).map((r) => r.depth), [0, 1]);
});

test("⚠⚠ you may edit your OWN reply and not a consultant's — and never a review state", () => {
  /**
   * ⚠⚠ Rewriting someone else's comment in place, under their name, is forgery,
   * and the entire value of this round trip is that a consultant's words come
   * back as they wrote them. ⚠ A reply carrying a `status` is a review state,
   * not editable text — it is one list with comments (owner's call), so this is
   * the only thing keeping "Edit…" off it.
   */
  const mine = { id: "a", author: "Lee Ross", createdAt: 1, text: "mine" };
  const theirs = { id: "b", author: "Priya", createdAt: 2, text: "theirs" };
  const state = { id: "c", author: "Lee Ross", createdAt: 3, text: "", status: "Accepted" };
  assert.equal(canEditReply(mine as never, "Lee Ross"), true);
  assert.equal(canEditReply(theirs as never, "Lee Ross"), false, "a consultant's reply was editable");
  assert.equal(canEditReply(state as never, "Lee Ross"), false, "a review state was offered as editable text");
  // ⚠ Case and stray whitespace in a settings field must not lock someone out
  // of their own comments.
  assert.equal(canEditReply(mine as never, "  lee ross "), true);
  // ⚠ The control: an EMPTY author name must not match everything. With
  // `signature.name` unset the app writes "user", and a blank `me` matching a
  // blank author would hand over every anonymous reply in the file.
  assert.equal(canEditReply({ ...mine, author: "" } as never, ""), false, "an empty author matched an empty name");
});

test("⚠⚠ a reply WE author survives our own save — the authoring round trip", { skip: fixtureAbsent(BB_REPLIES) }, async () => {
  /**
   * ⚠⚠ The half the read-only build never exercised. Everything above proves we
   * can carry a thread someone ELSE wrote; this proves a comment typed in the
   * reply box reaches the file and comes back — text, author, nesting, date, and
   * the absence of an edit marker.
   *
   * ⚠ Driven through the real export onto the ORIGINAL bytes, the same path the
   * app saves by, because that is where the source annotations are still on the
   * page and a new reply has to survive the prune that replaces them.
   */
  const orig = new Uint8Array(readFileSync(BB_REPLIES));
  const ab = orig.buffer.slice(orig.byteOffset, orig.byteOffset + orig.byteLength) as ArrayBuffer;
  const m = (await importFile(orig))[0];
  assert.equal(m.replies?.length, 3, "the fixture's thread did not import");

  // One reply to the markup, one answering a reply someone else wrote.
  const AT = 1787000000000;
  let replies = addReply(m, { id: "ours-1", author: "Lee Ross", text: "Confirmed against rev C.", at: AT });
  replies = addReply({ ...m, replies }, {
    id: "ours-2", author: "Lee Ross", text: "And the sill detail.", at: AT + 60000,
    inReplyTo: m.replies![0].id,
  });

  const back = await importFile(new Uint8Array(
    await exportAnnotatedPdf(ab, [{ ...m, replies }], { markupOutput: "annotations" }),
  ));
  assert.equal(back.length, 1, "the save produced extra markups");
  const rs = back[0].replies ?? [];
  assert.equal(rs.length, 5, `${rs.length} replies after the save — 3 imported + 2 authored`);

  const ours = rs.filter((r) => r.author === "Lee Ross");
  assert.equal(ours.length, 2, "an authored reply did not survive the save");
  assert.deepEqual(
    ours.map((r) => r.text),
    ["Confirmed against rev C.", "And the sill detail."],
    "an authored reply came back with different text",
  );
  assert.deepEqual(ours.map((r) => r.createdAt), [AT, AT + 60000], "an authored reply lost its date");
  assert.equal(ours.every((r) => r.modifiedAt === undefined), true, "a reply we never edited came back carrying an /M of its own");
  // ⚠⚠ The nesting is the part most likely to break: `/IRT` at a REPLY needs the
  // exporter's second pass, and a flattened thread still round-trips its text.
  assert.equal(ours[1].inReplyTo, m.replies![0].id, "the reply answering a reply flattened onto the markup");
  assert.equal(ours[0].inReplyTo, undefined, "a markup-level reply gained a parent");
  // The consultant's own three came back untouched beside ours.
  /* The fixture's own three replies, compared with what it held BEFORE the save — by value, never
     by its author's name, which is a real person's in a private file and stays out of the source. */
  assert.deepEqual(rs.filter((r) => r.author !== "Lee Ross").map((r) => r.author), m.replies!.map((r) => r.author), "authoring a reply disturbed the imported thread");
});

test("⚠ an EDITED reply round-trips its edit time — /M moves, /CreationDate does not", { skip: fixtureAbsent(BB_REPLIES) }, async () => {
  /**
   * ⚠ The other authoring path through the file. An edit that failed to reach
   * `/M` would look right in the panel for one session and lose the marker on
   * reload — the same shape as the date defect this session opened with.
   */
  const orig = new Uint8Array(readFileSync(BB_REPLIES));
  const ab = orig.buffer.slice(orig.byteOffset, orig.byteOffset + orig.byteLength) as ArrayBuffer;
  const m = (await importFile(orig))[0];
  const target = m.replies![1];
  const EDITED_AT = 1787000123000;
  const replies = editReply(m, target.id, "Fixed on rev D, not C.", EDITED_AT);

  const back = await importFile(new Uint8Array(
    await exportAnnotatedPdf(ab, [{ ...m, replies }], { markupOutput: "annotations" }),
  ));
  const got = (back[0].replies ?? []).find((r) => r.id === target.id);
  assert.ok(got, "the edited reply vanished on save");
  assert.equal(got.text, "Fixed on rev D, not C.", "the edit did not reach the file");
  assert.equal(got.createdAt, target.createdAt, "the edit moved the CREATION date");
  assert.equal(got.modifiedAt, EDITED_AT, "the edit time did not survive the save");
});

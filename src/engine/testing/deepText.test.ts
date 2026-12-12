import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib";
import { deepScan, deepText } from "./deepText.ts";

/**
 * The instrument's own guarantees.
 *
 * ⚠⚠ **THESE EXIST BECAUSE A MUTANT SURVIVED.** Collapsing `deepScan`'s two
 * per-half floors into ONE over the total (`streams + objects === 0`) left every
 * redaction fixture green — both halves are non-empty on a real document, so the
 * collapsed floor behaves identically there. The floors guard a FUTURE state
 * that no other test creates, so they need a document that actually has an empty
 * half, which is what the first test below builds.
 */

test("⚠⚠ the STREAM floor fires on its own — a document with no streams is refused", async () => {
  /*
   * ⚠ A blank page has no content stream at all, so `streams` is 0 while the
   * catalog and page dictionaries keep `objects` well above it. That asymmetry
   * is the whole point: a single floor over the TOTAL passes here, and the
   * instrument goes on reporting "clean" while its decoding half is dead.
   * ⚠ Measured 2026-09-01 — this is the condition that fired for real when the
   * useObjectStreams probe was first run against a blank page.
   */
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  const bytes = await doc.save({ useObjectStreams: false });

  await assert.rejects(
    () => deepScan(bytes),
    /no stream objects found/,
    "a document whose stream half is EMPTY must be refused, not searched — otherwise a compressed " +
      "orphan reads as clean and the result is a confident nothing",
  );
});

test("⚠ THE CONTROL — a document with ink is accepted, and reports both halves", async () => {
  // Without this, the refusal above passes on a `deepScan` that refuses
  // everything, which would break every caller while looking like a fix.
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]).drawRectangle({ x: 20, y: 20, width: 100, height: 100 });
  const out = await deepScan(await doc.save({ useObjectStreams: false }));
  assert.ok(out.streams > 0, "the stream half must have found something");
  assert.ok(out.objects > 0, "the dictionary half must have found something");
});

/**
 * ⚠ The dictionary half's floor has NO equivalent test, and that is stated
 * rather than faked: every PDF pdf-lib can produce carries a catalog and a page
 * tree as indirect dictionaries, so `objects === 0` is not constructible here.
 * The floor is kept because it is free and because the day something makes it
 * reachable, a silent stream-only instrument is exactly the failure this
 * directory keeps paying for. **A guard nothing can currently trip is worth
 * saying so at, not deleting.**
 */

test("⚠⚠ a dict-only orphan is visible — the reason the dictionary half exists", async () => {
  const MARKER = "ZZDEEPTEXTDICTONLYZZ";
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawRectangle({ x: 20, y: 20, width: 100, height: 100 });
  const ref = doc.context.register(
    doc.context.obj({ Type: "Annot", Subtype: "FreeText", Contents: PDFString.of(MARKER) }),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  page.node.set(PDFName.of("Annots"), doc.context.obj([])); // orphaned, still in the file

  for (const useObjectStreams of [false, true]) {
    assert.ok(
      (await deepText(await doc.save({ useObjectStreams }))).includes(MARKER),
      `useObjectStreams: ${useObjectStreams} — the orphan's words must be found either way`,
    );
  }
});

/**
 * ⚠⚠ THE LIMIT, ASSERTED SO IT CANNOT BE MISREAD AS COVERAGE. Objects are
 * serialised as PDF SYNTAX, so a string is whatever the file says it is — text
 * written as UTF-16BE does not match a plain ASCII search, exactly as it does
 * not in the raw byte scan. This answers "are these bytes present"; it is not a
 * text extractor, and `deepText.ts` says so.
 */
test("⚠ a UTF-16BE string is NOT matched by an ASCII search — a stated limit, not a bug", async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  page.drawRectangle({ x: 20, y: 20, width: 100, height: 100 });
  /* ⚠ `PDFHexString.fromText` is how pdf-lib writes text a PDF cannot hold as
     PDFDocEncoding: UTF-16BE behind a `FEFF` BOM, serialised as `<FEFF0053…>`.
     Measured — `PDFString.fromText` does not exist in this version, and the
     first draft of this test called it. */
  const ref = doc.context.register(
    doc.context.obj({ Type: "Annot", Subtype: "FreeText", Contents: PDFHexString.fromText("SÉCRET-ÜNICODE") }),
  );
  page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
  const text = await deepText(await doc.save({ useObjectStreams: false }));
  assert.ok(
    !text.includes("SÉCRET-ÜNICODE"),
    "if this now MATCHES, the instrument has gained real text decoding — widen the claim in " +
      "deepText.ts, which currently tells the reader it cannot do this",
  );
});

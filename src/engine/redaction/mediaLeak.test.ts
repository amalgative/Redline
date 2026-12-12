import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFRawStream, PDFString } from "pdf-lib";
import { applyRedactions } from "./applyRedactions.ts";

/**
 * §179 — **HAZARD 1 IS NOT ONLY THE APPEARANCE STREAM.**
 *
 * `applyRedactions.ts`'s header records that dropping an annotation from
 * `/Annots` leaves its words, and that deleting the annotation object is still
 * not enough because `/AP` is a separate indirect object that outlives its
 * owner. ⚠⚠⚠ **`/AP` is the nearest example of that shape, not the only one.**
 * An annotation's payload can hang anywhere beneath it:
 *
 * | annotation | where the bytes live |
 * |---|---|
 * | `/Screen` | `/A → /R → /C → /D` — a media clip's embedded file |
 * | `/RichMedia` | `/RichMediaContent → /Assets` — a name tree of streams |
 * | `/FileAttachment` | `/FS → /EF → /F` — the attached file itself |
 *
 * ▶ **Measured 2026-09-11, before the fix: it reported COMPLETE SUCCESS while
 * leaking.** A `/Screen` carrying a video under a mark covering the whole page
 * gave `annotsRemoved: 2`, `pagesRefused: 0` — and the video was still in the
 * saved bytes, while a `/FreeText` annotation's words **in the same file and the
 * same run** were correctly gone.
 *
 * ⚠⚠ **That second half is the whole reason this is a finding rather than a
 * hunch.** An instrument that reported "payload present" for everything would
 * measure nothing; the text control proves it can see a purge SUCCEED. Every
 * test below carries its own discriminator for the same reason.
 *
 * ## ⚠⚠ WHY THE FIX IS A WIDER NOMINATION AND NOT A WIDER SWEEP
 *
 * `sweepOrphans` deletes only what is BOTH nominated by the run AND unreachable
 * from the catalogue afterwards, and its header is emphatic that dropping the
 * nomination list would make it a garbage collector — *"removing bytes no mark
 * asked about is rule 3's violation"*. **The safety was never the problem; the
 * nomination was.** Seeding it with the removed annotation's transitive closure
 * stays inside rule 3 — the mark asked about that annotation, so bytes only that
 * annotation could reach are bytes the mark asked about — and anything SHARED
 * stays `live` and survives. {@link sharing} is that control.
 */

const MEDIA = "MEDIA-PAYLOAD-c0ffee-DO-NOT-LEAK";
const TEXT = "TEXT-PAYLOAD-deadbeef-DO-NOT-LEAK";
const ATTACHED = "ATTACHED-FILE-f00d-DO-NOT-LEAK";
const SHARED = "SHARED-STREAM-abc123-MUST-SURVIVE";

/** A page carrying a media annotation, a text annotation, and (optionally) a
 *  stream the annotation and the CATALOGUE both name. */
async function fixture(opts: { share?: boolean } = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 300]);
  const ctx = doc.context;
  const stream = (marker: string, type: string) =>
    ctx.register(
      PDFRawStream.of(ctx.obj({ Type: PDFName.of(type) }) as never, new TextEncoder().encode(marker)),
    );

  /* /Screen → /A → /R → /C → /D, the media-clip chain of ISO 32000-1 §13.2. */
  const mediaRef = stream(MEDIA, "EmbeddedFile");
  const clip = ctx.register(ctx.obj({ Type: PDFName.of("MediaClip"), S: PDFName.of("MCD"), D: mediaRef }));
  const rendition = ctx.register(ctx.obj({ Type: PDFName.of("Rendition"), S: PDFName.of("MR"), C: clip }));
  const action = ctx.register(ctx.obj({ Type: PDFName.of("Action"), S: PDFName.of("Rendition"), R: rendition }));

  /* ⚠ A DIFFERENT CHAIN on purpose — `/FS → /EF → /F`. A fix that hardcoded the
     media path would pass the test above and leak here. */
  const fileRef = stream(ATTACHED, "EmbeddedFile");
  const ef = ctx.register(ctx.obj({ F: fileRef }));
  const fs = ctx.register(ctx.obj({ Type: PDFName.of("Filespec"), F: PDFString.of("secret.dwg"), EF: ef }));

  const annotFields: Record<string, unknown> = {
    Type: PDFName.of("Annot"),
    Subtype: PDFName.of("Screen"),
    Rect: ctx.obj([40, 40, 140, 140]),
    A: action,
  };
  let sharedRef: ReturnType<typeof stream> | null = null;
  if (opts.share) {
    sharedRef = stream(SHARED, "Metadata");
    doc.catalog.set(PDFName.of("AmedShared"), sharedRef);
    annotFields.AmedShared = sharedRef;
  }
  const screen = ctx.register(ctx.obj(annotFields as never));
  const attach = ctx.register(
    ctx.obj({ Type: PDFName.of("Annot"), Subtype: PDFName.of("FileAttachment"), Rect: ctx.obj([150, 40, 190, 80]), FS: fs }),
  );
  const note = ctx.register(
    ctx.obj({
      Type: PDFName.of("Annot"),
      Subtype: PDFName.of("FreeText"),
      Rect: ctx.obj([40, 200, 260, 260]),
      Contents: PDFString.of(TEXT),
      DA: PDFString.of("/Helv 12 Tf 0 g"),
    }),
  );
  page.node.set(PDFName.of("Annots"), ctx.obj([screen, attach, note]));
  return await doc.save({ useObjectStreams: false });
}

/** The whole page, so every annotation is covered and none can refuse for geometry. */
const WHOLE_PAGE = [{ page: 0, x: 0, y: 0, width: 300, height: 300 }];

test("⚠⚠⚠ a redacted media annotation does not leave its video in the file", async () => {
  const before = await fixture();
  /* ⚠ The vacuity check FIRST: if the payload were never in the file, every
     assertion below would pass over a fixture that proves nothing. */
  assert.ok(Buffer.from(before).includes(MEDIA), "the fixture never contained the payload");

  const out = await applyRedactions(before, WHOLE_PAGE);
  const after = Buffer.from(out.bytes);

  assert.equal(out.pagesRefused, 0, "the page refused, so nothing below is about redaction");
  assert.ok(out.annotsRemoved >= 2, `expected the annotations to be removed, got ${out.annotsRemoved}`);

  /* ⚠⚠ THE DISCRIMINATOR. Before the fix this was already false while the media
     was still present — which is what proved the instrument could see a purge
     succeed, and therefore that the media result meant something. */
  assert.ok(!after.includes(TEXT), "a FreeText annotation's words survived — the whole pass is broken");

  assert.ok(!after.includes(MEDIA), "⚠⚠⚠ the media payload survived a redaction that reported success");
});

/**
 * ⚠⚠ A SECOND CHAIN, SHAPED DIFFERENTLY ON PURPOSE. `/FS → /EF → /F` shares no
 * key with the media path, so a fix that hardcoded `/A → /R → /C → /D` would
 * pass the test above and leak here. This is what makes the fix a CLASS fix
 * rather than one more special case.
 */
test("⚠⚠ …nor a /FileAttachment's attached file, which hangs off a different chain", async () => {
  const before = await fixture();
  assert.ok(Buffer.from(before).includes(ATTACHED), "the fixture never contained the attachment");
  const out = await applyRedactions(before, WHOLE_PAGE);
  assert.ok(!Buffer.from(out.bytes).includes(ATTACHED), "an attached file survived its annotation's redaction");
});

/**
 * ⚠⚠⚠ **THE CONTROL WITHOUT WHICH THE FIX IS A WRECKING BALL.** Nominating an
 * annotation's whole closure would be catastrophic if nomination alone deleted:
 * annotations share resources with the document all the time. `sweepOrphans`
 * refuses to delete anything still reachable from the catalogue, so a shared
 * stream must SURVIVE — and this is the assertion that says the protection is
 * real rather than assumed.
 */
test("⚠⚠⚠ sharing: a stream the catalogue ALSO names survives the same redaction", async () => {
  const before = await fixture({ share: true });
  assert.ok(Buffer.from(before).includes(SHARED), "the fixture never contained the shared stream");
  const out = await applyRedactions(before, WHOLE_PAGE);
  const after = Buffer.from(out.bytes);

  assert.ok(!after.includes(MEDIA), "the media still leaked, so this fixture says nothing about sharing");
  assert.ok(
    after.includes(SHARED),
    "⚠⚠⚠ a SHARED stream was deleted — the nomination stopped respecting reachability",
  );
});

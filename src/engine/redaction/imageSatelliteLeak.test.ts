import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFRawStream, PDFString } from "pdf-lib";
import { applyRedactions } from "./applyRedactions.ts";

/**
 * §179 — **HAZARD 1, SIXTH FORM: THE SATELLITES OF A BLANKED IMAGE.**
 *
 * A covered image is not deleted — it is replaced by a 1×1 black pixel, because
 * pages this run never touched may still name it (`applyRedactions.ts` records
 * why). ⚠⚠ **That replacement carries six keys and drops every other one**, so
 * the satellites stop being DRAWN and their objects stay in the file, complete:
 *
 * | key | what it is | why it is the artwork |
 * |---|---|---|
 * | `/SMask` | a separate image stream | the alpha channel — on a scan, often where the ink is |
 * | `/Mask` | a stencil stream | ditto |
 * | `/Alternates` | an array of substitute images | **a second copy of the same artwork** |
 *
 * ▶ **Measured 2026-09-11, before the fix, with TWO controls in one run:**
 * `imagesDropped: 1`, `pagesRefused: 0`, a `/FreeText` annotation's words gone
 * **and the image's own pixels gone** — so both the annotation pass and the
 * image replacement were proved able to purge — while `/SMask` and
 * `/Alternates` survived in the saved bytes.
 *
 * ## ⚠⚠⚠ THIS IS THE COMMON ONE, AND IT WAS FOUND SECOND
 *
 * `/SMask` sits on **15 of the 86 pages** of `FHES_Bid_Set_Drawings.pdf`.
 * `/Thumb` — the leak that started the hunt — is on **none** of them.
 * Measured, not assumed: `tools/fixture-scan/page-payloads.mjs`. **The rarer
 * leak is the one that got noticed**, which is the whole argument for sweeping
 * the SHAPE rather than the instance.
 *
 * ## The fix is the class fix, not three keys
 *
 * The old dictionary's **whole transitive closure** is nominated. Hardcoding
 * `/SMask`, `/Mask` and `/Alternates` would pass a test per key and leak the
 * fourth — the mistake `/AP` and the media chain have already made twice
 * between them. Rule 3 holds because bytes only this image could reach are
 * bytes the mark asked about, and {@link sharing} proves the reachability
 * protection is real rather than assumed.
 */

const IMG = "IMG-PIXELS-aaa111-DO-NOT-LEAK";
const SMASK = "SMASK-ALPHA-bbb222-DO-NOT-LEAK";
const ALT = "ALT-IMAGE-ccc333-DO-NOT-LEAK";
const TEXT = "TEXT-PAYLOAD-deadbeef-DO-NOT-LEAK";
const SHARED = "SMASK-SHARED-ddd444-MUST-SURVIVE";

/**
 * Page 0 draws an image carrying an `/SMask` and an `/Alternates`, under an
 * annotation whose words are the working control. With `share`, page 1 — never
 * marked — draws a second image naming page 0's soft mask.
 */
async function fixture(opts: { share?: boolean } = {}) {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  /* ⚠ RAW streams: pdf-lib deflates what it builds, and a compressed payload is
     not a searchable byte string — a discriminator that is never present cannot
     tell a purge from a fixture that never carried it. */
  const raw = (marker: string, extra: Record<string, unknown> = {}) =>
    ctx.register(
      PDFRawStream.of(
        ctx.obj({
          Type: PDFName.of("XObject"), Subtype: PDFName.of("Image"),
          Width: 8, Height: 8, ColorSpace: PDFName.of("DeviceGray"), BitsPerComponent: 8,
          ...extra,
        }) as never,
        new TextEncoder().encode(marker),
      ),
    );

  const smask = raw(opts.share ? SHARED : SMASK);
  /* ⚠ A DIFFERENT SHAPE on purpose — an ARRAY of dictionaries, not a stream
     reference. A fix that walked only stream-valued keys would pass on /SMask
     and leak here. */
  const alternates = ctx.register(ctx.obj([ctx.obj({ Image: raw(ALT), DefaultForPrinting: true })]));
  const image = raw(IMG, { SMask: smask, Alternates: alternates });

  const first = doc.addPage([300, 300]);
  first.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: image }) }));
  first.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("q 100 0 0 100 50 50 cm /Im0 Do Q")));

  const note = ctx.register(
    ctx.obj({
      Type: PDFName.of("Annot"), Subtype: PDFName.of("FreeText"),
      Rect: ctx.obj([10, 260, 290, 290]),
      Contents: PDFString.of(TEXT),
      DA: PDFString.of("/Helv 12 Tf 0 g"),
    }),
  );
  first.node.set(PDFName.of("Annots"), ctx.obj([note]));

  if (opts.share) {
    const second = doc.addPage([300, 300]);
    const other = raw("OTHER-IMAGE-eee555", { SMask: smask });
    second.node.set(PDFName.of("Resources"), ctx.obj({ XObject: ctx.obj({ Im0: other }) }));
    second.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream("q 100 0 0 100 50 50 cm /Im0 Do Q")));
  }
  return await doc.save({ useObjectStreams: false });
}

/** The whole of page 0. Page 1, where it exists, is never marked. */
const PAGE_ZERO = [{ page: 0, x: 0, y: 0, width: 300, height: 300 }];

test("⚠⚠⚠ a redacted image does not leave its /SMask in the file", async () => {
  const before = Buffer.from(await fixture());
  /* ⚠ Vacuity first — all three operands must be in the BEFORE bytes. */
  for (const [name, payload] of [["SMask", SMASK], ["image", IMG], ["control", TEXT]] as const) {
    assert.ok(before.includes(payload), `the fixture never contained the ${name} payload`);
  }

  const out = await applyRedactions(before, PAGE_ZERO);
  const after = Buffer.from(out.bytes);
  assert.equal(out.pagesRefused, 0, "the page refused, so nothing below is about redaction");

  /* ⚠⚠ TWO WORKING CONTROLS, and both were already true before the fix: the
     annotation pass purges, and the image replacement purges. That is what made
     the soft mask's survival a finding rather than a broken instrument. */
  assert.ok(!after.includes(TEXT), "a FreeText annotation's words survived — the whole pass is broken");
  assert.ok(!after.includes(IMG), "the image's own pixels survived — the replacement is broken, not the satellite");

  assert.ok(!after.includes(SMASK), "⚠⚠⚠ the soft mask survived a redaction that reported success");
});

/**
 * ⚠⚠ `/Alternates` is an ARRAY of dictionaries naming further images, sharing no
 * shape with `/SMask`'s stream reference — and it is a **substitute rendering of
 * the same artwork**, which is the most direct leak of the three. A fix that
 * handled stream-valued keys only would pass the test above and leak here.
 */
test("⚠⚠ …nor an /Alternates entry, which is a second copy of the same artwork", async () => {
  const before = Buffer.from(await fixture());
  assert.ok(before.includes(ALT), "the fixture never contained the alternate image");
  const out = await applyRedactions(before, PAGE_ZERO);
  assert.ok(
    !Buffer.from(out.bytes).includes(ALT),
    "⚠⚠ an alternate image of the redacted artwork survived",
  );
});

/**
 * ⚠⚠⚠ **THE CONTROL WITHOUT WHICH THE FIX IS A WRECKING BALL.** Images share
 * soft masks, colour spaces and palettes with other images constantly, and 14
 * image XObjects in `FHES_Bid_Set_Drawings.pdf` are reachable from more than one
 * page — one of them from 22. Nominating a closure is only safe because
 * `sweepOrphans` refuses to delete what the finished document can still reach.
 * Here page 1 is never marked, still draws its own image, and that image still
 * names the mask — so the mask must SURVIVE.
 */
test("⚠⚠⚠ sharing: an /SMask a second, unmarked page's image ALSO names survives", async () => {
  const before = Buffer.from(await fixture({ share: true }));
  assert.ok(before.includes(SHARED), "the fixture never contained the shared mask");
  const out = await applyRedactions(before, PAGE_ZERO);
  const after = Buffer.from(out.bytes);

  assert.ok(!after.includes(IMG), "the marked image's pixels survived, so this says nothing about sharing");
  assert.ok(
    after.includes(SHARED),
    "⚠⚠⚠ a SHARED soft mask was deleted — the nomination stopped respecting reachability",
  );
});

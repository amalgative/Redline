import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
// ⚠⚠ ORDER MATTERS — see `links/importDocLinks.fhes.test.ts`.
import { PdfJsRenderer } from "../render/PdfJsRenderer.ts";
import * as pdfjsLib from "pdfjs-dist";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { Markup } from "../scene/markup.ts";

pdfjsLib.GlobalWorkerOptions.workerSrc = createRequire(import.meta.url).resolve(
  "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
);

/**
 * **Save a PDF with markups, open it again, get the markups back.**
 *
 * ## ⚠⚠⚠ NOTHING TESTED THIS, AND IT IS THE PRODUCT'S CENTRAL PROMISE
 *
 * `PdfJsRenderer.getEmbeddedMarkups` is what makes a saved PDF re-editable —
 * `App.tsx`'s open path calls it first and falls back to the sidecar only if it
 * answers nothing. **Before this file, no test called it at all.** The export
 * side is covered from many angles (`textBake`, `opacityRevu`, `measureDict`,
 * `revuRoundTrip`), the payload READER is covered by unit tests with stubs, and
 * the two ends were never joined.
 *
 * ⚠ Written 2026-09-08 in response to a report that a saved PDF came back
 * without its markups. It does not reproduce that report — the round trip below
 * passes — which is itself the finding: **whatever went wrong is not in this
 * path**, and now there is an instrument that says so instead of an argument.
 *
 * ⚠⚠ The oracle is the RENDERER, deliberately, not `readEmbeddedFiles` directly.
 * The bug class this guards against lives in the routing between pdf-lib and
 * pdf.js (`documents/markupsAttachment.ts`), and reading the attachment with the
 * library that wrote it would agree with itself no matter which branch ran.
 */

const mk = (id: string, extra: Record<string, unknown> = {}): Markup =>
  ({
    id,
    page: 0,
    layerId: null,
    type: "rectangle",
    x: 40,
    y: 50,
    width: 120,
    height: 60,
    strokeColor: "#ff0000",
    strokeWidth: 2,
    strokeOpacity: 1,
    fillColor: null,
    fillOpacity: 1,
    lineStyle: "solid",
    author: "Tester",
    createdAt: 0,
    subject: "rect",
    ...extra,
  }) as unknown as Markup;

async function blank(): Promise<ArrayBuffer> {
  const d = await PDFDocument.create();
  d.addPage([400, 300]);
  const b = await d.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

/** Export, then reopen through the REAL renderer and ask it for the payload. */
async function roundTrip(markups: Markup[], opts: Record<string, unknown> = {}) {
  const out = await exportAnnotatedPdf(await blank(), markups, opts);
  const r = new PdfJsRenderer();
  await r.load(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
  try {
    return await r.getEmbeddedMarkups();
  } finally {
    r.destroy();
  }
}

test("⚠⚠⚠ a saved PDF gives its markups back — the whole promise, end to end", async () => {
  const payload = await roundTrip([mk("a"), mk("b", { x: 200 })]);
  assert.ok(payload, "getEmbeddedMarkups returned null for a PDF WE JUST WROTE with two markups");
  assert.deepEqual(
    payload.markups.map((m) => m.id).sort(),
    ["a", "b"],
    `got ${payload.markups.length} markup(s) back`,
  );
});

test("⚠⚠ the DEFAULT output mode round-trips — `annotations`, not `content`", async () => {
  /**
   * ⚠ `pdfMarkupOutput: "content"` flattens into the page and is **permanently
   * not re-editable** by design. If a caller ever passed that by default, every
   * save would look exactly like the report this file was written for: the file
   * is fine, the markups are visible, and reopening gives nothing back.
   * The default is asserted here rather than trusted.
   */
  const payload = await roundTrip([mk("a")]);
  assert.ok(payload && payload.markups.length === 1, "the default mode did not round-trip");

  const flattened = await roundTrip([mk("a")], { markupOutput: "content" });
  assert.equal(
    flattened?.markups.length ?? 0,
    1,
    "even flattened output keeps the editable payload — the attachment is written either way",
  );
});

test("⚠ layers and the active layer survive the trip", async () => {
  const layers = [{ id: "L1", name: "Structural", visible: true, locked: false }];
  const payload = await roundTrip([mk("a", { layerId: "L1" })], { layers, activeLayerId: "L1" });
  assert.equal(payload?.layers?.[0]?.name, "Structural");
  assert.equal(payload?.activeLayerId, "L1");
});

test("⚠⚠ a document with NO markups answers null, not an empty payload", async () => {
  /**
   * ⚠ The distinction the open path depends on: `null` means "no record here,
   * try the sidecar", and an empty payload means "a record that says zero".
   * Getting this backwards would make every unmarked PDF ignore its sidecar.
   */
  const out = await PDFDocument.create().then(async (d) => {
    d.addPage([400, 300]);
    return d.save();
  });
  const r = new PdfJsRenderer();
  await r.load(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer);
  try {
    assert.equal(await r.getEmbeddedMarkups(), null);
  } finally {
    r.destroy();
  }
});

/* ─────────────────────────────────────────────────────────────────────────
 * ⚠⚠⚠ WHAT A CONFORMING READER SEES — the other half of "it saved"
 * ───────────────────────────────────────────────────────────────────────── */

test("⚠⚠⚠ a saved markup is a real annotation another reader can RENDER", async () => {
  /**
   * ## The report this exists for
   *
   * 2026-09-08: a saved PDF opened in another viewer showed no markups. The
   * round trip above passes, so the payload is fine — but the payload is OURS.
   * **What another application draws is the `/Annots` array**, and nothing
   * checked its shape.
   *
   * ⚠⚠ `docs/OWNER_ASKS.md` item 5 is still open: **no conforming reader has
   * opened anything this repo writes.** This test is not interop — it cannot
   * be, from here — but it does pin the four things whose absence makes an
   * annotation invisible, each of which has a different culprit:
   *
   *   · no `/Annots` on the page      → the exporter never attached them
   *   · no `/AP` `/N` stream          → viewers that do not SYNTHESISE
   *                                     appearances draw nothing. Acrobat
   *                                     synthesises for some subtypes, Chrome
   *                                     and most mobile viewers do not — which
   *                                     is exactly the shape of the report.
   *   · `/F` bit 2 (Hidden)           → invisible everywhere, on purpose
   *   · `/F` bit 6 (NoView)           → prints but never shows on screen
   *
   * ⚠ `/F` bit 3 (Print, value 4) is asserted PRESENT: without it the markup is
   * on screen and absent from every plot, which is the worse half of this defect
   * for a drawing set and would never be noticed in the app.
   *
   * ⚠ Read back with pdf-lib deliberately, and that is a stated WEAKNESS rather
   * than a choice to defend: it is the library that wrote the file, so this
   * agrees with itself about STRUCTURE. It cannot tell you the appearance stream
   * draws the right thing — `textBake.test.ts` uses pdf.js extraction for that,
   * and only a real reader settles the rest.
   */
  const out = await exportAnnotatedPdf(await blank(), [mk("a"), mk("b", { x: 200 })], {});
  const doc = await PDFDocument.load(out);
  const found: unknown = doc.getPage(0).node.lookup(PDFName.of("Annots"));
  assert.ok(
    found instanceof PDFArray,
    "the page has NO /Annots array — nothing outside this app would draw anything at all",
  );
  const annots: PDFArray = found;
  assert.equal(annots.size(), 2, `expected 2 annotations, found ${annots.size()}`);

  for (let i = 0; i < annots.size(); i++) {
    const a: unknown = annots.lookup(i);
    assert.ok(a instanceof PDFDict, `annotation ${i} is not a dictionary`);
    assert.ok(a.lookup(PDFName.of("Subtype")), `annotation ${i} has no /Subtype`);
    assert.ok(a.lookup(PDFName.of("Rect")), `annotation ${i} has no /Rect`);

    const ap: unknown = a.lookup(PDFName.of("AP"));
    assert.ok(
      ap instanceof PDFDict && ap.lookup(PDFName.of("N")),
      `annotation ${i} has no /AP /N appearance stream. Readers that do not synthesise ` +
        `appearances — Chrome and most mobile viewers — draw NOTHING for it.`,
    );

    const f: unknown = a.lookup(PDFName.of("F"));
    const flags = f instanceof PDFNumber ? f.asNumber() : 0;
    assert.equal((flags & 2) === 0, true, `annotation ${i} has the Hidden flag set`);
    assert.equal((flags & 32) === 0, true, `annotation ${i} has the NoView flag set`);
    assert.equal(
      (flags & 4) !== 0,
      true,
      `annotation ${i} does NOT have the Print flag — it would show on screen and vanish from ` +
        `every plot, which on a drawing set is the half nobody notices until it is issued`,
    );
  }
});

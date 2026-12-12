/**
 * PROBE — **does the file Save As writes actually contain the markups?**
 *
 * ## ⚠⚠⚠ THE REPORT
 *
 * The owner, 2026-09-08: saving a PDF did not save the markups into it,
 * and then that Save As produced two files, a PDF without its markups and a .amed.
 *
 * `export/markupRoundTrip.test.ts` proves `exportAnnotatedPdf`'s OUTPUT carries
 * both the annotations and the editable payload. **That is not the same claim.**
 * It tests the function; this tests the FILE that the menu item produces, after
 * every layer between the two has had its turn. The gap between "the exporter is
 * correct" and "the file on disk is correct" is exactly where this report lives.
 *
 * ⚠⚠ **THE BYTES, NOT THE SIZE.** `probe-redactapply.mjs` captures a saved file
 * and checks its name and byte COUNT — a floor that a PDF with no annotations
 * passes comfortably. This reads the blob and looks for `/Annots` and the markup
 * attachment by name.
 *
 * ⚠ The BROWSER build cannot reproduce the two-FILE half: it writes one download
 * and no second file. ⚠⚠ *Corrected 2026-09-14:* this said `amedOpen` "needs
 * Tauri, fails here, and is caught — so no `.amed` is written". False: in a
 * browser `amedOpen` returns 1, and the save DOES keep a sidecar — the PDF copy
 * and markups, in browser storage (IndexedDB since `browserSidecar.ts`), which is
 * what `probe-openrecent.mjs` now reopens. There is still no second FILE, which is
 * all the check below asserts. It answers the half that matters more: whether
 * the PDF is empty.
 */
import { open, PAGE } from "./drive.mjs";

const d = await open();
const page = d.page;
await page.waitForTimeout(1200);

async function chooseMenu(top, label) {
  await page.getByRole("button", { name: top, exact: true }).click();
  await page.waitForTimeout(300);
  const item = page.getByRole("button", { name: label }).first();
  if (!(await item.count())) {
    await page.keyboard.press("Escape");
    return false;
  }
  await item.click();
  await page.waitForTimeout(600);
  return true;
}

// ── draw something unmistakable ────────────────────────────────────────────
d.check(await d.arm("Rectangle", { group: /^Draw/ }), "the Rectangle tool armed");
/**
 * ⚠ `dragCanonical`, not two `clickCanonical`s around a manual down/up. The
 * first version of this probe did the latter — `clickCanonical` presses AND
 * releases, so the sequence was down-up-down-down-up and no rectangle was
 * created. **The control below caught it**, and without that control this probe
 * would have reported "the saved PDF has no annotations" about a document that
 * had no markups: the exact false finding it was written to investigate.
 */
await d.dragCanonical(120, 240, 320, 360, { size: PAGE });
await page.waitForTimeout(700);

const drawn = await page.evaluate(async () => {
  const m = await import("/src/state/sceneStore.ts");
  const dm = await import("/src/state/documentsStore.ts");
  const id = dm.useDocumentsStore.getState().activeDocId;
  return m.useSceneStore.getState().scenes[id]?.markups?.length ?? 0;
});
d.check(drawn > 0, `the sheet carries a markup before the save (${drawn})`);

// ── capture the saved blob's BYTES ─────────────────────────────────────────
await page.evaluate(() => {
  window.__files = [];
  const realCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    window.__pending = blob;
    return realCreate(blob);
  };
  const realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && window.__pending) {
      const blob = window.__pending;
      window.__pending = null;
      // ⚠ latin1, so byte values survive into a JS string for searching. A utf-8
      // decode mangles a PDF's binary sections and can hide the very marker
      // being looked for.
      window.__files.push(
        blob.arrayBuffer().then((buf) => {
          // ⚠ base64 out to the probe process, which PARSES it. See below.
          const b = new Uint8Array(buf);
          let s = "";
          for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
          return { name: this.download, size: blob.size, b64: btoa(s) };
        }),
      );
      return;
    }
    return realClick.apply(this, arguments);
  };
});

d.check(await chooseMenu("File", /^Save As/), "File ▸ Save As… resolved");
await page.waitForTimeout(4500);

const raw = await page.evaluate(async () => {
  const files = await Promise.all(window.__files ?? []);
  return files.map((f) => ({ name: f.name, size: f.size, b64: f.b64 }));
});

/**
 * ## ⚠⚠⚠ PARSED, NOT GREPPED — and the first version of this probe grepped
 *
 * Searching the bytes for `/Annots` reported ZERO on a file that has them: a PDF
 * may keep its page dictionaries inside **object streams**, which are compressed,
 * so the marker never appears as literal text. That is a reader that cannot SEE,
 * and this repo's own rule is to pick the oracle for the claim
 * (`docs/` — "a byte scanner sees orphans and misses shaped text").
 *
 * ▶ pdf-lib parses the real structure. It is the library that WROTE the file, so
 * it agrees with itself about structure — a genuine weakness, and the reason the
 * `/AP` and subtype checks matter: they are about what ANOTHER reader draws.
 */
const { PDFDocument, PDFName, PDFArray, PDFDict } = await import("pdf-lib");
const saved = [];
for (const f of raw) {
  const bytes = Buffer.from(f.b64, "base64");
  let annots = 0;
  const subtypes = new Set();
  let ap = 0;
  let payload = false;
  let parsed = null;
  try {
    const doc = await PDFDocument.load(bytes);
    for (const page of doc.getPages()) {
      const arr = page.node.lookup(PDFName.of("Annots"));
      if (!(arr instanceof PDFArray)) continue;
      annots += arr.size();
      for (let i = 0; i < arr.size(); i++) {
        const a = arr.lookup(i);
        if (!(a instanceof PDFDict)) continue;
        const st = a.lookup(PDFName.of("Subtype"));
        if (st) subtypes.add(String(st).replace("/", ""));
        if (a.lookup(PDFName.of("AP"))) ap++;
      }
    }
    /**
     * ⚠⚠ **PARSED, for the same reason as the annotations above.** A text search
     * for the attachment's NAME reported it absent from a file that has it — the
     * name lives in the `/EmbeddedFiles` name tree, which can sit inside a
     * compressed object stream. **I made that mistake twice in this one probe**,
     * and the second time only surfaced because the first had just been fixed.
     * ▶ `readEmbeddedFiles` is the app's own reader, so this asks the question
     * the way the OPEN path asks it.
     */
    const { readEmbeddedFiles } = await import("../../src/engine/documents/nameTree.ts");
    const files = await readEmbeddedFiles(new Uint8Array(bytes));
    const blob = files?.get("amalgative-markups.json");
    payload = !!blob;
    /**
     * ⚠⚠⚠ **THE ATTACHMENT'S CONTENT, NOT ITS PRESENCE.** The first version of
     * this probe asserted only that `amalgative-markups.json` was THERE and
     * called the report closed. An attachment holding `{"markups":[]}` passes
     * that and reopens completely blank — which is exactly what the owner then
     * reported that the markups were also missing after reopening the file. **Presence is blind
     * to the property**, again.
     * ▶ Parsed with the app's own reader, so this asks the question the OPEN
     * path asks.
     */
    if (blob) {
      const { parseMarkupsPayload } = await import("../../src/engine/export/exportPdf.ts");
      try {
        parsed = parseMarkupsPayload(JSON.parse(new TextDecoder().decode(blob)));
      } catch (e) {
        parsed = { markups: [], parseError: String(e) };
      }
    }
  } catch (e) {
    d.check(false, `the saved file could not be parsed as a PDF at all: ${e.message}`);
  }
  saved.push({
    name: f.name,
    size: f.size,
    annots,
    subtypes: [...subtypes],
    ap,
    payload,
    payloadMarkups: parsed?.markups?.length ?? 0,
    parseError: parsed?.parseError ?? null,
  });
}

d.check(saved.length > 0, `Save As produced a file (${saved.length})`);
const pdf = saved.find((f) => /\.pdf$/i.test(f.name ?? ""));
d.check(!!pdf, `…and it is a PDF (${JSON.stringify(saved.map((f) => f.name))})`);

if (pdf) {
  d.check(
    pdf.annots > 0,
    `⚠⚠ THE SAVED PDF HAS AN /Annots ARRAY — the markup is a real annotation (${pdf.annots})`,
  );
  d.check(
    pdf.subtypes.length > 0,
    `…of a drawable subtype (${pdf.subtypes.join(", ") || "NONE — nothing would render"})`,
  );
  d.check(pdf.ap > 0, `…with an /AP appearance stream (${pdf.ap}), which is what other readers draw`);
  d.check(pdf.payload, "…and it carries the editable payload attachment");
  /**
   * ⚠⚠⚠ The check the first version of this probe did not make, and the reason
   * The owner's report survived it: an attachment holding zero markups is present,
   * parses, and reopens BLANK.
   */
  d.check(
    pdf.payloadMarkups === drawn,
    `⚠⚠ …and the payload actually CONTAINS the markups (${pdf.payloadMarkups} of ${drawn}` +
      `${pdf.parseError ? `, parse error: ${pdf.parseError}` : ""}) — reopening it here restores them`,
  );
}

/**
 * ⚠ The second half of the report: the browser build writes ONE file. ⚠ The
 * reason this used to give — "`amedOpen` needs Tauri and is caught" — was false
 * (corrected 2026-09-14; the header above says what it does instead). This
 * asserts only the file count, and cannot speak for the desktop build.
 */
d.check(
  saved.length === 1,
  `the browser build writes exactly one file (${saved.length}: ${saved.map((f) => f.name).join(", ")}) — ` +
    `the .amed half of the report is a DESKTOP path this harness cannot reach`,
);

process.exit(await d.report("Save As — the file on disk really contains the markups"));

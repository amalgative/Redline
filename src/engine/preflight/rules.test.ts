import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import type { PDFDict, PDFRef } from "pdf-lib";
import { NOT_CHECKED, describePreflight, preflight } from "./rules.ts";
import { fixtureAbsent, BB_TEST, FHES, wrongFixture } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);
const NO_FHES = fixtureAbsent(FHES);

/**
 * Preflight verification — `spec_hard.md` §H9.3 item 1.
 *
 * ⚠⚠ **§H9.4's gate is about CONSISTENCY, not just correctness:** *"preflight
 * on `BB_test.pdf` and on `FHES` reports a specific, correct failure list —
 * subset-embedded fonts are present … and `optimize.ts` already documented that
 * images are not downsampled and fonts are not subset, so the report must be
 * consistent with those known facts rather than contradicting them."* A
 * preflight that claimed FHES has no embedded fonts would be contradicting a
 * measurement this codebase already made, and that is the failure mode the gate
 * is written to catch.
 *
 * ⚠⚠ **`notChecked` is the honest half.** "No failures" means nothing unless
 * you know what was looked at, so `conformant` is false whenever anything was
 * skipped — a file cannot be declared conformant against a checklist that was
 * not finished.
 */

const buf = (p: string): ArrayBuffer => {
  const b = readFileSync(p);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

const rules = (r: { findings: { rule: string }[] }) => [...new Set(r.findings.map((f) => f.rule))].sort();

test("⚠⚠ §H9.4 — FHES's SUBSET-EMBEDDED fonts are not reported; its 14 unembedded ones are", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  /**
   * ⚠⚠ **The first version of this test asserted the wrong thing, and measuring
   * fixed it.** `spec_hard.md` §0.4 calls FHES *"the file that kills naive
   * implementations"* and names its subset-embedded fonts, so this asserted
   * that NO font was reported unembedded. Measured, FHES has **48 distinct
   * fonts: 34 subset-embedded and 14 genuinely not embedded** (no subset
   * prefix, no `FontFile`). §0.4 says the file HAS subset-embedded fonts — not
   * that every font in it is embedded. Both facts are true at once, and the
   * over-reading was mine.
   *
   * What §H9.4 actually demands is consistency with the known facts, so that is
   * what is checked: the 34 must be silent, the 14 must be named.
   */
  const r = await preflight(buf(FHES), "pdfx1a");
  const unembedded = r.findings.filter((f) => f.rule === "fonts.embedded").map((f) => f.detail);

  /**
   * ⚠ The EXACT measured set, not a substring heuristic. The first attempt
   * asserted "no reported name contains Arial", which fails on `ArialNarrow` —
   * a font that genuinely is not embedded. Naming all fourteen is both stricter
   * and honest: it fails if the detector starts reporting one of the 34
   * embedded fonts, AND if it stops reporting one of these.
   */
  assert.deepEqual(unembedded.slice().sort(), [
    "Arial-BoldMT", "Arial-ItalicMT", "ArialMT", "ArialNarrow", "ArialNarrow-Bold",
    "ArialNarrow-Italic", "CenturyGothic", "Garamond-Bold", "ISOCPEURItalic",
    "Swiss721BT-LightCondensed", "SymbolMT", "TimesNewRomanPSMT",
    "TwCenMT-Bold", "TwCenMT-Regular",
  ]);
  // ⚠⚠ 48 distinct fonts, 34 embedded. A naive detector reports all 48 — which
  // is exactly what §0.4 means by "the file that kills naive implementations".
  assert.equal(unembedded.length, 14, "the 34 subset-embedded fonts must stay silent");
});

test("⚠⚠ a Type0 font's program lives on its DESCENDANT — checking only the top level fails FHES", { skip: NO_FHES }, async (t) => {
  if (await wrongFixture(t, FHES)) return;
  /**
   * Measured: three of FHES's embedded fonts are `/Type0` with the `FontFile`
   * on the descendant, not on the font dictionary itself. A detector reading
   * only the top-level `/FontDescriptor` reports every CID font as unembedded —
   * which on a real drawing set is most of the text. This is the concrete case
   * behind `isEmbedded`'s descendant walk.
   */
  const r = await preflight(buf(FHES), "pdfx1a");
  const unembedded = r.findings.filter((f) => f.rule === "fonts.embedded").map((f) => f.detail);
  // `ISOCPEURItalic` is the one Type0 font in FHES that genuinely is NOT
  // embedded, so its presence proves the walk is not simply passing everything.
  assert.ok(unembedded.includes("ISOCPEURItalic"), "the descendant walk must not whitelist all Type0 fonts");
  assert.equal(unembedded.length, 14, "…and it must not report the embedded Type0 ones either");
});

test("⚠ …and it reports a SPECIFIC list, not a blanket pass or fail", { skip: NO_FHES }, async () => {
  // §H9.4 asks for "a specific, correct failure list". A report that found
  // nothing at all on a 59 MB CAD export would be the vacuous kind.
  const r = await preflight(buf(FHES), "pdfx1a");
  assert.ok(r.findings.length > 0, "no findings at all on a real CAD export is not plausible");
  // Every finding names its rule and carries a human label.
  for (const f of r.findings) {
    assert.ok(f.rule && f.label, `a finding with no rule or label: ${JSON.stringify(f)}`);
  }
  // An ordinary CAD export declares no output intent — that is the headline
  // reason such a file is not print-exchange ready.
  assert.ok(rules(r).includes("output.intent"), `expected a missing output intent: ${rules(r)}`);
});

test("⚠ BB_test.pdf preflights too — the Revu fixture, not only the CAD one", { skip: NO_BB }, async () => {
  const r = await preflight(buf(BB_TEST), "pdfa1b");
  assert.equal(r.standard, "pdfa1b");
  assert.ok(r.checked.includes("fonts.embedded"));
  assert.ok(r.findings.length > 0, "a Revu export is not PDF/A-1b conformant");
});

test("⚠⚠ `conformant` is FALSE while anything is unchecked — a clean bill must be earned", async () => {
  /**
   * The dishonest version of this feature reports PASS having silently skipped
   * half its checklist. `NOT_CHECKED` is non-empty in this build, so nothing
   * can be declared conformant — and the day those rules land, this test is
   * what makes the change visible rather than silent.
   */
  const d = await PDFDocument.create();
  d.addPage([200, 200]);
  const r = await preflight(await d.save().then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer), "pdfe1");
  assert.ok(NOT_CHECKED.length > 0, "this build does not evaluate every rule");
  assert.equal(r.conformant, false, "conformant must not be claimed with checks outstanding");
  assert.equal(r.notChecked.length, NOT_CHECKED.length, "the skips ride in the report");
});

test("⚠⚠ every skipped rule says WHY, in terms a user can judge", async () => {
  // "Not implemented" is not a reason someone can act on. The image-resolution
  // skip has to explain that effective DPI needs the placement matrix, or a
  // reader cannot tell whether the gap matters to them.
  for (const s of NOT_CHECKED) {
    assert.ok(s.reason.length > 40, `${s.rule}'s reason is too thin: ${s.reason}`);
    assert.doesNotMatch(s.reason, /not implemented|todo|later/i, `${s.rule} explains nothing`);
  }
  const dpi = NOT_CHECKED.find((s) => s.rule === "image.resolution")!;
  assert.match(dpi.reason, /drawn|placement matrix/i, "the DPI skip must say why it cannot be measured");
});

test("⚠⚠ a base-14 font is reported SEPARATELY from a missing one", async () => {
  /**
   * Both are non-embedded fonts, but a base-14 font is the ONE case an ordinary
   * PDF is right to leave out. A reader told "Helvetica not embedded" with no
   * further detail will go looking for a missing dependency that does not
   * exist.
   */
  const d = await PDFDocument.create();
  const page = d.addPage([200, 200]);
  const { StandardFonts } = await import("pdf-lib");
  page.drawText("hi", { font: await d.embedFont(StandardFonts.Helvetica), size: 12, x: 10, y: 10 });
  const r = await preflight(
    await d.save().then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer),
    "pdfa1b",
  );
  assert.ok(rules(r).includes("fonts.standard14"), `expected a standard-14 finding: ${rules(r)}`);
  assert.ok(!rules(r).includes("fonts.embedded"), "a base-14 font is not a MISSING font");
  const f = r.findings.find((x) => x.rule === "fonts.standard14")!;
  assert.match(f.detail!, /Helvetica/);
  assert.match(f.detail!, /legal in an ordinary PDF/, "the distinction is explained, not just flagged");
});

test("⚠⚠ device colour is a failure only WITHOUT an output intent", async () => {
  /**
   * Device colour PLUS an intent is exactly what PDF/X-1a IS — the intent is
   * what gives the numbers a meaning. Reporting it unconditionally would fail
   * every conforming file, which is the shape of wrongness that makes people
   * stop reading a report.
   */
  const d = await PDFDocument.create();
  d.addPage([200, 200]).drawRectangle({ x: 1, y: 1, width: 9, height: 9 });
  const bytes = await d.save().then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const r = await preflight(bytes, "pdfx1a");
  // No intent in a fresh pdf-lib document, so if any device space is present it
  // must be reported; either way the rule ran.
  assert.ok(r.checked.includes("color.deviceDependent"));
  assert.ok(r.checked.includes("output.intent"));
});

test("⚠ PDF/E-1 does NOT check transparency — the report names a VERSION for a reason", { skip: NO_BB }, async () => {
  // PDF/A-1 and PDF/X-1a forbid transparency; PDF/A-2 and PDF/E-1 permit it. A
  // report claiming plain "PDF/A" would be wrong for half its readers.
  const bytes = buf(BB_TEST);
  const a = await preflight(bytes, "pdfa1b");
  const e = await preflight(bytes, "pdfe1");
  assert.ok(a.checked.includes("page.transparency"));
  assert.ok(!e.checked.includes("page.transparency"), "PDF/E-1 permits transparency");
});

test("⚠⚠ the one-line summary carries the SKIPPED count, not just the failures", async () => {
  // A "no failures" line that hides two unevaluated rules is the dishonest half
  // of this feature in its most quotable form.
  const d = await PDFDocument.create();
  d.addPage([100, 100]);
  const r = await preflight(
    await d.save().then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer),
    "pdfe1",
  );
  const line = describePreflight(r);
  assert.match(line, /PDF\/E-1/);
  assert.match(line, /not run/, `the summary hides the skipped checks: "${line}"`);
});

test("⚠ an encrypted file is REPORTED on, not refused", async () => {
  // Refusing to preflight an encrypted document would hide the finding that
  // matters most for PDF/A — that it is encrypted.
  const { encryptedPdfForTest } = await import("../documents/encryptedFixture.ts");
  const b = encryptedPdfForTest("open-me");
  const r = await preflight(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, "pdfa1b");
  assert.ok(rules(r).includes("doc.encryption"), `expected an encryption finding: ${rules(r)}`);
});

test("⚠⚠ on ANY real CAD export: an EMBEDDED Type0 font is never reported unembedded", { skip: NO_FHES }, async () => {
  /**
   * ⚠⚠ **The general form of the FHES finding**, added when a 32-page excerpt
   * arrived and the measured tests (14 unembedded of 48, `ISOCPEURItalic`)
   * correctly skipped — those counts describe one document.
   *
   * What is true of every document is the rule they were measuring: a `/Type0`
   * font carries its program on the DESCENDANT font, not on its own
   * `/FontDescriptor`. A detector that reads only the top level reports every
   * CID font as unembedded, which on a real drawing set is most of the text on
   * the sheet — a preflight report that cries wolf about the whole document.
   *
   * ⚠ Checked against the file's own bytes rather than against a list: walk the
   * font dictionaries, find the Type0 ones whose descendant really does carry a
   * `FontFile`, and require that none of them is in the report. It cannot pass
   * vacuously — it asserts it actually found some.
   */
  const bytes = buf(FHES);
  const { PDFDocument, PDFName, PDFDict, PDFArray } = await import("pdf-lib");
  const doc = await PDFDocument.load(bytes, { throwOnInvalidObject: false });
  const embeddedType0 = new Set<string>();
  for (const page of doc.getPages()) {
    const res = page.node.lookup(PDFName.of("Resources"));
    const fonts = res instanceof PDFDict ? res.lookup(PDFName.of("Font")) : undefined;
    if (!(fonts instanceof PDFDict)) continue;
    for (const key of fonts.keys()) {
      const f = fonts.lookup(key);
      if (!(f instanceof PDFDict)) continue;
      const sub = (f.get(PDFName.of("Subtype")) as { asString?: () => string })?.asString?.();
      if (sub !== "/Type0") continue;
      const kids = f.lookup(PDFName.of("DescendantFonts"));
      const kid = kids instanceof PDFArray ? kids.lookup(0) : undefined;
      const fd = kid instanceof PDFDict ? kid.lookup(PDFName.of("FontDescriptor")) : undefined;
      if (!(fd instanceof PDFDict)) continue;
      const hasProgram = ["FontFile", "FontFile2", "FontFile3"].some((k) => fd.get(PDFName.of(k)));
      const base = (f.get(PDFName.of("BaseFont")) as { asString?: () => string })?.asString?.() ?? "";
      // Subset names arrive as `/ABCDEF+Name`; the report uses the bare name.
      if (hasProgram) embeddedType0.add(base.replace(/^\/(?:[A-Z]{6}\+)?/, ""));
    }
  }
  assert.ok(embeddedType0.size > 0, "no embedded Type0 font in this file — the check is vacuous here");

  const r = await preflight(bytes, "pdfx1a");
  const reported = new Set(r.findings.filter((f) => f.rule === "fonts.embedded").map((f) => f.detail));
  const wrong = [...embeddedType0].filter((n) => reported.has(n));
  assert.deepEqual(
    wrong,
    [],
    `these Type0 fonts DO carry a program on their descendant and were reported unembedded: ${wrong.join(", ")}`,
  );
});

/**
 * ⚠⚠⚠ **THE SAME DOCUMENT, REPORTED TWO DIFFERENT WAYS, AND THE SHORTER LIST
 * WAS THE WRONG ONE.** `/Resources` is inheritable (§7.7.3.4), so a `/Pages`
 * node may hold one dictionary for every leaf beneath it — an ordinary shape,
 * not a broken file. Three rules read the page dictionary directly and found
 * nothing there: measured 2026-09-02, resources ON the page reported
 * `color.deviceDependent`, `fonts.embedded`, `output.intent` and
 * `page.transparency`, and the identical resources one node UP reported
 * `output.intent` alone.
 *
 * ⚠⚠ **A preflight's dangerous direction is the false PASS**, and this one did
 * not even land in `notChecked` — the report simply got shorter, which reads as
 * a better file. This module's own header calls that "the Flag mistake in
 * report form".
 *
 * ⚠ The two halves are ONE guard. The first assertion is what a mutant reverting
 * the ascent fails; the second is what stops a "fix" that reports everything
 * everywhere from passing, because it pins the exact set rather than a count.
 */
for (const inherited of [false, true]) {
  test(`⚠⚠ resources ${inherited ? "INHERITED from /Pages" : "on the page"} — same findings either way`, async () => {
    const { PDFDocument, PDFName } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const res = doc.context.obj({
      // Not embedded and not base-14 — `fonts.embedded`.
      Font: doc.context.obj({
        F1: doc.context.register(
          doc.context.obj({ Type: "Font", Subtype: "TrueType", BaseFont: "Frutiger-Bold" }),
        ),
      }),
      // Constant alpha below 1 — `page.transparency`.
      ExtGState: doc.context.obj({
        GS1: doc.context.register(doc.context.obj({ Type: "ExtGState", ca: 0.5 })),
      }),
      // `color.deviceDependent`.
      ColorSpace: doc.context.obj({ CS1: PDFName.of("DeviceCMYK") }),
    });
    const resRef = doc.context.register(res);
    page.node.delete(PDFName.of("Resources"));
    if (inherited) {
      const rootRef = doc.catalog.get(PDFName.of("Pages")) as PDFRef;
      (doc.context.lookup(rootRef) as PDFDict).set(PDFName.of("Resources"), resRef);
    } else {
      page.node.set(PDFName.of("Resources"), resRef);
    }
    const bytes = await doc.save();
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

    // The fixture is only worth anything if the resources are genuinely where
    // this case says they are.
    const reloaded = await PDFDocument.load(ab, { throwOnInvalidObject: false });
    assert.equal(
      reloaded.getPages()[0].node.get(PDFName.of("Resources")) === undefined,
      inherited,
      "the fixture did not put /Resources where this case claims",
    );

    const r = await preflight(ab, "pdfa1b");
    assert.deepEqual(rules(r), [
      "color.deviceDependent",
      "fonts.embedded",
      "output.intent",
      "page.transparency",
    ]);
    assert.deepEqual(
      r.findings.filter((f) => f.rule === "fonts.embedded").map((f) => f.detail),
      ["Frutiger-Bold"],
    );
  });
}

/**
 * ⚠⚠⚠ **A PIN ON THE REASON A DIALOG BRANCH WAS DELETED.**
 * `PreflightDialog` used to end with a ternary whose else-arm read *"This
 * document does not conform to the selected standard."* The 2026-09-03 coverage
 * report found it had **never rendered**, and reading the gate showed it never
 * could: `preflight()` returns `notChecked: NOT_CHECKED` unconditionally, and
 * that const is never empty, so the length is always truthy.
 *
 * ⚠ The branch was removed rather than left as dead code wearing a user-facing
 * message. **This test is what makes that safe:** the day this build learns to
 * evaluate image effective resolution and subset completeness, `NOT_CHECKED`
 * empties, `conformant` can be true, and the dialog needs a sentence for the
 * conforming case again. It fails then, here, with the reason.
 */
test("⚠⚠ NOT_CHECKED is never empty — PreflightDialog's copy depends on it", async () => {
  assert.ok(NOT_CHECKED.length > 0, "NOT_CHECKED is empty");
  /* ⚠ A generated one-page document, so the pin runs in a fresh clone — the
     real fixtures are gitignored and this claim is about the CODE, not a file. */
  const { PDFDocument } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  const bytes = await doc.save();
  const r = await preflight(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    "pdfx1a",
  );
  assert.equal(r.notChecked.length, NOT_CHECKED.length, "a report can now carry a different skip list");
  assert.equal(
    r.conformant,
    false,
    "conformant can now be TRUE — PreflightDialog needs its 'does conform' sentence back; see the note there",
  );
});

/* ── PDF/UA-1, §34 ───────────────────────────────────────────────────────── */

/**
 * A page with text, and whatever tagging `opts` asks for.
 *
 * ⚠ Built here rather than taken from `fixtures/`, and that is the finding §34's spike
 * turned on: **not one document in this repo carries any structure at all** — not the
 * 86-sheet FHES bid set, not the scanned Charles Drive set (`docs/SPIKE_A11Y.md` §1). A
 * tagged fixture has to be constructed because no real one exists here.
 */
async function uaDoc(opts: { tagged?: boolean; mcidInStream?: boolean; lang?: "string" | "name" | "none"; xmp?: boolean; figureAlt?: boolean } = {}) {
  const { PDFName, PDFNumber, PDFString } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = doc.context.register(
    doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" }),
  );
  const page = doc.addPage([400, 400]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: { F1: font } }));
  const mcid = opts.mcidInStream === false ? "" : "/P <</MCID 0>> BDC ";
  const emc = opts.mcidInStream === false ? "" : " EMC";
  page.node.set(
    PDFName.of("Contents"),
    doc.context.register(doc.context.stream(`${mcid}BT /F1 12 Tf 20 300 Td (NOTES) Tj ET${emc}`)),
  );
  if (opts.tagged) {
    const root = doc.context.nextRef();
    const para = doc.context.register(
      doc.context.obj({ Type: "StructElem", S: PDFName.of("P"), P: root, Pg: page.ref, K: PDFNumber.of(0) }),
    );
    const kids: unknown[] = [para];
    if (opts.figureAlt !== undefined) {
      kids.push(
        doc.context.register(
          doc.context.obj({
            Type: "StructElem",
            S: PDFName.of("Figure"),
            P: root,
            Pg: page.ref,
            K: PDFNumber.of(0),
            ...(opts.figureAlt ? { Alt: PDFString.of("A room outline") } : {}),
          }),
        ),
      );
    }
    doc.context.assign(root, doc.context.obj({ Type: PDFName.of("StructTreeRoot"), K: kids as never }));
    doc.catalog.set(PDFName.of("StructTreeRoot"), root);
    doc.catalog.set(PDFName.of("MarkInfo"), doc.context.obj({ Marked: true }));
    doc.catalog.set(PDFName.of("ViewerPreferences"), doc.context.obj({ DisplayDocTitle: true }));
  }
  if (opts.lang === "string") doc.catalog.set(PDFName.of("Lang"), PDFString.of("en-US"));
  if (opts.lang === "name") doc.catalog.set(PDFName.of("Lang"), doc.context.obj("en-US"));
  if (opts.xmp) {
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/">
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">A sheet</rdf:li></rdf:Alt></dc:title><pdfuaid:part>1</pdfuaid:part>
</rdf:Description></rdf:RDF></x:xmpmeta>`;
    doc.catalog.set(
      PDFName.of("Metadata"),
      doc.context.register(doc.context.stream(xmp, { Type: PDFName.of("Metadata"), Subtype: PDFName.of("XML") })),
    );
  }
  const bytes = await doc.save({ useObjectStreams: false });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

test("⚠⚠ an untagged document fails UA on the things that are actually missing", async () => {
  const r = await preflight(await uaDoc(), "pdfua1");
  const got = rules(r);
  for (const id of ["ua.tagged", "ua.structTree", "ua.lang", "ua.displayDocTitle", "ua.xmpUaid", "ua.docTitle"]) {
    assert.ok(got.includes(id), `${id} must be reported: ${got.join(", ")}`);
  }
  assert.equal(r.conformant, false);
});

test("⚠⚠⚠ THE CONTROL — a UA report carries NO A/X rules, or it would fail every conforming file", async () => {
  /*
   * ⚠ An output intent, transparency, device colour and document JavaScript are about
   * how a file RENDERS or PRINTS. PDF/UA-1 requires none of them, and the first version
   * of this module ran `output.intent` unconditionally — a UA report would have opened
   * with "No output intent" on a perfectly accessible document.
   */
  const r = await preflight(await uaDoc({ tagged: true, lang: "string", xmp: true }), "pdfua1");
  for (const id of ["output.intent", "page.transparency", "color.deviceDependent", "doc.javascript"]) {
    assert.ok(!r.checked.includes(id), `${id} must not be CHECKED under UA: ${r.checked.join(", ")}`);
    assert.ok(!rules(r).includes(id), `${id} must not be REPORTED under UA`);
  }
  /* …and the A/X report still carries them, which is what makes the gate meaningful. */
  const a = await preflight(await uaDoc(), "pdfa1b");
  assert.ok(a.checked.includes("output.intent"), "PDF/A still checks the output intent");
  assert.ok(!a.checked.some((c) => c.startsWith("ua.")), "…and carries no UA rules");
});

test("⚠⚠ the MCID JOIN — a tree naming content the stream does not carry is reported", async () => {
  const broken = await preflight(await uaDoc({ tagged: true, mcidInStream: false }), "pdfua1");
  assert.ok(rules(broken).includes("ua.mcidJoin"), `the orphan must be reported: ${rules(broken).join(", ")}`);
  const detail = broken.findings.find((f) => f.rule === "ua.mcidJoin")?.detail ?? "";
  assert.match(detail, /MCID 0/, `the detail must name the orphan: ${detail}`);
  /* ⚠ THE CONTROL — the same tree over a stream that DOES mark it is silent. */
  const joined = await preflight(await uaDoc({ tagged: true }), "pdfua1");
  assert.ok(!rules(joined).includes("ua.mcidJoin"), `a joined tree must not be reported: ${rules(joined).join(", ")}`);
});

test("⚠⚠ /Lang written as a NAME is reported as malformed, not as absent", async () => {
  /*
   * ⚠ The trap §34's spike paid for: pdf-lib's `context.obj("en-US")` produces `/en-US`,
   * a NAME, which reads plausibly in every dump and means nothing to a reader. Three of
   * the spike's four initial UA failures were this. Absent and malformed are separate
   * findings because they have different fixes.
   */
  const asName = await preflight(await uaDoc({ tagged: true, lang: "name", xmp: true }), "pdfua1");
  const f = asName.findings.find((x) => x.rule === "ua.lang");
  assert.ok(f, "a /Lang that is a name must still be reported");
  assert.match(f!.label, /not a string/, f!.label);
  assert.match(f!.detail ?? "", /\/en-US/, f!.detail ?? "");
  /* THE CONTROL — as a string it passes. */
  const ok = await preflight(await uaDoc({ tagged: true, lang: "string", xmp: true }), "pdfua1");
  assert.ok(!rules(ok).includes("ua.lang"), `a string /Lang must be silent: ${rules(ok).join(", ")}`);
});

test("⚠ a figure with no /Alt is reported; one with alt text is not", async () => {
  const bare = await preflight(await uaDoc({ tagged: true, lang: "string", xmp: true, figureAlt: false }), "pdfua1");
  assert.ok(rules(bare).includes("ua.figureAlt"), rules(bare).join(", "));
  const withAlt = await preflight(await uaDoc({ tagged: true, lang: "string", xmp: true, figureAlt: true }), "pdfua1");
  assert.ok(!rules(withAlt).includes("ua.figureAlt"), rules(withAlt).join(", "));
});

test("⚠⚠⚠ a UA report NEVER claims conformant — the unjudgeable rules are named, not omitted", async () => {
  /*
   * ⚠⚠ This is the module's own discipline applied to a standard where it bites hardest:
   * `conformant` is false whenever anything was skipped, and under UA five rules can
   * never be evaluated by any machine — whether an alt text is TRUE among them. A tool
   * that printed "PDF/UA: conformant" would be making a claim about meaning from a scan
   * of syntax.
   */
  const r = await preflight(await uaDoc({ tagged: true, lang: "string", xmp: true }), "pdfua1");
  assert.deepEqual(
    rules(r),
    ["fonts.standard14"],
    `only the FONT should fail: ${JSON.stringify(r.findings)}`,
  );
  /**
   * ⚠⚠ And that one finding is CORRECT, not a gap in the fixture: PDF/UA-1 7.21.4.1-1
   * requires every font embedded, and this document draws with the viewer's Helvetica.
   * It is the same rule that was the ONLY failure left when the spike's own fixture was
   * finally right — which is why §34 sits on top of §62's font embedding rather than
   * beside it. Embedding one here would need fontkit, which is not on `main`.
   */
  assert.equal(r.conformant, false, "and it still must not say conformant");
  assert.ok(r.notChecked.length >= 5, `the unjudgeable rules must be listed: ${r.notChecked.length}`);
  assert.ok(
    r.notChecked.some((s) => s.rule === "ua.altTruthful"),
    "including that alt text cannot be verified as true",
  );
  /* ⚠ The summary carries the skipped count, which is the honest half of the sentence. */
  assert.equal(describePreflight(r), "PDF/UA-1 (accessibility): 1 failure 5 checks not run");
});

test("⚠ the skip list is standard-aware — UA's print rules are not UA's", async () => {
  const ua = await preflight(await uaDoc({ tagged: true }), "pdfua1");
  const a = await preflight(await uaDoc(), "pdfa1b");
  const uaIds = ua.notChecked.map((s) => s.rule).sort();
  const aIds = a.notChecked.map((s) => s.rule).sort();
  assert.deepEqual(aIds, NOT_CHECKED.map((s) => s.rule).sort(), "PDF/A keeps its own list");
  assert.ok(uaIds.every((id) => !aIds.includes(id)), `the two lists must be disjoint: ${uaIds} vs ${aIds}`);
  assert.ok(uaIds.every((id) => id.startsWith("ua.")), uaIds.join(", "));
});

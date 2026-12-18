import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { tagForAccessibility } from "./tagDocument.ts";
import { buildAutoTagPlan } from "./autoTagStructure.ts";

function collectTags(doc: PDFDocument, refOrDict: unknown, out: string[] = []): string[] {
  const obj = doc.context.lookup(refOrDict as never);
  if (!(obj instanceof PDFDict)) return out;
  const s = obj.get(PDFName.of("S"));
  if (s) out.push(s.toString());
  const k = obj.get(PDFName.of("K"));
  const resolvedK = doc.context.lookup(k as never);
  if (resolvedK instanceof PDFArray) {
    for (const item of resolvedK.asArray()) collectTags(doc, item, out);
  } else if (resolvedK instanceof PDFDict) {
    collectTags(doc, resolvedK, out);
  }
  return out;
}

test("autoTagStructure infers H1/H2 headings, bullet list (/L -> /LI), ruled /Table (/TR /TH /TD), and repeating footer /Artifact", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;

  for (let p = 0; p < 2; p++) {
    const page = doc.addPage([612, 792]);
    const font = ctx.register(ctx.obj({ Type: PDFName.of("Font"), Subtype: PDFName.of("Type1"), BaseFont: PDFName.of("Helvetica") }));
    const boldFont = ctx.register(ctx.obj({ Type: PDFName.of("Font"), Subtype: PDFName.of("Type1"), BaseFont: PDFName.of("Helvetica-Bold") }));
    page.node.set(PDFName.of("Resources"), ctx.obj({ Font: ctx.obj({ F1: font, F2: boldFont }) }));

    const ops = [
      /* Repeating header */
      "BT /F1 9 Tf 1 0 0 1 40 750 Tm (PROJECT SPECIFICATION MANUAL) Tj ET",
      /* Main H1 heading */
      "BT /F2 22 Tf 1 0 0 1 50 690 Tm (Division 08 Openings) Tj ET",
      /* H2 subheading */
      "BT /F2 15 Tf 1 0 0 1 50 655 Tm (Section 08 11 13 Doors) Tj ET",
      /* Body paragraphs (body size 10pt) */
      "BT /F1 10 Tf 1 0 0 1 50 630 Tm (Furnish insulated steel doors where scheduled on drawings.) Tj ET",
      /* List items */
      "BT /F1 10 Tf 1 0 0 1 64 600 Tm (- 18 gauge cold rolled face sheets) Tj ET",
      "BT /F1 10 Tf 1 0 0 1 64 582 Tm (- Continuous mortised hinges) Tj ET",
      /* Ruled table */
      "50 540 300 40 re S",
      "BT /F1 10 Tf 1 0 0 1 60 560 Tm (Mark) Tj ET",
      "BT /F1 10 Tf 1 0 0 1 180 560 Tm (Size) Tj ET",
      "BT /F1 10 Tf 1 0 0 1 60 544 Tm (101) Tj ET",
      "BT /F1 10 Tf 1 0 0 1 180 544 Tm (3-0 x 7-0) Tj ET",
      /* Repeating footer page number */
      `BT /F1 9 Tf 1 0 0 1 500 30 Tm (Page ${p + 1} of 2) Tj ET`,
    ].join("\n");

    page.node.set(PDFName.of("Contents"), ctx.register(ctx.flateStream(ops)));
  }

  const rawBytes = await doc.save({ useObjectStreams: false });
  const tagged = await tagForAccessibility(rawBytes.buffer as ArrayBuffer, {
    lang: "en-US",
    title: "Spec Manual",
    autoTagStructure: true,
    sheetDescriptions: ["Spec page 1", "Spec page 2"],
  });

  assert.equal(tagged.ok, true);
  if (!tagged.ok) return;
  assert.equal(tagged.report.heuristicTagged, true);
  assert.ok((tagged.report.headingsTagged ?? 0) >= 4);
  assert.ok((tagged.report.tablesTagged ?? 0) >= 2);
  assert.ok((tagged.report.listsTagged ?? 0) >= 2);
  assert.ok((tagged.report.artifactsTagged ?? 0) >= 4);

  const outDoc = await PDFDocument.load(tagged.bytes, { updateMetadata: false });
  const root = outDoc.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict);
  const tags = collectTags(outDoc, root.get(PDFName.of("K")));
  assert.ok(tags.includes("/H1"), `expected /H1 in ${tags.join(",")}`);
  assert.ok(tags.includes("/H2"), `expected /H2 in ${tags.join(",")}`);
  assert.ok(tags.includes("/P"), `expected /P in ${tags.join(",")}`);
  assert.ok(tags.includes("/L") && tags.includes("/LI"), `expected /L + /LI in ${tags.join(",")}`);
  assert.ok(
    tags.includes("/Table") && tags.includes("/TR") && tags.includes("/TH") && tags.includes("/TD"),
    `expected /Table + /TR + /TH + /TD in ${tags.join(",")}`,
  );

  const p0Contents = outDoc.getPages()[0]!.node.lookup(PDFName.of("Contents"), PDFArray).get(0);
  const p0Stream = outDoc.context.lookup(p0Contents);
  assert.ok(p0Stream instanceof PDFRawStream);
  const decoded = new TextDecoder("latin1").decode(decodePDFRawStream(p0Stream).decode());
  assert.ok(decoded.includes("/Artifact BMC"), "repeating header/footer must be wrapped in /Artifact BMC");
});

test("buildAutoTagPlan respects custom Reading Order blocks override", () => {
  const raw = new TextEncoder().encode(
    [
      "BT /F1 11 Tf 1 0 0 1 50 700 Tm (First drawn second read) Tj ET",
      "BT /F1 11 Tf 1 0 0 1 320 700 Tm (Second drawn first read) Tj ET",
    ].join("\n"),
  );
  const plans = buildAutoTagPlan([{ raw, width: 612, height: 792 }], {
    0: [
      {
        index: 0,
        page: 0,
        text: "Second drawn first read",
        rect: { x: 315, y: 695, width: 145, height: 20 },
        runCount: 1,
        column: 1,
      },
      {
        index: 1,
        page: 0,
        text: "First drawn second read",
        rect: { x: 45, y: 695, width: 145, height: 20 },
        runCount: 1,
        column: 0,
      },
    ],
  });
  const textEls = plans[0]!.elements.filter((e): e is Extract<typeof e, { kind: "paragraph" | "heading" }> => e.kind === "paragraph" || e.kind === "heading");
  assert.equal(textEls[0]?.text, "Second drawn first read");
  assert.equal(textEls[1]?.text, "First drawn second read");
});

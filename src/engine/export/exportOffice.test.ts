import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDocxFromPages, buildPptxFromSlides } from "./exportOfficeXml.ts";
import { readZip } from "./zipArchive.ts";

test("buildDocxFromPages builds a valid Word .docx archive with escaped sheet headings and breaks", async () => {
  const bytes = buildDocxFromPages(
    [
      { label: "A-101 <First>", text: "Note 1 & 2\nLine 2\n\nSecond paragraph" },
      { label: "A-102", text: "" },
    ],
    "Bid Set.pdf",
  );
  const zip = await readZip(bytes);
  assert.ok(zip.has("[Content_Types].xml"));
  assert.ok(zip.has("word/document.xml"));
  assert.ok(zip.has("word/styles.xml"));

  const doc = new TextDecoder().decode(zip.get("word/document.xml")!);
  assert.match(doc, /A-101 &lt;First&gt;/);
  assert.match(doc, /Note 1 &amp; 2/);
  assert.match(doc, /<w:br w:type="page"\/>/);
  assert.match(doc, /No text layer on this sheet/);
});

test("buildDocxFromPages embeds sheet images, styled tables, and docProps/core.xml", async () => {
  const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
  const bytes = buildDocxFromPages(
    [
      {
        label: "A-101 Floor Plan",
        text: "Keynote 1: Paint walls",
        imageBytes: fakeJpg,
        imageMime: "image/jpeg",
        widthPx: 1600,
        heightPx: 1200,
        tables: [
          {
            title: "Door Schedule",
            headers: ["Mark", "Width", "Height"],
            rows: [["D-101", "3'-0\"", "7'-0\""]],
          },
        ],
      },
    ],
    "Submittal Pack",
  );
  const zip = await readZip(bytes);
  assert.ok(zip.has("docProps/core.xml"));
  assert.deepEqual(zip.get("word/media/image1.jpg"), fakeJpg);

  const core = new TextDecoder().decode(zip.get("docProps/core.xml")!);
  assert.match(core, /Submittal Pack/);

  const doc = new TextDecoder().decode(zip.get("word/document.xml")!);
  assert.match(doc, /<w:drawing>/);
  assert.match(doc, /<w:tbl>/);
  assert.match(doc, /Door Schedule/);
  assert.match(doc, /D-101/);

  const rels = new TextDecoder().decode(zip.get("word/_rels/document.xml.rels")!);
  assert.match(rels, /media\/image1\.jpg/);
});

test("buildPptxFromSlides builds a 16:9 PowerPoint .pptx package with slides, embedded media, and speaker notes", async () => {
  const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const bytes = buildPptxFromSlides([
    {
      label: "S-101 Foundation",
      imageBytes: fakeJpg,
      mime: "image/jpeg",
      widthPx: 1600,
      heightPx: 1200,
      notes: "Footing depth 36 inches\n3500 psi concrete",
    },
    { label: "S-102 Roof", imageBytes: new Uint8Array([1, 2, 3]), mime: "image/png", widthPx: 800, heightPx: 600 },
  ]);
  const zip = await readZip(bytes);
  assert.ok(zip.has("[Content_Types].xml"));
  assert.ok(zip.has("ppt/presentation.xml"));
  assert.ok(zip.has("ppt/slides/slide1.xml"));
  assert.ok(zip.has("ppt/slides/slide2.xml"));
  assert.ok(zip.has("ppt/slides/_rels/slide1.xml.rels"));
  assert.ok(zip.has("ppt/notesSlides/notesSlide1.xml"));
  assert.ok(zip.has("ppt/notesSlides/_rels/notesSlide1.xml.rels"));
  assert.ok(!zip.has("ppt/notesSlides/notesSlide2.xml"));
  assert.deepEqual(zip.get("ppt/media/image1.jpg"), fakeJpg);

  const slide1 = new TextDecoder().decode(zip.get("ppt/slides/slide1.xml")!);
  const rels1 = new TextDecoder().decode(zip.get("ppt/slides/_rels/slide1.xml.rels")!);
  const notes1 = new TextDecoder().decode(zip.get("ppt/notesSlides/notesSlide1.xml")!);
  assert.match(slide1, /S-101 Foundation/);
  assert.match(rels1, /\.\.\/media\/image1\.jpg/);
  assert.match(rels1, /\.\.\/notesSlides\/notesSlide1\.xml/);
  assert.match(notes1, /Footing depth 36 inches/);
  assert.ok(zip.has("docProps/core.xml"));
  assert.ok(zip.has("ppt/notesMasters/notesMaster1.xml"));
});

test("buildPptxFromSlides supports cover slide, 4:3 aspect ratio, and markup summary table slide", async () => {
  const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const bytes = buildPptxFromSlides(
    [{ label: "A-101", imageBytes: fakeJpg, mime: "image/jpeg", widthPx: 1200, heightPx: 900 }],
    {
      title: "OAC Progress Deck",
      includeCoverSlide: true,
      aspectRatio: "4:3",
      summaryRows: [{ label: "Punch Pin", count: 4, detail: "Level 1 corridor" }],
    },
  );
  const zip = await readZip(bytes);
  assert.ok(zip.has("ppt/slides/slide1.xml"));
  assert.ok(zip.has("ppt/slides/slide2.xml"));
  assert.ok(zip.has("ppt/slides/slide3.xml"));
  const dec = new TextDecoder();
  const pres = dec.decode(zip.get("ppt/presentation.xml")!);
  assert.match(pres, /cx="9144000" cy="6858000"/);
  assert.match(dec.decode(zip.get("ppt/slides/slide1.xml")!), /OAC Progress Deck/);
  assert.match(dec.decode(zip.get("ppt/slides/slide3.xml")!), /Markup &amp; Punch Summary/);
  assert.match(dec.decode(zip.get("ppt/slides/slide3.xml")!), /Punch Pin/);
});

test("buildDocxFromPages renders headings, markups appendix table, footer, and docProps/app.xml", async () => {
  const bytes = buildDocxFromPages(
    [
      {
        label: "A-201 Elevations",
        headings: [{ level: 1, text: "NORTH ELEVATION" }],
        text: "Stucco patch at parapet",
        markups: [{ page: 0, type: "callout", subject: "RFI-12", author: "Reviewer", text: "Verify flashing" }],
      },
    ],
    "Elevation Notes",
  );
  const zip = await readZip(bytes);
  assert.ok(zip.has("word/footer1.xml"));
  assert.ok(zip.has("docProps/app.xml"));
  const doc = new TextDecoder().decode(zip.get("word/document.xml")!);
  assert.match(doc, /Heading1/);
  assert.match(doc, /NORTH ELEVATION/);
  assert.match(doc, /Markups &amp; Comments \(1\)/);
  assert.match(doc, /Verify flashing/);
});

test("buildDocxFromPages deduplicates standalone headings and applies hanging indents to list items", async () => {
  const bytes = buildDocxFromPages(
    [
      {
        label: "S-101 Notes",
        headings: [{ level: 1, text: "GENERAL STRUCTURAL NOTES" }],
        text: "GENERAL STRUCTURAL NOTES\nIntro paragraph\n• Provide 3500 psi concrete\n1. Verify rebar cover before pour\nTrailing line",
      },
    ],
    "Structural Notes",
  );
  const zip = await readZip(bytes);
  const doc = new TextDecoder().decode(zip.get("word/document.xml")!);
  const headingMatches = doc.match(/GENERAL STRUCTURAL NOTES/g) ?? [];
  assert.equal(headingMatches.length, 1, "heading text should not be duplicated in body prose");
  assert.match(doc, /<w:ind w:left="360" w:hanging="180"\/>/);
  assert.match(doc, /Provide 3500 psi concrete/);
  assert.match(doc, /Verify rebar cover before pour/);
  assert.match(doc, /Intro paragraph/);
  assert.match(doc, /Trailing line/);
});

test("buildPptxFromSlides prefers slideTitle over label for slide header text box", async () => {
  const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const bytes = buildPptxFromSlides([
    {
      label: "A-101",
      slideTitle: "First Floor Plan — Revision B",
      imageBytes: fakeJpg,
      mime: "image/jpeg",
      widthPx: 1600,
      heightPx: 1200,
    },
    {
      label: "A-102",
      imageBytes: fakeJpg,
      mime: "image/jpeg",
      widthPx: 1600,
      heightPx: 1200,
    },
  ]);
  const zip = await readZip(bytes);
  const dec = new TextDecoder();
  const slide1 = dec.decode(zip.get("ppt/slides/slide1.xml")!);
  const slide2 = dec.decode(zip.get("ppt/slides/slide2.xml")!);
  assert.match(slide1, /First Floor Plan — Revision B/);
  assert.doesNotMatch(slide1, />A-101</);
  assert.match(slide2, />A-102</);
});

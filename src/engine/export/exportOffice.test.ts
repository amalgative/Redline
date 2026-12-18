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
});

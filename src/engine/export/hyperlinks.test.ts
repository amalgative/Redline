import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { exportAnnotatedPdf } from "./exportPdf.ts";
import type { DocLinks, Hyperlink, Place } from "../links/links.ts";
import type { DocSpaces } from "../spaces/spaces.ts";
import { EMPTY_DOC_FLAGS } from "../flags/flags.ts";

/**
 * Hyperlinks must be written as real PDF `/Link` annotations, or they work here
 * and nowhere else — which is not what a hyperlink is.
 *
 * pdf.js is the oracle: an independent implementation reading our bytes reports
 * the link and its destination the same way Acrobat or Revu would.
 */

const EMPTY_SPACES: DocSpaces = { spaces: [] };

async function blank(pages = 3): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  const b = await doc.save();
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
}

const linkAt = (id: string, page: number, action: Hyperlink["action"]): Hyperlink => ({
  id, page, x: 100, y: 200, width: 120, height: 40, action,
});

async function exportWith(links: DocLinks, spaces: DocSpaces = EMPTY_SPACES): Promise<Uint8Array> {
  return exportAnnotatedPdf(
    await blank(),
    [],
    {
      flags: EMPTY_DOC_FLAGS,
      markupOutput: "annotations",
      links: links,
      spaces: spaces,
    },
  );
}

async function linksIn(bytes: Uint8Array) {
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const annots = await page.getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  return annots.filter((a) => a.subtype === "Link");
}

test("a hyperlink becomes a /Link annotation any viewer understands", async () => {
  const out = await exportWith({ places: [], hyperlinks: [linkAt("h1", 0, { kind: "jumpPage", page: 2 })] });
  const links = await linksIn(out);
  assert.equal(links.length, 1, "one /Link annotation");
  assert.deepEqual(links[0].rect.map(Math.round), [100, 200, 220, 240], "over the region we drew");
});

test("a URL action becomes a /URI action", async () => {
  const out = await exportWith({
    places: [],
    hyperlinks: [linkAt("h1", 0, { kind: "hyperlink", url: "https://example.com/spec" })],
  });
  const [l] = await linksIn(out);
  assert.ok(l, "the link is written");
  assert.equal(l.url ?? l.unsafeUrl, "https://example.com/spec", "pdf.js resolves the URL");
});

test("a jump-to-page action becomes a /GoTo with a real destination", async () => {
  const out = await exportWith({ places: [], hyperlinks: [linkAt("h1", 0, { kind: "jumpPage", page: 2 })] });
  const [l] = await linksIn(out);
  assert.ok(l.dest, "carries a destination rather than a URL");
});

test("a Place link resolves to the Place's page and point at write time", async () => {
  // Stored by NAME (§1725), but a PDF needs a concrete destination.
  const place: Place = { id: "p1", name: "Detail A", page: 1, x: 300, y: 400 };
  const out = await exportWith({
    places: [place],
    hyperlinks: [linkAt("h1", 0, { kind: "jumpPlace", place: "Detail A" })],
  });
  const [l] = await linksIn(out);
  assert.ok(l?.dest, "resolved to a destination");
});

test("an action with no faithful PDF equivalent is skipped, not faked", async () => {
  const out = await exportWith({
    places: [],
    hyperlinks: [
      // A Place that doesn't exist — writing a destination would be a guess.
      linkAt("h1", 0, { kind: "jumpPlace", place: "Missing" }),
    ],
  });
  assert.equal((await linksIn(out)).length, 0, "dangling Place is not written as a wrong link");
});

test("an openFile link exports as PDF /GoToR and round-trips through importPageLinks", async () => {
  const out = await exportWith({
    places: [],
    hyperlinks: [linkAt("h1", 0, { kind: "openFile", path: "A-201.pdf", page: 2 })],
  });
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const annots = await page.getAnnotations({ intent: "display" });
  const { importPageLinks } = await import("../links/importLinks");
  const imported = await importPageLinks(
    {
      page: 0,
      annotations: annots as never,
      geometry: { box: { x0: 0, y0: 0, x1: 600, y1: 800 }, rotate: 0 },
      resolveDest: async () => null,
    },
    () => "id-1",
  );
  await doc.loadingTask.destroy();
  assert.equal(annots.length, 1);
  assert.equal(imported.hyperlinks.length, 1);
  assert.deepEqual(imported.hyperlinks[0]!.action, {
    kind: "openFile",
    path: "A-201.pdf",
    page: 2,
  });
});

test("hyperlinks don't disturb the markups on the page", async () => {
  const out = await exportAnnotatedPdf(
    await blank(),
    [ { id: "m1", page: 0, layerId: null, type: "rectangle", x: 10, y: 10, width: 50, height: 40, strokeColor: "#ff3b30", strokeWidth: 2, strokeOpacity: 1, fillColor: null, fillOpacity: 0.2, lineStyle: "solid", author: "dev", createdAt: 0, subject: "S", } as never, ],
    {
      flags: EMPTY_DOC_FLAGS,
      markupOutput: "annotations",
      links: { places: [], hyperlinks: [linkAt("h1", 0, { kind: "jumpPage", page: 1 })] },
      spaces: EMPTY_SPACES,
    },
  );
  const doc = await pdfjs.getDocument({ data: out.slice() }).promise;
  const page = await doc.getPage(1);
  const annots = await page.getAnnotations({ intent: "display" });
  await doc.loadingTask.destroy();
  assert.equal(annots.filter((a) => a.subtype === "Square").length, 1, "the markup survives");
  assert.equal(annots.filter((a) => a.subtype === "Link").length, 1, "and the link is there too");
});

import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { importPageLinks } from "./importLinks";
import { resolveLinkedFilePath } from "./resolveLinkedFile";
import { runFolderAutoLink, type CrossDocEntry, type FolderAutoLinkReader } from "./folderAutoLink";
import type { TextRun } from "../render/PdfRenderer";

function makeRun(text: string, x: number, y: number, w = 48): TextRun {
  return { str: text, x, y, width: w, height: 12 };
}

test("runFolderAutoLink indexes open + unopened sheets, links cross-file callouts, and preserves same-file jumps", async () => {
  const entries: CrossDocEntry[] = [
    { path: "/proj/A-101.pdf", name: "A-101.pdf", docId: "doc-open" },
    { path: "/proj/A-201.pdf", name: "A-201.pdf", docId: null },
    { path: "/proj/locked.pdf", name: "locked.pdf", docId: null },
  ];

  const destroyed: string[] = [];
  const appliedToOpen: { docId: string; count: number }[] = [];
  const wrote: { path: string; bytes: Uint8Array }[] = [];

  const a201Pdf = await PDFDocument.create();
  const font = await a201Pdf.embedFont(StandardFonts.Helvetica);
  const p0 = a201Pdf.addPage([600, 800]);
  p0.drawText("See Sheet A-101 for floor plan.", { x: 40, y: 700, size: 12, font });
  const a201Bytes = await a201Pdf.save();

  const reader: FolderAutoLinkReader = {
    readOpenDoc: async (docId) => {
      if (docId !== "doc-open") return null;
      return {
        pageCount: 2,
        pageLabels: ["A-101 FLOOR PLAN", "A-102 ROOF PLAN"],
        existingLinks: [],
        getPageTextRuns: async (page) =>
          page === 0
            ? [makeRun("Ref 3/A-201 and A-102 and A-101", 40, 680, 180)]
            : [makeRun("Back to A-101", 40, 680, 90)],
      };
    },
    readFileBytes: async (path) => {
      if (path.endsWith("A-201.pdf")) return a201Bytes.slice().buffer;
      throw new Error("PasswordException: encrypted PDF");
    },
    inspectPdf: async (bytes) => {
      const ld = await pdfjs.getDocument({ data: bytes.slice() }).promise;
      const numPages = ld.numPages;
      return {
        pageCount: numPages,
        pageLabels: ["A-201 ELEVATIONS"],
        getPageTextRuns: async () => [makeRun("See A-101 and Detail 2/A-102", 40, 700, 160)],
        destroy: async () => {
          destroyed.push("a201");
          await ld.loadingTask.destroy();
        },
      };
    },
    writeFileBytes: async (path, bytes) => {
      wrote.push({ path, bytes });
    },
    applyToOpenDoc: (docId, links) => {
      appliedToOpen.push({ docId, count: links.length });
    },
  };

  const summary = await runFolderAutoLink(
    entries,
    {
      autoOpts: { sheets: true, pageRefs: false, places: false, urls: false, detailCallouts: true },
      writeToFiles: true,
      outputDir: "/proj/out",
    },
    reader,
  );

  assert.equal(summary.cancelled, false);
  assert.equal(summary.globalSheetCount, 3);
  assert.equal(summary.skippedEncrypted, 1);
  assert.equal(summary.docsScanned, 2);
  assert.equal(summary.filesWritten, 1);
  assert.equal(appliedToOpen[0]?.count, 3); // 3/A-201 (cross), A-102 (same-doc jump), A-101 (page 1 -> page 0 jump); self A-101 on page 0 skipped
  assert.ok(destroyed.length >= 2, "Pass 1 and Pass 2 destroy temporary PDF loaders");

  const openRes = summary.perDoc.find((d) => d.entry.docId === "doc-open")!;
  const crossCallout = openRes.links.find((l) => l.title?.includes("A-201"));
  assert.deepEqual(crossCallout?.action, { kind: "openFile", path: "A-201.pdf", page: 0 });
  const sameDocJump = openRes.links.find((l) => l.page === 0 && l.action.kind === "jumpPage");
  assert.deepEqual(sameDocJump?.action, { kind: "jumpPage", page: 1, zoom: "inherit" });

  // Verify the written PDF carries real /GoToR link annotations that round-trip via importPageLinks
  assert.equal(wrote[0]?.path, "/proj/out/A-201.pdf");
  const verifyDoc = await pdfjs.getDocument({ data: wrote[0]!.bytes.slice() }).promise;
  const page1 = await verifyDoc.getPage(1);
  const annots = await page1.getAnnotations({ intent: "display" });
  const imported = await importPageLinks(
    {
      page: 0,
      annotations: annots as never,
      geometry: { box: { x0: 0, y0: 0, x1: 600, y1: 800 }, rotate: 0 },
      resolveDest: async () => null,
    },
    () => "imp",
  );
  await verifyDoc.loadingTask.destroy();
  assert.equal(imported.hyperlinks.length, 2);
  assert.deepEqual(imported.hyperlinks[0]!.action, { kind: "openFile", path: "A-101.pdf", page: 0 });
  assert.deepEqual(imported.hyperlinks[1]!.action, { kind: "openFile", path: "A-101.pdf", page: 1 });
});

test("resolveLinkedFilePath resolves relative /GoToR filenames across open docs, Sets, active dir, and folder dir", () => {
  assert.equal(
    resolveLinkedFilePath("A-201.pdf", {
      openDocs: [{ id: "1", name: "A-201.pdf", path: "/jobs/hospital/A-201.pdf" }],
    }),
    "/jobs/hospital/A-201.pdf",
  );
  assert.equal(
    resolveLinkedFilePath("S-101.pdf", {
      openDocs: [],
      setPaths: ["/jobs/hospital/struct/S-101.pdf"],
    }),
    "/jobs/hospital/struct/S-101.pdf",
  );
  assert.equal(
    resolveLinkedFilePath("E-301.pdf", {
      activeDocPath: "/jobs/hospital/A-101.pdf",
      openDocs: [],
    }),
    "/jobs/hospital/E-301.pdf",
  );
  assert.equal(
    resolveLinkedFilePath("M-401.pdf", {
      openDocs: [],
      folderDir: "fs://dir-1/Arch",
    }),
    "fs://dir-1/Arch/M-401.pdf",
  );
});

test("runFolderAutoLink dedupes multi-page Set entries and merges pageLabels overrides", async () => {
  const entries: CrossDocEntry[] = [
    { path: "/proj/Multi.pdf", name: "Multi.pdf", docId: "multi", pageLabels: { 0: "A-101 Floor Plan" } },
    { path: "/proj//Multi.pdf", name: "Multi.pdf", docId: "multi", pageLabels: { 1: "A-401 Wall Details" } },
  ];
  let readCount = 0;
  const applied: { docId: string; count: number }[] = [];
  const summary = await runFolderAutoLink(
    entries,
    { autoOpts: { sheets: true, pageRefs: false, places: false, urls: false, detailCallouts: true } },
    {
      readOpenDoc: async () => {
        readCount++;
        return {
          pageCount: 2,
          pageLabels: ["1", "2"],
          existingLinks: [],
          getPageTextRuns: async (p) => (p === 0 ? [makeRun("See 3/A401", 20, 200, 60)] : []),
        };
      },
      readFileBytes: async () => new ArrayBuffer(0),
      inspectPdf: async () => {
        throw new Error("should not call inspectPdf for open doc");
      },
      applyToOpenDoc: (docId, links) => {
        applied.push({ docId, count: links.length });
      },
    },
  );
  assert.equal(summary.docsTotal, 1);
  assert.equal(summary.docsScanned, 1);
  assert.equal(summary.globalSheetCount, 2);
  assert.equal(applied.length, 1);
  assert.equal(applied[0]?.count, 1);
  assert.equal(readCount, 2); // once pass 1, once pass 2 — never duplicated
});

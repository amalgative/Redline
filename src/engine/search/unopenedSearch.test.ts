import test from "node:test";
import assert from "node:assert/strict";
import type { Markup } from "../scene/markup.ts";
import { DEFAULT_SEARCH_OPTIONS, type SearchHit } from "./textSearch.ts";
import {
  FILE_DOC_PREFIX,
  collectFolderFiles,
  formatExternalSearchNote,
  runExternalSearch,
  type DirEntryLike,
  type ExternalPageRenderer,
  type ExternalSearchSummary,
} from "./unopenedSearch.ts";

test("collectFolderFiles honors recursive flag, dedupes entries, and respects maxDepth/maxFiles", async () => {
  const tree: Record<string, DirEntryLike[]> = {
    "/proj": [
      { name: "A-101.pdf", path: "/proj/A-101.pdf", isDir: false },
      { name: "notes.txt", path: "/proj/notes.txt", isDir: false },
      { name: "sub", path: "/proj/sub", isDir: true },
    ],
    "/proj/sub": [
      { name: "A-201.pdf", path: "/proj/sub/A-201.pdf", isDir: false },
      { name: "loop", path: "/proj/sub/loop", isDir: true },
    ],
    "/proj/sub/loop": [
      { name: "A-301.amed", path: "/proj/sub/loop/A-301.amed", isDir: false },
      { name: "again", path: "/proj/sub/loop/again", isDir: true },
    ],
  };

  const flat = await collectFolderFiles("/proj", {
    recursive: false,
    listDirectory: async (d) => tree[d] ?? [],
  });
  assert.deepEqual(flat.paths, ["/proj/A-101.pdf"]);
  assert.equal(flat.truncated, false);

  const deep = await collectFolderFiles("/proj", {
    recursive: true,
    maxDepth: 2,
    listDirectory: async (d) => tree[d] ?? [],
  });
  assert.deepEqual(deep.paths, ["/proj/A-101.pdf", "/proj/sub/A-201.pdf", "/proj/sub/loop/A-301.amed"]);
  assert.equal(deep.truncated, false);

  const capped = await collectFolderFiles("/proj", {
    recursive: true,
    maxFiles: 2,
    listDirectory: async (d) => tree[d] ?? [],
  });
  assert.equal(capped.paths.length, 2);
  assert.equal(capped.truncated, true);
});

test("collectFolderFiles stops immediately when cancelled mid-walk", async () => {
  let calls = 0;
  let cancelled = false;
  const res = await collectFolderFiles("/root", {
    recursive: true,
    isCancelled: () => cancelled,
    listDirectory: async (dir) => {
      calls++;
      if (dir === "/root") {
        return [
          { name: "a.pdf", path: "/root/a.pdf", isDir: false },
          { name: "sub", path: "/root/sub", isDir: true },
        ];
      }
      throw new Error("should not descend once cancelled");
    },
    onScanDir: (d) => {
      if (d === "/root") cancelled = true;
    },
  });
  assert.equal(calls, 1);
  assert.deepEqual(res.paths, []);
});

test("runExternalSearch partitions open docs vs unopened files, destroys renderers, and skips encrypted files", async () => {
  const hits: SearchHit[] = [];
  const destroyed: string[] = [];
  const openSearched: string[] = [];

  const summary = await new Promise<ExternalSearchSummary>((resolve) => {
    runExternalSearch(
      "panel",
      DEFAULT_SEARCH_OPTIONS,
      ["/set/open.pdf", "/set/external.pdf", "/set/locked.pdf", "/set/missing.pdf", "/set/external.pdf"],
      {
        openDocs: [{ id: "doc-open", path: "/set/open.pdf", pageCount: 2 }],
        runOpenSearch: (targets, cb) => {
          openSearched.push(...targets.map((t) => t.docId));
          cb.onProgress(2, 2);
          cb.onDone(false);
          return { cancel: () => {} };
        },
        readPdfBytes: async (path) => {
          if (path.endsWith("missing.pdf")) throw new Error("not found");
          return new ArrayBuffer(8);
        },
        createRenderer: (): ExternalPageRenderer => {
          let label = "unknown";
          return {
            load: async () => {
              // Identify via call order in test: external.pdf then locked.pdf
              label = destroyed.length === 0 ? "external" : "locked";
              if (label === "locked") {
                const err = new Error("Password required");
                err.name = "PasswordRequiredError";
                throw err;
              }
            },
            pageCount: () => 1,
            getPageTextRuns: async () => [{ str: "Electrical Panel EP-1", x: 10, y: 20, width: 120, height: 12 }],
            destroy: () => {
              destroyed.push(label);
            },
          };
        },
      },
      {
        onHits: (h) => hits.push(...h),
        onProgress: () => {},
        onDone: (cancelled, s) => {
          assert.equal(cancelled, false);
          resolve(s);
        },
      },
    );
  });

  assert.deepEqual(openSearched, ["doc-open"]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.docId, `${FILE_DOC_PREFIX}/set/external.pdf`);
  assert.equal(hits[0]!.match, "Panel");
  assert.equal(summary.openDocsCount, 1);
  assert.equal(summary.externalFilesCount, 3);
  assert.equal(summary.filesScanned, 2);
  assert.equal(summary.skippedEncrypted, 1);
  assert.equal(summary.skippedUnreadable, 1);
  assert.deepEqual(destroyed, ["external", "locked"]);
  assert.equal(
    formatExternalSearchNote(summary),
    "1 password-protected file skipped · 1 unreadable or missing file skipped",
  );
});

test("runExternalSearch skips PDF decoding when searchPages is false and searches sidecar markups instead", async () => {
  let loadedPdf = false;
  const hits: SearchHit[] = [];

  const summary = await new Promise<ExternalSearchSummary>((resolve) => {
    runExternalSearch(
      "verify",
      { ...DEFAULT_SEARCH_OPTIONS, searchPages: false, searchMarkups: true },
      ["fsa:123/sheet.pdf"],
      {
        openDocs: [],
        runOpenSearch: () => ({ cancel: () => {} }),
        readPdfBytes: async () => {
          loadedPdf = true;
          return new ArrayBuffer(4);
        },
        loadMarkups: async () => [
          {
            id: "m1",
            type: "rectangle",
            page: 2,
            author: "tester",
            createdAt: 1,
            color: "#ff0000",
            fillColor: null,
            opacity: 1,
            strokeWidth: 1,
            lineStyle: "solid",
            x: 10,
            y: 10,
            width: 50,
            height: 20,
            comments: "Please verify clearance",
          } as unknown as Markup,
        ],
        createRenderer: () => {
          loadedPdf = true;
          throw new Error("should not create renderer");
        },
      },
      {
        onHits: (h) => hits.push(...h),
        onProgress: () => {},
        onDone: (_c, s) => resolve(s),
      },
    );
  });

  assert.equal(loadedPdf, false);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.source, "markup");
  assert.equal(hits[0]!.page, 2);
  assert.equal(summary.filesScanned, 1);
});

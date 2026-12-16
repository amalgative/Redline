import { test } from "node:test";
import assert from "node:assert/strict";
import {
  browserDirDisplayPath,
  handlePath,
  isBrowserDirPath,
  isHandlePath,
  nativeFilesAvailable,
  nativeSaveDirectoryAvailable,
  parentBrowserDirectory,
  parseHandlePath,
  pickBrowserSaveDirectory,
  writeBrowserDirFile,
} from "./browserFiles.ts";

/** The path form of a native file handle — see browserFiles.ts. The API half is driven in Chromium by probe-nativefiles.mjs. */

test("⚠⚠ a handle path round-trips, and its last segment is the file's own name", () => {
  const p = handlePath("0c1e-42", "Site Plan (rev B).pdf");
  assert.equal(p, "fsa:0c1e-42/Site Plan (rev B).pdf");
  assert.equal(isHandlePath(p), true);
  assert.deepEqual(parseHandlePath(p), { id: "0c1e-42", name: "Site Plan (rev B).pdf" });
  assert.equal(p.split(/[\\/]/).pop(), "Site Plan (rev B).pdf", "App.tsx's fileNameOf would not show the file name");
});

test("⚠ a slash or backslash in a name cannot split the path", () => {
  const p = handlePath("id1", "a\\b/c.pdf");
  assert.equal(parseHandlePath(p)?.name, "a_b_c.pdf");
  assert.equal(p.split(/[\\/]/).pop(), "a_b_c.pdf");
});

test("ordinary paths and download names are not handle paths", () => {
  for (const p of ["sample.pdf", "/Users/x/a.pdf", "C:\\\\a.pdf", "fsa:", "fsa:noslash"]) {
    assert.equal(parseHandlePath(p), null, p);
  }
  assert.equal(isHandlePath("sample copy.pdf"), false);
});

test("⚠ with no window (Node, or a browser without the API) native files are NOT available", () => {
  assert.equal(nativeFilesAvailable(), false);
});

/* ── the Chromium hint ─────────────────────────────────────────────────── */

import { CHROMIUM_HINT, chromiumHintWanted, saveHintOnce } from "./browserFiles.ts";

function withWindow<T>(w: Record<string, unknown>, run: () => T): T {
  const g = globalThis as { window?: unknown };
  const had = "window" in g;
  const prev = g.window;
  g.window = w;
  try {
    return run();
  } finally {
    if (had) g.window = prev;
    else delete g.window;
  }
}

test("the owner's exact sentence", () => {
  assert.equal(CHROMIUM_HINT, "Use a Chromium browser for the best experience.");
});

test("⚠⚠ who is told: a browser WITHOUT native pickers — not Chromium, not the desktop app", () => {
  const picker = async () => [];
  assert.equal(withWindow({}, chromiumHintWanted), true, "Firefox/Safari (no pickers) must be pointed to Chromium");
  assert.equal(withWindow({ showOpenFilePicker: picker, showSaveFilePicker: picker }, chromiumHintWanted), false, "Chromium was told to use Chromium");
  assert.equal(withWindow({ __TAURI_INTERNALS__: {} }, chromiumHintWanted), false, "the desktop app was told to use a browser");
});

test("⚠⚠⚠ after a download save: never over a notice the save must say, then ONCE per session", () => {
  withWindow({}, () => {
    assert.equal(saveHintOnce("Saved — but 1 markup was written without an appearance"), null, "the hint replaced a degrade report");
    const first = saveHintOnce(null);
    assert.ok(first && first.endsWith(CHROMIUM_HINT), `the first download save was not told (${first})`);
    assert.equal(saveHintOnce(null), null, "the hint repeated on the next save");
  });
});

test("browserDirDisplayPath and parentBrowserDirectory navigate picked browser trees", () => {
  const root = "dir:d1/Drawings";
  const sub = "dir:d1/Drawings/Structural/RevA";
  assert.equal(browserDirDisplayPath(root), "Drawings");
  assert.equal(browserDirDisplayPath(sub), "Drawings/Structural/RevA");
  assert.equal(browserDirDisplayPath("/tmp/docs"), "/tmp/docs");
  assert.equal(parentBrowserDirectory(sub), "dir:d1/Drawings/Structural");
  assert.equal(parentBrowserDirectory("dir:d1/Drawings/Structural"), root);
  assert.equal(parentBrowserDirectory(root), null);
});

test("isBrowserDirPath and nativeSaveDirectoryAvailable detect folder handles", () => {
  assert.equal(isBrowserDirPath("dir:abc/Out"), true);
  assert.equal(isBrowserDirPath("fsa:abc/a.pdf"), false);
  assert.equal(nativeSaveDirectoryAvailable(), false);
  assert.equal(withWindow({ showDirectoryPicker: async () => ({}) }, nativeSaveDirectoryAvailable), true);
});

test("pickBrowserSaveDirectory and writeBrowserDirFile write nested outputs via mocked handles", async () => {
  // Without showDirectoryPicker, falls back to "" (download fallback)
  const fallback = await withWindow({}, pickBrowserSaveDirectory);
  assert.equal(fallback, "");

  // AbortError returns null
  const cancelled = await withWindow(
    {
      showDirectoryPicker: async () => {
        throw new DOMException("cancelled", "AbortError");
      },
    },
    pickBrowserSaveDirectory,
  );
  assert.equal(cancelled, null);

  // Mock writable FileSystemDirectoryHandle tree
  const written = new Map<string, Uint8Array>();
  const makeDir = (prefix: string): Record<string, unknown> => ({
    name: prefix || "BatchOut",
    kind: "directory",
    queryPermission: async () => "granted",
    getDirectoryHandle: async (name: string) => makeDir(prefix ? `${prefix}/${name}` : name),
    getFileHandle: async (name: string) => {
      const key = prefix ? `${prefix}/${name}` : name;
      let buf = new Uint8Array(0);
      return {
        name,
        kind: "file",
        createWritable: async () => ({
          write: async (data: Uint8Array) => {
            buf = new Uint8Array(data);
          },
          close: async () => {
            written.set(key, buf);
          },
        }),
      };
    },
  });

  const dirPath = await withWindow({ showDirectoryPicker: async () => makeDir("") }, pickBrowserSaveDirectory);
  assert.ok(dirPath && isBrowserDirPath(dirPath));

  const payload = new Uint8Array([1, 2, 3, 4]);
  await writeBrowserDirFile(`${dirPath}/sub/out.pdf`, payload);
  assert.deepEqual(written.get("sub/out.pdf"), payload);

  await assert.rejects(() => writeBrowserDirFile(`${dirPath}/../escape.pdf`, payload), /Invalid output folder path/);
  await assert.rejects(() => writeBrowserDirFile(dirPath!, payload), /Invalid output folder path/);
});

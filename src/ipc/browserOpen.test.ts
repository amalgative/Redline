import { test } from "node:test";
import assert from "node:assert/strict";
import { cannotReopen, resolveBrowserOpen, type BrowserOpenDeps } from "./browserOpen.ts";
import { looksLikePdf } from "./commands.ts";

/** Reopening by "path" in a browser — see browserOpen.ts for why a path there is a download's name. */

const bytes = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;

function deps(over: Partial<BrowserOpenDeps> & { copies?: Record<string, string>; docs?: Record<string, string> } = {}): BrowserOpenDeps & { fetched: string[] } {
  const fetched: string[] = [];
  return {
    fetched,
    sidecarPath: async (p) => p.replace(/\.pdf$/i, "") + ".amed",
    loadPdfCopy: async (a) => over.copies?.[a] ?? null,
    loadMarkups: async (a) => over.docs?.[a] ?? null,
    fetchPdf:
      over.fetchPdf ??
      (async (p) => {
        fetched.push(p);
        throw new Error(`Failed to load ${p}`);
      }),
  };
}

test("⚠⚠⚠ a document SAVED in the browser reopens from the copy the save kept — with its markups", async () => {
  const d = deps({ copies: { "Untitled.amed": "JVBERi0-saved" }, docs: { "Untitled.amed": '{"markups":[1]}' } });
  const r = await resolveBrowserOpen("Untitled.pdf", d);
  assert.equal(r.kind, "copy");
  assert.equal(r.kind === "copy" && r.pdfBase64, "JVBERi0-saved");
  assert.equal(r.markupsRaw, '{"markups":[1]}');
  assert.deepEqual(d.fetched, [], "⚠ the server must not be asked when the copy exists — it cannot know a download");
});

test("⚠⚠⚠ no copy and no server file → the DOWNLOAD sentence, never 'Failed to load' or a parse error", async () => {
  await assert.rejects(
    () => resolveBrowserOpen("Site Plan.pdf", deps()),
    (e: Error) => e.message === cannotReopen("Site Plan.pdf") && /File ▸ Open/.test(e.message),
  );
});

test("a bundled document the server DOES have still opens — and is fetched, not a copy", async () => {
  const d = deps({ fetchPdf: async () => bytes("%PDF-1.7 sample") });
  const r = await resolveBrowserOpen("sample.pdf", d);
  assert.equal(r.kind, "fetched");
  assert.equal(r.amedPath, "sample.amed");
});

test("⚠⚠ looksLikePdf: a PDF passes, the dev server's index.html does NOT — the bytes that were stored as a PDF", () => {
  assert.equal(looksLikePdf(bytes("%PDF-1.7\n1 0 obj")), true);
  assert.equal(looksLikePdf(bytes("\n\n  %PDF-1.4 after leading junk")), true, "ISO 32000 allows bytes before the header");
  assert.equal(looksLikePdf(bytes('<!doctype html>\n<html lang="en"><head>')), false, "index.html was accepted as a PDF");
  assert.equal(looksLikePdf(new ArrayBuffer(0)), false);
  assert.equal(looksLikePdf(bytes(" ".repeat(1100) + "%PDF-1.7")), false, "a signature past 1024 bytes is not a header");
});

test("⚠⚠⚠ a NATIVE file (fsa:) is read from disk FIRST — the kept copy may be stale", async () => {
  const d = deps({
    copies: { "fsa:abc/Plan.amed": "JVBERi0-OLD-COPY" },
    docs: { "fsa:abc/Plan.amed": '{"m":1}' },
    fetchPdf: async () => bytes("%PDF-1.7 the real file, edited since"),
  });
  const r = await resolveBrowserOpen("fsa:abc/Plan.pdf", d);
  assert.equal(r.kind, "fetched", "the stale copy was preferred over the real file");
  assert.equal(r.markupsRaw, '{"m":1}');
});

test("⚠⚠ a native file whose permission is refused falls back to the kept copy — and without one, says WHY", async () => {
  const refused = async () => {
    throw new Error('Permission to open "Plan.pdf" was not given.');
  };
  const withCopy = await resolveBrowserOpen("fsa:abc/Plan.pdf", deps({ copies: { "fsa:abc/Plan.amed": "JVBERi0-COPY" }, fetchPdf: refused }));
  assert.equal(withCopy.kind, "copy");
  await assert.rejects(() => resolveBrowserOpen("fsa:abc/Plan.pdf", deps({ fetchPdf: refused })), /Permission to open "Plan.pdf" was not given/);
});

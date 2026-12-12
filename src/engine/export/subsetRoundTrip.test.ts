import { test } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { readEmbeddedFiles } from "../documents/nameTree.ts";
import { MARKUPS_ATTACHMENT, finishPageSubset, parseMarkupsPayload } from "./exportPdf.ts";
import { extractPages } from "./pageOps.ts";
import { remapToPageSubset } from "../pages/pageSubset.ts";
import { EMPTY_DOC_FLAGS, type DocFlags } from "../flags/flags.ts";
import { EMPTY_DOC_LINKS, type DocLinks } from "../links/links.ts";
import { EMPTY_DOC_SPACES, type DocSpaces } from "../spaces/spaces.ts";
import type { DocStitch } from "../pages/stitchDoc.ts";

/**
 * Defect 31, end to end: an EXTRACTED page subset must carry its page-indexed
 * data, remapped — and the only way to know is to read it back out of the bytes.
 *
 * ⚠⚠ **`extractPages` is where the data was lost, and that is why passing it to
 * the exporter would not have fixed anything.** It builds a fresh `PDFDocument`
 * and copies page CONTENT: the embedded payload, the `/Link` annotations and the
 * page labels are all document-level and none of them come along. The FIRST test
 * below measures exactly that on real bytes, so the fix is pinned to a
 * demonstrated cause rather than to a plausible one.
 *
 * ⚠ A round trip, like `stitchRoundTrip.test.ts`: export, then read the
 * attachment out with pdf.js the way `PdfJsRenderer` does. A test that called
 * `remapToPageSubset` and asserted on its return value would pass while the app
 * wrote a file with nothing in it — which is the defect.
 */

async function threePages(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 3; i++) doc.addPage([612, 792]);
  return await doc.save();
}

/** The editable payload, read back out of produced bytes exactly as the app does. */
async function payloadOf(bytes: Uint8Array) {
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  /* ⚠⚠ `readEmbeddedFiles`, not `pdf.getAttachments()` — pdf.js 6 enumerates NO
     name tree and returns `{}` for every document, so this read finds nothing
     and reports "no MARKUPS_ATTACHMENT in the exported PDF": an EXPORT
     defect that is really an upstream READ defect. The app itself now reads the
     payload this way (`PdfJsRenderer.getEmbeddedMarkups`), so this stays the
     same instrument the product uses. */
  const pages = pdf.numPages;
  await pdf.loadingTask.destroy();
  const files = await readEmbeddedFiles(bytes);
  const content = files?.get(MARKUPS_ATTACHMENT);
  if (!content) return { pages, payload: null };
  return { pages, payload: parseMarkupsPayload(JSON.parse(new TextDecoder().decode(content))) };
}

const spaces = (): DocSpaces => ({
  spaces: [
    { id: "s1", name: "Lobby", page: 0, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], color: "#2e9e4f" },
    { id: "s2", name: "Office", page: 2, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], color: "#1e88e5" },
  ],
});

const stitch = (): DocStitch => ({
  regions: [
    { id: "r0", page: 0, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }] },
    { id: "r2", page: 2, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }] },
  ],
  matchlines: [
    { id: "m0", page: 0, name: "seam", a: { x: 100, y: 0 }, b: { x: 100, y: 80 } },
    { id: "m2", page: 2, name: "seam", a: { x: 0, y: 0 }, b: { x: 0, y: 80 } },
  ],
  pairs: [{ fromId: "m0", toId: "m2" }],
  includeMarkups: false,
});

const flags = (): DocFlags => ({
  unlinked: [
    { id: "f1", title: "See sheet 3", color: "#e53935", page: 0, action: { kind: "jumpPage", page: 2 } },
    { id: "f2", title: "On the lost sheet", color: "#e53935", page: 2, action: { kind: "location" } },
  ],
  linkedStyle: {},
  order: ["u:f1", "u:f2"],
});

const links = (): DocLinks => ({
  places: [{ id: "p1", name: "Detail 3", page: 2, x: 10, y: 10 }],
  hyperlinks: [
    { id: "h-live", page: 0, x: 0, y: 0, width: 20, height: 20, action: { kind: "hyperlink", url: "https://example.com" } },
    { id: "h-dead", page: 0, x: 0, y: 40, width: 20, height: 20, action: { kind: "jumpPlace", place: "Detail 3" } },
  ],
});

test("⚠⚠ extractPages ALONE carries nothing — the cause, on real bytes", async () => {
  // Build a document that HAS a payload, then take a subset of it the way Extract
  // Pages did before the fix. This is the measurement the fix rests on.
  const withPayload = await finishPageSubset(await threePages(), {
    markups: [],
    layers: [],
    activeLayerId: null,
    calibration: {} as never,
    flags: flags(),
    links: links(),
    spaces: spaces(),
    stitch: stitch(),
    xfdfVault: [],
  });
  assert.ok((await payloadOf(withPayload)).payload, "the fixture itself has no payload — nothing else here means anything");

  const naive = await extractPages(withPayload, [0]);
  const after = await payloadOf(naive);
  assert.equal(after.pages, 1, "the subset should be one page");
  assert.equal(after.payload, null, "extractPages carried the payload after all — re-read this test's premise");
});

test("⚠⚠ an extracted subset carries its data REMAPPED — and the dangling pairing is gone", async () => {
  const src = await finishPageSubset(await threePages(), {
    markups: [],
    layers: [],
    activeLayerId: null,
    calibration: {} as never,
    flags: flags(),
    links: links(),
    spaces: spaces(),
    stitch: stitch(),
    xfdfVault: [],
  });

  // Keep source page 2 only — every page reference in the fixture is to 0 or 2,
  // so nothing may be left pointing at a page that is not in the file.
  const indices = [2];
  const { data: sub, report } = remapToPageSubset(
    { flags: flags(), links: links(), spaces: spaces(), stitch: stitch(), pageLabels: ["A-101", "A-102", "A-103"] },
    indices,
  );
  const out = await finishPageSubset(
    await extractPages(src, indices),
    {
      markups: [],
      layers: [],
      activeLayerId: null,
      calibration: {} as never,
      flags: sub.flags ?? EMPTY_DOC_FLAGS,
      links: sub.links ?? EMPTY_DOC_LINKS,
      spaces: sub.spaces ?? EMPTY_DOC_SPACES,
      stitch: sub.stitch,
      xfdfVault: [],
    },
    sub.pageLabels ? [...sub.pageLabels] : undefined,
  );

  const { pages, payload } = await payloadOf(out);
  assert.equal(pages, 1);
  assert.ok(payload, "the extracted subset carries no payload — defect 31 is back");

  // Spaces: the one on the surviving page moved to page 0; the other is gone.
  assert.deepEqual(payload!.spaces.spaces.map((s) => [s.name, s.page]), [["Office", 0]]);

  // ⚠ The case this was written for: `m0` died with page 0, so the pairing must
  // not be in the file. A kept half-pairing makes `solveStitch` answer
  // `unknown-matchline` and the composed view silently loses a sheet.
  assert.deepEqual(payload!.stitch?.matchlines.map((m) => [m.id, m.page]), [["m2", 0]]);
  assert.deepEqual(payload!.stitch?.pairs, [], "a matchline pairing survived with only one end");
  assert.deepEqual(payload!.stitch?.regions.map((r) => [r.id, r.page]), [["r2", 0]]);

  // Flags: f2 lives on the surviving page and keeps its row; f1 went with page 0.
  assert.deepEqual(payload!.flags.unlinked.map((f) => [f.id, f.page]), [["f2", 0]]);
  // Links: the Place moved; both hyperlinks were on page 0 and are gone.
  assert.deepEqual(payload!.links.places.map((p) => [p.name, p.page]), [["Detail 3", 0]]);
  assert.deepEqual(payload!.links.hyperlinks, []);

  // And the report is what the app puts in front of the user.
  assert.equal(report.spaces, 1);
  assert.equal(report.pairs, 1);
  assert.equal(report.matchlines, 1);
  assert.equal(report.hyperlinks, 2, "one for its page, one for the Place it pointed at");
  assert.equal(report.flags, 1);
});

test("⚠ a flag on a surviving page keeps its row when its TARGET page dies", async () => {
  // The asymmetry, through the real writer: page 0 survives and page 2 does not,
  // so f1's jump has nowhere to go — but the row is worth keeping.
  const indices = [0];
  const { data: sub, report } = remapToPageSubset({ flags: flags(), spaces: spaces() }, indices);
  const out = await finishPageSubset(
    await extractPages(await threePages(), indices),
    {
      markups: [],
      layers: [],
      activeLayerId: null,
      calibration: {} as never,
      flags: sub.flags ?? EMPTY_DOC_FLAGS,
      links: EMPTY_DOC_LINKS,
      spaces: sub.spaces ?? EMPTY_DOC_SPACES,
      stitch: undefined,
      xfdfVault: [],
    },
  );
  const { payload } = await payloadOf(out);
  assert.deepEqual(
    payload!.flags.unlinked.map((f) => [f.id, f.page, f.action.kind]),
    [["f1", 0, "location"]],
    "the flag should be here, showing its own location instead of a jump into nothing",
  );
  assert.equal(report.retargeted, 1);
});

test("⚠⚠ …and Extract Pages CALLS it — the half this repo keeps getting wrong", () => {
  /**
   * A source scan, and the reason is this day's pattern: five of the session's
   * defects were correct code that nothing reached. The tests above prove the
   * remap and the writer work on real bytes; only this says the app's Extract
   * route uses them, and that it tells the user what it dropped.
   *
   * ⚠ Kept in this file rather than with the panel scans: if someone rewrites the
   * extract handler, the thing they must not lose is right here beside the
   * round trip that explains why.
   */
  const app = stripComments(readFileSync(fileURLToPath(new URL("../../ui/App.tsx", import.meta.url)), "utf8"));
  const at = app.indexOf("const extractDocPages");
  assert.notEqual(at, -1, "the Extract Pages handler is gone");
  const body = app.slice(at, app.indexOf("[setError, setLoading]", at) + 30);

  assert.match(body, /remapToPageSubset\(/, "Extract does not remap its page-indexed data");
  assert.match(body, /finishPageSubset\(/, "Extract writes a subset with no payload — defect 31 is back");
  assert.match(body, /describeSubsetLosses\(report\)/, "Extract drops data without saying so, which was the certainly-wrong half");
  assert.match(body, /setNotice\(/, "the count goes nowhere the user can see it");

  // Order matters: the notice must come AFTER the write, or it describes a file
  // that may not exist (the rule `writeFileBytes` already carries elsewhere).
  assert.ok(
    body.indexOf("writeFileBytes(") < body.indexOf("setNotice("),
    "the notice is written before the file it describes",
  );
});

test("⚠ Extract asks for SUBSET labels, not save labels", () => {
  // ✅ The drive found this: `resolveExportLabels` answers `undefined` when no page
  // carries an EDITED label, meaning "leave the source document's own alone" — and
  // a subset is a new document that has none to leave. The fixture's A-101/A-102/
  // A-103 came out of Extract with `getPageLabels() === null`.
  const app = stripComments(readFileSync(fileURLToPath(new URL("../../ui/App.tsx", import.meta.url)), "utf8"));
  const at = app.indexOf("const extractDocPages");
  const body = app.slice(at, app.indexOf("[setError, setLoading]", at) + 30);
  assert.match(body, /pageLabels: await resolveSubsetLabels\(/, "Extract is back on the save-path labels, which a subset never has");

  // And the two are still different functions, or the fix above is a no-op.
  const ctx = readFileSync(fileURLToPath(new URL("./exportContext.ts", import.meta.url)), "utf8");
  assert.match(ctx, /export async function resolveSubsetLabels/);
  assert.match(ctx, /export async function resolveExportLabels/);
  assert.match(ctx, /if \(!model\.some\(\(e\) => e\.label != null && e\.label !== ""\)\) return undefined;/,
    "resolveExportLabels lost its early return — then the two are the same function and the distinction is gone");
});

/* ── defect 31's other half: SPLIT ───────────────────────────────────────── */

test("⚠⚠ SPLIT carries each part's data, remapped — read back out of the produced bytes", async () => {
  // A batch runs on BYTES with no stores, so the payload has to come out of the
  // file first. This is the whole difference from Extract, and the reason
  // `readMarkupsPayload` exists.
  const src = await finishPageSubset(await threePages(), {
    markups: [],
    layers: [],
    activeLayerId: null,
    calibration: {} as never,
    flags: flags(),
    links: links(),
    spaces: spaces(),
    stitch: stitch(),
    xfdfVault: [],
  });

  const { runBatch } = await import("../batch/batch.ts");
  const out = await runBatch([{ name: "ISSUE.pdf", bytes: src }], {
    kind: "split",
    mode: "count",
    pagesPerFile: 1,
  });

  assert.deepEqual(out.files.map((f) => f.name), ["ISSUE-p1-1.pdf", "ISSUE-p2-2.pdf", "ISSUE-p3-3.pdf"]);

  // Part 1 = source page 0. It keeps what lived there, re-paged to 0, and loses
  // every reference INTO the two pages it left behind.
  const p1 = await payloadOf(out.files[0].bytes);
  assert.ok(p1.payload, "part 1 carries no payload — split is back to ink and paper");
  assert.deepEqual(p1.payload!.spaces.spaces.map((x) => [x.name, x.page]), [["Lobby", 0]]);
  assert.deepEqual(p1.payload!.stitch?.matchlines.map((m) => [m.id, m.page]), [["m0", 0]]);
  // ⚠ The case: m0's partner m2 was on source page 2, so the PAIRING must be gone.
  assert.deepEqual(p1.payload!.stitch?.pairs, [], "a one-ended pairing survived into a split part");
  // f1 lived here and jumped to page 2 — row kept, jump degraded.
  assert.deepEqual(p1.payload!.flags.unlinked.map((f) => [f.id, f.action.kind]), [["f1", "location"]]);
  // h-live is a URL and stays; h-dead pointed at a Place on page 2 and goes.
  assert.deepEqual(p1.payload!.links.hyperlinks.map((h) => h.id), ["h-live"]);

  // Part 2 = source page 1, which had nothing on it: an empty payload, not a
  // stale copy of the document's.
  const p2 = await payloadOf(out.files[1].bytes);
  assert.deepEqual(p2.payload!.spaces.spaces, []);
  assert.deepEqual(p2.payload!.flags.unlinked, []);
  assert.deepEqual(p2.payload!.stitch?.matchlines, []);

  // Part 3 = source page 2.
  const p3 = await payloadOf(out.files[2].bytes);
  assert.deepEqual(p3.payload!.spaces.spaces.map((x) => [x.name, x.page]), [["Office", 0]]);
  assert.deepEqual(p3.payload!.links.places.map((x) => [x.name, x.page]), [["Detail 3", 0]]);
  assert.deepEqual(p3.payload!.stitch?.matchlines.map((m) => [m.id, m.page]), [["m2", 0]]);
  assert.deepEqual(p3.payload!.stitch?.pairs, []);

  // ⚠ And the run SAYS what each part lost, per part and by name.
  const note = out.results[0].note ?? "";
  assert.match(note, /ISSUE-p1-1\.pdf: /, "the note does not name which part lost what");
  assert.match(note, /matchline pairing/, "the dropped pairing is not reported");
  assert.equal(out.results[0].error, undefined, "a dropped Space is not a failure");
});

test("⚠ a PDF with no payload splits exactly as before — nothing invented", async () => {
  const { runBatch } = await import("../batch/batch.ts");
  const out = await runBatch([{ name: "PLAIN.pdf", bytes: await threePages() }], {
    kind: "split",
    mode: "count",
    pagesPerFile: 2,
  });
  assert.deepEqual(out.files.map((f) => f.name), ["PLAIN-p1-2.pdf", "PLAIN-p3-3.pdf"]);
  assert.equal(out.results[0].note, undefined, "a file with nothing to carry must not report losses");
  assert.equal((await payloadOf(out.files[0].bytes)).payload, null, "a payload was invented from nowhere");
});

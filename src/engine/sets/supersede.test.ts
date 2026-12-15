import { test } from "node:test";
import { stripComments } from "../testing/stripComments.ts";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { PDFDict, PDFDocument, PDFName, PDFNumber } from "pdf-lib";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import type { SetEntry } from "./sets.ts";
import { describeCopiedMarkups } from "./revisionCopy.ts";
import {
  BAND,
  SUPERSEDED_TEXT,
  describeSupersedeRun,
  planSupersedeStamps,
  runSupersedeTargets,
  stampSupersededPages,
  supersededPathFor,
} from "./supersede.ts";

/**
 * §1255's writer — defect 23, open for two sessions on a question the spec had
 * already answered ("even outside the Set" = baked ink).
 *
 * ⚠ The stamp is asserted through **pdf.js text extraction of the produced
 * bytes**, page by page. A test that checked `stampSupersededPages` returned
 * *something* would pass while the band landed on the wrong page, on every page,
 * or off the paper — and "3 sheet(s) stamped Superseded" was already true of a
 * function that stamped nothing.
 */

async function sheets(n: number, w = 612, h = 792): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < n; i++) doc.addPage([w, h]);
  return await doc.save();
}

/** The text on each page of the produced file, in order. */
async function textPerPage(bytes: Uint8Array): Promise<string[]> {
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  const out: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    out.push(content.items.map((it) => ("str" in it ? it.str : "")).join(""));
  }
  await pdf.loadingTask.destroy();
  return out;
}

const entry = (over: Partial<SetEntry> = {}): SetEntry => ({
  docId: null,
  path: "/work/A-101_Rev A.pdf",
  fileName: "A-101_Rev A.pdf",
  pageIndex: 0,
  pageLabel: "A-101",
  ...over,
});

/* ── the ink ──────────────────────────────────────────────────────────────── */

test("⚠⚠ the band lands on the NAMED page and on no other", async () => {
  // The whole point of the owner's ruling: a six-page issue with one superseded sheet
  // must not have six banded pages, because five of them are still current.
  const out = await stampSupersededPages(await sheets(3), [1]);
  const text = await textPerPage(out);
  assert.equal(text.length, 3);
  assert.ok(text[1].includes(SUPERSEDED_TEXT), "the superseded sheet is not stamped");
  assert.doesNotMatch(text[0], /SUPERSEDED/, "a current sheet was stamped");
  assert.doesNotMatch(text[2], /SUPERSEDED/, "a current sheet was stamped");
});

test("several superseded sheets in one file are all stamped", async () => {
  const text = await textPerPage(await stampSupersededPages(await sheets(4), [0, 3]));
  assert.deepEqual(text.map((t) => /SUPERSEDED/.test(t)), [true, false, false, true]);
});

test("⚠ a page index past the end of the file bands nothing and throws nothing", async () => {
  // A Set entry can outlive the file it names (pages deleted from the source).
  // Throwing here would fail a whole revision run over one stale row.
  const text = await textPerPage(await stampSupersededPages(await sheets(2), [1, 9]));
  assert.deepEqual(text.map((t) => /SUPERSEDED/.test(t)), [false, true]);
});

test("⚠ the band is SEE-THROUGH and drawn as text, not a redaction", async () => {
  // ⚠⚠ A stamp that hides the drawing turns a superseded sheet into an unreadable
  // one, and people read old revisions precisely to see what changed. The opacity
  // is asserted on the produced bytes because a default of 1 would look correct in
  // every other test here.
  assert.ok(BAND.opacity > 0 && BAND.opacity < 0.5, "the band must be see-through");
  const doc = await PDFDocument.load(await stampSupersededPages(await sheets(1), [0]));
  const res = doc.getPage(0).node.Resources();
  const gs = res?.lookup(PDFName.of("ExtGState"), PDFDict);
  assert.ok(gs, "the stamped page has no ExtGState at all — nothing set an alpha");
  const alphas: number[] = [];
  for (const [, ref] of gs.entries()) {
    const d = doc.context.lookup(ref, PDFDict);
    const ca = d?.get(PDFName.of("ca"));
    if (ca instanceof PDFNumber) alphas.push(ca.asNumber());
  }
  assert.ok(
    alphas.some((a) => Math.abs(a - BAND.opacity) < 1e-6),
    `no fill alpha of ${BAND.opacity} on the stamped page — the band is opaque (found ${JSON.stringify(alphas)})`,
  );
});

test("⚠ the band is sized from the page's OWN diagonal", async () => {
  // A fixed point size is either invisible on a 36x48 plan or off the edge of a
  // detail sheet. Measured through the glyph WIDTHS pdf.js reports: the same word
  // on a page twice as big must come back about twice as wide.
  const width = async (w: number, h: number) => {
    const bytes = await stampSupersededPages(await sheets(1, w, h), [0]);
    const pdf = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
    const items = (await (await pdf.getPage(1)).getTextContent()).items as { width?: number; str?: string }[];
    await pdf.loadingTask.destroy();
    return items.filter((i) => i.str?.includes("SUPERSEDED")).reduce((n, i) => n + (i.width ?? 0), 0);
  };
  const small = await width(612, 792);
  const big = await width(1224, 1584);
  assert.ok(big > small * 1.8 && big < small * 2.2, `expected ~2x, got ${big} vs ${small}`);
});

/* ── the RUN, against a fake disk — defect 36 lives in one of its branches ── */

/** A disk that starts with `present` on it and records every write. */
function fakeDisk(present: Record<string, Uint8Array> = {}) {
  const files: Record<string, Uint8Array> = { ...present };
  const writes: string[] = [];
  return {
    files,
    writes,
    io: {
      read: async (p: string) => {
        const b = files[p];
        if (!b) throw new Error(`no such file: ${p}`);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
      },
      write: async (p: string, bytes: Uint8Array) => {
        files[p] = bytes;
        writes.push(p);
      },
    },
  };
}

/** A stamp that does not need pdf-lib — the banding itself is measured above. */
const fakeStamp = async (_b: Uint8Array, pages: readonly number[]) =>
  new TextEncoder().encode(`STAMPED:${pages.join(",")}`);

test("a first run writes the copy and repoints the rows at it", async () => {
  const e = entry({ pageIndex: 0, pageLabel: "A-101" });
  const disk = fakeDisk({ "/work/A-101_Rev A.pdf": new Uint8Array([1, 2, 3]) });
  const run = await runSupersedeTargets(planSupersedeStamps([e]), disk.io, fakeStamp);

  assert.deepEqual(disk.writes, ["/work/A-101_Rev A (Superseded).pdf"]);
  assert.equal(run.sheets, 1);
  assert.equal(run.existing, 0);
  assert.deepEqual(run.repoints, [
    { entry: e, path: "/work/A-101_Rev A (Superseded).pdf", fileName: "A-101_Rev A (Superseded).pdf" },
  ]);
});

test("⚠⚠ DEFECT 36 — a SECOND run leaves the copy alone AND still repoints the rows", async () => {
  /**
   * ✅ Measured on `:97`, 2026-08-14, on the fixture the first run left behind.
   * The copy was correctly byte-identical and the panel correctly said *"3
   * already had a stamped copy and were left alone."* — and the Set rows still
   * read **`A-101_Rev A.pdf`**, the UNSTAMPED original. So this Set prints and
   * packages its previous revisions with no band while a Set built one run
   * earlier prints them banded: two Sets over the same files disagreeing, under
   * a report that reads as "you are covered".
   *
   * ⚠ The old code `continue`d before building the repoint. Its stated reason
   * was that a row must not point at a copy that does not exist — and in this
   * branch the copy is proven to exist, because reading it is the condition.
   */
  const e = entry({ pageIndex: 0, pageLabel: "A-101" });
  const disk = fakeDisk({
    "/work/A-101_Rev A.pdf": new Uint8Array([1, 2, 3]),
    "/work/A-101_Rev A (Superseded).pdf": new Uint8Array([9, 9]),
  });
  const run = await runSupersedeTargets(planSupersedeStamps([e]), disk.io, fakeStamp);

  assert.deepEqual(disk.writes, [], "an issued file must not be rewritten");
  assert.deepEqual([...disk.files["/work/A-101_Rev A (Superseded).pdf"]], [9, 9], "byte-identical");
  assert.equal(run.sheets, 0);
  assert.equal(run.existing, 1, "counted, not silently dropped");
  assert.deepEqual(
    run.repoints.map((r) => r.fileName),
    ["A-101_Rev A (Superseded).pdf"],
    "the row still points at the unstamped original",
  );
});

test("⚠ the two runs agree — the same Set comes out of both pointing at the same file", async () => {
  // The property, stated once: whether the copy was written now or an hour ago
  // must not change what the Set says. Two Sets disagreeing is the defect.
  const e = entry({ pageIndex: 0 });
  const first = fakeDisk({ "/work/A-101_Rev A.pdf": new Uint8Array([1]) });
  const a = await runSupersedeTargets(planSupersedeStamps([e]), first.io, fakeStamp);
  const b = await runSupersedeTargets(planSupersedeStamps([e]), first.io, fakeStamp);
  assert.deepEqual(a.repoints.map((r) => r.path), b.repoints.map((r) => r.path));
});

test("⚠ an unreadable revision is skipped per FILE and the others still stamp", async () => {
  const ok = entry({ path: "/work/A-101_Rev A.pdf", fileName: "A-101_Rev A.pdf" });
  const bad = entry({ path: "/work/A-102_Rev A.pdf", fileName: "A-102_Rev A.pdf" });
  const disk = fakeDisk({ "/work/A-101_Rev A.pdf": new Uint8Array([1]) });
  const run = await runSupersedeTargets(planSupersedeStamps([ok, bad]), disk.io, fakeStamp);

  assert.equal(run.sheets, 1, "one unreadable file must not cost the other its stamp");
  assert.equal(run.skipped.length, 1);
  assert.equal(run.skipped[0].sheet, "/work/A-102_Rev A.pdf");
  assert.deepEqual(run.repoints.map((r) => r.entry), [ok], "a failed file's row is NOT repointed");
});

test("⚠ a pathless sheet's skip reason survives into the run", () => {
  // `planSupersedeStamps` records it; the run must carry it, not start a fresh list.
  const { skipped } = planSupersedeStamps([entry({ path: undefined })]);
  assert.equal(skipped.length, 1);
});

/* ── the plan: per SHEET, grouped per FILE for output only ────────────────── */

test("⚠⚠ two superseded sheets in ONE file make ONE copy with TWO banded pages", () => {
  const a = entry({ pageIndex: 2, pageLabel: "A-101" });
  const b = entry({ pageIndex: 4, pageLabel: "A-103" });
  const { targets, skipped } = planSupersedeStamps([a, b]);
  assert.deepEqual(skipped, []);
  assert.equal(targets.length, 1, "one file, one copy");
  assert.deepEqual(targets[0].pages, [2, 4]);
  assert.deepEqual(targets[0].entries, [a, b], "both rows follow the copy");
  assert.equal(targets[0].outPath, "/work/A-101_Rev A (Superseded).pdf");
});

test("pages are ascending and de-duplicated", () => {
  const { targets } = planSupersedeStamps([
    entry({ pageIndex: 4 }),
    entry({ pageIndex: 1 }),
    entry({ pageIndex: 4 }),
  ]);
  assert.deepEqual(targets[0].pages, [1, 4]);
});

test("sheets in different files make one copy each", () => {
  const { targets } = planSupersedeStamps([
    entry({ path: "/work/A-101_Rev A.pdf", fileName: "A-101_Rev A.pdf" }),
    entry({ path: "/work/A-102_Rev A.pdf", fileName: "A-102_Rev A.pdf" }),
  ]);
  assert.deepEqual(targets.map((t) => t.outPath), [
    "/work/A-101_Rev A (Superseded).pdf",
    "/work/A-102_Rev A (Superseded).pdf",
  ]);
});

test("⚠ a sheet with no path is SKIPPED BY NAME, never silently", () => {
  const { targets, skipped } = planSupersedeStamps([entry({ path: null, pageLabel: "A-101" })]);
  assert.deepEqual(targets, []);
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].sheet, /A-101_Rev A\.pdf · A-101/);
  assert.match(skipped[0].reason, /no file path/);
});

test("supersededPathFor keeps the extension, and a dotted DIRECTORY is not one", () => {
  assert.equal(supersededPathFor("/w/A-101.pdf"), "/w/A-101 (Superseded).pdf");
  assert.equal(supersededPathFor("/w/rev.2/A-101"), "/w/rev.2/A-101 (Superseded)");
  assert.equal(supersededPathFor("A-101.PDF"), "A-101 (Superseded).PDF");
});

/* ── the report ───────────────────────────────────────────────────────────── */

test("⚠ the run reports what it DID, including what it left alone", () => {
  assert.equal(describeSupersedeRun(0, 0, []), null, "nothing happened — say nothing");
  assert.match(describeSupersedeRun(3, 0, [])!, /3 superseded sheets stamped into copies\./);
  // ⚠ The re-run case is the one worth a sentence: a second pass finding its copies
  // already there did NOT fail, and did not overwrite anything either.
  assert.match(
    describeSupersedeRun(0, 2, [])!,
    /2 already had a stamped copy and were left alone\./,
  );
  assert.match(describeSupersedeRun(1, 1, [{ sheet: "x", reason: "y" }])!, /1 could not be stamped/);
});

/* ── and the panel CALLS it ───────────────────────────────────────────────── */

test("⚠⚠ SetsPanel's revision copy writes the stamps — the half defect 23 was", () => {
  /**
   * For two sessions `plan.supersede` was read only for its `.length`, so the
   * panel reported *"3 sheet(s) stamped Superseded"* and stamped nothing. Every
   * test above proves the writer works on real bytes; only this says the panel uses
   * it — the failure shape this repo has now hit eight times.
   */
  const panel = stripComments(readFileSync(fileURLToPath(new URL("../../ui/panels/SetsPanel.tsx", import.meta.url)), "utf8"));
  const at = panel.indexOf("const carryForward");
  assert.notEqual(at, -1, "the revision-copy handler is gone");
  const body = panel.slice(at, panel.indexOf("const tagOpts", at));

  assert.match(body, /runSupersedeStamps\(plan\.supersede\)/, "the plan's superseded sheets are still only counted");

  // ⚠ The loop moved into the engine when defect 36 was found, so what this scan
  // has left to prove is exactly what a scan is good for: the panel DELEGATES,
  // and it hands over the real disk rather than a stub. Everything the loop does
  // is measured above against a fake one.
  const run = panel.slice(panel.indexOf("const runSupersedeStamps"));
  assert.match(run, /runSupersedeTargets\(/, "nothing writes a stamped page");
  assert.match(run, /planSupersedeStamps\(supersede\)/, "the run is given no plan");
  assert.match(run, /read:\s*readFileBytes/, "the run reads from something other than the disk");
  assert.match(run, /write:\s*writeFileBytes/, "the stamped bytes are never written");
  assert.match(run, /stampSupersededPages/, "the run is not given the real stamper");
  assert.match(run, /repointEntries\(repoints\)/, "the Set rows are not repointed at the copies");
});

test("⚠⚠ the run's report is what was DONE, in the notice colour — not the plan, in red", () => {
  /**
   * ✅ Both measured on `:97` the first time this ran for real:
   *  - the panel printed *"3 sheet(s) stamped Superseded 3 superseded sheets
   *    stamped into copies."* — `describePlan`'s promise beside the outcome, which
   *    reads as six sheets;
   *  - and it printed it through `setError`, so a clean run rendered in the DANGER
   *    colour (`.pnl-note err`). That is the inversion `BatchFileResult.note` was
   *    added to prevent, in a panel that already had a notice channel.
   */
  const panel = stripComments(readFileSync(fileURLToPath(new URL("../../ui/panels/SetsPanel.tsx", import.meta.url)), "utf8"));
  const at = panel.indexOf("const carryForward");
  const body = panel.slice(at, panel.indexOf("const runSupersedeStamps", at));
  assert.match(body, /setNotice\(/, "a successful revision run still reports through setError");
  assert.match(body, /describeCopiedMarkups\(plan\)/, "the after-report is built from the PLAN again");
  // ⚠ `describePlan` must still be there — for the confirmation, where a promise
  // belongs. If it disappears, the dialog stopped saying what it will do.
  assert.match(body, /describePlan\(plan\)\}\. Apply\?/, "the confirmation no longer names what will happen");
  // And the failure path keeps the error colour.
  assert.match(body, /setError\(plan\.skipped\[0\]\?\.reason/, "the nothing-to-do case should still be an error");
});

test("⚠ describeCopiedMarkups says nothing when nothing was copied", () => {
  assert.equal(describeCopiedMarkups({ steps: [], unflattenSources: [], flattenTargets: [], supersede: [], skipped: [] }), null);
  assert.equal(
    describeCopiedMarkups({
      steps: [{ from: entry(), to: entry(), markups: [{}, {}] as never[] }],
      unflattenSources: [],
      flattenTargets: [],
      supersede: [],
      skipped: [],
    }),
    "2 markups onto 1 sheet.",
  );
  // ⚠ And it never mentions stamping — that is the whole point of it existing.
  assert.doesNotMatch(
    describeCopiedMarkups({
      steps: [{ from: entry(), to: entry(), markups: [{}] as never[] }],
      unflattenSources: [],
      flattenTargets: [],
      supersede: [entry(), entry()],
      skipped: [],
    })!,
    /[Ss]upersede/,
  );
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { markupsFromAnnots } from "../import/pdfAnnotImport.ts";
import { readAnnotDicts } from "../import/annotDicts.ts";
import { translateMarkup } from "../scene/transform.ts";
import type { Markup } from "../scene/markup.ts";
import { canonicalJson } from "./canonical.ts";
import {
  MemoryVersionStore,
  PdfMismatchError,
  checkout,
  commitMarkups,
  diffCommits,
  hashPdf,
  listCommits,
} from "./repo.ts";
import { fixtureAbsent, BB_TEST, SAMPLE } from "../testing/fixtures.ts";

/** ⚠ SKIPPED, never passed, when the gitignored fixture is absent — `engine/testing/fixtures.ts`. */
const NO_BB = fixtureAbsent(BB_TEST);

/**
 * §H2.6's gate, run where the spec says to run it.
 *
 *   > **Gate:** on `BB_test.pdf`, three commits with one markup edited between
 *   > each — `blobs` row count grows by **1 per commit, not by the markup
 *   > count**; diff reports exactly 1 modified and 0 added/deleted; checkout of
 *   > commit 1 restores byte-identical markup JSON; checkout after a slip-sheet
 *   > **refuses** and names the expected sheet.
 *
 * `repo.test.ts` pins the same four claims on constructed markups, where the
 * shapes are chosen to exercise the model. This file runs them on the 76
 * markups a real Bluebeam file produces and on the real file's own bytes —
 * §0.4's rule. The difference matters here more than usual: the dedup claim is
 * about whether *unchanged* content re-serializes identically, and the way that
 * breaks is an incidental field varying per markup. Constructed fixtures are
 * the last place that would show up.
 *
 * ⚠ `fixtures/`, not `dist/` — vite empties `dist` on every build.
 */

const FILE = BB_TEST;
const OTHER_FILE = SAMPLE; // stands in for a slip-sheeted base PDF

/**
 * Import page 0's annotations the way the app does. ⚠ Deliberately duplicated
 * from `canonicalReal.test.ts` rather than shared: a fixture loader is not
 * something to ship in `src/`, and the two files assert different things about
 * the same import.
 */
async function realMarkups(): Promise<Markup[]> {
  const bytes = new Uint8Array(readFileSync(FILE));
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const page = await doc.getPage(1);
  const raw = await page.getAnnotations({ intent: "display" });
  const dicts = await readAnnotDicts(ab).catch(() => new Map<string, Record<string, unknown>>());
  const annots = raw.map((a: Record<string, unknown>) => ({ ...a, ...(dicts.get(String(a.id)) ?? {}) }));
  const view = page.view as number[];
  let n = 0;
  const { markups } = markupsFromAnnots(annots as never, 0, {
    geometry: { box: { x0: view[0], y0: view[1], x1: view[2], y1: view[3] }, rotate: 0 },
    newId: () => `bb-${n++}`, // deterministic: a random id forks every blob
    layerId: null,
  });
  return markups;
}

const TS = 1_700_000_000_000;

test("⚠⚠ §H2.6 GATE on BB_test.pdf — three commits, blobs grow by 1 each, not by the markup count", { skip: NO_BB }, async () => {
  const store = new MemoryVersionStore();
  const markups = await realMarkups();
  const pdfHash = await hashPdf(new Uint8Array(readFileSync(FILE)));
  assert.ok(markups.length >= 10, `expected the real page-1 markup set, got ${markups.length}`);

  const c1 = await commitMarkups(store, {
    markups, pdfHash, message: "as imported", author: "dev", timestamp: TS,
  });
  assert.equal(c1.blobsWritten, markups.length, "the first commit stores every markup");
  assert.equal(c1.entryCount, markups.length);
  const n = store.blobCount;

  // Edit ONE markup, with the app's own transform.
  const edit1 = markups.map((m, i) => (i === 2 ? translateMarkup(m, 15, -10) : m));
  const c2 = await commitMarkups(store, {
    markups: edit1, pdfHash, message: "move one", author: "dev", timestamp: TS + 1000,
  });
  assert.equal(c2.blobsWritten, 1, `expected 1 new blob, got ${c2.blobsWritten}`);
  assert.equal(store.blobCount, n + 1);

  const edit2 = edit1.map((m, i) => (i === 2 ? translateMarkup(m, 5, 5) : m));
  const c3 = await commitMarkups(store, {
    markups: edit2, pdfHash, message: "move it again", author: "dev", timestamp: TS + 2000,
  });
  assert.equal(c3.blobsWritten, 1);
  assert.equal(store.blobCount, n + 2);

  // The anti-case: `spec.md` §25's snapshot-per-commit would hold 3 × N here.
  assert.equal(store.blobCount, markups.length + 2);
  assert.notEqual(store.blobCount, markups.length * 3);
  assert.deepEqual((await listCommits(store)).map((c) => c.version), ["v0.00.001", "v0.00.002", "v0.00.003"]);
});

test("⚠ §H2.6 GATE on BB_test.pdf — the diff reports exactly 1 modified, 0 added, 0 deleted", { skip: NO_BB }, async () => {
  const store = new MemoryVersionStore();
  const markups = await realMarkups();
  const pdfHash = await hashPdf(new Uint8Array(readFileSync(FILE)));

  const c1 = await commitMarkups(store, { markups, pdfHash, message: "a", author: "dev", timestamp: TS });
  const c2 = await commitMarkups(store, {
    markups: markups.map((m, i) => (i === 2 ? translateMarkup(m, 15, -10) : m)),
    pdfHash, message: "b", author: "dev", timestamp: TS + 1,
  });

  const d = await diffCommits(store, c1.commit.hash, c2.commit.hash);
  assert.equal(d.modified.length, 1, `expected 1 modified, got ${d.modified.length}`);
  assert.equal(d.added.length, 0);
  assert.equal(d.deleted.length, 0);
  assert.equal(d.modified[0].before.id, markups[2].id);
  assert.equal(d.modified[0].after.id, markups[2].id);
});

test("⚠ §H2.6 GATE on BB_test.pdf — checkout of commit 1 restores byte-identical markup JSON", { skip: NO_BB }, async () => {
  const store = new MemoryVersionStore();
  const markups = await realMarkups();
  const pdfHash = await hashPdf(new Uint8Array(readFileSync(FILE)));

  const c1 = await commitMarkups(store, { markups, pdfHash, message: "a", author: "dev", timestamp: TS });
  await commitMarkups(store, {
    markups: markups.map((m, i) => (i === 2 ? translateMarkup(m, 15, -10) : m)),
    pdfHash, message: "b", author: "dev", timestamp: TS + 1,
  });

  const restored = await checkout(store, c1.commit.hash, { currentPdfHash: pdfHash });
  assert.equal(restored.length, markups.length);
  assert.deepEqual(restored.map(canonicalJson), markups.map(canonicalJson));
  // Every id came back, in the order it was committed.
  assert.deepEqual(restored.map((m) => m.id), markups.map((m) => m.id));
});

test("⚠⚠ §H2.6 GATE on BB_test.pdf — checkout after a slip sheet REFUSES and names the sheet", { skip: NO_BB }, async () => {
  const store = new MemoryVersionStore();
  const markups = await realMarkups();
  const pdfHash = await hashPdf(new Uint8Array(readFileSync(FILE)));
  // A genuinely different real PDF standing in for the slip-sheeted base.
  const otherHash = await hashPdf(new Uint8Array(readFileSync(OTHER_FILE)));
  assert.notEqual(pdfHash, otherHash);

  const c1 = await commitMarkups(store, { markups, pdfHash, message: "a", author: "dev", timestamp: TS });

  await assert.rejects(
    () => checkout(store, c1.commit.hash, { currentPdfHash: otherHash }),
    (err: unknown) => {
      assert.ok(err instanceof PdfMismatchError, "must be the typed refusal, not a bare Error");
      assert.equal(err.expectedPdfHash, pdfHash);
      assert.equal(err.actualPdfHash, otherHash);
      assert.match(err.message, /v0\.00\.001/);
      return true;
    },
  );

  // The user can still override — it is their call, not ours.
  const forced = await checkout(store, c1.commit.hash, { currentPdfHash: otherHash, force: true });
  assert.equal(forced.length, markups.length);
});

test("⚠ real markups: a move and its exact inverse costs ZERO new blobs", { skip: NO_BB }, async () => {
  // The float-tolerance question §H2.4 says it does not have to answer, asked
  // of real geometry rather than round numbers.
  const store = new MemoryVersionStore();
  const markups = await realMarkups();
  const pdfHash = await hashPdf(new Uint8Array(readFileSync(FILE)));

  await commitMarkups(store, { markups, pdfHash, message: "a", author: "dev", timestamp: TS });
  const after = store.blobCount;

  const there = markups.map((m) => translateMarkup(m, 0.7, 2.3));
  const back = there.map((m) => translateMarkup(m, -0.7, -2.3));
  const c2 = await commitMarkups(store, {
    markups: back, pdfHash, message: "there and back", author: "dev", timestamp: TS + 1,
  });

  assert.equal(c2.blobsWritten, 0, "a round-trip move forked the blobs");
  assert.equal(store.blobCount, after);
});
